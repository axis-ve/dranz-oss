import { z } from "zod";
import type { ArtifactRef } from "./artifacts.js";
import {
  isBuiltInProviderId,
  PrivacyTierSchema,
  ProviderIdSchema,
  type BillingKind,
  type ComputerKind,
  type ModelPin,
  type PermissionMode,
  type PrivacyTier,
  type ProviderId,
  type RiskLevel,
} from "./base.js";
import type { ConversationTurn } from "./handoff.js";
import type { ApprovalDecision, ApprovalRequest, GrantRecord, RefusedBy } from "./permissions.js";

/** Checks a per-thread Local + Venice routing mode. */
export const HybridRoutingModeSchema = z.enum(["local_only", "local_first", "venice_only"]);
/** Per-thread routing between local models and Venice. */
export type HybridRoutingMode = z.infer<typeof HybridRoutingModeSchema>;

/** Checks where a turn or tool step ran. */
export const ExecutionLocationSchema = z.enum(["local", "venice", "cloud"]);
/** Where a turn or step actually executed: on this computer, on Venice, or on another remote server. */
export type ExecutionLocation = z.infer<typeof ExecutionLocationSchema>;

/** Exact execution location metadata tagged onto every turn and tool step. */
export interface ExecutionLocationMeta {
  executionLocation: ExecutionLocation;
  providerLabel: string;
  endpointHost?: string;
}

/** Checks a Local ↔ Venice paired collaboration workflow. */
export const HybridPairModeSchema = z.enum([
  "local_plan_venice_build_local_check",
  "venice_plan_local_execute",
]);
/** Paired workflow coordinating a local model and Venice on one task. */
export type HybridPairMode = z.infer<typeof HybridPairModeSchema>;

/** Why a `local_first` thread is offering to escalate to Venice. */
export type EscalationReason = "context_size" | "missing_capability" | "repeated_failures";

/** Decision from `evaluateEscalation()` for a `local_first` thread. */
export interface EscalationAssessment {
  shouldEscalate: boolean;
  reasons: EscalationReason[];
  summary: string;
  recommendedTarget: "venice";
}

const LOOPBACK_IPV4_RE =
  /^127\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/;

/** Parses the hostname from an HTTP(S) endpoint URL, if valid. */
export function endpointHostname(endpoint?: string): string | undefined {
  if (!endpoint) return undefined;
  try {
    const url = new URL(endpoint);
    if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
    return url.hostname.toLowerCase();
  } catch {
    return undefined;
  }
}

/** True only for strict loopback hostnames (`localhost`, `::1`, or a valid IPv4 literal in `127.0.0.0/8`). */
export function isLoopbackHostname(host?: string): boolean {
  if (!host) return false;
  const bare = host.replace(/^\[|\]$/g, "").toLowerCase();
  return bare === "localhost" || bare === "::1" || LOOPBACK_IPV4_RE.test(bare);
}

/** True only for strict loopback HTTP(S) URLs (never domains like `127.example.com`). */
export function isLoopbackUrl(rawUrl?: string): boolean {
  if (!rawUrl) return false;
  try {
    const url = new URL(rawUrl);
    if (url.protocol !== "http:" && url.protocol !== "https:") return false;
    return isLoopbackHostname(url.hostname);
  } catch {
    return false;
  }
}

/** True only when an HTTPS endpoint points at Venice's own API host (`api.venice.ai` or `*.venice.ai`). */
export function isOfficialVeniceEndpoint(endpoint?: string): boolean {
  if (!endpoint) return false;
  try {
    const url = new URL(endpoint);
    if (url.protocol !== "https:") return false;
    const host = url.hostname.toLowerCase();
    return host === "api.venice.ai" || host === "venice.ai" || host.endsWith(".venice.ai");
  } catch {
    return false;
  }
}

/**
 * True ONLY for genuine Venice (`provider === "venice"` backed by Venice itself, never a custom
 * OpenAI-compatible server riding in the `venice` slot).
 */
export function isGenuineVenice(info: {
  id: ProviderId;
  label?: string;
  endpoint?: string;
  isCustomEndpoint?: boolean;
}): boolean {
  if (info.id !== "venice") return false;
  if (info.isCustomEndpoint) return false;
  if (info.label && info.label.trim().toLowerCase() !== "venice") return false;
  if (info.endpoint && !isOfficialVeniceEndpoint(info.endpoint) && !isLoopbackHostname(endpointHostname(info.endpoint))) {
    return false;
  }
  return true;
}

const DEFAULT_PROVIDER_LABELS: Partial<Record<ProviderId, string>> = {
  venice: "Venice",
  claude: "Claude",
  codex: "Codex",
  agy: "Antigravity",
  ollama: "Ollama",
  lmstudio: "LM Studio",
};

const DEFAULT_PROVIDER_HOSTS: Partial<Record<ProviderId, string>> = {
  venice: "api.venice.ai",
  claude: "api.anthropic.com",
  codex: "api.openai.com",
  agy: "generativelanguage.googleapis.com",
};

/** `big`, `library/big` and `Big:latest` are one model to Ollama. */
const ollamaName = (name: string): string => {
  const short = name.toLowerCase().replace(/^(?:https?:\/\/)?(?:registry\.ollama\.ai|ollama\.com)\//, "").replace(/^library\//, "");
  return /:[^/]*$/.test(short) ? short : `${short}:latest`;
};

/**
 * Where a model runs when that is not where its provider runs. Ollama lists models of its own servers beside the ones on this
 * computer, and takes other names for each. Undefined for one that runs with its provider, and for one nobody knows.
 */
export function remoteHostOf(provider: ProviderId, models: readonly ProviderModelInfo[] | undefined, model: string | undefined): string | undefined {
  if (!model) return undefined;
  const found = models?.find((m) => m.id === model) ?? models?.find((m) => m.resolvesTo === model);
  if (found || provider !== "ollama") return found?.remoteHost;
  const other = models?.find((m) => ollamaName(m.id) === ollamaName(model));
  return other ? other.remoteHost : /(?::.*cloud|-cloud)$/i.test(model) ? "ollama.com" : undefined;
}

/** Computes honest, non-spoofable execution location metadata for any provider/endpoint. */
export function resolveExecutionLocation(
  provider: ProviderId,
  opts: { label?: string; endpoint?: string; zeroNetwork?: boolean; isCustomEndpoint?: boolean; /** Where the chosen model really runs. */ remoteHost?: string } = {},
): ExecutionLocationMeta {
  if (opts.remoteHost) {
    const to = endpointHostname(opts.remoteHost) ?? opts.remoteHost;
    return { executionLocation: "cloud", providerLabel: to, endpointHost: to };
  }
  const host = endpointHostname(opts.endpoint);
  const custom = Boolean(opts.isCustomEndpoint);
  const isLocalProvider = provider === "ollama" || provider === "lmstudio";
  const nonVeniceInVeniceSlot =
    provider === "venice" && !isGenuineVenice({ id: provider, label: opts.label, endpoint: opts.endpoint, isCustomEndpoint: custom });
  const rawLabel = opts.label?.trim();
  const sanitizedLabel = (custom || nonVeniceInVeniceSlot) && rawLabel && /\bvenice\b/i.test(rawLabel) ? undefined : rawLabel;
  const label = sanitizedLabel || (custom || nonVeniceInVeniceSlot ? host || "Custom server" : (DEFAULT_PROVIDER_LABELS[provider] ?? provider));

  if (
    opts.zeroNetwork === true ||
    (opts.zeroNetwork !== false && ((isLocalProvider && (!host || isLoopbackHostname(host))) || (custom && isLoopbackHostname(host))))
  ) {
    return {
      executionLocation: "local",
      providerLabel: label,
      ...(host ? { endpointHost: host } : {}),
    };
  }
  if (provider === "venice" && !nonVeniceInVeniceSlot) {
    return {
      executionLocation: "venice",
      providerLabel: "Venice",
      endpointHost: host ?? DEFAULT_PROVIDER_HOSTS.venice,
    };
  }
  return {
    executionLocation: "cloud",
    providerLabel: label,
    ...(host ?? (!custom ? DEFAULT_PROVIDER_HOSTS[provider] : undefined)
      ? { endpointHost: host ?? (!custom ? DEFAULT_PROVIDER_HOSTS[provider] : undefined) }
      : {}),
  };
}

/** What a provider can do. */
export interface ProviderCapabilities {
  streaming: boolean;
  vision: boolean;
  tools: boolean;
  mcp: boolean;
  sessions: boolean;
  maxContextTokens: number;
  billingKind: BillingKind;
  zeroNetwork?: boolean;
  /** It runs commands itself, after asking. The computer chosen for a thread then does not apply. */
  runsOwnCommands?: boolean;
}

/** A place a command can run, and whether it is available now. */
export interface ComputerTarget {
  kind: ComputerKind;
  id?: string;
  label: string;
  available: boolean;
  isolated: boolean;
  detail?: string;
  /** Where commands run in a thread that has chosen nothing. */
  isDefault?: boolean;
}

/** An effort level a model accepts. */
export interface ModelEffort {
  id: string;
  label: string;
  description?: string;
}

/**
 * One model as the provider reports it right now. Adapters copy what the provider says and leave
 * a field out when it says nothing: never fill in a guess.
 */
export interface ProviderModelInfo {
  id: string;
  label: string;
  /** The provider's own one-line description. */
  description?: string;
  /** The exact model an alias such as "latest" stands for today. */
  resolvesTo?: string;
  /** The model this account uses when none is chosen. */
  isDefault?: boolean;
  /** Still offered, but the provider lists it behind its current models. */
  older?: boolean;
  /** Effort levels this model accepts. One model is one row, never one row per effort. */
  efforts?: ModelEffort[];
  defaultEffort?: string;
  /** ISO date the provider published the model. */
  releasedAt?: string;
  cachedInputPricePerMillionUsd?: number;
  vision?: boolean;
  reasoning?: boolean;
  tools?: boolean;
  maxContextTokens?: number;
  inputPricePerMillionUsd?: number;
  outputPricePerMillionUsd?: number;
  /** Longer requests than this many input tokens cost more than the prices above. */
  priceAppliesUpToTokens?: number;
  traits?: string[];
  note?: string;
  /** Set when a local server only passes the work on, and where to. Ollama has such models. */
  remoteHost?: string;
}

/** Whether a provider can be used right now, and the models it offers. */
export interface ProviderStatus {
  /** Why the live model list could not be read. `models` is then empty, never a stand-in list. */
  modelsError?: string;
  id: ProviderId;
  label: string;
  available: boolean;
  billingKind: BillingKind;
  reason?: string;
  binaryPath?: string;
  endpoint?: string;
  version?: string;
  planLabel?: string;
  catalogCount?: number;
  updatedAt?: string;
  capabilities: ProviderCapabilities;
  models: ProviderModelInfo[];
  /** Optional mark name or short glyph for custom providers and ACP agents. */
  icon?: string;
  /** True when a user-configured custom OpenAI-compatible server is occupying this provider slot. */
  isCustomEndpoint?: boolean;
  /** True when a user-configured ACP agent was added by name. */
  isCustomAcp?: boolean;
  /** Privacy boundary configured for a custom provider or ACP agent. */
  privacyTier?: PrivacyTier;
  /** What this agent may do on this computer without the permission gate hearing of it, in words to show a person. */
  gateLimits?: string[];
}

/** Configuration for a user-added ACP-compatible agent (Goose, OpenCode, Gemini CLI, etc.). */
export const CustomAcpAgentSchema = z.object({
  id: ProviderIdSchema.refine((id) => !isBuiltInProviderId(id), "Built-in provider ids cannot be reused for a custom ACP agent."),
  label: z.string().trim().min(1, "Give the ACP agent a name."),
  command: z.string().trim().min(1, "Enter the command or binary path to start the ACP agent."),
  args: z.array(z.string()).default([]),
  env: z.record(z.string(), z.string()).optional(),
  icon: z.string().trim().max(32).optional(),
  privacyTier: PrivacyTierSchema.default("team_subscriptions"),
  enabled: z.boolean().default(true),
});
/** A user-added ACP-compatible agent configuration. */
export type CustomAcpAgentConfig = z.output<typeof CustomAcpAgentSchema>;

/** An MCP server to give an agent: a command to start, or a URL. */
export interface McpServerSpec {
  name: string;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  headers?: Record<string, string>;
  /** The model may call its tools by their own names, without the server's in front. Permissions still go by the full name. */
  plainNames?: boolean;
}

/** Says whether a person approved this exact policy file, named by its SHA-256, for this project. */
export interface PolicyApprovalCheck {
  has(projectPath: string, hash: string): boolean;
}

/** One turn for an agent. */
export interface ProviderTurnRequest {
  threadId: string;
  projectId: string;
  projectPath: string;
  /** Where the project's policy file is read from when the turn runs in another folder, such as a worktree. */
  policyRoot?: string;
  /** Knows which policy files the person approved, as `openPolicyApprovals` does. Without it a project's file can only add limits. */
  policyApprovals?: PolicyApprovalCheck;
  /** The folder that `projectPath` is a temporary copy of. Permissions name files as they are called there. */
  copyOf?: string;
  branch: string;
  pin: ModelPin;
  prompt: string;
  /** Standing instructions. Kept the same between turns when it can be, so providers can cache it. */
  systemPrompt?: string;
  /** What is only true for this turn. Adapters put it before the prompt. */
  turnContext?: string;
  /** Earlier turns the model has not seen. With a `sessionId`, only what happened since that session's last reply. */
  history?: ConversationTurn[];
  artifacts?: ArtifactRef[];
  sessionId?: string;
  permissionMode: PermissionMode;
  /** The mode as it is now. A stricter one that the user chooses while the agent works counts at once, and a looser one from the next turn. */
  permissionModeNow?: () => PermissionMode;
  /** Ask before every command, also one that only reads. */
  askEveryCommand?: boolean;
  privacyTier?: PrivacyTier;
  mcpServers?: McpServerSpec[];
  maxTokens?: number;
  temperature?: number;
  enableTools?: boolean;
  /** False leaves only the tools of `mcpServers`: no files, no commands, no notes. Not every provider can do it. */
  builtInTools?: boolean;
  maxToolRounds?: number;
  grants?: GrantRecord[];
  computer?: { kind: ComputerKind; id?: string };
  /** False when nobody will go on with this conversation, so an agent that keeps its own list need not add it. */
  keepSession?: boolean;
  signal?: AbortSignal;
}

/** What became of an action at the permission gate. */
export interface ActionCheck {
  toolName: string;
  risk: RiskLevel;
  allowed: boolean;
  /** Set when it was refused. */
  refusedBy?: RefusedBy;
}

/** The tokens of a turn. What came from the provider's cache is part of `inputTokens` too. */
export interface TurnUsage {
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
}

/** What to call while a turn runs. */
export interface ProviderTurnCallbacks {
  onDelta?: (text: string) => void;
  onThinking?: (text: string) => void;
  onToolCall?: (info: {
    id: string;
    name: string;
    input: unknown;
    executionLocation?: ExecutionLocation;
    providerLabel?: string;
    endpointHost?: string;
  }) => void;
  /** Periodic heartbeat while a tool or command is still running (e.g. "still running, 4 min"). */
  onToolProgress?: (info: { id: string; name: string; elapsedMs: number; message: string }) => void;
  /** `refusedBy` is set when the step did not run because it was not allowed. */
  onToolResult?: (info: {
    id: string;
    name: string;
    output: string;
    isError?: boolean;
    refusedBy?: RefusedBy;
    executionLocation?: ExecutionLocation;
    providerLabel?: string;
    endpointHost?: string;
  }) => void;
  /** `signal` aborts when the question no longer needs an answer (turn cancelled, agent withdrew it or exited). */
  onPermissionRequest?: (req: ApprovalRequest, opts?: { signal?: AbortSignal }) => Promise<ApprovalDecision>;
  onSessionId?: (sessionId: string) => void;
  /** All the turn has used so far. Comes after each reply of the model, from providers that say it before the end. */
  onUsage?: (soFar: TurnUsage) => void;
  /** The agent made a picture. Keep it: an agent may delete its own copy when the turn ends. */
  onImage?: (image: MadeImage) => void;
  /** The permission gate has allowed or refused an action, whoever or whatever decided it. */
  onActionChecked?: (info: ActionCheck) => void;
}

/** How a turn ended: the text, the tokens and the session to continue with. */
export interface ProviderTurnResult {
  provider: ProviderId;
  model: string;
  text: string;
  sessionId?: string;
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
  sharedKvReads?: number;
  naiveKvReads?: number;
  stopReason?: string;
  durationMs: number;
  executionLocation?: ExecutionLocation;
  providerLabel?: string;
  endpointHost?: string;
}

/** One limit of a plan, such as five hours or a week. */
export interface PlanUsageWindow {
  /** What the limit covers, when it is not every model. */
  label?: string;
  /** How long the window is. */
  minutes?: number;
  /** From 0 to 100, as the provider gives it. */
  usedPercent: number;
  /** ISO time. */
  resetsAt?: string;
}

/** One kind of money on an account. */
export interface BalancePart {
  /** What people call it, such as "Balance" or "DIEM". */
  label: string;
  /** Below zero when some is owed. */
  left: number;
  /** How much there is in each period, when it fills up again by itself. */
  of?: number;
  /** ISO time when it is full again. */
  refillsAt?: string;
  /** What it is counted in, when it is not dollars. */
  unit?: string;
}

/** What is left to spend on an account that is paid by use, and how long its key works. */
export interface ProviderBalance {
  /** False when the next request would be refused, because nothing is left or the key may not spend. */
  canSpend: boolean;
  parts: BalancePart[];
  /** ISO time, or null for a key that never ends. Left out when the provider does not say. */
  keyExpiresAt?: string | null;
}

/** What every provider looks like from the outside. Implement it to add one. */
export interface ProviderAdapter {
  readonly id: ProviderId;
  readonly label: string;
  readonly capabilities: ProviderCapabilities;
  probe(opts?: { forceRefresh?: boolean }): Promise<ProviderStatus>;
  runTurn(req: ProviderTurnRequest, callbacks?: ProviderTurnCallbacks): Promise<ProviderTurnResult>;
  /** How much of the plan is used, as the provider itself reports it. Left out where it does not. Empty when the plan has no limits to report, and an error when they could not be read. */
  planUsage?(): Promise<PlanUsageWindow[]>;
  /** What is left to spend, for a provider that is paid by use. Asking costs nothing. Undefined without a key. */
  balance?(): Promise<ProviderBalance | undefined>;
  /** Whether it can make pictures now, with the sign-in or key it has. Left out where it never can. */
  imageSupport?(opts?: { forceRefresh?: boolean }): Promise<ImageSupport>;
  /** Makes one picture. */
  makeImage?(req: MakeImageRequest): Promise<MadeImage>;
}

/** A model that makes pictures. */
export interface ImageModelInfo {
  id: string;
  label: string;
  /** The shapes it can make, such as "16:9". Left out when it does not say. */
  ratios?: string[];
  description?: string;
}

/** What a provider can do with pictures. */
export interface ImageSupport {
  ready: boolean;
  /** The models to choose from. Empty where the provider chooses by itself. */
  models: ImageModelInfo[];
  /** What the provider calls its image maker, where there are no models to choose from. */
  tool?: string;
  /** Why it is not ready, and what to do about it. */
  reason?: string;
}

/** A picture to make. */
export interface MakeImageRequest {
  prompt: string;
  model?: string;
  /** The shape, such as "16:9". */
  aspectRatio?: string;
  signal?: AbortSignal;
}

/** A picture that was made. */
export interface MadeImage {
  bytes: Uint8Array;
  mimeType: string;
  /** The model that made it, where the provider says. */
  model?: string;
}

/** Why a provider failed, in terms your code can act on. */
export type ProviderErrorCode =
  | "auth_failed"
  | "rate_limited"
  | "context_overflow"
  | "model_unavailable"
  /** The session to resume no longer exists. Try again without `sessionId` and with the whole history. */
  | "session_missing"
  | "binary_missing"
  | "aborted"
  | "network_error"
  | "provider_error";

/** Details for a `ProviderError`. */
export interface ProviderErrorOptions {
  code: ProviderErrorCode;
  provider: ProviderId;
  status?: number;
  retryable?: boolean;
  retryAfterMs?: number;
  cause?: unknown;
}

/** An error from a provider, with a code and whether trying again can help. */
export class ProviderError extends Error {
  readonly code: ProviderErrorCode;
  readonly provider: ProviderId;
  readonly status?: number;
  readonly retryable: boolean;
  readonly retryAfterMs?: number;

  constructor(message: string, opts: ProviderErrorOptions) {
    super(message, opts.cause !== undefined ? { cause: opts.cause } : undefined);
    this.name = "ProviderError";
    this.code = opts.code;
    this.provider = opts.provider;
    this.status = opts.status;
    this.retryable =
      opts.retryable ?? (opts.code === "rate_limited" || opts.code === "network_error");
    this.retryAfterMs = opts.retryAfterMs;
  }
}
