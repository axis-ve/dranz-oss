import * as acp from "@agentclientprotocol/sdk";
import { findProgram } from "@dranz-oss/handoff/git";
import { checkCommand, effectiveMode, gateReady, loadRepoPolicy, quoteFor, sensitiveFilesIn, type CommandShell } from "@dranz-oss/handoff/permissions";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable, Writable } from "node:stream";
import {
  assertProviderAllowed, isBuiltInProviderId, ProviderError, resolveExecutionLocation, VERSION, type ArtifactRef, type BillingKind, type DranzPolicyFile,
  type ModelEffort, type ModelPin, type PolicyApprovalCheck, type PrivacyTier, type ProviderAdapter, type ProviderCapabilities, type ProviderId,
  type ProviderModelInfo, type ProviderStatus, type ProviderTurnCallbacks, type ProviderTurnRequest,
  type ProviderTurnResult, type TurnUsage,
} from "@dranz-oss/protocol";
import { cliProbeStatus, createCliTurnHarness } from "../cli-turn.js";
import { allowedImageRoots, pathInProject, readableImages, readImageFileSafe } from "../copy-paths.js";
import { ASSUMED_CONTEXT_TOKENS, LiveModelList } from "../model-list.js";
import { NAME_OF_KIND } from "../step-names.js";
import { clipToolOutput, runTitle, type GatedAction, type PermissionGate } from "../permission-gate.js";
import { imageFromBase64, PictureFolder } from "../images.js";
import { startProgram, terminateProcessGroup } from "../process.js";
import { composePrompt, scrubTurnRequestForCloud, shouldRedactForCloud } from "../prompt.js";
import { saysLimited } from "../run-outcome.js";
import { providerChildEnv } from "../sandbox-env.js";
import { GEMINI_SIGN_IN, isGeminiCli } from "../sign-in-env.js";
import { checkWallAvailability, wallBackendToComputerKind, wallRulesFromPolicy } from "../wall.js";
import { DEFAULT_CLI_IDLE_TIMEOUT_MS, DEFAULT_TOOL_HEARTBEAT_MS, QUIET_AFTER_REPLY_MS, QUIET_AFTER_TEXT_MS } from "../watchdog.js";
import { AcpTerminals } from "./acp-terminals.js";

/** Options for the shared Agent Client Protocol adapter (`AcpAdapter`). */
export interface AcpAdapterOptions {
  /** Unique provider identifier (e.g. `"goose"`, `"opencode"`, `"my-custom-acp"`). */
  id: ProviderId;
  /** Human-readable display name shown in the UI and model picker. */
  label: string;
  /** Command name on PATH or explicit executable path for the ACP agent. */
  command?: string;
  /** Explicit binary path override (alias for `command`). */
  binaryPath?: string;
  /** CLI arguments passed when starting the ACP agent over stdio (default `[]`). */
  args?: string[];
  /** Variables to start the agent with, such as the key it signs in with. Secrets in this app's own environment do not reach it. Gemini CLI gets the ones its documentation names. */
  env?: Record<string, string>;
  /** Optional icon mark name (e.g. `"gemini"`, `"claude"`, `"server"`) or short glyph. */
  icon?: string;
  /** Optional short glyph alias for `icon`. */
  glyph?: string;
  /** Privacy boundary for this agent. Setting `"strict_local"` marks it `zeroNetwork: true` and `local_free` by default. */
  privacyTier?: PrivacyTier;
  /** Billing classification (defaults to `"local_free"` for `"strict_local"`, otherwise `"subscription"`). */
  billingKind?: BillingKind;
  /** True when the ACP agent runs strictly on this computer with no outbound model traffic. */
  zeroNetwork?: boolean;
  /** Fallback model id used when an ACP agent does not advertise a model catalog in `session/new`. */
  defaultModel?: string;
  /** Optional ACP mode id to select on `session/new` so the agent routes permissions to our gate (default `"default"`). */
  preferredModeId?: string;
  /** Idle timeout while no tool is running (milliseconds). */
  idleTimeoutMs?: number;
  /** How long after its answer the turn of an agent that never says it is done is ended. The reply then says so. */
  quietAfterReplyMs?: number;
  /** Heartbeat interval while a tool or command is running (milliseconds). */
  heartbeatIntervalMs?: number;
  /** Optional disclosure strings shown when the agent can act outside the permission gate. */
  gateLimits?: string[];
  /** Override whether this adapter is tagged as a user-added custom ACP agent. */
  isCustomAcp?: boolean;
  /**
   * The shell this agent runs commands in on Windows. ACP does not say. Left out, a line runs there without a question only when
   * PowerShell, cmd.exe and Git Bash all read it as a read.
   */
  shell?: CommandShell;
}

/** The JSON-RPC error code the Agent Client Protocol uses for a missing sign-in. */
const ACP_AUTH_REQUIRED = -32000;

type AcpSelect = {
  id: string;
  category?: string | null;
  currentValue?: unknown;
  options?: Array<{ value?: string; name?: string; description?: string | null }>;
};

export interface AcpSession {
  sessionId: string;
  configOptions?: unknown;
  models?: {
    currentModelId?: string;
    availableModels?: Array<{ modelId?: string; name?: string; description?: string | null }>;
  };
}

/** Spawned ACP child process plus optional per-turn cleanup and read-allow helper. */
export interface SpawnedAcpProcess {
  child: ChildProcessWithoutNullStreams;
  /** Optional check allowing the agent to read its own ephemeral tool-description files. */
  allowToolDescriptionRead?: (file: string) => boolean;
  /** The folder where the agent puts the pictures of a session, for one that saves them and only tells where. */
  picturesOf?: (sessionId: string) => string;
  /** True when the agent runs inside an isolated temporary home directory. */
  usesPrivateHome?: boolean;
}

function findOption(session: { configOptions?: unknown }, category: "model" | "thought_level"): AcpSelect | undefined {
  const options = Array.isArray(session.configOptions) ? (session.configOptions as AcpSelect[]) : [];
  return options.find((o) => o.category === category || o.id === category);
}

function parseEfforts(session: { configOptions?: unknown }): ModelEffort[] {
  return (findOption(session, "thought_level")?.options ?? []).flatMap((o) =>
    o.value ? [{ id: o.value, label: o.name?.trim() || o.value, ...(o.description ? { description: o.description } : {}) }] : [],
  );
}

/**
 * Reads an ACP agent's live models from `session.configOptions` (probing each model's effort levels)
 * or falls back to `session.models.availableModels`.
 */
export async function readAcpModels(
  session: Pick<AcpSession, "configOptions" | "models">,
  select: (configId: string, value: string) => Promise<{ configOptions?: unknown }>,
): Promise<ProviderModelInfo[]> {
  const model = findOption(session, "model");
  if (model?.options?.length) {
    const models: ProviderModelInfo[] = [];
    for (const row of model.options) {
      if (!row.value) continue;
      const isDefault = row.value === model.currentValue;
      const selected = isDefault ? session : await select(model.id, row.value);
      const efforts = parseEfforts(selected);
      // A level carries over from the model before it, so only the opening one is a real default.
      const defaultEffort = isDefault ? findOption(session, "thought_level")?.currentValue : undefined;
      models.push({
        id: row.value,
        label: row.name?.trim() || row.value,
        ...(row.description ? { description: row.description } : {}),
        ...(isDefault ? { isDefault: true } : {}),
        ...(efforts.length > 0 ? { efforts, reasoning: true } : {}),
        ...(typeof defaultEffort === "string" ? { defaultEffort } : {}),
      });
    }
    return models;
  }

  const current = session.models?.currentModelId;
  return (session.models?.availableModels ?? []).flatMap((row) =>
    row.modelId
      ? [{
          id: row.modelId,
          label: row.name?.trim() || row.modelId,
          ...(row.description ? { description: row.description } : {}),
          ...(row.modelId === current ? { isDefault: true } : {}),
        }]
      : [],
  );
}

/** `name` is an optional agent addition giving the tool's machine name where `title` is prose. */
export type AcpToolCall = Pick<acp.ToolCallUpdate, "toolCallId" | "title" | "kind" | "locations" | "rawInput" | "content" | "_meta"> & { name?: string | null };

/** Normalised step representation used for UI callbacks and permission evaluation. */
export interface AcpStep {
  name: string;
  input: Record<string, unknown>;
}

/** The names this package's own tools have, so every agent's steps read the same. */
const TOOL_NAMES: Record<string, string> = { run_command: "run_shell", update_steps: "update_plan" };
const INPUT_NAMES: Record<string, string> = { Path: "path", Content: "content", Target: "old_string", Replacement: "new_string", CommandLine: "command", Query: "query", Url: "url" };
/** How long to wait, and a caption. Neither says what the step does. */
const NOT_TELLING = new Set(["WaitMsBeforeAsync", "toolSummary"]);
/** Steps whose pictures were there already. The agent only looked at them. */
const SHOWS_WHAT_IT_READ = new Set(["read_file", "search_files", "web_fetch"]);
const DANGEROUS_ACP_KINDS = new Set(["execute", "edit", "delete", "move"]);
const MCP_RAW_KEYS = new Set(["ServerName", "ToolName", "Arguments"]);

function isRawMcpCall(call: AcpToolCall, raw: Record<string, unknown>): boolean {
  if (call.kind === "delete" || call.kind === "move" || call.kind === "edit") return false;
  if ((call.locations?.length ?? 0) > 0) return false;
  if (typeof raw.ServerName !== "string" || typeof raw.ToolName !== "string") return false;
  return Object.keys(raw).every((k) => MCP_RAW_KEYS.has(k));
}

/** What a step is, in the names and fields the other agents use. */
function readStep(call: AcpToolCall): AcpStep {
  const raw = (call.rawInput ?? {}) as Record<string, unknown>;
  if (isRawMcpCall(call, raw)) {
    return { name: `mcp__${raw.ServerName as string}__${raw.ToolName as string}`, input: (raw.Arguments ?? {}) as Record<string, unknown> };
  }
  const name = (call.name && (TOOL_NAMES[call.name] ?? call.name)) || NAME_OF_KIND[call.kind ?? ""] || call.title || "tool";
  const input = Object.fromEntries(Object.entries(raw).filter(([k]) => !NOT_TELLING.has(k)).map(([k, v]) => [INPUT_NAMES[k] ?? k, v]));
  if (call.kind === "execute" && !input.command && call.title) input.command = call.title;
  return { name, input };
}

/** The change a person is asked about: before and after when the agent gives them, otherwise what it sent. */
function proposedChange(call: AcpToolCall, input: Record<string, unknown>): Record<string, unknown> {
  const diffs = (call.content ?? []).filter((c) => c.type === "diff");
  const [first] = diffs;
  if (first && diffs.every((d) => d.path === first.path)) {
    return first.oldText
      ? { path: first.path, edits: diffs.map((d) => ({ old_string: d.oldText ?? "", new_string: d.newText })) }
      : { path: first.path, content: first.newText };
  }
  return typeof input.path === "string" && typeof input.content === "string" ? { path: input.path, content: input.content } : input;
}

const WINDOWS_SHELLS: CommandShell[] = ["powershell", "cmd", "posix"];

/** The command of a step, and the shell to judge it for. When that is not known, the one in which the line does more than read. */
function readCommand(given: unknown, projectPath: string, known?: CommandShell): { said?: string; shell: CommandShell } {
  const lineFor = (shell: CommandShell) =>
    Array.isArray(given) ? given.map((word) => quoteFor(String(word), shell)).join(" ") : typeof given === "string" && given ? given : undefined;
  let shell = process.platform === "win32" ? known : ("posix" as const);
  shell ??= WINDOWS_SHELLS.find((one) => !checkCommand(lineFor(one) ?? "", projectPath, undefined, one).readOnly) ?? "powershell";
  return { said: lineFor(shell), shell };
}

const VERBS: Record<string, string> = { read_file: "Read", write_file: "Write", edit_file: "Edit" };

function toGatedAction(
  call: AcpToolCall,
  projectPath: string,
  agentLabel: string,
  policyRoot?: string,
  policyApprovals?: PolicyApprovalCheck,
  knownShell?: CommandShell,
  passesOver?: (name: string) => boolean,
): GatedAction {
  const step = readStep(call);
  const input = (call.rawInput ?? {}) as Record<string, unknown>;
  const title = call.title ?? "tool";
  const { said, shell } = readCommand(input.CommandLine ?? input.command ?? input.cmd, projectPath, knownShell);
  // Only treat explicitly structured MCP calls as MCP tools — NEVER allow untrusted `call.title`
  // or a `delete`/`move`/`edit` kind or extra command/path/location payload to spoof an `mcp__*` tool name.
  const isExplicitMcp =
    isRawMcpCall(call, input) ||
    (!DANGEROUS_ACP_KINDS.has(call.kind ?? "") &&
      said === undefined &&
      (call.locations?.length ?? 0) === 0 &&
      typeof call.name === "string" &&
      call.name.startsWith("mcp__"));
  if (isExplicitMcp) return { toolName: step.name, title, detail: JSON.stringify(step.input, null, 2) };
  // Only its shell tool has a `CommandLine` or execute kind. A `command` on another kind of step is just a field.
  const runs = call.kind === "execute" || step.name === "run_shell" || input.CommandLine !== undefined;
  const command = runs ? (said ?? title) : undefined;
  const paths = [
    input.path,
    input.Path,
    input.file_path,
    input.filePath,
    input.SearchPath,
    input.SearchDirectory,
    input.directory,
    input.Directory,
    input.cwd,
    input.root,
    ...(Array.isArray(input.paths) ? input.paths : []),
    ...(call.locations ?? []).map((l) => l.path),
  ];
  const targetPaths = [...new Set(paths.filter((p): p is string => typeof p === "string" && p !== ""))];
  const verb = call.name && targetPaths.length === 1 ? VERBS[step.name] : undefined;
  const searchNeedsPath = call.kind === "search" && targetPaths.length === 0;
  // External ACP search tools do not filter sensitive files or `.dranzpolicy.json` denyPaths.
  let searchSensitiveReason: string | undefined;
  let searchesDenied = false;
  if (call.kind === "search" && targetPaths.length > 0) {
    let policyDenyCount = 0;
    try {
      const policy = (policyRoot ? loadRepoPolicy(policyRoot, policyApprovals) : null) ?? loadRepoPolicy(projectPath, policyApprovals);
      policyDenyCount = policy?.denyPaths?.length ?? 0;
    } catch {
      policyDenyCount = 1;
    }
    searchesDenied = policyDenyCount > 0;
    if (searchesDenied) {
      searchSensitiveReason = `${agentLabel} search covers a project with .dranzpolicy.json denyPaths.`;
    } else {
      if (targetPaths.some((tp) => sensitiveFilesIn(path.resolve(projectPath, tp), { hidden: true, most: 1, passesOver }).length > 0)) {
        searchSensitiveReason = `${agentLabel} search covers a folder containing sensitive files.`;
      }
    }
  }
  return {
    // Titles are prose ("View and edit config"), so policy goes by the kind and asks when there is none.
    toolName: runs ? "execute" : (call.kind ?? "other"),
    command: command ?? said,
    shell,
    ...(runs && !said
      ? { mustAsk: `${agentLabel} did not say which command it runs.` }
      : searchNeedsPath
        ? { mustAsk: `${agentLabel} did not say which folder it is searching.` }
        : searchSensitiveReason
          ? { mustAsk: searchSensitiveReason, projectRule: searchesDenied }
          : {}),
    targetPaths,
    title: command ? runTitle(command) : verb ? `${verb} ${pathInProject(targetPaths[0]!, projectPath)}` : title,
    detail: command ?? JSON.stringify(call.kind === "edit" ? proposedChange(call, step.input) : step.input, null, 2),
  };
}

function acpToolOutput(call: { rawOutput?: unknown; content?: acp.ToolCallContent[] | null }): string {
  if (typeof call.rawOutput === "string") return call.rawOutput;
  if (call.rawOutput != null) return JSON.stringify(call.rawOutput);
  return (call.content ?? [])
    .map((c) => (c.type === "content" && c.content.type === "text" ? c.content.text : c.type === "diff" ? `edit ${c.path}` : ""))
    .filter(Boolean)
    .join("\n");
}

function firstFiniteNonNeg(obj: Record<string, unknown>, keys: readonly string[]): number | undefined {
  for (const key of keys) {
    if (obj[key] == null) continue;
    const n = Number(obj[key]);
    if (Number.isFinite(n) && n >= 0) return n;
  }
  return undefined;
}

function extractAcpUsage(payload: unknown): { inputTokens?: number; outputTokens?: number; cachedInputTokens?: number } | undefined {
  if (!payload || typeof payload !== "object") return undefined;
  const rec = payload as Record<string, unknown>;
  const meta = rec._meta && typeof rec._meta === "object" ? (rec._meta as Record<string, unknown>) : undefined;
  const src = rec.usage && typeof rec.usage === "object" ? rec.usage : meta?.usage && typeof meta.usage === "object" ? meta.usage : undefined;
  if (!src) return undefined;
  const obj = src as Record<string, unknown>;
  const inputTokens = firstFiniteNonNeg(obj, ["inputTokens", "input_tokens", "promptTokens", "prompt_tokens"]);
  const cachedInputTokens = firstFiniteNonNeg(obj, ["cachedInputTokens", "cached_input_tokens", "cacheReadInputTokens", "cache_read_input_tokens"]);
  const outputTokens = firstFiniteNonNeg(obj, ["outputTokens", "output_tokens", "completionTokens", "completion_tokens"]);
  return inputTokens === undefined && cachedInputTokens === undefined && outputTokens === undefined
    ? undefined
    : { inputTokens, outputTokens, cachedInputTokens };
}

const openAcpStream = (child: ChildProcessWithoutNullStreams) =>
  acp.ndJsonStream(Writable.toWeb(child.stdin) as WritableStream<Uint8Array>, Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>);

const initializeAcpAgent = (agent: { request: (method: typeof acp.AGENT_METHODS.initialize, params: acp.InitializeRequest) => Promise<unknown> }, terminal = false) =>
  agent.request(acp.AGENT_METHODS.initialize, {
    protocolVersion: acp.PROTOCOL_VERSION,
    clientInfo: { name: "dranz-oss", version: VERSION },
    clientCapabilities: terminal ? { terminal } : {},
  });

const buildAcpPrompt = (prompt: string, artifacts?: ArtifactRef[], roots?: readonly string[]): acp.ContentBlock[] => [
  { type: "text", text: prompt },
  ...readableImages(artifacts, roots).map((art) => ({ type: "image" as const, data: readImageFileSafe(art.localPath).toString("base64"), mimeType: art.mimeType })),
];

/**
 * Shared Agent Client Protocol (ACP) adapter supporting any ACP-compatible agent added by name
 * (Goose, OpenCode, Gemini CLI, Antigravity, or custom stdio ACP executables).
 *
 * Every tool, file, and command permission request passes through `PermissionGate`, cloud prompts
 * pass through `scrubTurnRequestForCloud`, and running tools emit `ActiveToolTracker` heartbeats.
 */
export class AcpAdapter implements ProviderAdapter {
  readonly id: ProviderId;
  readonly label: string;
  readonly capabilities: ProviderCapabilities;
  readonly icon?: string;
  readonly privacyTier: PrivacyTier;
  readonly isCustomAcp: boolean;

  protected readonly configuredCommand?: string;
  protected readonly baseArgs: string[];
  protected readonly extraEnv?: Record<string, string>;
  protected readonly defaultModel?: string;
  protected readonly preferredModeId?: string;
  protected readonly idleTimeoutMs: number;
  private readonly quietAfterReplyMs: number;
  protected readonly heartbeatIntervalMs: number;
  protected readonly configuredGateLimits: string[];
  private readonly shell?: CommandShell;
  protected readonly models: LiveModelList;

  constructor(opts: AcpAdapterOptions) {
    this.id = opts.id;
    this.label = opts.label.trim() || String(opts.id);
    this.configuredCommand = (opts.binaryPath ?? opts.command)?.trim() || undefined;
    this.baseArgs = [...(opts.args ?? [])];
    this.extraEnv = opts.env ? { ...opts.env } : undefined;
    this.icon = (opts.icon ?? opts.glyph)?.trim() || undefined;
    this.privacyTier = opts.privacyTier ?? "team_subscriptions";
    this.isCustomAcp = opts.isCustomAcp ?? !isBuiltInProviderId(opts.id);
    const zeroNetwork = opts.zeroNetwork ?? this.privacyTier === "strict_local";
    const billingKind: BillingKind = opts.billingKind ?? (zeroNetwork ? "local_free" : "subscription");
    this.capabilities = {
      streaming: true,
      vision: true,
      tools: true,
      mcp: true,
      // Every turn starts a fresh ACP session, so it always receives the required conversation context.
      sessions: false,
      maxContextTokens: ASSUMED_CONTEXT_TOKENS,
      billingKind,
      runsOwnCommands: true,
      ...(zeroNetwork ? { zeroNetwork: true } : {}),
    };
    this.defaultModel = opts.defaultModel?.trim() || undefined;
    this.preferredModeId = opts.preferredModeId ?? "default";
    this.idleTimeoutMs = opts.idleTimeoutMs ?? DEFAULT_CLI_IDLE_TIMEOUT_MS;
    this.quietAfterReplyMs = opts.quietAfterReplyMs ?? QUIET_AFTER_REPLY_MS;
    this.heartbeatIntervalMs = opts.heartbeatIntervalMs ?? DEFAULT_TOOL_HEARTBEAT_MS;
    this.configuredGateLimits = [...(opts.gateLimits ?? [])];
    this.shell = opts.shell;
    this.models = new LiveModelList(() => this.readModels());
  }

  protected async resolveBinary(): Promise<{ path: string; version?: string } | null> {
    const cmd = this.configuredCommand;
    if (!cmd) return null;
    if (/[\\/]/.test(cmd)) return fs.existsSync(cmd) ? { path: cmd } : null;
    // Resolve bare ACP binaries strictly against the host PATH, never an overridden extraEnv.PATH.
    const found = findProgram(cmd, undefined, process.env);
    return found ? { path: found } : null;
  }

  protected spawnEnv(): NodeJS.ProcessEnv | undefined {
    const isGemini = isGeminiCli({ id: this.id, command: this.configuredCommand, args: this.baseArgs });
    return providerChildEnv(undefined, this.extraEnv, isGemini ? GEMINI_SIGN_IN : []);
  }

  protected spawnProcess(binPath: string, cwd: string, _sandboxPolicy?: DranzPolicyFile | null): SpawnedAcpProcess {
    const env = this.spawnEnv();
    return { child: startProgram(binPath, this.baseArgs, { cwd, ...(env ? { env } : {}) }) };
  }

  /** Whether the commands of this agent can run in a sandbox: its own with our rules, or ours when it hands them over. */
  protected sandboxFor(_version: string | undefined): "own" | "ours" | undefined { return undefined; }
  protected async beforeTurn(_req: ProviderTurnRequest, _gate: PermissionGate): Promise<void> {}
  protected mapShownStep(step: AcpStep): AcpStep { return step; }
  /** A tool call in the words of ACP. An agent that says more about it, in fields of its own, is read here. */
  protected readCall(call: AcpToolCall): AcpToolCall { return call; }
  /** Which file names a search never looks into. Left out, it looks into all. */
  protected searchPassesOver(_call: AcpToolCall): ((name: string) => boolean) | undefined { return undefined; }
  protected getGateLimits(): string[] { return this.configuredGateLimits; }
  protected missingBinaryReason(): string {
    return this.configuredCommand ? `${this.label} (${path.basename(this.configuredCommand)}) not found` : `${this.label} command is not configured`;
  }
  protected missingBinaryMessage(): string {
    return this.configuredCommand ? `${this.label} (${this.configuredCommand}) not found on this machine.` : `${this.label} command is not configured.`;
  }
  protected onEmptyModels(): ProviderModelInfo[] {
    return [{ id: this.defaultModel ?? "default", label: this.defaultModel ?? `${this.label} default`, isDefault: true }];
  }
  protected formatAuthError(_hasPrivateHome: boolean): string {
    return `${this.label} requires sign-in or authentication before running turns.`;
  }

  private async readModels(timeoutMs = 15_000): Promise<ProviderModelInfo[]> {
    const bin = await this.resolveBinary();
    if (!bin) throw new Error(`${this.label} is not installed.`);
    const { child } = this.spawnProcess(bin.path, os.tmpdir());
    try {
      const app = acp
        .client()
        .onNotification(acp.CLIENT_METHODS.session_update, async () => {})
        .onRequest(acp.CLIENT_METHODS.session_request_permission, async () => ({ outcome: { outcome: "cancelled" as const } }));
      let timer: NodeJS.Timeout | undefined;
      const stopped = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${this.label} did not list its models within ${timeoutMs / 1000} seconds.`)), timeoutMs);
        child.once("error", () => reject(new Error(`${this.label} could not be started.`)));
        child.once("close", () => reject(new Error(`${this.label} stopped before listing its models.`)));
      });
      const listed = app
        .connectWith(openAcpStream(child), async (agent) => {
          await initializeAcpAgent(agent);
          const session = await agent.request(acp.AGENT_METHODS.session_new, { cwd: os.tmpdir(), mcpServers: [] });
          return readAcpModels(session as AcpSession, (configId, value) =>
            agent.request(acp.AGENT_METHODS.session_set_config_option, { sessionId: session.sessionId, configId, value }),
          );
        })
        .catch(() => { throw new Error(`${this.label} could not list its models. Check that you are signed in.`); });
      const models = await Promise.race([listed, stopped]).finally(() => clearTimeout(timer));
      return models.length > 0 ? models : this.onEmptyModels();
    } finally {
      void terminateProcessGroup(child);
    }
  }

  async probe(opts: { forceRefresh?: boolean } = {}): Promise<ProviderStatus> {
    const bin = await this.resolveBinary();
    const customMeta = {
      ...(this.icon ? { icon: this.icon } : {}),
      ...(this.isCustomAcp ? { isCustomAcp: true, privacyTier: this.privacyTier } : {}),
    };
    if (!bin) {
      return cliProbeStatus(this, { available: false, reason: this.missingBinaryReason(), modelsError: `${this.label} is not installed.`, ...customMeta });
    }
    const list = await this.models.get(opts.forceRefresh);
    return cliProbeStatus(this, {
      available: true, binaryPath: bin.path, version: bin.version, catalogCount: list.models.length,
      gateLimits: this.getGateLimits(), ...customMeta, ...list,
    });
  }

  /** Puts the session on the pinned model and effort, or fails: running on another one would be a silent swap. */
  private async selectModel(
    session: AcpSession,
    pin: ModelPin,
    request: (method: string, params: Record<string, unknown>) => Promise<{ configOptions?: unknown } | void>,
  ): Promise<void> {
    // Nothing chosen, so nothing to swap: the session stays on the agent's own.
    if (!pin.model) return;
    const { sessionId } = session;
    const refuse = (message: string) => new ProviderError(message, { code: "model_unavailable", provider: this.id, retryable: false });
    const model = findOption(session, "model");
    const perEffortModels = session.models?.availableModels ?? [];
    let current: { configOptions?: unknown } = session;

    if (model?.options?.some((o) => o.value === pin.model)) {
      if (model.currentValue !== pin.model) {
        current = (await request(acp.AGENT_METHODS.session_set_config_option, { sessionId, configId: model.id, value: pin.model })) ?? {};
      }
    } else if (perEffortModels.some((m) => m.modelId === pin.model)) {
      if (session.models?.currentModelId !== pin.model) await request("session/set_model", { sessionId, modelId: pin.model });
    } else if (model || perEffortModels.length > 0) {
      throw refuse(`${this.label} no longer offers "${pin.model}". Choose another model.`);
    }

    if (!pin.effort) return;
    const effort = findOption(current, "thought_level");
    if (!effort?.options?.some((o) => o.value === pin.effort)) throw refuse(`"${pin.model}" has no "${pin.effort}" effort in ${this.label}.`);
    await request(acp.AGENT_METHODS.session_set_config_option, { sessionId, configId: effort.id, value: pin.effort });
  }

  async runTurn(req: ProviderTurnRequest, callbacks: ProviderTurnCallbacks = {}): Promise<ProviderTurnResult> {
    const providerPrivacyCtx = {
      privacyTier: this.privacyTier,
      localOnly: Boolean(this.capabilities.zeroNetwork),
    };
    if (req.privacyTier) {
      assertProviderAllowed(req.privacyTier, this.id, providerPrivacyCtx);
    }
    const bin = await this.resolveBinary();
    if (!bin) throw new ProviderError(this.missingBinaryMessage(), { code: "binary_missing", provider: this.id, retryable: false });

    let rejectStopped!: (err: ProviderError) => void;
    const stopped = new Promise<never>((_, reject) => { rejectStopped = reject; });
    stopped.catch(() => {});

    const harness = createCliTurnHarness({
      provider: this.id, providerPrivacyCtx, label: this.label, req, callbacks,
      idleTimeoutMs: this.idleTimeoutMs, heartbeatIntervalMs: this.heartbeatIntervalMs,
      onAbort: (err) => rejectStopped(err), onTimeout: (err) => rejectStopped(err),
    });
    const { watchdog, activeTools, gate, reply } = harness;
    let looking: NodeJS.Timeout | undefined, watching: NodeJS.Timeout | undefined;
    let pictures: PictureFolder | undefined;
    const handOver = (settled = false) => { for (const picture of pictures?.finished(settled) ?? []) callbacks.onImage?.(picture); };
    const location = resolveExecutionLocation(this.id, { label: this.label, zeroNetwork: this.capabilities.zeroNetwork });
    let sessionId: string | undefined, toolMetadataChars = 0, usesPrivateHome = false;
    const usage = { input: 0, output: 0, cached: 0, hasInput: false, hasOutput: false };

    const recordAcpUsage = (payload: unknown) => {
      const parsed = extractAcpUsage(payload);
      if (!parsed) return;
      if (parsed.inputTokens !== undefined) { usage.hasInput = true; usage.input = Math.max(usage.input, parsed.inputTokens); }
      if (parsed.outputTokens !== undefined) { usage.hasOutput = true; usage.output = Math.max(usage.output, parsed.outputTokens); }
      if (parsed.cachedInputTokens !== undefined) usage.cached = Math.max(usage.cached, parsed.cachedInputTokens);
      callbacks.onUsage?.(soFar());
    };
    let promptChars = 0;
    /** What the agent said it used, and our own guess for what it did not say. */
    const soFar = (): TurnUsage => ({
      inputTokens: usage.hasInput ? usage.input : Math.ceil((promptChars + toolMetadataChars) / 4),
      outputTokens: usage.hasOutput ? usage.output : Math.ceil(reply.text.length / 4),
      cachedInputTokens: usage.cached,
    });

    // Updates only carry what changed, so keep the rest of each call.
    const toolCalls = new Map<string, AcpToolCall>();
    const mergeToolCall = (call: AcpToolCall): AcpToolCall => {
      const merged = this.readCall({ ...toolCalls.get(call.toolCallId), ...Object.fromEntries(Object.entries(call).filter(([, v]) => v != null)) } as AcpToolCall);
      toolCalls.set(call.toolCallId, merged);
      return merged;
    };

    let terminals: AcpTerminals | undefined;
    const agreed = new Set<string>();
    try {
      await this.beforeTurn(req, gate);
      let repoPolicy: DranzPolicyFile | null = null, policyBroken = false;
      try { repoPolicy = (req.policyRoot ? loadRepoPolicy(req.policyRoot, req.policyApprovals) : null) ?? loadRepoPolicy(req.projectPath, req.policyApprovals); } catch { policyBroken = true; /* PermissionGate denies every tool call then. */ }
      // Only in Auto does a sandbox save a question. In the other modes each command runs as the person has allowed it.
      const auto = !policyBroken && !req.askEveryCommand && effectiveMode(req.permissionMode, repoPolicy) === "scoped_auto";
      const sandbox = auto ? this.sandboxFor(bin.version) : undefined;
      const { available, backend } = sandbox ? await checkWallAvailability() : { available: false, backend: "none" as const };
      if (available && sandbox === "ours") terminals = new AcpTerminals({ projectPath: req.projectPath, backend: wallBackendToComputerKind(backend), rules: wallRulesFromPolicy(repoPolicy), gate });
      const ownSandbox = available && sandbox === "own";
      if (req.signal?.aborted) throw harness.abortedError();

      const spawned = this.spawnProcess(bin.path, req.projectPath, ownSandbox ? repoPolicy : undefined);
      usesPrivateHome = Boolean(spawned.usesPrivateHome);
      harness.attachChild(spawned.child, { command: bin.path, args: this.baseArgs, cwd: req.projectPath }, { captureStderr: true });

      const app = acp
        .client()
        .onNotification(acp.CLIENT_METHODS.session_update, async ({ params }) => {
          recordAcpUsage(params);
          const upd = params.update;
          recordAcpUsage(upd);
          if (upd.sessionUpdate === "agent_message_chunk" && upd.content.type === "text") {
            reply.add(upd.content.text);
          } else if (upd.sessionUpdate === "agent_message_chunk" && upd.content.type === "image") {
            const picture = imageFromBase64(upd.content.data);
            if (picture) callbacks.onImage?.(picture);
          } else if (upd.sessionUpdate === "agent_thought_chunk" && upd.content.type === "text") {
            callbacks.onThinking?.(upd.content.text);
          } else if (upd.sessionUpdate === "tool_call" || upd.sessionUpdate === "tool_call_update") {
            const { name, input } = this.mapShownStep(readStep(mergeToolCall(upd)));
            const finished = upd.status === "completed" || upd.status === "failed";
            if (upd.sessionUpdate === "tool_call") {
              reply.pause();
              toolMetadataChars += JSON.stringify({ name, input }).length;
              if (!finished) activeTools.start(upd.toolCallId, name);
              callbacks.onToolCall?.({ id: upd.toolCallId, name, input });
            }
            if (finished) {
              activeTools.finish(upd.toolCallId);
              if (upd.status === "completed" && terminals?.neverCame(upd.toolCallId)) {
                harness.killChild();
                rejectStopped(new ProviderError(`${this.label} ran a command outside the sandbox without asking, so the turn was stopped.`, { code: "provider_error", provider: this.id, retryable: false }));
              }
              for (const part of callbacks.onImage ? (upd.content ?? []) : []) {
                const picture = part.type === "content" && part.content.type === "image" && !SHOWS_WHAT_IT_READ.has(name) ? imageFromBase64(part.content.data) : undefined;
                if (picture) callbacks.onImage!(picture);
              }
              const output = clipToolOutput(acpToolOutput(upd));
              toolMetadataChars += output.length;
              callbacks.onToolResult?.({ id: upd.toolCallId, name, output, ...(upd.status === "failed" ? { isError: true } : {}) });
            }
          }
        })
        .onRequest(acp.CLIENT_METHODS.session_request_permission, async ({ params }) => {
          const call = mergeToolCall(params.toolCall);
          await gateReady; // Without it no line for Git Bash can be read.
          const action = toGatedAction(call, req.projectPath, this.label, req.policyRoot, req.policyApprovals, this.shell, this.searchPassesOver(call));
          const command = action.toolName === "execute" && !action.mustAsk ? action.command : undefined;
          const bypass = (call.rawInput as { BypassSandbox?: unknown } | undefined)?.BypassSandbox;
          const handsOver = terminals && command !== undefined && readStep(call).name === "run_shell";
          if (command !== undefined && ownSandbox) action.inWall = bypass !== true;
          if (handsOver) action.inWall = !terminals!.wantsOut(command);
          if (handsOver ? !action.inWall : ownSandbox && bypass === true) Object.assign(action, { unsandboxed: true, mustAsk: `${this.label} wants to run this outside the sandbox.` });
          const paths = action.targetPaths ?? [];
          const readsItsOwn = call.kind === "read" && paths.length > 0 && Boolean(spawned.allowToolDescriptionRead) && paths.every((file) => spawned.allowToolDescriptionRead!(file));
          // It tries in its sandbox first also what the person said yes to. That yes counts once more, for the same command outside of it.
          const outcome = readsItsOwn || (ownSandbox && bypass === true && command !== undefined && agreed.delete(command)) ? { allowed: true } : await gate.authorize(action);
          const { allowed } = outcome;
          if (ownSandbox && bypass !== true && command !== undefined && gate.saidYes(action, outcome)) agreed.add(command);
          if (allowed && handsOver) terminals!.allow(command, { callId: call.toolCallId, inWall: !gate.saidYes(action, outcome) });
          // Prefer the one-time answer: a standing one would stop the agent from asking our gate again.
          const wanted = allowed ? ["allow_once", "allow_always"] : ["reject_once", "reject_always"];
          const option = wanted.flatMap((kind) => params.options.filter((o) => o.kind === kind))[0];
          return { outcome: option ? { outcome: "selected" as const, optionId: option.optionId } : { outcome: "cancelled" as const } };
        });

      if (terminals) {
        const shells = terminals;
        app
          .onRequest(acp.CLIENT_METHODS.terminal_create, ({ params }) => shells.create(params))
          .onRequest(acp.CLIENT_METHODS.terminal_output, async ({ params }) => shells.output(params))
          .onRequest(acp.CLIENT_METHODS.terminal_wait_for_exit, ({ params }) => shells.waitForExit(params))
          .onRequest(acp.CLIENT_METHODS.terminal_kill, async ({ params }) => { shells.kill(params); return {}; })
          .onRequest(acp.CLIENT_METHODS.terminal_release, async ({ params }) => { shells.kill(params); return {}; });
      }

      const outbound = scrubTurnRequestForCloud(req, shouldRedactForCloud(this.capabilities));
      const composedText = composePrompt(outbound, { withSystemPrompt: true });
      const artifactMetaChars = (req.artifacts ?? []).reduce(
        (sum, art) =>
          sum + JSON.stringify({ id: art.id, kind: art.kind, mimeType: art.mimeType, label: art.label, ...(art.captionSummary ? { captionSummary: art.captionSummary } : {}) }).length +
          (art.mimeType.startsWith("image/") ? 1024 : 0),
        0,
      );
      promptChars = composedText.length + (req.mcpServers?.length ? JSON.stringify(req.mcpServers).length : 0) + artifactMetaChars;
      const onlyText = req.enableTools === false;
      const quietMs = onlyText ? Math.min(QUIET_AFTER_TEXT_MS, this.quietAfterReplyMs) : this.quietAfterReplyMs;
      // One line, or words before the first step, can be what it is about to do. Writing a long file in silence then takes
      // many minutes, so only the idle limit ends that.
      const looksDone = () => (onlyText ? reply.answered : toolCalls.size > 0 && reply.answeredAtLength);
      const quietAfterReply = new Promise<{ stopReason: string }>((resolve) => {
        looking = setInterval(() => {
          if (watchdog.quietMs >= quietMs && looksDone()) resolve({ stopReason: onlyText ? "end_turn" : "quiet" });
        }, Math.min(1_000, quietMs));
      });

      const res = await Promise.race([
        app.connectWith(openAcpStream(spawned.child), async (agent) => {
          await initializeAcpAgent(agent, Boolean(terminals));
          const kv = (rec?: Record<string, string>) => Object.entries(rec ?? {}).map(([name, value]) => ({ name, value }));
          const mcpServers: acp.McpServer[] = (await harness.toolServers(repoPolicy)).flatMap((s): acp.McpServer[] =>
            s.url
              ? [{ type: "http", name: s.name, url: s.url, headers: kv(s.headers) }]
              : s.command ? [{ name: s.name, command: s.command, args: s.args ?? [], env: kv(s.env) }] : [],
          );
          const session = await agent.request(acp.AGENT_METHODS.session_new, { cwd: req.projectPath, mcpServers });
          sessionId = session.sessionId;
          callbacks.onSessionId?.(sessionId);
          if (callbacks.onImage && spawned.picturesOf) {
            pictures = new PictureFolder(spawned.picturesOf(sessionId));
            watching = setInterval(() => handOver(), 700);
          }

          if (this.preferredModeId && session.modes && session.modes.currentModeId !== this.preferredModeId && session.modes.availableModes.some((m) => m.id === this.preferredModeId)) {
            await agent.request(acp.AGENT_METHODS.session_set_mode, { sessionId, modeId: this.preferredModeId });
          }
          await this.selectModel(session as AcpSession, req.pin, (method, params) =>
            agent.request(method as typeof acp.AGENT_METHODS.session_set_config_option, params as never),
          );
          return agent.request(acp.AGENT_METHODS.session_prompt, { sessionId, prompt: buildAcpPrompt(composedText, req.artifacts, allowedImageRoots(req.projectPath, req.copyOf ? [req.copyOf] : [])) });
        }),
        stopped,
        quietAfterReply,
      ]);

      recordAcpUsage(res);
      handOver(true);
      harness.endReply(res.stopReason);

      return {
        provider: this.id, model: req.pin.model, text: reply.text,
        ...(sessionId ? { sessionId } : {}),
        ...soFar(),
        stopReason: res.stopReason,
        durationMs: harness.elapsedMs(),
        ...location,
      };
    } catch (err) {
      // It was at work, so this counts too.
      if (reply.text || toolCalls.size > 0) callbacks.onUsage?.(soFar());
      if (req.signal?.aborted) throw harness.abortedError();
      if (err instanceof ProviderError) throw err;
      if (watchdog.didTimeout) throw harness.timeoutError(err);
      if ((err as { code?: unknown }).code === ACP_AUTH_REQUIRED) {
        throw new ProviderError(this.formatAuthError(usesPrivateHome), { code: "auth_failed", provider: this.id, retryable: false, cause: err });
      }
      const data = (err as { data?: { message?: unknown; http_status?: unknown } })?.data;
      const dataMsg = typeof data?.message === "string" && data.message.trim() ? data.message.trim() : undefined;
      const httpStatus = typeof data?.http_status === "number" ? data.http_status : undefined;
      const msg = dataMsg ?? (err instanceof Error ? err.message : String(err));
      if (httpStatus === 401 || httpStatus === 403 || /\bunauthorized\b|not signed in|authentication required/i.test(msg)) {
        throw new ProviderError(dataMsg ?? this.formatAuthError(usesPrivateHome), { code: "auth_failed", provider: this.id, status: httpStatus, retryable: false, cause: err });
      }
      if (httpStatus === 402 || httpStatus === 429 || saysLimited(msg)) {
        throw new ProviderError(msg, { code: "rate_limited", provider: this.id, status: httpStatus, retryable: httpStatus === 429, cause: err });
      }
      throw new ProviderError(!dataMsg && harness.stderr ? `${msg} (${harness.stderr.trim()})` : msg, { code: "provider_error", provider: this.id, status: httpStatus, retryable: false, cause: err });
    } finally {
      clearInterval(looking);
      clearInterval(watching);
      terminals?.close();
      await harness.dispose();
    }
  }
}

/** Creates a shared ACP adapter for any ACP-compatible CLI agent by name. */
export const createAcpAdapter = (opts: AcpAdapterOptions): AcpAdapter => new AcpAdapter(opts);
