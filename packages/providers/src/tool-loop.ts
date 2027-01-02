import {
  APICallError, InvalidResponseDataError, JSONParseError, RetryError, dynamicTool, jsonSchema, stepCountIs,
  streamText, type LanguageModel, type ModelMessage, type ToolSet,
} from "ai";
import {
  ProviderError, type ExecutionLocationMeta, type ProviderErrorCode, type ProviderId, type ProviderTurnCallbacks,
  type ProviderTurnRequest, type ProviderTurnResult,
} from "@dranz-oss/protocol";
import { redactSecrets } from "@dranz-oss/handoff/context";
import { effectiveMode, loadRepoPolicy } from "@dranz-oss/handoff/permissions";
import { executeLocalTool, isSandbox, type ToolExecutionContext } from "./local-tools.js";
import type { McpToolBridge } from "./mcp-client.js";
import { filterMcpServersForPrivacy } from "./mcp-privacy.js";
export { filterMcpServersForPrivacy };
import { localToolsFor, type ExtendedTurnCallbacks } from "./memory-tools.js";
import { PermissionGate } from "./permission-gate.js";
import { redactToolOutputForCloud } from "./prompt.js";
import { ReplyText } from "./reply-text.js";
import type { OpenAiToolDefinition } from "./tool-definitions.js";
import { withoutKeysIn } from "./model-keys.js";
import { wallRulesFromPolicy } from "./wall.js";
import { DEFAULT_MAX_TOOL_ROUNDS, DEFAULT_STREAM_IDLE_TIMEOUT_MS, IdleWatchdog } from "./watchdog.js";

const NETWORK_ERROR_CODES = new Set([
  "ECONNREFUSED", "ECONNRESET", "ENOTFOUND", "EHOSTUNREACH", "ENETUNREACH", "ETIMEDOUT", "EPIPE",
  "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_SOCKET", "UND_ERR_HEADERS_TIMEOUT", "UND_ERR_BODY_TIMEOUT",
]);

/** Maps an HTTP error status and response excerpt into a typed `ProviderError`. */
export function httpStatusToProviderError(
  provider: ProviderId,
  status: number,
  detail: string,
  opts: { label?: string; cause?: unknown } = {},
): ProviderError {
  // Nothing left to spend. OpenAI says that with 429 too, and trying again cannot help.
  const spent = status === 402 || (status === 429 && /insufficient_quota/.test(detail));
  const code: ProviderErrorCode =
    status === 401 || status === 403 ? "auth_failed" : spent || status === 429 ? "rate_limited" : status === 404 ? "model_unavailable" : "provider_error";
  const safeDetail = redactSecrets(withoutKeysIn(detail.trim() || "Unknown API error")).text.slice(0, 300);
  return new ProviderError(`${opts.label ?? provider} error (HTTP ${status}): ${safeDetail}`, {
    code, provider, status, retryable: !spent && (status === 429 || status >= 500), ...(opts.cause !== undefined ? { cause: opts.cause } : {}),
  });
}

/** What to do about a server that cannot be reached. The address stays in `cause`, a page may show this text. */
const unreachable = (name: string, local: boolean) =>
  `Could not reach ${name}. ${local ? "Check that it is running" : "Check your connection"}, then try again.`;

/** Maps Vercel AI SDK and transport errors into our typed `ProviderError`, in words for a person. */
export function toProviderError(provider: ProviderId, err: unknown, name: string = provider, local = false): ProviderError | undefined {
  if (err instanceof ProviderError) return err;
  const make = (message: string, code: ProviderErrorCode, retryable: boolean) =>
    new ProviderError(message, { code, provider, retryable, cause: err });
  if (RetryError.isInstance(err)) {
    return toProviderError(provider, err.lastError ?? err.errors.at(-1), name, local) ?? make(`${name} failed after retries: ${err.message}`, "provider_error", true);
  }
  if (JSONParseError.isInstance(err) || InvalidResponseDataError.isInstance(err) || err instanceof SyntaxError) {
    return make(`${name} sent an answer that could not be read. Try again.`, "provider_error", true);
  }
  if (APICallError.isInstance(err)) {
    if (err.statusCode === undefined) {
      if (err.cause instanceof ProviderError) return err.cause;
      return make(unreachable(name, local), "network_error", true);
    }
    // It began well and the connection ended before the answer did.
    if (err.statusCode < 300) return make(`${name} stopped answering halfway. Try again.`, "network_error", true);
    return httpStatusToProviderError(provider, err.statusCode, err.responseBody?.trim() || err.message || "", { label: name, cause: err });
  }
  if (err instanceof Error) {
    const code = (err as { code?: string }).code ?? (err.cause as { code?: string } | undefined)?.code;
    if ((code && NETWORK_ERROR_CODES.has(code)) || err instanceof TypeError) return make(unreachable(name, local), "network_error", true);
    if (err.cause && err.cause !== err) return toProviderError(provider, err.cause, name, local);
  }
  return undefined;
}

/** One busy moment of a server does not end a turn. */
export const DEFAULT_MAX_RETRIES = 2;

/** Options for running a Vercel AI SDK tool loop behind our permission gate and cloud DLP. */
export interface ToolLoopOptions {
  provider: ProviderId;
  model: LanguageModel;
  system?: string;
  messages: ModelMessage[];
  req: ProviderTurnRequest;
  callbacks?: ProviderTurnCallbacks;
  /** Tries again after a rate limit, a server error or a lost connection. Defaults to 2. */
  maxRetries?: number;
  idleTimeoutMs?: number;
  heartbeatIntervalMs?: number;
  /** Redact secrets from tool results before sending them back to the model. Enabled for cloud providers. */
  redactSecrets?: boolean;
  /** Execution location metadata attached to every tool step and the final turn result. */
  location?: ExecutionLocationMeta;
}

/** The choice to ask for the internet only means something in a sandbox. */
function withoutNetwork(parameters: Record<string, unknown>): Record<string, unknown> {
  const { network: _network, ...properties } = parameters.properties as Record<string, unknown>;
  return { ...parameters, properties };
}

function buildToolSet(
  defs: OpenAiToolDefinition[],
  ctx: ToolExecutionContext,
  opts: { watchdog: IdleWatchdog; signal?: AbortSignal; aborted: (cause?: unknown) => ProviderError; redactSecrets?: boolean },
): ToolSet {
  const tools: ToolSet = {};
  const taken = new Set(defs.map((def) => def.function.name));
  for (const { function: { name, description, parameters: all } } of defs) {
    const parameters = name === "run_shell" && !isSandbox(ctx.computer?.kind) ? withoutNetwork(all) : all;
    // Only what the model sees is shorter. The tool runs, and is asked about, under its full name.
    const plain = ctx.mcpBridge?.plainNameOf(name);
    tools[plain && !taken.has(plain) ? plain : name] = dynamicTool({
      description,
      inputSchema: jsonSchema(parameters),
      execute: async (input, { toolCallId }) => {
        if (opts.signal?.aborted) throw opts.aborted();
        opts.watchdog.pause();
        try {
          const res = await executeLocalTool(ctx, toolCallId, name, input);
          return opts.redactSecrets ? redactToolOutputForCloud(res.output) : res.output;
        } finally {
          opts.watchdog.resume();
        }
      },
    });
  }
  return tools;
}

/** The same step with the same outcome this many times in a row is a circle. Fewer can be an honest wait for a slow build. */
const SAME_STEPS = 10;

/** Whether the last steps were all the same: the same tools, with the same input and the same answers. */
export function goesInCircles(steps: ReadonlyArray<{ toolCalls: ReadonlyArray<{ toolName: string; input?: unknown }>; toolResults: ReadonlyArray<{ output?: unknown }> }>): boolean {
  if (steps.length < SAME_STEPS) return false;
  const [first, ...rest] = steps.slice(-SAME_STEPS).map((step) =>
    step.toolCalls.length > 0 ? JSON.stringify([step.toolCalls.map((c) => [c.toolName, c.input]), step.toolResults.map((r) => r.output)]) : undefined);
  return first !== undefined && rest.every((step) => step === first);
}

/** Runs one multi-step streaming turn on top of Vercel AI SDK `streamText` with `PermissionGate`, `ActiveToolTracker`, and cloud DLP. */
export async function runToolLoop(opts: ToolLoopOptions): Promise<ProviderTurnResult> {
  const start = Date.now();
  const { provider, model, req, callbacks = {}, idleTimeoutMs = DEFAULT_STREAM_IDLE_TIMEOUT_MS, location } = opts;
  const { onRememberPreference, onProposeRule, onRecallMemory, onSearchConversation, onForgetMemory } = callbacks as ExtendedTurnCallbacks;
  const useTools = req.enableTools !== false;
  const maxRounds = Math.max(1, req.maxToolRounds ?? DEFAULT_MAX_TOOL_ROUNDS);
  const aborted = (cause?: unknown) => new ProviderError(`${provider} turn aborted`, { code: "aborted", provider, retryable: false, cause });
  if (req.signal?.aborted) throw aborted();

  const allowedMcp = filterMcpServersForPrivacy(req.mcpServers, req.privacyTier);
  const taggedCallbacks: ProviderTurnCallbacks = location
    ? {
        ...callbacks,
        onToolCall: callbacks.onToolCall ? (info) => callbacks.onToolCall!({ ...location, ...info }) : undefined,
        onToolResult: callbacks.onToolResult ? (info) => callbacks.onToolResult!({ ...location, ...info }) : undefined,
      }
    : callbacks;
  const wallEnforced = isSandbox(req.computer?.kind);
  const gate = new PermissionGate({ ...req, provider, wallEnforced, callbacks: taggedCallbacks });
  let repoPolicy = null;
  try { repoPolicy = (req.policyRoot ? loadRepoPolicy(req.policyRoot, req.policyApprovals) : null) ?? loadRepoPolicy(req.projectPath, req.policyApprovals); } catch { /* PermissionGate denies every tool call when policy is malformed. */ }
  const effMode = effectiveMode(req.permissionMode, repoPolicy);
  const mcpWallNetwork: "none" | "ask" | "full" =
    req.privacyTier === "strict_local" ? "none" : effMode === "full_auto" ? "full" : "ask";
  let mcpBridge: McpToolBridge | undefined;
  if (useTools && allowedMcp.length > 0) {
    // Loaded only when a turn has MCP servers, so a plain chat does not pay for it.
    mcpBridge = await (await import("./mcp-client.js")).McpToolBridge.connect(allowedMcp, {
      signal: req.signal,
      wall: {
        projectPath: req.projectPath,
        policy: {
          ...wallRulesFromPolicy(repoPolicy),
          network: mcpWallNetwork,
          allowedHosts: gate.approvedHosts,
          onNetworkRequest: (r) => gate.authorizeNetworkHost(r),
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
      },
    }).catch((err: unknown) => { throw req.signal?.aborted ? aborted(err) : err; });
  }

  const reply = new ReplyText(callbacks.onDelta);
  const used = { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0 };
  let stopReason: string | undefined, lastFinishReason: string | undefined, stepCount = 0, circling = false;

  const stalled = new AbortController();
  const watchdog = new IdleWatchdog(idleTimeoutMs, () => stalled.abort());
  const signal = req.signal ? AbortSignal.any([req.signal, stalled.signal]) : stalled.signal;

  try {
    const memory = { onRememberPreference, onProposeRule, onRecallMemory, onSearchConversation, onForgetMemory };
    const ctx: ToolExecutionContext = {
      ...req, ...memory, provider, wallEnforced, gate,
      ...(opts.redactSecrets ? { redactToolOutput: true } : {}),
      callbacks: taggedCallbacks,
      ...(mcpBridge ? { mcpBridge } : {}),
      ...(opts.heartbeatIntervalMs !== undefined ? { heartbeatIntervalMs: opts.heartbeatIntervalMs } : {}),
    };
    const tools = useTools
      ? buildToolSet([...(req.builtInTools === false ? [] : localToolsFor(memory)), ...(mcpBridge?.listOpenAiTools() ?? [])], ctx, { watchdog, signal: req.signal, aborted, redactSecrets: opts.redactSecrets })
      : undefined;

    let streamError: unknown;
    watchdog.touch();
    const result = streamText({
      model, messages: opts.messages, maxRetries: opts.maxRetries ?? DEFAULT_MAX_RETRIES, abortSignal: signal,
      ...(opts.system ? { system: opts.system } : {}),
      ...(tools ? { tools, toolCallConcurrency: 1, stopWhen: [stepCountIs(maxRounds), ({ steps }) => (circling = goesInCircles(steps))] } : {}),
      ...(req.maxTokens ? { maxOutputTokens: req.maxTokens } : {}),
      ...(req.temperature != null ? { temperature: req.temperature } : {}),
      onError: ({ error }) => { streamError ??= error; },
    });

    for await (const part of result.fullStream) {
      watchdog.touch();
      switch (part.type) {
        case "text-delta": if (part.text) reply.add(part.text); break;
        case "reasoning-delta": if (part.text) callbacks.onThinking?.(part.text); break;
        case "finish-step":
          stepCount++;
          lastFinishReason = part.finishReason;
          used.inputTokens += part.usage.inputTokens ?? 0;
          used.outputTokens += part.usage.outputTokens ?? 0;
          used.cachedInputTokens += part.usage.inputTokenDetails?.cacheReadTokens ?? 0;
          callbacks.onUsage?.({ ...used });
          stopReason = part.rawFinishReason ?? part.finishReason ?? stopReason;
          if (part.finishReason === "tool-calls") reply.pause();
          break;
        case "error": throw part.error;
        case "abort": throw aborted();
      }
    }

    if (streamError !== undefined) throw streamError;
    signal.throwIfAborted();

    if (circling) stopReason = "repeated_step";
    else if (useTools && stepCount >= maxRounds && lastFinishReason === "tool-calls") stopReason = "max_tool_rounds";
    reply.end([stopReason, lastFinishReason], mcpBridge?.failed);
  } catch (err) {
    if (InvalidResponseDataError.isInstance(err) && /ended without a finish reason/i.test(err.message) && reply.text.length > 0 && !req.signal?.aborted && !watchdog.didTimeout) {
      stopReason ??= "stop";
    } else if (watchdog.didTimeout) {
      throw new ProviderError(`${location?.providerLabel ?? provider} said nothing for ${Math.max(1, Math.round(idleTimeoutMs / 60_000))} minutes, so it was stopped. Its work so far is kept. Send a message to go on.`, { code: "network_error", provider, retryable: true, cause: err });
    } else if (req.signal?.aborted) {
      throw aborted(err);
    } else {
      throw toProviderError(provider, err, location?.providerLabel, location?.executionLocation === "local") ?? err;
    }
  } finally {
    watchdog.clear();
    const closed = mcpBridge?.close(req.signal?.aborted);
    // Its servers can take seconds to end. Only Windows needs them gone, see `terminateProcessGroup`.
    if (!req.signal?.aborted || process.platform === "win32") await closed;
  }

  return {
    provider, model: req.pin.model, text: reply.text, ...used,
    ...(stopReason ? { stopReason } : {}),
    durationMs: Date.now() - start, ...location,
  };
}
