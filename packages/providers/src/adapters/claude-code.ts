import type { ChildProcessWithoutNullStreams } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type {
  CanUseTool, EffortLevel, HookCallback, McpServerConfig, Options, PreToolUseHookInput, Query, SDKAssistantMessageError,
  SDKMessage, SDKStartupFailureReason, SDKUserMessage, SpawnOptions, SpawnedProcess,
} from "@anthropic-ai/claude-agent-sdk";
import { effectiveMode, loadRepoPolicy, onOtherComputer, sensitiveFilesIn } from "@dranz-oss/handoff/permissions";
import { safeGitSync } from "@dranz-oss/handoff/git";
import {
  assertProviderAllowed, ProviderError, type ArtifactRef, type DranzPolicyFile, type PlanUsageWindow, type ProviderAdapter, type ProviderCapabilities, type ProviderErrorCode,
  type ProviderModelInfo, type ProviderStatus, type ProviderTurnCallbacks, type ProviderTurnRequest,
  type ProviderTurnResult, type TurnUsage,
} from "@dranz-oss/protocol";
import { CLAUDE_NO_TELEMETRY_ENV, claudeCliEnv } from "../claude-telemetry.js";
import { cliProbeStatus, createCliTurnHarness } from "../cli-turn.js";
import { allowedImageRoots, pathInProject, readableImages, readImageFileSafe } from "../copy-paths.js";
import { findClaude } from "../discovery.js";
import { LiveModelList, namedEfforts } from "../model-list.js";
import { clipToolOutput, type GatedAction, runTitle } from "../permission-gate.js";
import { runProgram, startProgram, terminateProcessGroup } from "../process.js";
import { composePrompt, scrubTurnRequestForCloud } from "../prompt.js";
import { providerChildEnv } from "../sandbox-env.js";
import { watchSettings } from "../sandbox-tools.js";
import { expandNestedBraces, onlyNamesText } from "../search-pattern.js";
import { claudeCloudSignIn, claudeCommandsWithout } from "../sign-in-env.js";
import { TtlCache } from "../ttl-cache.js";
import { buildClaudeSandboxSettings, checkWallAvailability } from "../wall.js";
import { startWallProxy, type WallProxy } from "../wall-proxy.js";
import { DEFAULT_CLI_IDLE_TIMEOUT_MS, DEFAULT_TOOL_HEARTBEAT_MS, orStopped } from "../watchdog.js";
import { claudeRepositoryRules } from "./claude-repository.js";

type ClaudeSdk = typeof import("@anthropic-ai/claude-agent-sdk");
let sdk: Promise<ClaudeSdk> | undefined;

/**
 * A strict package manager hides what the app installed from this package, so the SDK is then looked for beside the
 * file the app was started with. Never in the working directory: that can be a project nobody has looked at yet.
 */
async function importSdk(): Promise<ClaudeSdk> {
  try {
    return await import("@anthropic-ai/claude-agent-sdk");
  } catch (missing) {
    if ((missing as NodeJS.ErrnoException).code !== "ERR_MODULE_NOT_FOUND" || !path.isAbsolute(process.argv[1] ?? "")) throw missing;
    // Not imported at the top: an app that packs its server into one file often has this name there already.
    const { createRequire } = await import("node:module");
    let file: string;
    try {
      file = createRequire(process.argv[1]!).resolve("@anthropic-ai/claude-agent-sdk");
    } catch {
      throw missing;
    }
    return (await import(pathToFileURL(file).href)) as ClaudeSdk;
  }
}

/** The SDK is large, so an app installs it only when it uses Claude, and it is read when Claude first is. */
function loadSdk(): Promise<ClaudeSdk> {
  return (sdk ??= importSdk().catch((cause: unknown) => {
    sdk = undefined;
    throw new ProviderError("Claude needs one more package. Run: npm install @anthropic-ai/claude-agent-sdk", { code: "binary_missing", provider: "claude", cause });
  }));
}

export { CLAUDE_NO_TELEMETRY_ENV };

/** Options for `ClaudeCodeAdapter`. */
export interface ClaudeCodeAdapterOptions {
  binaryPath?: string;
  idleTimeoutMs?: number;
  /** Interval for periodic "still running" heartbeats while a command or tool is executing. */
  heartbeatIntervalMs?: number;
  /**
   * Also start the MCP servers the person has set up in Claude Code itself, and claude.ai connectors. Off by default.
   * Those in the repository's `.mcp.json` need `repositorySettings` too. Each call is put to the permission gate
   * either way.
   */
  personalMcpServers?: boolean;
  /**
   * Also load the repository's own Claude setup: `.claude/settings.json`, `.claude/settings.local.json`, skills,
   * commands, subagents and, with `personalMcpServers`, `.mcp.json`. Off by default, because hooks in those files run
   * commands without a question. Its CLAUDE.md files and its deny and ask rules apply either way.
   */
  repositorySettings?: boolean;
  /**
   * Allow Claude Code's built-in telemetry, error reporting, and non-essential background traffic. Off by default:
   * Dranz disables Anthropic CLI telemetry and default-on OpenTelemetry tracing on every spawned `claude` process
   * unless a caller explicitly opts in.
   */
  allowTelemetry?: boolean;
}

const AUTH_CACHE_TTL_MS = 5 * 60_000;
const MODELS_TIMEOUT_MS = 10_000;

/** Claude's own read-only / task bookkeeping tools. */
const UNGATED_TOOLS = new Set([
  "TaskCreate", "TaskGet", "TaskList", "TaskOutput", "TaskStop", "TaskUpdate",
  "TodoRead", "TodoWrite", "ToolSearch", "BashOutput", "KillShell", "EnterPlanMode",
]);

/** Reasons Claude gives for asking that our policy cannot judge, so a person has to. */
const PERSON_ONLY_REASONS = new Set(["safetyCheck", "rule", "sandboxOverride", "classifier"]);

/** Claude's tools that execute their `command` in a shell. Others may carry a `command` field for other purposes. */
const SHELL_TOOLS = new Set(["Bash", "PowerShell", "Monitor"]);

// Checked against the SDK's own names here. Outside they are plain text, so an app without the SDK can read the types.
const AUTH_ASSISTANT_ERRORS: ReadonlySet<string> = new Set<SDKAssistantMessageError>([
  "authentication_failed", "oauth_org_not_allowed", "account_on_hold", "verification_required", "cloud_credential_error",
]);
const RATE_ASSISTANT_ERRORS: ReadonlySet<string> = new Set<SDKAssistantMessageError>(["rate_limit", "overloaded"]);
const AUTH_STARTUP_REASONS: ReadonlySet<string> = new Set<SDKStartupFailureReason>([
  "gateway_signin_required", "gateway_access_denied", "org_signin_ended",
  "org_verify_failed", "org_pin_api_key_conflict", "org_pin_mismatch",
]);

function readClaudeConfiguredModel(): string | undefined {
  try {
    const p = path.join(os.homedir(), ".claude", "settings.json");
    if (!fs.existsSync(p)) return undefined;
    const raw = JSON.parse(fs.readFileSync(p, "utf8")) as { model?: unknown };
    return typeof raw.model === "string" && raw.model.trim() ? raw.model.trim() : undefined;
  } catch {
    return undefined;
  }
}

interface RawClaudeModel {
  value?: string; resolvedModel?: string; displayName?: string; description?: string; overflow?: boolean; supportedEffortLevels?: string[];
}

/** `configured` is the model the person set for Claude Code itself; it outranks the account default. */
export function parseClaudeModels(raw: unknown, configured?: string): ProviderModelInfo[] {
  const rows = (Array.isArray(raw) ? raw : []) as RawClaudeModel[];
  const models = rows.flatMap((m): ProviderModelInfo[] => {
    if (!m?.value || m.value === "default") return [];
    const efforts = m.supportedEffortLevels ?? [];
    return [{
      id: m.value,
      label: m.displayName?.trim() || m.value,
      ...(m.description ? { description: m.description } : {}),
      ...(m.resolvedModel && m.resolvedModel !== m.value ? { resolvesTo: m.resolvedModel } : {}),
      ...(m.overflow ? { older: true } : {}),
      ...(efforts.length > 0 ? { efforts: namedEfforts(efforts), reasoning: true } : {}),
    }];
  });
  const find = (name?: string) => (name ? models.find((m) => m.id === name || m.resolvesTo === name) : undefined);
  const chosen = find(configured?.replace(/\[1m\]$/i, "")) ?? find(rows.find((m) => m?.value === "default")?.resolvedModel);
  if (chosen) chosen.isDefault = true;
  return models;
}

interface AskMeta { cwd?: string; blockedPath?: string; decisionReason?: string; decisionReasonType?: string; classifierApprovable?: boolean; repoPolicy?: DranzPolicyFile | null; }

const SAFE_SEARCH_TYPES = /^(?:ts|tsx|js|jsx|py|rs|go|java|kt|swift|rb|php|c|cpp|h|css|html|md)$/i;

/** The first file with keys that Claude's own Grep would read here. It looks in hidden files, and leaves out what `.gitignore` names. */
function keysInSearch(root: string): string | undefined {
  if (onOtherComputer(root)) return root;
  const found = sensitiveFilesIn(root, { hidden: true });
  if (found.length === 0) return undefined;
  // With `-z` Git writes the names as they are. Otherwise it puts those with a backslash or an accent in quotes.
  const ignored = new Set(safeGitSync(root, ["check-ignore", "-z", "--stdin"], { input: found.join("\0") }).stdout.split("\0"));
  return found.find((file) => !ignored.has(file));
}

function toGatedAction(projectPath: string, toolName: string, input: Record<string, unknown>, ask: AskMeta = {}): GatedAction {
  const text = (key: string) => (typeof input[key] === "string" && input[key] ? (input[key] as string) : undefined);
  const command = SHELL_TOOLS.has(toolName) ? text("command") : undefined;
  const target = text("file_path") ?? text("notebook_path") ?? text("path");
  // A Glob can name its folder or escape via `../` or nested `{/etc,{/var,...}}` inside `pattern`.
  const pattern = toolName === "Glob" ? text("pattern") : undefined;
  const expandedGlobPaths: string[] = [];
  let complexGlob = false;
  if (pattern) {
    const { variants, overflow } = expandNestedBraces(pattern);
    if (overflow) complexGlob = true;
    for (const v of variants) {
      const prefix = v.split(/[*?[{]/)[0];
      if (prefix) expandedGlobPaths.push(path.resolve(projectPath, target ?? "", prefix));
      if (v.includes("..") || v.startsWith("/") || v.startsWith("~")) {
        expandedGlobPaths.push(path.resolve(projectPath, target ?? "", v));
      }
    }
  }
  const targetPaths = [...new Set([target, ...expandedGlobPaths, ask.blockedPath].filter((p): p is string => Boolean(p)))];
  const shownTarget = target && pathInProject(target, projectPath);
  const unsandboxed = SHELL_TOOLS.has(toolName) && input.dangerouslyDisableSandbox === true;
  // External Grep/Glob searches do not filter sensitive files or `.dranzpolicy.json` denyPaths.
  // Always ask when repoPolicy.denyPaths is set, and expand `{...}` braces before checking glob safety.
  let externalSearchReason: string | undefined;
  if (toolName === "Grep" || toolName === "Glob") {
    const searchRoot = path.resolve(projectPath, target ?? ".");
    if (ask.repoPolicy?.denyPaths?.length) {
      externalSearchReason = `${toolName} would search across folders covered by .dranzpolicy.json denyPaths.`;
    } else {
      const typeArg = text("type");
      const globArg = text("glob");
      const checkSafeGlob = (raw: string, allowDoubleStar: boolean): boolean => {
        const { safe, overflow } = onlyNamesText(raw);
        if (overflow) complexGlob = true;
        return safe && (allowDoubleStar || !raw.includes("**"));
      };
      const filters: boolean[] = [];
      if (typeArg) filters.push(SAFE_SEARCH_TYPES.test(typeArg));
      if (globArg) filters.push(checkSafeGlob(globArg, true));
      if (pattern) filters.push(checkSafeGlob(pattern, false));
      const filteredSafe = !complexGlob && filters.length > 0 && filters.every(Boolean);
      // Glob gives names only.
      if (toolName === "Grep" && !filteredSafe && keysInSearch(searchRoot)) {
        externalSearchReason = `${toolName} would search a folder containing sensitive files (such as .env or keys).`;
      }
    }
  }
  const personOnly =
    unsandboxed ||
    complexGlob ||
    Boolean(externalSearchReason) ||
    PERSON_ONLY_REASONS.has(ask.decisionReasonType ?? "") ||
    ask.classifierApprovable === false;
  return {
    // A web search leaves the machine, so it follows the network rule rather than the local search one.
    toolName: toolName === "WebSearch" ? "WebFetch" : toolName === "Monitor" ? "Bash" : toolName,
    command: command ?? text("command"),
    // On Windows, Bash is Git Bash, and there is a second tool for PowerShell.
    shell: toolName === "PowerShell" ? "powershell" : "posix",
    // Claude's shell remembers `cd`, so this can be a folder outside the project.
    ...(ask.cwd ? { cwd: ask.cwd } : {}),
    targetPaths: command && ask.cwd ? [...targetPaths, ask.cwd] : targetPaths,
    title: command ? runTitle(command) : `${toolName} ${shownTarget ?? text("url") ?? text("query") ?? ""}`.trim(),
    detail: command ?? JSON.stringify(input, null, 2),
    ...(unsandboxed ? { unsandboxed: true } : {}),
    ...(ask.repoPolicy?.denyPaths?.length && externalSearchReason ? { projectRule: true } : {}),
    ...(personOnly
      ? {
          mustAsk: unsandboxed
            ? "Claude wants to run this command outside the OS sandbox."
            : complexGlob
              ? "Glob pattern uses complex brace syntax that needs approval."
              : externalSearchReason ?? ask.decisionReason ?? "Claude Code wants a person to check this.",
        }
      : {}),
  };
}

function toolResultText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((part: { type?: string; text?: string }) => (typeof part.text === "string" ? part.text : `[${part.type ?? "content"}]`)).join("\n");
}

function parseClaudeUsage(usage: Record<string, unknown>) {
  const num = (v: unknown) => { const n = Number(v ?? 0); return Number.isFinite(n) && n > 0 ? n : 0; };
  const cacheRead = num(usage.cache_read_input_tokens);
  return { inputTokens: num(usage.input_tokens) + cacheRead + num(usage.cache_creation_input_tokens), outputTokens: num(usage.output_tokens), cachedInputTokens: cacheRead };
}

const ASSISTANT_ERROR_MAP: Partial<Record<SDKAssistantMessageError, { code: ProviderErrorCode; retryable: boolean }>> = {
  model_not_found: { code: "model_unavailable", retryable: false },
  billing_error: { code: "rate_limited", retryable: false },
  max_output_tokens: { code: "provider_error", retryable: false },
  server_error: { code: "provider_error", retryable: true },
};

/** Classifies Claude SDK failures strictly from structured SDK error codes and HTTP status, never message substrings like "auth". */
export function classifyClaudeError(info: {
  assistantError?: string;
  startupFailureReason?: string;
  apiErrorStatus?: number | null;
  errors?: string[];
  hadSessionId?: boolean;
}): { code: ProviderErrorCode; retryable: boolean } {
  if (info.startupFailureReason === "resume_target_not_found") return { code: "session_missing", retryable: false };
  if (info.startupFailureReason && AUTH_STARTUP_REASONS.has(info.startupFailureReason)) return { code: "auth_failed", retryable: false };
  if (info.assistantError) {
    if (AUTH_ASSISTANT_ERRORS.has(info.assistantError)) return { code: "auth_failed", retryable: false };
    if (RATE_ASSISTANT_ERRORS.has(info.assistantError)) return { code: "rate_limited", retryable: true };
    return ASSISTANT_ERROR_MAP[info.assistantError as SDKAssistantMessageError] ?? { code: "provider_error", retryable: false };
  }
  if (info.apiErrorStatus === 401 || info.apiErrorStatus === 403) return { code: "auth_failed", retryable: false };
  if (info.apiErrorStatus === 402) return { code: "rate_limited", retryable: false };
  if (info.apiErrorStatus === 429) return { code: "rate_limited", retryable: true };
  if (typeof info.apiErrorStatus === "number" && info.apiErrorStatus >= 500) return { code: "provider_error", retryable: true };
  if (info.hadSessionId && (info.errors ?? []).some((e) => /no conversation found with session id/i.test(e))) return { code: "session_missing", retryable: false };
  return { code: "provider_error", retryable: false };
}

function buildSdkPrompt(prompt: string, artifacts?: ArtifactRef[], sessionId?: string, roots?: readonly string[]): string | AsyncIterable<SDKUserMessage> {
  const images = readableImages(artifacts, roots);
  if (images.length === 0) return prompt;
  const content: Array<Record<string, unknown>> = [
    ...images.map((art) => ({ type: "image", source: { type: "base64", media_type: art.mimeType, data: readImageFileSafe(art.localPath).toString("base64") } })),
    { type: "text", text: prompt },
  ];
  async function* single(): AsyncGenerator<SDKUserMessage> {
    yield { type: "user", session_id: sessionId ?? "", parent_tool_use_id: null, message: { role: "user", content } as unknown as SDKUserMessage["message"] };
  }
  return single();
}

function spawnSdkChild(spawnOpts: SpawnOptions, onSpawn?: (child: ChildProcessWithoutNullStreams) => void, stop?: () => void): SpawnedProcess {
  const child = startProgram(spawnOpts.command, spawnOpts.args, { cwd: spawnOpts.cwd, env: spawnOpts.env, stdio: ["pipe", "pipe", "pipe"] });
  onSpawn?.(child);
  child.stdin.on("error", () => {});
  const onAbort = stop ?? (() => void terminateProcessGroup(child));
  if (spawnOpts.signal.aborted) onAbort();
  else spawnOpts.signal.addEventListener("abort", onAbort, { once: true });
  child.once("exit", () => spawnOpts.signal.removeEventListener("abort", onAbort));
  return {
    stdin: child.stdin,
    stdout: child.stdout,
    get killed() { return child.killed; },
    get exitCode() { return child.exitCode; },
    get signalCode() { return child.signalCode; },
    kill() { onAbort(); return true; },
    on: child.on.bind(child) as SpawnedProcess["on"],
    once: child.once.bind(child) as SpawnedProcess["once"],
    off: child.off.bind(child) as SpawnedProcess["off"],
  };
}

/** Reads the plan's windows out of an answer whose shape may change. Throws when there are limits that could not be fetched just now. */
export function parseClaudePlan(answer: unknown): PlanUsageWindow[] {
  const { rate_limits: limits, rate_limits_available } = (answer ?? {}) as { rate_limits?: Record<string, unknown> | null; rate_limits_available?: unknown };
  if (rate_limits_available === true && !limits) throw new Error("Claude Code could not read how much of the plan is used.");
  const read = (raw: unknown, minutes: number, label?: string): PlanUsageWindow[] => {
    const { utilization, resets_at } = (raw ?? {}) as { utilization?: unknown; resets_at?: unknown };
    if (typeof utilization !== "number") return [];
    return [{ ...(label ? { label } : {}), minutes, usedPercent: utilization, ...(typeof resets_at === "string" ? { resetsAt: resets_at } : {}) }];
  };
  const scoped = Array.isArray(limits?.model_scoped) ? (limits.model_scoped as Array<{ display_name?: unknown } | null>) : [];
  return [
    ...read(limits?.five_hour, 5 * 60),
    ...read(limits?.seven_day, 7 * 24 * 60),
    ...scoped.flatMap((one) => (typeof one?.display_name === "string" ? read(one, 7 * 24 * 60, one.display_name) : [])),
  ];
}

/** Runs turns with the official Claude Agent SDK against the local Claude Code CLI and sign-in. */
export class ClaudeCodeAdapter implements ProviderAdapter {
  readonly id = "claude" as const;
  readonly label = "Claude Code";
  readonly capabilities: ProviderCapabilities = {
    streaming: true, vision: true, tools: true, mcp: true, sessions: true,
    maxContextTokens: 200_000, billingKind: "subscription", runsOwnCommands: true,
  };

  private readonly overrideBinary?: string;
  private readonly models = new LiveModelList(() => this.readModels());
  private readonly idleTimeoutMs: number;
  private readonly heartbeatIntervalMs: number;
  private readonly personalMcpServers: boolean;
  private readonly repositorySettings: boolean;
  private readonly allowTelemetry: boolean;
  private readonly authCache = new TtlCache<{ loggedIn: boolean; planLabel?: string; updatedAt: string }>(AUTH_CACHE_TTL_MS);

  constructor(opts: ClaudeCodeAdapterOptions = {}) {
    this.overrideBinary = opts.binaryPath;
    this.idleTimeoutMs = opts.idleTimeoutMs ?? DEFAULT_CLI_IDLE_TIMEOUT_MS;
    this.heartbeatIntervalMs = opts.heartbeatIntervalMs ?? DEFAULT_TOOL_HEARTBEAT_MS;
    this.personalMcpServers = opts.personalMcpServers ?? false;
    this.repositorySettings = opts.repositorySettings ?? false;
    this.allowTelemetry = opts.allowTelemetry ?? false;
  }

  private claudeEnv(extra?: Record<string, string>): NodeJS.ProcessEnv {
    return claudeCliEnv(providerChildEnv(/^(?:ANTHROPIC_|CLAUDE_)/i, undefined, claudeCloudSignIn()), { allowTelemetry: this.allowTelemetry, ...(extra ? { extra } : {}) });
  }

  private async resolveBinary(): Promise<{ path: string; version?: string } | null> {
    if (this.overrideBinary) return { path: this.overrideBinary };
    const found = await findClaude();
    return found ? { path: found.path, version: found.version } : null;
  }

  /** Asks Claude Code something about itself. Nothing goes to a model. */
  private async ask<T>(question: (q: Query) => Promise<T>, late: string, failed: string): Promise<T> {
    const bin = await this.resolveBinary();
    if (!bin) throw new Error("Claude Code is not installed.");
    if (!fs.existsSync(bin.path)) throw new Error("Claude Code could not be started.");

    const abortController = new AbortController();
    const timer = setTimeout(() => abortController.abort(), MODELS_TIMEOUT_MS);
    timer.unref?.();
    let child: ChildProcessWithoutNullStreams | undefined;
    async function* empty(): AsyncGenerator<SDKUserMessage> {}
    const { query } = await loadSdk();
    const q = query({
      prompt: empty(),
      options: {
        pathToClaudeCodeExecutable: bin.path, strictMcpConfig: true, abortController,
        env: this.claudeEnv(),
        spawnClaudeCodeProcess: (spawnOpts) => spawnSdkChild(spawnOpts, (c) => { child = c; }),
      },
    });
    try {
      return await question(q);
    } catch {
      throw new Error(abortController.signal.aborted ? late : failed);
    } finally {
      clearTimeout(timer);
      q.close();
      if (child && child.exitCode === null) void terminateProcessGroup(child);
    }
  }

  private async readModels(): Promise<ProviderModelInfo[]> {
    const listed = await this.ask((q) => q.supportedModels(), "Claude Code took too long to list its models.", "Claude Code stopped before listing its models.");
    const models = parseClaudeModels(listed, readClaudeConfiguredModel());
    if (models.length === 0) throw new Error("Claude Code did not list any models. Updating it may help.");
    return models;
  }

  /** The SDK calls this answer experimental, so anything unexpected in it counts as not reported. */
  async planUsage(): Promise<PlanUsageWindow[]> {
    const failed = "Claude Code did not say how much of the plan is used.";
    // Without `skipBehaviors` Claude Code reads through all chats on this computer first.
    return this.ask(async (q) => parseClaudePlan(await q.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({ skipBehaviors: true })), failed, failed);
  }

  async probe(opts: { forceRefresh?: boolean } = {}): Promise<ProviderStatus> {
    const bin = await this.resolveBinary();
    if (!bin) {
      return cliProbeStatus(this, {
        available: false, reason: "Claude Code CLI not found (install Claude Code or Claude Desktop)", modelsError: "Claude Code is not installed.",
      });
    }

    let loggedIn = true, planLabel: string | undefined, updatedAt = this.authCache.peek()?.updatedAt;
    if (!this.overrideBinary) {
      const fresh = !opts.forceRefresh ? this.authCache.get() : undefined;
      if (fresh) {
        ({ loggedIn, planLabel } = fresh);
      } else {
        updatedAt = new Date().toISOString();
        try {
          const { stdout } = await runProgram(bin.path, ["auth", "status"], { timeoutMs: 4_000, env: this.claudeEnv() });
          const parsed = JSON.parse(stdout) as { loggedIn?: boolean; planTier?: string; subscriptionType?: string };
          loggedIn = parsed.loggedIn !== false;
          planLabel = [parsed.planTier, parsed.subscriptionType].find((v): v is string => typeof v === "string" && v !== "");
          this.authCache.set({ loggedIn, planLabel, updatedAt });
        } catch {
          // Keep available if older CLI version lacks `auth status` JSON output
        }
      }
    }

    const base = { binaryPath: bin.path, version: bin.version, ...(updatedAt ? { updatedAt } : {}) };
    if (!loggedIn) {
      return cliProbeStatus(this, { ...base, available: false, reason: "Claude Code CLI is not signed in (run: claude auth login)", modelsError: "Sign in to Claude Code to see its models." });
    }
    const list = await this.models.get(opts.forceRefresh);
    return cliProbeStatus(this, {
      ...base, available: true, catalogCount: list.models.length,
      ...(planLabel ? { planLabel } : {}),
      ...(this.repositorySettings ? { gateLimits: ["Hooks in the repository's Claude settings run without a question."] } : {}),
      ...list,
    });
  }

  async runTurn(req: ProviderTurnRequest, callbacks: ProviderTurnCallbacks = {}): Promise<ProviderTurnResult> {
    if (req.privacyTier) assertProviderAllowed(req.privacyTier, this.id);
    const bin = await this.resolveBinary();
    if (!bin || !fs.existsSync(bin.path)) {
      throw new ProviderError("Claude Code binary not found on this machine.", { code: "binary_missing", provider: this.id, retryable: false });
    }

    const sdkAbort = new AbortController();
    let activeQuery: Query | undefined;
    const stopSdk = () => { sdkAbort.abort(); activeQuery?.close(); };
    // Before the clock starts: reading it the first time is not silence.
    const [{ query }, wallAvail] = await Promise.all([loadSdk(), checkWallAvailability()]);
    const harness = createCliTurnHarness({
      provider: this.id, label: this.label, req, callbacks,
      wallEnforced: wallAvail.available,
      idleTimeoutMs: this.idleTimeoutMs, heartbeatIntervalMs: this.heartbeatIntervalMs,
      onAbort: stopSdk, onTimeout: stopSdk, terminateOnDispose: false,
    });
    const { watchdog, activeTools, gate, reply } = harness;

    let repoPolicy = null;
    try { repoPolicy = (req.policyRoot ? loadRepoPolicy(req.policyRoot, req.policyApprovals) : null) ?? loadRepoPolicy(req.projectPath, req.policyApprovals); } catch { /* PermissionGate denies every tool call when policy is malformed. */ }
    const effMode = effectiveMode(req.permissionMode, repoPolicy);
    const outbound = scrubTurnRequestForCloud(req, true);
    const withTools = req.enableTools !== false;
    const toolServers = await harness.toolServers(repoPolicy);
    const mcpServers: Record<string, McpServerConfig> | undefined =
      toolServers.length > 0
        ? Object.fromEntries(
            toolServers.flatMap((s): Array<[string, McpServerConfig]> =>
              s.command ? [[s.name, { command: s.command, args: s.args ?? [], env: s.env ?? {} }]]
                : s.url ? [[s.name, { type: "http", url: s.url, headers: s.headers ?? {} }]] : [],
            ),
          )
        : undefined;
    let claudeProxy: WallProxy | undefined;
    if (wallAvail.available && effMode === "scoped_auto" && req.privacyTier !== "strict_local") {
      claudeProxy = await startWallProxy({
        mode: "ask",
        requireAuth: false,
        allowedHosts: gate.approvedHosts,
        onNetworkRequest: (r) => gate.authorizeNetworkHostDecision(r),
      });
    }
    const sandboxSettings = wallAvail.available
      ? buildClaudeSandboxSettings({ projectPath: req.projectPath, mode: effMode, privacyTier: req.privacyTier, repoPolicy, proxyPort: claudeProxy?.port })
      : undefined;
    const repoRules = this.repositorySettings ? { deny: [], ask: [] } : claudeRepositoryRules(req.projectPath);
    // Mirror `.dranzpolicy.json` denyPaths into Claude Code's native `permissions.deny` rules.
    const policyDenyRules = (repoPolicy?.denyPaths ?? []).flatMap((p) => {
      const clean = p.trim();
      return clean ? [`Read(${clean})`, `Grep(${clean})`, `Glob(${clean})`, `Edit(${clean})`, `Write(${clean})`] : [];
    });
    const combinedDeny = [...new Set([...repoRules.deny, ...policyDenyRules])];
    const hasRepoRules = combinedDeny.length + repoRules.ask.length > 0;
    const preToolReply = (permissionDecision: "ask" | "deny", permissionDecisionReason?: string) => ({
      hookSpecificOutput: { hookEventName: "PreToolUse" as const, permissionDecision, permissionDecisionReason },
    });

    const cwdByCall = new Map<string, string>();
    const preToolUseHook: HookCallback = async (input) => {
      try {
        const call = input as PreToolUseHookInput;
        const toolName = call.tool_name || "tool";
        if (UNGATED_TOOLS.has(toolName)) return {};
        if (call.tool_use_id && call.cwd) cwdByCall.set(call.tool_use_id, call.cwd);
        const toolInput = (call.tool_input && typeof call.tool_input === "object" ? call.tool_input : {}) as Record<string, unknown>;
        if (SHELL_TOOLS.has(toolName) && toolInput.dangerouslyDisableSandbox === true) {
          return preToolReply("ask", "Claude wants to run this command outside the sandbox.");
        }
        const { decision, reason } = gate.check(toGatedAction(req.projectPath, toolName, toolInput, { cwd: call.cwd, repoPolicy }));
        if (decision === "deny" && call.tool_use_id) activeTools.finish(call.tool_use_id);
        // No opinion on "allow": Claude's own deny rules and safety checks still apply.
        return decision === "allow" ? {} : preToolReply(decision, reason);
      } catch (err) {
        return preToolReply("deny", err instanceof Error ? err.message : "Permission check failed.");
      }
    };

    const canUseTool: CanUseTool = async (toolName, input, options) => {
      const extra = options as { decisionReasonType?: string; classifierApprovable?: boolean };
      const outcome = await gate.authorize(
        toGatedAction(req.projectPath, toolName || "tool", input ?? {}, {
          cwd: cwdByCall.get(options.toolUseID), blockedPath: options.blockedPath, decisionReason: options.decisionReason,
          decisionReasonType: extra.decisionReasonType, classifierApprovable: extra.classifierApprovable, repoPolicy,
        }),
        options.signal,
      );
      if (!outcome.allowed) {
        activeTools.finish(options.toolUseID);
        return { behavior: "deny", message: outcome.reason ?? "Denied by user", toolUseID: options.toolUseID };
      }
      return { behavior: "allow", updatedInput: input, toolUseID: options.toolUseID };
    };

    const childEnv = this.claudeEnv(this.repositorySettings ? undefined : { CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD: "1" });
    const options: Options = {
      pathToClaudeCodeExecutable: bin.path, cwd: req.projectPath, model: req.pin.model,
      ...(req.pin.effort ? { effort: req.pin.effort as EffortLevel } : {}),
      // Always Claude's strictest interactive mode so PermissionGate + sandbox decide every action.
      permissionMode: "default", includePartialMessages: true, disallowedTools: ["AskUserQuestion"],
      ...(withTools && req.builtInTools !== false ? {} : { tools: [] }),
      strictMcpConfig: !withTools || req.builtInTools === false || !this.personalMcpServers,
      ...(mcpServers ? { mcpServers } : {}),
      env: childEnv,
      ...(this.repositorySettings ? {} : { settingSources: ["user"], additionalDirectories: [req.projectPath] }),
      ...(req.sessionId ? { resume: req.sessionId } : {}),
      systemPrompt: outbound.systemPrompt ? { type: "preset", preset: "claude_code", append: outbound.systemPrompt, snapshot: false } : { type: "preset", preset: "claude_code" },
      ...(sandboxSettings ? { sandbox: { ...sandboxSettings, ...claudeCommandsWithout(claudeCloudSignIn()) } } : {}),
      // Without it newer models think in silence: the stream says that they do, with no words in it.
      settings: { showThinkingSummaries: true, ...(hasRepoRules ? { permissions: { deny: combinedDeny, ask: repoRules.ask } } : {}) },
      settingsDelivery: "argv",
      abortController: sdkAbort, hooks: { PreToolUse: [{ hooks: [preToolUseHook] }] }, canUseTool,
      spawnClaudeCodeProcess: (spawnOpts: SpawnOptions) =>
        spawnSdkChild(spawnOpts, (child) => harness.attachChild(child, { command: spawnOpts.command, args: spawnOpts.args, cwd: spawnOpts.cwd }, { captureStderr: true }), harness.killChild),
    };

    let streamedDelta = false, sessionId: string | undefined = req.sessionId;
    let inputTokens = 0, outputTokens = 0, cachedInputTokens = 0;
    let stopReason: string | undefined, lastAssistantError: SDKAssistantMessageError | undefined;
    let startupFailureReason: SDKStartupFailureReason | undefined, apiErrorStatus: number | null | undefined, failure: string | undefined;
    let resultErrors: string[] = [];
    const toolNames = new Map<string, string>();

    // Until the result tells the total, each request to the model is counted by itself. It says its numbers more than once.
    const requests = new Map<string, TurnUsage>(), requestOf = new Map<unknown, string>();
    const countRequest = (usage: Record<string, unknown> | undefined, id: string | undefined) => {
      if (!usage || !id) return;
      const now = parseClaudeUsage(usage), before = requests.get(id) ?? now;
      requests.set(id, {
        inputTokens: Math.max(before.inputTokens, now.inputTokens), outputTokens: Math.max(before.outputTokens, now.outputTokens), cachedInputTokens: Math.max(before.cachedInputTokens, now.cachedInputTokens),
      });
      const all = [...requests.values()];
      const sum = (key: keyof TurnUsage) => all.reduce((total, one) => total + one[key], 0);
      callbacks.onUsage?.({ inputTokens: sum("inputTokens"), outputTokens: sum("outputTokens"), cachedInputTokens: sum("cachedInputTokens") });
    };

    const applyUsage = (usage: Record<string, unknown> | undefined) => {
      if (!usage) return;
      const parsed = parseClaudeUsage(usage);
      inputTokens = Math.max(inputTokens, parsed.inputTokens);
      outputTokens = Math.max(outputTokens, parsed.outputTokens);
      cachedInputTokens = Math.max(cachedInputTokens, parsed.cachedInputTokens);
    };

    /** The model that took over after the chosen one declined. Nobody picked it, so the reply says so. */
    let insteadOf: string | undefined;

    const handleMessage = (msg: SDKMessage) => {
      if (sdkAbort.signal.aborted) return;
      watchdog.touch();
      if ("session_id" in msg && typeof msg.session_id === "string" && msg.session_id && msg.session_id !== sessionId) {
        sessionId = msg.session_id;
        callbacks.onSessionId?.(sessionId);
      }

      switch (msg.type) {
        case "system": {
          for (const { name, status } of msg.subtype === "init" ? (msg.mcp_servers ?? []) : []) {
            if (!mcpServers?.[name]) continue;
            if (status === "failed") harness.serverFailed(name, "Claude Code could not start it.");
            if (status === "needs-auth") harness.serverFailed(name, "It wants you to sign in.");
          }
          // One that only a helper fell back to doesn't answer the person.
          if (msg.subtype === "model_refusal_fallback" && msg.scope !== "local") insteadOf = msg.direction === "revert" ? undefined : msg.fallback_model;
          break;
        }
        case "stream_event": {
          const event = msg.event as unknown as Record<string, unknown> | undefined;
          const delta = event?.delta as Record<string, unknown> | undefined;
          if (event?.type === "content_block_delta" && delta?.type === "text_delta" && typeof delta.text === "string") {
            streamedDelta = true;
            reply.add(delta.text);
          } else if (event?.type === "content_block_delta" && delta?.type === "thinking_delta" && typeof delta.thinking === "string") {
            callbacks.onThinking?.(delta.thinking);
          } else if (event?.type === "message_start") {
            const message = event.message as { id?: string; usage?: Record<string, unknown> } | undefined;
            if (message?.id) requestOf.set(msg.parent_tool_use_id, message.id);
            applyUsage(message?.usage);
            countRequest(message?.usage, message?.id);
          } else if (event?.type === "message_delta") {
            applyUsage(event.usage as Record<string, unknown> | undefined);
            countRequest(event.usage as Record<string, unknown> | undefined, requestOf.get(msg.parent_tool_use_id));
          }
          break;
        }
        case "assistant": {
          if (msg.error) lastAssistantError = msg.error;
          const assistantMsg = msg.message as unknown as { id?: string; content?: Array<Record<string, unknown>>; usage?: Record<string, unknown> } | undefined;
          applyUsage(assistantMsg?.usage);
          countRequest(assistantMsg?.usage, assistantMsg?.id);
          // An API error also arrives as an assistant message; never emit it as Claude's reply.
          for (const block of msg.error ? [] : (assistantMsg?.content ?? [])) {
            if (block.type === "text" && typeof block.text === "string" && !streamedDelta) {
              reply.add(block.text);
            } else if (block.type === "tool_use") {
              reply.pause();
              const id = String(block.id ?? ""), name = String(block.name ?? "tool");
              if (id) {
                toolNames.set(id, name);
                activeTools.start(id, name);
              }
              callbacks.onToolCall?.({ id, name, input: block.input ?? {} });
            }
          }
          break;
        }
        case "user": {
          const content = (msg.message as unknown as { content?: unknown } | undefined)?.content;
          for (const block of Array.isArray(content) ? (content as Array<Record<string, unknown>>) : []) {
            if (block.type !== "tool_result") continue;
            const id = String(block.tool_use_id ?? "");
            if (id) activeTools.finish(id);
            callbacks.onToolResult?.({
              id, name: toolNames.get(id) ?? "tool", output: clipToolOutput(toolResultText(block.content)),
              ...(block.is_error === true ? { isError: true } : {}),
            });
          }
          break;
        }
        case "result": {
          applyUsage(msg.usage as unknown as Record<string, unknown> | undefined);
          if (typeof msg.stop_reason === "string") stopReason = msg.stop_reason;
          if ("api_error_status" in msg) apiErrorStatus = msg.api_error_status;
          if ("startup_failure_reason" in msg && msg.startup_failure_reason) startupFailureReason = msg.startup_failure_reason;
          resultErrors = "errors" in msg && Array.isArray(msg.errors) ? msg.errors : [];
          const resultText = "result" in msg && typeof msg.result === "string" ? msg.result : undefined;
          const isErrorResult = msg.is_error === true || (typeof msg.subtype === "string" && msg.subtype !== "success");
          if (isErrorResult) failure = resultText || resultErrors.join("; ") || "ended the turn with an error";
          else if (!reply.text && resultText) reply.add(resultText);
          break;
        }
      }
    };

    const classifiedError = (message: string, cause?: unknown) => {
      const { code, retryable } = classifyClaudeError({
        assistantError: lastAssistantError, startupFailureReason, apiErrorStatus, errors: resultErrors, hadSessionId: Boolean(req.sessionId),
      });
      return new ProviderError(message, { code, provider: this.id, retryable, ...(cause !== undefined ? { cause } : {}) });
    };

    const settingsSince = watchSettings(req.projectPath);
    try {
      activeQuery = query({ prompt: buildSdkPrompt(composePrompt(outbound), outbound.artifacts, req.sessionId, allowedImageRoots(req.projectPath, req.copyOf ? [req.copyOf] : [])), options });
      const messages = activeQuery;
      // The SDK waits until the program is gone, and one that is busy can take two seconds over that.
      await orStopped((async () => { for await (const msg of messages) handleMessage(msg); })(), sdkAbort.signal, () => new Error("The turn was ended."));
      if (failure === undefined) harness.endReply(stopReason);
    } catch (err) {
      if (watchdog.didTimeout) throw harness.timeoutError();
      if (req.signal?.aborted || (err instanceof Error && err.name === "AbortError")) throw harness.abortedError();
      if (!failure) {
        const detail = err instanceof Error ? err.message : String(err);
        const tail = harness.stderr.trim();
        throw classifiedError(`Claude Code: ${detail}${tail && !detail.includes(tail) ? `: ${tail}` : ""}`, err);
      }
    } finally {
      activeQuery?.close();
      await claudeProxy?.close().catch(() => {});
      try {
        const notice = settingsSince(gate.approvedControlPaths);
        if (notice) reply.add(`\n\n${notice}`);
      } catch { /* The turn has ended either way. */ }
      await harness.dispose();
    }

    if (watchdog.didTimeout) throw harness.timeoutError();
    if (req.signal?.aborted) throw harness.abortedError();
    if (failure !== undefined) throw classifiedError(`Claude Code: ${failure}`);

    if (insteadOf) reply.add(`\n\n[${req.pin.model} declined this, so Claude Code let ${insteadOf} answer.]`);
    return {
      provider: this.id, model: insteadOf ?? req.pin.model, text: reply.text,
      ...(sessionId ? { sessionId } : {}),
      inputTokens, outputTokens, cachedInputTokens,
      ...(stopReason ? { stopReason } : {}),
      durationMs: harness.elapsedMs(),
    };
  }
}
