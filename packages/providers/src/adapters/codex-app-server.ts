import os from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import {
  assertProviderAllowed, VERSION, pickDefaultModel, ProviderError, type ArtifactRef, type PlanUsageWindow, type ProviderAdapter, type ProviderCapabilities, type ImageSupport, type MadeImage, type MakeImageRequest,
  type ProviderModelInfo, type ProviderStatus, type ProviderTurnCallbacks, type ProviderTurnRequest,
  type ProviderTurnResult,
} from "@dranz-oss/protocol";
import { redactSecrets } from "@dranz-oss/handoff/context";
import { effectiveMode, loadRepoPolicy } from "@dranz-oss/handoff/permissions";
import { cliProbeStatus, createCliTurnHarness } from "../cli-turn.js";
import { allowedImageRoots, pathInProject, readableImages } from "../copy-paths.js";
import { findCodex } from "../discovery.js";
import { imageFromBase64, imageFromFile, imageThroughTurn } from "../images.js";
import { onJsonLine } from "../jsonl.js";
import { filterMcpServersForPrivacy } from "../mcp-privacy.js";
import { ASSUMED_CONTEXT_TOKENS, askCli, LiveModelList, namedEfforts } from "../model-list.js";
import { clipToolOutput, type GatedAction, type GateOutcome, runTitle } from "../permission-gate.js";
import { startProgram } from "../process.js";
import { composePrompt, scrubTurnRequestForCloud } from "../prompt.js";
import { lockGitFiles } from "../sandbox.js";
import { providerChildEnv } from "../sandbox-env.js";
import { watchSettings } from "../sandbox-tools.js";
import { codexSignIn } from "../sign-in-env.js";
import { buildCodexPermissionsConfig, checkWallAvailability, wallRulesFromPolicy, wrapMcpSpecsWithWall } from "../wall.js";
import { TtlCache } from "../ttl-cache.js";
import { DEFAULT_CLI_IDLE_TIMEOUT_MS, DEFAULT_TOOL_HEARTBEAT_MS } from "../watchdog.js";
import { changedPaths, codexItemResult, describeCodexItem, hasFileDeletion, proposedChanges, readShellCall, type CodexItem } from "./codex-items.js";
import { CodexReply } from "./codex-reply.js";
import { codexTurnError, type CodexTurnError } from "./codex-errors.js";
import { codexMcpConfig, type CodexServers } from "./codex-mcp.js";
import { hasSavedCommandRules, repositoryInstructions, untrustedFolders } from "./codex-repository.js";

/** Options for `CodexAppServerAdapter`. */
export interface CodexAppServerAdapterOptions {
  binaryPath?: string;
  args?: string[];
  maxOverloadRetries?: number;
  baseBackoffMs?: number;
  idleTimeoutMs?: number;
  /** Interval for periodic "still running" heartbeats while a command or tool is executing. */
  heartbeatIntervalMs?: number;
  /**
   * Also start the MCP servers the person has set up in Codex itself. Off by default. Those of the repository need
   * `repositorySettings` too. Each call is put to the permission gate either way. Codex plugins and ChatGPT apps stay
   * off.
   */
  personalMcpServers?: boolean;
  /**
   * Also load the repository's `.codex` folder. Off by default, because its command rules run commands without a
   * question. Codex then writes into its own config that it trusts the folder. AGENTS.md applies either way.
   */
  repositorySettings?: boolean;
}

interface RawCodexModelEntry {
  id?: string; model?: string; displayName?: string; description?: string; hidden?: boolean; isDefault?: boolean;
  supportedReasoningEfforts?: Array<{ reasoningEffort?: string; description?: string }>;
  defaultReasoningEffort?: string; inputModalities?: string[];
}

interface CodexModelPage { data?: RawCodexModelEntry[]; nextCursor?: string | null; }

/** Reads the model list Codex returns. */
function parseCodexModels(entries: RawCodexModelEntry[]): ProviderModelInfo[] {
  return entries.flatMap((m): ProviderModelInfo[] => {
    const id = (m.id ?? m.model)?.trim();
    if (!id || m.hidden) return [];
    const efforts = (m.supportedReasoningEfforts ?? []).flatMap((e) =>
      e.reasoningEffort ? [{ ...namedEfforts([e.reasoningEffort])[0]!, ...(e.description ? { description: e.description } : {}) }] : [],
    );
    return [{
      id,
      label: m.displayName?.trim() || id,
      ...(m.description ? { description: m.description } : {}),
      ...(m.isDefault ? { isDefault: true } : {}),
      ...(m.inputModalities ? { vision: m.inputModalities.includes("image") } : {}),
      ...(efforts.length > 0 ? { efforts, reasoning: true } : {}),
      ...(m.defaultReasoningEffort ? { defaultEffort: m.defaultReasoningEffort } : {}),
    }];
  });
}

/** Threads saved by earlier versions may hold one of these instead of a model. */
const isSentinelDefaultModel = (model?: string) => !model?.trim() || /^(default|auto|codex)$/i.test(model.trim());

/**
 * Sends every action to us: "on-request" and "never" let Codex act without asking, and eligible accounts otherwise
 * default to a model reviewing the approvals. The sandbox is writable in every mode. In a read-only one, a write the
 * user has allowed fails, and Codex asks a second time to run it without a sandbox.
 */
const THREAD_POLICY = { approvalPolicy: "untrusted", approvalsReviewer: "user", sandbox: "workspace-write" };

interface CodexUsage { input: number; cached: number; cacheWrite: number; output: number; total: number; }

function readCodexUsage(raw: unknown): CodexUsage | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const usage = raw as Record<string, unknown>;
  const num = (camel: string, snake: string) => { const n = Number(usage[camel] ?? usage[snake] ?? 0); return Number.isFinite(n) && n > 0 ? n : 0; };
  return {
    input: num("inputTokens", "input_tokens"),
    cached: num("cachedInputTokens", "cached_input_tokens"),
    cacheWrite: num("cacheWriteInputTokens", "cache_write_input_tokens"),
    output: num("outputTokens", "output_tokens"),
    total: num("totalTokens", "total_tokens"),
  };
}

const subtractUsage = (a: CodexUsage, b: CodexUsage): CodexUsage => ({
  input: Math.max(0, a.input - b.input), cached: Math.max(0, a.cached - b.cached),
  cacheWrite: Math.max(0, a.cacheWrite - b.cacheWrite), output: Math.max(0, a.output - b.output), total: Math.max(0, a.total - b.total),
});

const buildCodexInput = (prompt: string, artifacts?: ArtifactRef[], roots?: readonly string[]): Array<Record<string, unknown>> => [
  { type: "text", text: prompt },
  ...readableImages(artifacts, roots).map((art) => ({ type: "localImage", path: art.localPath })),
];

interface CodexSetup {
  config?: { mcp_servers?: CodexServers | null };
  /** Which file each setting comes from, by its dotted name. */
  origins?: Record<string, { name?: { type?: string } } | null>;
}

/** The servers in Codex's config. Those that only the repository sets are left out when its settings are not loaded. */
function personalServers(setup: CodexSetup | undefined, withRepository: boolean): CodexServers {
  const servers = Object.entries(setup?.config?.mcp_servers ?? {});
  if (withRepository) return Object.fromEntries(servers);
  const origins = Object.entries(setup?.origins ?? {});
  return Object.fromEntries(servers.filter(([name]) => {
    const own = origins.filter(([key]) => key.startsWith(`mcp_servers.${name}.`));
    return own.length === 0 || own.some(([, origin]) => origin?.name?.type !== "project");
  }));
}

interface PendingRpc { resolve: (value: unknown) => void; reject: (err: Error & { code?: number }) => void; }

/** The code Codex answers with when it is too busy, and wants to be asked again. */
const OVERLOADED = -32001;

/** Reads the plan's windows out of `account/rateLimits/read`. */
export function parseCodexPlan(result: unknown): PlanUsageWindow[] {
  type Window = { usedPercent?: number; windowDurationMins?: number | null; resetsAt?: number | null } | null | undefined;
  const { primary, secondary } = (result as { rateLimits?: { primary?: Window; secondary?: Window } } | undefined)?.rateLimits ?? {};
  return [primary, secondary].flatMap((w) =>
    typeof w?.usedPercent === "number"
      ? [{ usedPercent: w.usedPercent, ...(w.windowDurationMins ? { minutes: w.windowDurationMins } : {}), ...(w.resetsAt ? { resetsAt: new Date(w.resetsAt * 1000).toISOString() } : {}) }]
      : [],
  );
}

/** Codex gives the picture itself, and says where it saved it. Newer versions may leave out the first. */
function pictureOf(item: CodexItem): MadeImage | undefined {
  if (item.type !== "imageGeneration" || item.failure) return undefined;
  if (typeof item.result === "string" && item.result) return imageFromBase64(item.result);
  const own = path.join(process.env.CODEX_HOME || path.join(os.homedir(), ".codex"), "generated_images");
  return typeof item.savedPath === "string" ? imageFromFile(own, item.savedPath) : undefined;
}

/** Runs turns with the Codex CLI on this computer, using its own sign-in. */
export class CodexAppServerAdapter implements ProviderAdapter {
  readonly id = "codex" as const;
  readonly label = "Codex";
  readonly capabilities: ProviderCapabilities = {
    streaming: true, vision: true, tools: true, mcp: true, sessions: true,
    maxContextTokens: ASSUMED_CONTEXT_TOKENS, billingKind: "subscription", runsOwnCommands: true,
  };

  private readonly overrideBinary?: string;
  private readonly baseArgs: string[];
  private readonly maxOverloadRetries: number;
  private readonly baseBackoffMs: number;
  private readonly idleTimeoutMs: number;
  private readonly heartbeatIntervalMs: number;
  private readonly personalMcpServers: boolean;
  private readonly repositorySettings: boolean;
  private readonly models = new LiveModelList(() => this.readModels());
  private readonly images = new TtlCache<ImageSupport>(10 * 60_000);

  constructor(opts: CodexAppServerAdapterOptions = {}) {
    this.overrideBinary = opts.binaryPath;
    this.baseArgs = opts.args ?? ["app-server"];
    this.maxOverloadRetries = opts.maxOverloadRetries ?? 3;
    this.baseBackoffMs = opts.baseBackoffMs ?? 120;
    this.idleTimeoutMs = opts.idleTimeoutMs ?? DEFAULT_CLI_IDLE_TIMEOUT_MS;
    this.heartbeatIntervalMs = opts.heartbeatIntervalMs ?? DEFAULT_TOOL_HEARTBEAT_MS;
    this.personalMcpServers = opts.personalMcpServers ?? false;
    this.repositorySettings = opts.repositorySettings ?? false;
  }

  private signIn(): string[] {
    return codexSignIn(this.baseArgs, { mcpServers: this.personalMcpServers });
  }

  private codexEnv(): NodeJS.ProcessEnv {
    return providerChildEnv(/^(?:OPENAI_|CODEX_)/i, undefined, this.signIn());
  }

  private async resolveBinary(): Promise<{ path: string; version?: string } | null> {
    if (this.overrideBinary) return { path: this.overrideBinary };
    const found = await findCodex();
    return found ? { path: found.path, version: found.version } : null;
  }

  private async readModels(): Promise<ProviderModelInfo[]> {
    const bin = await this.resolveBinary();
    if (!bin) throw new Error("Codex is not installed.");
    const entries: RawCodexModelEntry[] = [];
    const listPage = (cursor?: string) => ({ jsonrpc: "2.0", id: 2, method: "model/list", params: cursor ? { cursor } : {} });
    await askCli(bin.path, this.baseArgs, {
      label: "Codex",
      env: this.codexEnv(),
      first: { jsonrpc: "2.0", id: 1, method: "initialize", params: { clientInfo: { name: "dranz-oss", version: VERSION } } },
      onMessage: (msg, send) => {
        if (msg.id !== 1 && msg.id !== 2) return undefined;
        if (msg.error) throw new Error("Codex could not list its models. Check that you are signed in.");
        if (msg.id === 1) { send({ jsonrpc: "2.0", method: "initialized", params: {} }); send(listPage()); return undefined; }
        const page = (msg.result ?? {}) as CodexModelPage;
        entries.push(...(page.data ?? []));
        if (!page.nextCursor) return true;
        send(listPage(page.nextCursor));
        return undefined;
      },
    });
    const models = parseCodexModels(entries);
    if (models.length === 0) throw new Error("Codex did not list any models. Updating it may help.");
    return models;
  }

  async planUsage(): Promise<PlanUsageWindow[]> {
    const bin = await this.resolveBinary();
    if (!bin) throw new Error("Codex is not installed.");
    return askCli<PlanUsageWindow[]>(bin.path, this.baseArgs, {
      label: "Codex",
      env: this.codexEnv(),
      first: { jsonrpc: "2.0", id: 1, method: "initialize", params: { clientInfo: { name: "dranz-oss", version: VERSION } } },
      onMessage: (msg, send) => {
        if (msg.id !== 1 && msg.id !== 2) return undefined;
        if (msg.error) throw new Error("Codex did not say how much of the plan is used.");
        if (msg.id === 2) return parseCodexPlan(msg.result);
        send({ jsonrpc: "2.0", method: "initialized", params: {} });
        send({ jsonrpc: "2.0", id: 2, method: "account/rateLimits/read", params: undefined });
        return undefined;
      },
    });
  }

  async imageSupport(opts: { forceRefresh?: boolean } = {}): Promise<ImageSupport> {
    const cached = opts.forceRefresh ? undefined : this.images.get();
    if (cached) return cached;
    const bin = await this.resolveBinary();
    const not = (reason: string): ImageSupport => ({ ready: false, models: [], reason });
    if (!bin) return not("Install Codex and sign in with your OpenAI account.");
    let signedIn = false;
    const support = await askCli<ImageSupport>(bin.path, this.baseArgs, {
      label: "Codex",
      env: this.codexEnv(),
      first: { jsonrpc: "2.0", id: 1, method: "initialize", params: { clientInfo: { name: "dranz-oss", version: VERSION } } },
      onMessage: (msg, send) => {
        if (msg.id === 1 && !msg.error) {
          send({ jsonrpc: "2.0", method: "initialized", params: {} });
          send({ jsonrpc: "2.0", id: 2, method: "account/read", params: {} });
        } else if (msg.id === 2) {
          const { account, requiresOpenaiAuth } = (msg.result ?? {}) as { account?: unknown; requiresOpenaiAuth?: boolean };
          signedIn = Boolean(account) || requiresOpenaiAuth === false;
          if (!signedIn) return not("Sign in to Codex with your OpenAI account.");
          send({ jsonrpc: "2.0", id: 3, method: "modelProvider/capabilities/read", params: {} });
        } else if (msg.id === 3) {
          if (msg.error) return not("This version of Codex cannot make images. Update it.");
          const can = (msg.result as { imageGeneration?: boolean } | undefined)?.imageGeneration;
          return can ? { ready: true, models: [] } : not("This Codex sign-in cannot make images.");
        } else if (msg.id === 1) return not("Codex did not start. Update it.");
        return undefined;
      },
    }).catch(() => not("Codex did not say whether it can make images. Try again."));
    if (support.ready) this.images.set(support);
    return support;
  }

  makeImage(req: MakeImageRequest): Promise<MadeImage> {
    return imageThroughTurn(this, req);
  }

  async probe(opts: { forceRefresh?: boolean } = {}): Promise<ProviderStatus> {
    const bin = await this.resolveBinary();
    if (!bin) {
      return cliProbeStatus(this, {
        available: false, reason: "Codex CLI not found (install @openai/codex or Codex desktop app)", modelsError: "Codex is not installed.",
      });
    }
    const list = await this.models.get(opts.forceRefresh);
    const gateLimits = [
      ...(hasSavedCommandRules() ? ["Commands you have allowed in Codex's own rules run without a question."] : []),
      ...(this.repositorySettings ? ["Commands allowed by rules in the repository's .codex folder run without a question."] : []),
    ];
    return cliProbeStatus(this, { available: true, binaryPath: bin.path, version: bin.version, catalogCount: list.models.length, gateLimits, ...list });
  }

  async runTurn(req: ProviderTurnRequest, callbacks: ProviderTurnCallbacks = {}): Promise<ProviderTurnResult> {
    if (req.privacyTier) assertProviderAllowed(req.privacyTier, this.id);
    const bin = await this.resolveBinary();
    if (!bin) throw new ProviderError("Codex CLI binary not found on this machine.", { code: "binary_missing", provider: this.id, retryable: false });

    let repoPolicy = null;
    try { repoPolicy = (req.policyRoot ? loadRepoPolicy(req.policyRoot, req.policyApprovals) : null) ?? loadRepoPolicy(req.projectPath, req.policyApprovals); } catch { /* PermissionGate denies every tool call when policy is malformed. */ }
    const effMode = effectiveMode(req.permissionMode, repoPolicy);
    const wallAvail = await checkWallAvailability();
    // Enforce Codex's `permissions.dranz` OS sandbox wall in ALL modes (including default `"ask"`),
    // matching ClaudeCodeAdapter; evaluatePermission still prompts for every non-read action in `"ask"`.
    const useWallSandbox = wallAvail.available;
    let nextId = 1, messageId: unknown, thoughtPart: string | undefined, inputTokens = 0, outputTokens = 0, cachedInputTokens = 0;
    let threadId = req.sessionId, activeTurnId: string | undefined;
    const pending = new Map<number, PendingRpc>();
    const streamed = new Set<unknown>();
    let resolveTurn!: (stopReason: string) => void, rejectTurn!: (err: Error) => void;
    const turnDone = new Promise<string>((res, rej) => { resolveTurn = res; rejectTurn = rej; });
    turnDone.catch(() => {});

    const failTurn = (err: Error) => {
      for (const p of pending.values()) p.reject(err);
      pending.clear();
      rejectTurn(err);
    };

    const harness = createCliTurnHarness({
      provider: this.id, label: this.label, req, callbacks,
      wallEnforced: useWallSandbox,
      idleTimeoutMs: this.idleTimeoutMs, heartbeatIntervalMs: this.heartbeatIntervalMs,
      onAbort: failTurn, onTimeout: failTurn,
    });
    const { activeTools, gate, reply } = harness;
    const message = new CodexReply(reply);

    const child = startProgram(bin.path, this.baseArgs, { cwd: req.projectPath, env: this.codexEnv() });
    harness.attachChild(child, { command: bin.path, args: this.baseArgs, cwd: req.projectPath });
    const sendRaw = (obj: Record<string, unknown>) => { if (child.stdin.writable) child.stdin.write(`${JSON.stringify(obj)}\n`); };
    // Writing to a CLI that just died must not take the host process down with it.
    child.stdin.on("error", () => {});

    const items = new Map<string, CodexItem>();
    const approvalDecisions = new Map<string, "accept" | "decline">();
    const allowedMcpCalls = new Map<string, number>();
    const openRequests = new Map<string | number, AbortController>();
    let mcpServers = new Map<string, string>();
    let usageBeforeTurn: CodexUsage | undefined;
    const givenName = (server: unknown) => mcpServers.get(String(server)) ?? String(server);
    const readItem = (item: CodexItem): CodexItem => (item.type === "mcpToolCall" ? { ...item, server: givenName(item.server) } : item);

    // Codex decides whether to ask. If an update ever changes that, the turn ends instead of going on unwatched.
    const stopUnwatched = (what: string) => {
      harness.killChild();
      failTurn(new ProviderError(`Codex ${what}, so the turn was stopped.`, { code: "provider_error", provider: this.id, retryable: false }));
    };
    const recordApproval = (itemId: string, allowed: boolean) => {
      if (!itemId) return;
      approvalDecisions.set(itemId, allowed ? "accept" : "decline");
      if (!allowed) activeTools.finish(itemId);
    };
    const verifyCompletedAction = (itemId: string, item: CodexItem): boolean => {
      if (item.status === "declined" || (item.type !== "commandExecution" && item.type !== "fileChange")) return true;
      const isCommand = item.type === "commandExecution";
      const verdict = approvalDecisions.get(itemId);
      if (verdict === "decline") {
        stopUnwatched(isCommand ? "ran a command after approval was denied" : "changed files after approval was denied");
        return false;
      }
      if (verdict) return true;
      if (isCommand) {
        const { command, shell } = typeof item.command === "string" ? readShellCall(item.command) : {};
        const check = gate.evaluate({ toolName: "shell", command, shell, ...(typeof item.cwd === "string" ? { cwd: item.cwd, targetPaths: [item.cwd] } : {}) });
        if (check.decision !== "allow") { stopUnwatched(`ran "${command ?? "a command"}" without asking for approval`); return false; }
      } else {
        const paths = changedPaths(item);
        const fileTool = hasFileDeletion(item) ? "delete_file" : "edit_file";
        if (gate.evaluate({ toolName: fileTool, targetPaths: paths }).decision !== "allow") {
          stopUnwatched(`changed ${paths.map((p) => pathInProject(p, req.projectPath)).join(", ") || "files"} without asking for approval`);
          return false;
        }
      }
      return true;
    };

    const answerServerRequest = async (method: string, params: Record<string, unknown>, withdrawn: AbortSignal): Promise<Record<string, unknown>> => {
      const reason = typeof params.reason === "string" && params.reason ? params.reason : undefined;
      const ask = (action: GatedAction): Promise<GateOutcome> => gate.authorize(action, withdrawn);
      const decision = ({ allowed }: GateOutcome) => ({ decision: allowed ? "accept" : "decline" });
      const itemId = String(params.itemId ?? "");

      switch (method) {
        case "item/commandExecution/requestApproval": {
          const { command, shell } = typeof params.command === "string" ? readShellCall(params.command) : {};
          const network = params.networkApprovalContext as { host?: string } | null | undefined;
          // A reason, retry id, network context, or writeStdin means leaving Codex's sandbox — NEVER auto-accept from prior in-sandbox approval.
          const leavesSandbox = Boolean(reason || params.approvalId || network || params.kind === "writeStdin");
          const outcome = await ask({
            toolName: "shell", command, shell,
            ...(typeof params.cwd === "string" ? { cwd: params.cwd, targetPaths: [params.cwd] } : {}),
            title: command ? runTitle(command) : `Network access${network?.host ? ` to ${network.host}` : ""}`,
            detail: [command, reason].filter(Boolean).join("\n\n") || JSON.stringify(params),
            ...(leavesSandbox ? { unsandboxed: true, mustAsk: reason ?? "Codex wants to run this outside its sandbox." } : {}),
          });
          recordApproval(itemId, outcome.allowed);
          return decision(outcome);
        }
        case "item/fileChange/requestApproval": {
          const item = items.get(itemId);
          const paths = changedPaths(item);
          const deletes = hasFileDeletion(item);
          const root = typeof params.grantRoot === "string" ? params.grantRoot : undefined;
          const mustAsk = reason ?? (root || paths.length === 0 ? "Codex did not say which files it will change." : undefined);
          const outcome = await ask({
            toolName: deletes ? "delete_file" : "edit_file",
            targetPaths: root ? [...paths, root] : paths,
            title: `${deletes ? "Delete" : "Edit"} ${paths.map((p) => pathInProject(p, req.projectPath)).join(", ") || root || "files"}`,
            detail: [reason, item && proposedChanges(item)].filter(Boolean).join("\n\n") || "File change",
            ...(mustAsk ? { mustAsk } : {}),
          });
          recordApproval(itemId, outcome.allowed);
          return decision(outcome);
        }
        case "item/permissions/requestApproval": {
          const wanted = (params.permissions ?? {}) as Record<string, unknown>;
          const { allowed } = await ask({
            toolName: "sandbox_permissions",
            title: "Widen the Codex sandbox for this turn",
            detail: [reason, JSON.stringify(wanted, null, 2)].filter(Boolean).join("\n\n"),
            mustAsk: reason ?? "Codex wants wider sandbox access.",
          });
          return { permissions: allowed ? Object.fromEntries(Object.entries(wanted).filter(([, v]) => v != null)) : {}, scope: "turn" };
        }
        case "mcpServer/elicitation/request": {
          const meta = params._meta as { codex_approval_kind?: string; tool_name?: string; tool_params?: unknown } | null | undefined;
          // Only approvals can be answered yes or no; real forms need a UI this callback does not have.
          const allowed =
            meta?.codex_approval_kind === "mcp_tool_call" &&
            (await ask({
              toolName: ["mcp", givenName(params.serverName), meta.tool_name].filter(Boolean).join("__"),
              title: String(params.message ?? `Use ${params.serverName}`),
              detail: JSON.stringify(meta.tool_params ?? {}, null, 2),
            })).allowed;
          const server = String(params.serverName);
          if (allowed) allowedMcpCalls.set(server, (allowedMcpCalls.get(server) ?? 0) + 1);
          return { action: allowed ? "accept" : "decline", content: allowed ? {} : null, _meta: null };
        }
        case "item/tool/requestUserInput":
          return { answers: {} };
        default:
          throw new Error(`Unsupported request: ${method}`);
      }
    };

    const handleServerRequest = async (id: string | number, method: string, params: Record<string, unknown>) => {
      const withdrawn = new AbortController();
      openRequests.set(id, withdrawn);
      let rpcReply: Record<string, unknown>;
      try {
        rpcReply = { result: await answerServerRequest(method, params, withdrawn.signal) };
      } catch (err) {
        rpcReply = { error: { code: -32601, message: err instanceof Error ? err.message : String(err) } };
      }
      openRequests.delete(id);
      if (!withdrawn.signal.aborted) sendRaw({ jsonrpc: "2.0", id, ...rpcReply });
    };

    const reportItemStarted = (item: CodexItem) => {
      const id = String(item.id ?? "");
      const seen = items.has(id);
      items.set(id, item);
      const step = describeCodexItem(item);
      if (step && !seen) callbacks.onToolCall?.({ id, ...step });
      return step;
    };

    const callRpc = async (method: string, params: Record<string, unknown>): Promise<unknown> => {
      for (let attempt = 0; ; attempt++) {
        const id = nextId++;
        try {
          return await new Promise((resolve, reject) => {
            pending.set(id, { resolve, reject });
            sendRaw({ jsonrpc: "2.0", id, method, params });
          });
        } catch (err) {
          if ((err as Error & { code?: number }).code === OVERLOADED && attempt < this.maxOverloadRetries) {
            await sleep(this.baseBackoffMs * 2 ** attempt + Math.floor(Math.random() * this.baseBackoffMs));
            continue;
          }
          throw err;
        }
      }
    };

    onJsonLine(child.stdout, (msg) => {
      if (typeof msg.id === "number" && !msg.method) {
        const entry = pending.get(msg.id);
        if (!entry) return;
        pending.delete(msg.id);
        if (msg.error) {
          const errObj = msg.error as { code?: number; message?: string };
          entry.reject(Object.assign(new Error(errObj.message ?? "Codex JSON-RPC error"), { code: errObj.code }));
        } else {
          entry.resolve(msg.result);
        }
        return;
      }
      if ((typeof msg.id === "number" || typeof msg.id === "string") && typeof msg.method === "string") {
        void handleServerRequest(msg.id, msg.method, (msg.params ?? {}) as Record<string, unknown>);
        return;
      }

      const method = typeof msg.method === "string" ? msg.method : "";
      const params = (msg.params ?? {}) as Record<string, unknown>;
      // Codex subagents report on their own threads; their text and turn ends are not this turn's.
      const fromSubagent = typeof params.threadId === "string" && Boolean(threadId) && params.threadId !== threadId;
      if (fromSubagent && !["item/started", "item/completed", "mcpServer/startupStatus/updated", "serverRequest/resolved"].includes(method)) return;

      switch (method) {
        case "item/started": {
          const item = readItem((params.item ?? {}) as CodexItem);
          const step = reportItemStarted(item);
          if (step && item.id) activeTools.start(String(item.id), step.name);
          break;
        }
        case "mcpServer/startupStatus/updated":
          if (["starting", "ready"].includes(String(params.status)) && !mcpServers.has(String(params.name))) {
            stopUnwatched(`started the MCP server "${params.name}", which it was not given`);
          }
          break;
        case "serverRequest/resolved":
          openRequests.get(params.requestId as string | number)?.abort();
          break;
        case "item/reasoning/summaryTextDelta":
        case "item/reasoning/textDelta":
          if (typeof params.delta === "string") {
            // Each part begins with a heading of its own, which has to stand on a line of its own.
            const part = `${params.itemId}:${params.summaryIndex ?? params.contentIndex}`;
            callbacks.onThinking?.(thoughtPart !== undefined && part !== thoughtPart ? `\n\n${params.delta}` : params.delta);
            thoughtPart = part;
          }
          break;
        case "item/agentMessage/delta":
          if (typeof params.delta === "string") {
            if (params.itemId !== messageId) message.endMessage();
            messageId = params.itemId;
            streamed.add(messageId);
            message.add(params.delta);
          }
          break;
        case "item/completed": {
          const raw = (params.item ?? {}) as CodexItem;
          const item = readItem(raw);
          const itemId = String(item.id ?? "");
          if (itemId) activeTools.finish(itemId);
          if (item.type === "agentMessage") {
            // Sent whole when it was not streamed.
            if (typeof item.text === "string" && !streamed.has(item.id) && !fromSubagent) {
              message.endMessage();
              message.add(item.text);
            }
            if (!fromSubagent) message.endMessage();
            return;
          }
          if (item.type === "mcpToolCall" && item.result) {
            const left = allowedMcpCalls.get(String(raw.server)) ?? 0;
            if (left === 0) return stopUnwatched(`used "${item.tool}" of the MCP server "${item.server}" without asking`);
            allowedMcpCalls.set(String(raw.server), left - 1);
          }
          if (!verifyCompletedAction(itemId, item)) return;
          const picture = callbacks.onImage && pictureOf(item);
          if (picture) callbacks.onImage!(picture);
          const step = reportItemStarted(item);
          if (step) {
            const result = codexItemResult(item, req.projectPath);
            callbacks.onToolResult?.({ id: itemId, name: step.name, ...result, output: clipToolOutput(result.output) });
          }
          break;
        }
        case "turn/started": {
          const turn = params.turn as { id?: string } | undefined;
          if (typeof turn?.id === "string") activeTurnId = turn.id;
          break;
        }
        case "thread/tokenUsage/updated": {
          if (activeTurnId && typeof params.turnId === "string" && params.turnId !== activeTurnId) return;
          const tokenUsage = params.tokenUsage as Record<string, unknown> | undefined;
          const last = readCodexUsage(tokenUsage?.last), total = readCodexUsage(tokenUsage?.total);
          // `last` is one model call and `total` the whole thread, so the turn is the growth of `total`.
          if (total && last) usageBeforeTurn ??= subtractUsage(total, last);
          const usage = total && usageBeforeTurn ? subtractUsage(total, usageBeforeTurn) : (last ?? total);
          if (usage) {
            // Codex 0.180.0 includes cachedInputTokens in inputTokens; if split out, combine them cleanly.
            const isSplit = usage.total > 0 && usage.input + usage.output < usage.total && usage.input + usage.cached + usage.cacheWrite + usage.output === usage.total;
            inputTokens = isSplit ? usage.input + usage.cached + usage.cacheWrite : Math.max(usage.input, usage.cached);
            outputTokens = usage.output;
            cachedInputTokens = usage.cached;
          }
          break;
        }
        case "turn/completed": {
          const turn = params.turn as { status?: string; error?: CodexTurnError } | undefined;
          if (turn?.status === "failed") rejectTurn(codexTurnError(this.id, turn.error));
          else resolveTurn(turn?.status ?? "completed");
          break;
        }
      }
    });

    child.on("error", failTurn);
    // A turn that finished has already settled, so this only catches Codex dying part-way.
    child.on("close", (code) => failTurn(new ProviderError(`Codex app-server exited with code ${code}`, { code: "provider_error", provider: this.id, retryable: true })));

    let wrappedMcpCleanup: (() => Promise<void>) | undefined;
    let unlockGit: (() => void) | undefined;
    try {
      const initRes = (await callRpc("initialize", { clientInfo: { name: "dranz-oss", title: "Dranz OSS", version: VERSION } })) as
        | { userAgent?: string }
        | undefined;
      sendRaw({ jsonrpc: "2.0", method: "initialized", params: {} });
      // Only enable Codex `features.network_proxy` + `allow_local_binding` when Codex >= 0.180 is confirmed
      // (fail closed to `network.enabled = false` if an older Codex build would ignore `features.network_proxy`).
      const verMatch = /(?:codex[^\d]*|\/)(\d+)\.(\d+)/i.exec(initRes?.userAgent ?? "");
      const supportsNetworkProxy = verMatch !== null && (Number(verMatch[1]) > 0 || Number(verMatch[2]) >= 180);

      // Resolve default model cleanly from live model/list when omitted or set to a generic sentinel.
      let resolvedModel: string | undefined = req.pin.model?.trim() || undefined;
      if (isSentinelDefaultModel(resolvedModel)) {
        try {
          const page = (await callRpc("model/list", {})) as CodexModelPage | undefined;
          resolvedModel = pickDefaultModel(parseCodexModels(page?.data ?? []))?.id;
        } catch {
          resolvedModel = undefined;
        }
      }

      const setup = (await callRpc("config/read", { cwd: req.projectPath }).catch((err: Error) => {
        throw new Error(`Codex did not say which MCP servers it has, so the turn was not started. Updating Codex may help. ${err.message}`);
      })) as CodexSetup | undefined;
      const withTools = req.enableTools !== false;
      const allowedMcp = filterMcpServersForPrivacy(req.mcpServers, req.privacyTier);
      const mcpNetwork: "none" | "ask" | "full" =
        req.privacyTier === "strict_local" ? "none" : effMode === "full_auto" ? "full" : "ask";
      const wrappedMcp = withTools && allowedMcp.length > 0
        ? await wrapMcpSpecsWithWall(allowedMcp, {
            projectPath: req.projectPath,
            policy: {
              ...wallRulesFromPolicy(repoPolicy),
              network: mcpNetwork,
              allowedHosts: gate.approvedHosts,
              onNetworkRequest: (r) => gate.authorizeNetworkHostDecision(r),
            },
            onUnsandboxedFallback: async ({ name, command, reason }) => {
              const auth = await gate.authorize({
                toolName: "mcp_server",
                title: `Start tool server ${name ?? command} without OS sandbox`,
                detail: `${command}\n\n${reason}`,
                unsandboxed: true,
                mustAsk: `No OS sandbox is available to isolate tool server ${name ?? command}. ${reason}`,
              });
              return auth.allowed;
            },
          })
        : { specs: [], cleanup: async () => {} };
      wrappedMcpCleanup = wrappedMcp.cleanup;
      const mcp = codexMcpConfig(wrappedMcp.specs, personalServers(setup, this.repositorySettings), withTools && this.personalMcpServers);
      mcpServers = mcp.started;
      if (useWallSandbox && process.platform === "linux") {
        // Pre-lock missing `.git/*` subdirs/files before Linux Codex mounts the project so Landlock/bwrap can protect them.
        unlockGit = lockGitFiles(req.projectPath);
      }
      const wallConfig = useWallSandbox
        ? buildCodexPermissionsConfig({
            projectPath: req.projectPath,
            mode: effMode,
            privacyTier: req.privacyTier,
            repoPolicy,
            supportsNetworkProxy,
          })
        : {};
      const mcpFeatures = (mcp.config.features ?? {}) as Record<string, unknown>;
      const wallFeatures = (wallConfig.features ?? {}) as Record<string, unknown>;
      const config = {
        ...mcp.config,
        ...wallConfig,
        features: { ...mcpFeatures, ...wallFeatures },
        ...(this.repositorySettings ? {} : untrustedFolders(req.projectPath)),
        // The keys that Codex signs in with do not go to the commands it runs. It leaves out what is called KEY, SECRET or TOKEN.
        ...(this.signIn().length > 0 ? { shell_environment_policy: { ignore_default_excludes: false } } : {}),
      };
      // Keep `approvalPolicy: "untrusted"` alongside `default_permissions: "dranz"` so Codex enforces the OS sandbox wall
      // AND asks PermissionGate BEFORE destructive/publish commands (`rm -rf src`, `git push`), while PermissionGate auto-approves
      // safe walled commands silently in Scoped/Full. Where commands may run without a question anyway, `on-request` will do if a future
      // Codex version no longer knows `untrusted`. In Ask first it would let Codex act without asking, so the turn ends there.
      const threadPolicy = useWallSandbox
        ? { approvalPolicy: "untrusted", approvalsReviewer: "user" }
        : THREAD_POLICY;
      const rawAgentsFile = threadId || this.repositorySettings ? undefined : repositoryInstructions(req.projectPath);
      const agentsFile = rawAgentsFile ? redactSecrets(rawAgentsFile).text : undefined;
      const outbound = scrubTurnRequestForCloud(req, true);
      const makeThreadBase = (policy: Record<string, unknown>) => ({
        cwd: req.projectPath,
        ...(outbound.systemPrompt ? { developerInstructions: outbound.systemPrompt } : {}),
        ...policy,
        config,
      });
      const callWithPolicyFallback = async <T>(method: "thread/start" | "thread/resume", extra: Record<string, unknown>): Promise<T> => {
        try {
          return (await callRpc(method, { ...extra, ...makeThreadBase(threadPolicy) })) as T;
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          const refusesPolicy = useWallSandbox && /untrusted|approval.?policy/i.test(msg);
          if (refusesPolicy && (effMode === "ask" || req.askEveryCommand)) {
            throw new ProviderError("This version of Codex can't be made to ask before it acts, so it was not started. Choose another agent, or Scoped mode.", { code: "provider_error", provider: this.id, retryable: false, cause: err });
          }
          if (refusesPolicy) {
            return (await callRpc(method, { ...extra, ...makeThreadBase({ approvalPolicy: "on-request", approvalsReviewer: "user" }) })) as T;
          }
          throw err;
        }
      };

      if (!threadId) {
        const started = await callWithPolicyFallback<{ thread?: { id?: string } }>("thread/start", { ...(resolvedModel ? { model: resolvedModel } : {}), ...(req.keepSession === false ? { ephemeral: true } : {}) });
        threadId = started.thread?.id;
        if (threadId) callbacks.onSessionId?.(threadId);
      } else {
        // codex 0.180.0 requires thread/resume before turn/start on an existing threadId;
        // excludeTurns avoids the full-history hydration deprecation warning.
        const resumed = await callWithPolicyFallback<{ thread?: { id?: string } }>("thread/resume", { threadId, excludeTurns: true }).catch((err: Error & { code?: number }) => {
          // An answer with an error code means Codex is fine but cannot open this thread.
          if (typeof err.code !== "number" || err.code === OVERLOADED) throw err;
          throw new ProviderError(`Codex could not continue its earlier session: ${err.message}`, { code: "session_missing", provider: this.id, retryable: false, cause: err });
        });
        if (resumed.thread?.id) threadId = resumed.thread.id;
      }

      const settingsSince = watchSettings(req.projectPath);
      let stopReason = "completed";
      try {
        const turnRes = (await callRpc("turn/start", {
          threadId,
          ...(resolvedModel ? { model: resolvedModel } : {}),
          ...(req.pin.effort ? { effort: req.pin.effort } : {}),
          summary: "detailed",
          input: [...(agentsFile ? [{ type: "text", text: agentsFile }] : []), ...buildCodexInput(composePrompt(outbound), outbound.artifacts, allowedImageRoots(req.projectPath, req.copyOf ? [req.copyOf] : []))],
        })) as { turn?: { id?: string } } | undefined;
        if (typeof turnRes?.turn?.id === "string") activeTurnId = turnRes.turn.id;

        stopReason = await turnDone;
        message.endMessage();
      } finally {
        try {
          const notice = settingsSince(gate.approvedControlPaths);
          if (notice) reply.add(`\n\n${notice}`);
        } catch { /* The turn has ended either way. */ }
      }
      return {
        provider: this.id, model: resolvedModel ?? req.pin.model, text: reply.text,
        ...(threadId ? { sessionId: threadId } : {}),
        inputTokens, outputTokens, cachedInputTokens, stopReason, durationMs: harness.elapsedMs(),
      };
    } catch (err) {
      // Codex numbers its refusals in its own way. Every error that leaves here has one of our codes.
      if (err instanceof ProviderError || !(err instanceof Error) || typeof (err as { code?: unknown }).code !== "number") throw err;
      throw new ProviderError(err.message, { code: "provider_error", provider: this.id, retryable: false, cause: err });
    } finally {
      harness.dispose();
      try { unlockGit?.(); } catch { /* best-effort */ }
      await wrappedMcpCleanup?.().catch(() => {});
    }
  }
}
