import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import type { ModelMessage } from "ai";
import {
  endpointHostname, isLoopbackUrl, isOfficialVeniceEndpoint, PrivacyViolationError, ProviderError, resolveExecutionLocation,
  type BillingKind, type ExecutionLocationMeta, type ProviderAdapter, type ProviderCapabilities, type ProviderId,
  type ProviderStatus, type ProviderTurnCallbacks, type ProviderTurnRequest, type ProviderTurnResult,
} from "@dranz-oss/protocol";
import { MAX_INSTRUCTIONS_BYTES, repositoryInstructions } from "./adapters/codex-repository.js";
import { allowedImageRoots, readableImages, readImageFileSafe } from "./copy-paths.js";
import type { ModelListResult } from "./model-list.js";
import { scrubTurnRequestForCloud, shouldRedactForCloud } from "./prompt.js";
import { DEFAULT_MAX_RETRIES, httpStatusToProviderError, runToolLoop, toProviderError } from "./tool-loop.js";

export { DEFAULT_MAX_RETRIES, httpStatusToProviderError, isLoopbackUrl, toProviderError };

export interface OpenAiToolLoopOptions {
  provider: ProviderId;
  /** The server's `/chat/completions` address (fallback when `baseURL` is omitted). */
  endpointUrl?: string;
  /** Base OpenAI-compatible API URL (used instead of `endpointUrl` when set). */
  baseURL?: string;
  headers?: Record<string, string>;
  extraBody?: Record<string, unknown>;
  includeStreamUsage?: boolean;
  req: ProviderTurnRequest;
  callbacks?: ProviderTurnCallbacks;
  /** Tries again after a rate limit, a server error or a lost connection. Defaults to 2. */
  maxRetries?: number;
  idleTimeoutMs?: number;
  heartbeatIntervalMs?: number;
  /** Redact secrets from tool outputs before sending them to a cloud server. */
  redactSecrets?: boolean;
  /** When true, refuse any non-loopback HTTP request at the transport layer. */
  localOnly?: boolean;
  /** Maps `req.pin.effort` to the server's `reasoning_effort` value. */
  effortMapper?: (effort: string) => string | undefined;
  /** Explicit execution location metadata for this server. */
  location?: ExecutionLocationMeta;
}

/** Enforces local-only zero-network guarantee at the HTTP transport layer. */
export function assertLoopbackUrl(rawUrl: string, provider: ProviderId): void {
  if (isLoopbackUrl(rawUrl)) return;
  const host = endpointHostname(rawUrl) ?? rawUrl;
  throw new ProviderError(
    `Blocked outbound request to "${host}": this thread is set to Local only and may not leave this computer.`,
    { code: "network_error", provider, retryable: false },
  );
}

/** Shared capabilities declaration for OpenAI-compatible HTTP adapters. */
export function httpCapabilities(opts: { billingKind: BillingKind; maxContextTokens: number; zeroNetwork?: boolean }): ProviderCapabilities {
  return {
    streaming: true, vision: true, tools: true, mcp: true, sessions: false,
    maxContextTokens: opts.maxContextTokens, billingKind: opts.billingKind,
    ...(opts.zeroNetwork !== undefined ? { zeroNetwork: opts.zeroNetwork } : {}),
  };
}

/** Shared capabilities declaration for local-first HTTP servers (Ollama, LM Studio). */
export const localHttpCapabilities = (endpoint: string): ProviderCapabilities =>
  httpCapabilities({ billingKind: "local_free", maxContextTokens: 64_000, zeroNetwork: isLoopbackUrl(endpoint) });

/** Builds a `ProviderStatus` from a fetched model list for an HTTP adapter. */
export function buildHttpProbeStatus(
  adapter: Pick<ProviderAdapter, "id" | "label" | "capabilities">,
  list: ModelListResult,
  opts: { endpoint: string; isCustomEndpoint?: boolean; reason?: string },
): ProviderStatus {
  const reason = opts.reason ?? list.modelsError;
  return {
    id: adapter.id, label: adapter.label, available: !reason, billingKind: adapter.capabilities.billingKind,
    endpoint: opts.endpoint, catalogCount: list.models.length, capabilities: adapter.capabilities, ...list,
    ...(opts.isCustomEndpoint !== undefined ? { isCustomEndpoint: opts.isCustomEndpoint } : {}),
    ...(reason ? { reason } : {}),
  };
}

/** Runs one scrubbed turn for an OpenAI-compatible HTTP adapter with execution location tagging. */
export function runHttpAdapterTurn(
  adapter: Pick<ProviderAdapter, "id" | "label" | "capabilities">,
  opts: Omit<OpenAiToolLoopOptions, "provider" | "endpointUrl" | "localOnly" | "redactSecrets" | "location"> & {
    baseURL: string; endpoint?: string; isCustomEndpoint?: boolean;
    /** Where the chosen model really runs, when that is not on this server. */
    remoteHost?: string;
  },
): Promise<ProviderTurnResult> {
  const { endpoint, isCustomEndpoint, remoteHost, ...loopOpts } = opts;
  const tier = opts.req.privacyTier;
  const checkUrl = endpoint ?? opts.baseURL;
  if (tier === "strict_local") {
    assertLoopbackUrl(checkUrl, adapter.id);
    if (remoteHost) {
      throw new PrivacyViolationError(tier, adapter.id);
    }
  } else if (tier === "venice_plus_local") {
    const allowedLocal = isLoopbackUrl(checkUrl) && !remoteHost;
    const allowedVenice =
      adapter.id === "venice" &&
      !isCustomEndpoint &&
      !remoteHost &&
      (isOfficialVeniceEndpoint(checkUrl) || isLoopbackUrl(checkUrl));
    if (!allowedLocal && !allowedVenice) {
      throw new PrivacyViolationError(tier, adapter.id);
    }
  }
  const redact = shouldRedactForCloud(adapter.capabilities) || remoteHost !== undefined;
  return runOpenAiCompatibleToolLoop({
    ...loopOpts,
    provider: adapter.id,
    localOnly: opts.req.privacyTier === "strict_local",
    redactSecrets: redact,
    location: resolveExecutionLocation(adapter.id, {
      label: adapter.label, endpoint: endpoint ?? opts.baseURL, zeroNetwork: adapter.capabilities.zeroNetwork,
      ...(isCustomEndpoint !== undefined ? { isCustomEndpoint } : {}),
      ...(remoteHost !== undefined ? { remoteHost } : {}),
    }),
    req: scrubTurnRequestForCloud(withProjectInstructions(opts.req, adapter.capabilities.maxContextTokens), redact),
  });
}

/** Adds what the project says to every agent. Its size stays under a quarter of a small model's window, at about 4 characters a token. */
function withProjectInstructions(req: ProviderTurnRequest, contextTokens: number): ProviderTurnRequest {
  if (req.enableTools === false) return req;
  const instructions = repositoryInstructions(req.projectPath, { names: ["AGENTS.override.md", "AGENTS.md", "CLAUDE.md"], maxBytes: Math.min(MAX_INSTRUCTIONS_BYTES, contextTokens) });
  return instructions ? { ...req, systemPrompt: [req.systemPrompt, instructions].filter(Boolean).join("\n\n") } : req;
}

function buildMessages(req: ProviderTurnRequest): { system?: string; messages: ModelMessage[] } {
  const messages: ModelMessage[] = (req.history ?? []).map((t) => ({ role: t.role === "user" ? "user" : "assistant", content: t.content }));
  const userText = req.turnContext ? `${req.turnContext}\n\n${req.prompt}` : req.prompt;
  const images = readableImages(req.artifacts, allowedImageRoots(req.projectPath, req.copyOf ? [req.copyOf] : []));
  messages.push({
    role: "user",
    content: images.length === 0
      ? userText
      : [{ type: "text", text: userText }, ...images.map((a) => ({ type: "image" as const, image: readImageFileSafe(a.localPath), mediaType: a.mimeType }))],
  });
  return { ...(req.systemPrompt ? { system: req.systemPrompt } : {}), messages };
}

const cleanHeaders = (headers: Record<string, string>): Record<string, string> =>
  Object.fromEntries(Object.entries(headers).filter(([k, v]) => !/^content-type$/i.test(k) && (!/^authorization$/i.test(k) || v.trim() !== "")));

/** Runs one turn on any OpenAI-compatible server (Ollama, LM Studio, Venice, OpenRouter, vLLM, etc.) via Vercel AI SDK. */
export async function runOpenAiCompatibleToolLoop(opts: OpenAiToolLoopOptions): Promise<ProviderTurnResult> {
  const { provider, req } = opts;
  const rawBase = opts.baseURL ?? opts.endpointUrl?.trim().replace(/\/+$/, "").replace(/\/chat\/completions$/, "");
  if (!rawBase) throw new Error("Either baseURL or endpointUrl is required.");
  const baseURL = rawBase.replace(/\/+$/, "");
  const enforceLocalOnly = Boolean(opts.localOnly || req.privacyTier === "strict_local");
  if (enforceLocalOnly) assertLoopbackUrl(baseURL, provider);

  let sendStreamUsage = opts.includeStreamUsage ?? opts.extraBody?.stream_options !== false;
  const location = opts.location ?? resolveExecutionLocation(provider, { endpoint: baseURL, zeroNetwork: enforceLocalOnly ? true : undefined });

  const doFetch = async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1], urlForMsg = baseURL): Promise<Response> => {
    const reqInit: RequestInit | undefined = enforceLocalOnly ? { ...init, redirect: "error" } : init;
    try {
      return await globalThis.fetch(input, reqInit);
    } catch (err) {
      if (enforceLocalOnly) {
        const msg = err instanceof Error ? `${err.message} ${err.cause instanceof Error ? err.cause.message : ""}` : String(err);
        if (/redirect/i.test(msg)) {
          const host = endpointHostname(urlForMsg) ?? urlForMsg;
          throw new ProviderError(
            `Blocked redirect from "${host}": this thread is set to Local only and may not follow redirects.`,
            { code: "network_error", provider, retryable: false, cause: err },
          );
        }
      }
      // A server on this computer that is not running does not start in the next seconds, so the person hears of it at once.
      throw (isLoopbackUrl(urlForMsg) && !init?.signal?.aborted && toProviderError(provider, err, location.providerLabel, true)) || err;
    }
  };

  const guardedFetch: typeof fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (enforceLocalOnly) assertLoopbackUrl(url, provider);
    const res = await doFetch(input, init, url);
    // Some servers refuse `stream_options` outright with HTTP 400. Retry once without it; only token counts are lost.
    if (sendStreamUsage && res.status === 400 && typeof init?.body === "string") {
      const text = await res.text();
      if (/stream_options/i.test(text)) {
        sendStreamUsage = false;
        try {
          const parsed = JSON.parse(init.body) as Record<string, unknown>;
          delete parsed.stream_options;
          return doFetch(input, { ...init, body: JSON.stringify(parsed) }, url);
        } catch {
          return new Response(text, { status: res.status, statusText: res.statusText, headers: res.headers });
        }
      }
      return new Response(text, { status: res.status, statusText: res.statusText, headers: res.headers });
    }
    return res;
  };

  const compat = createOpenAICompatible({
    name: provider,
    baseURL,
    headers: cleanHeaders(opts.headers ?? {}),
    includeUsage: sendStreamUsage,
    fetch: guardedFetch,
    transformRequestBody: (body) => {
      const { stream_options: _streamOptions, ...extra } = opts.extraBody ?? {};
      const effort = req.pin.effort ? (opts.effortMapper ? opts.effortMapper(req.pin.effort) : req.pin.effort) : undefined;
      const next: Record<string, unknown> = {
        ...body,
        ...(effort !== undefined ? { reasoning_effort: effort } : {}),
        ...extra,
      };
      if (!sendStreamUsage) delete next.stream_options;
      return next;
    },
  });

  const { system, messages } = buildMessages(req);
  return runToolLoop({
    provider, model: compat.chatModel(req.pin.model), ...(system ? { system } : {}), messages, req,
    callbacks: opts.callbacks, maxRetries: opts.maxRetries, idleTimeoutMs: opts.idleTimeoutMs,
    heartbeatIntervalMs: opts.heartbeatIntervalMs, redactSecrets: opts.redactSecrets, location,
  });
}
