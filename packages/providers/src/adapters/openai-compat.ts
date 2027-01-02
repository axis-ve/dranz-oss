import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { redactSecrets } from "@dranz-oss/handoff/context";
import { generateImage } from "ai";
import { imageTypeOf } from "../images.js";
import { modelKey } from "../model-keys.js";
import {
  endpointHostname, isOfficialVeniceEndpoint, ProviderError, ProviderIdSchema, type BillingKind, type ImageModelInfo, type ImageSupport, type MadeImage, type MakeImageRequest, type ProviderAdapter, type ProviderCapabilities,
  type ProviderId, type ProviderModelInfo, type ProviderStatus, type ProviderTurnCallbacks, type ProviderTurnRequest,
  type ProviderTurnResult,
} from "@dranz-oss/protocol";
import { ASSUMED_CONTEXT_TOKENS, LiveModelList, namedEfforts, readJson, withoutUnset, type ReadJsonOptions } from "../model-list.js";
import { buildHttpProbeStatus, httpCapabilities, isLoopbackUrl, runHttpAdapterTurn, toProviderError } from "../openai-loop.js";
import { TtlCache } from "../ttl-cache.js";

/** Options for `OpenAiCompatibleAdapter`. */
export interface OpenAiCompatibleAdapterOptions {
  /** Registered provider id (defaults to "venice" only for official api.venice.ai, "lmstudio" for local loopback, else a slug from providerLabel or hostname). */
  id?: ProviderId;
  /** Human-readable provider label (defaults to the server hostname or "OpenAI-Compatible", never "Venice"). */
  providerLabel?: string;
  /** Base URL for the OpenAI-compatible API (e.g. "https://openrouter.ai/api/v1" or "http://127.0.0.1:8000/v1"). */
  baseUrl: string;
  /** Optional API key string or lazy getter (omitted when connecting to keyless local servers). */
  apiKey?: string | (() => string | undefined);
  /** The model the person chose for this endpoint. Marked as the default when the server lists it. */
  defaultModel?: string;
  /** Billing classification (defaults to "local_free" for loopback URLs, "api_metered" otherwise). */
  billingKind?: BillingKind;
  /** Extra HTTP headers sent on /models and /chat/completions requests. */
  extraHeaders?: Record<string, string>;
  /** Extra JSON fields merged into /chat/completions request bodies. */
  extraBody?: Record<string, unknown>;
  /** Context size used to budget handoffs. Models show only what the server reports. */
  maxContextTokens?: number;
  /** Whether to send `stream_options: { include_usage: true }` (defaults to true). */
  includeStreamUsage?: boolean;
  /** Probe timeout in milliseconds for GET /models (defaults to 5000). */
  probeTimeoutMs?: number;
  /** Stream idle timeout in milliseconds. */
  idleTimeoutMs?: number;
  /** Tries again after a rate limit, a server error or a lost connection. Defaults to 2. */
  maxRetries?: number;
}

interface RawOpenAiModel {
  id?: string; name?: string; description?: string; created?: number; context_length?: number | null; max_model_len?: number | null;
  architecture?: { modality?: string; input_modalities?: string[]; output_modalities?: string[] };
  supported_parameters?: string[];
  reasoning?: { supported_efforts?: string[] | null; default_effort?: string | null };
  pricing?: { prompt?: string | number; completion?: string | number; input_cache_read?: string | number; request?: string | number };
}

function parsePerMillionPrice(raw: string | number | undefined): number | undefined {
  if (raw === undefined || raw === null || raw === "") return undefined;
  const perToken = Number(raw);
  // Prices arrive per token, so round away the float noise that scaling them up adds.
  return Number.isFinite(perToken) && perToken >= 0 ? Math.round(perToken * 1e12) / 1e6 : undefined;
}

/** Reads a model list in OpenAI's format. */
export function parseOpenAiModels(raw: unknown, chosen?: string): ProviderModelInfo[] {
  const list = Array.isArray(raw) ? (raw as RawOpenAiModel[]) : (raw as { data?: RawOpenAiModel[] } | null)?.data;
  if (!Array.isArray(list)) throw new Error("The server did not answer with a model list.");
  return list.flatMap((m) => {
    if (typeof m?.id !== "string" || !m.id || m.architecture?.output_modalities?.includes("text") === false) return [];
    // A fee per request cannot be told from token counts, so such a model has no usable price.
    const price = Number(m.pricing?.request ?? 0) > 0 ? undefined : m.pricing;
    const inputs = m.architecture?.input_modalities ?? m.architecture?.modality?.split("->")[0]?.split("+");
    // Listed strongest first; people read them from light to heavy.
    const efforts = [...(m.reasoning?.supported_efforts ?? [])].reverse();
    return withoutUnset({
      id: m.id, label: m.name?.trim() || m.id, description: m.description || undefined, isDefault: m.id === chosen || undefined,
      // Servers without a catalog put the time of the request here, so only trust it next to a real one.
      releasedAt: m.architecture && m.created ? new Date(m.created * 1000).toISOString().slice(0, 10) : undefined,
      vision: inputs?.includes("image"), reasoning: m.reasoning ? true : undefined, tools: m.supported_parameters?.includes("tools"),
      efforts: efforts.length > 0 ? namedEfforts(efforts) : undefined, defaultEffort: m.reasoning?.default_effort ?? undefined,
      maxContextTokens: m.context_length || m.max_model_len || undefined,
      inputPricePerMillionUsd: parsePerMillionPrice(price?.prompt),
      cachedInputPricePerMillionUsd: parsePerMillionPrice(price?.input_cache_read),
      outputPricePerMillionUsd: parsePerMillionPrice(price?.completion),
    });
  });
}

/**
 * The models that make pictures, out of a list in OpenAI's format. OpenAI and Google give no kind with a model, only
 * a name with "image" in it. Servers that do say what comes out make pictures in a conversation, not here.
 */
export function parseOpenAiImageModels(raw: unknown): ImageModelInfo[] {
  const list = (raw as { data?: RawOpenAiModel[] } | null)?.data ?? [];
  return list.flatMap((m) => {
    if (typeof m?.id !== "string" || m.architecture || !/image/i.test(m.id)) return [];
    const id = m.id.replace(/^models\//, "");
    return [{ id, label: m.name?.trim() || id }];
  });
}

/** Reads GET {baseUrl}/models. Rejects with a plain reason that never contains the key. */
export async function readOpenAiModels(baseUrl: string, { chosen, ...read }: ReadJsonOptions & { chosen?: string }): Promise<ProviderModelInfo[]> {
  return parseOpenAiModels(await readJson(`${baseUrl.trim().replace(/\/+$/, "")}/models`, read), chosen);
}

function slugifyProviderId(raw: string | undefined): ProviderId | undefined {
  if (!raw) return undefined;
  const slug = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, "")
    .slice(0, 64);
  if (!slug || /\bvenice\b/i.test(slug)) return undefined;
  return ProviderIdSchema.safeParse(slug).success ? slug : undefined;
}

function defaultEndpointId(baseUrl: string, rawLabel: string | undefined, billingKind: BillingKind, loopback: boolean): ProviderId {
  if (isOfficialVeniceEndpoint(baseUrl)) return "venice";
  if (billingKind === "local_free" && loopback) return "lmstudio";
  const safeLabel = rawLabel && !/\bvenice\b/i.test(rawLabel) ? rawLabel : undefined;
  return slugifyProviderId(safeLabel) ?? slugifyProviderId(endpointHostname(baseUrl)) ?? "openai-compatible";
}

/**
 * Generic adapter for OpenAI-compatible servers (OpenRouter, Groq, Together, vLLM, SGLang, TGI, LiteLLM, custom gateways).
 * Carries its own configured name and hostname and NEVER claims Venice's identity or privacy badge unless targeting `api.venice.ai`.
 */
export class OpenAiCompatibleAdapter implements ProviderAdapter {
  readonly id: ProviderId;
  readonly label: string;
  readonly capabilities: ProviderCapabilities;
  readonly endpoint: string;
  readonly isCustomEndpoint: boolean;

  private readonly baseUrl: string;
  private readonly getApiKey: () => string | undefined;
  private readonly defaultModel?: string;
  private readonly extraHeaders: Record<string, string>;
  private readonly extraBody?: Record<string, unknown>;
  private readonly includeStreamUsage: boolean;
  private readonly probeTimeoutMs: number;
  private readonly idleTimeoutMs?: number;
  private readonly maxRetries?: number;
  private readonly customEndpoint: boolean;

  constructor(opts: OpenAiCompatibleAdapterOptions) {
    this.baseUrl = opts.baseUrl.trim().replace(/\/+$/, "");
    this.endpoint = this.baseUrl;
    const loopback = isLoopbackUrl(this.baseUrl);
    const billingKind: BillingKind = opts.billingKind ?? (loopback ? "local_free" : "api_metered");
    const rawLabel = opts.providerLabel?.trim();
    this.id = opts.id ?? defaultEndpointId(this.baseUrl, rawLabel, billingKind, loopback);
    this.customEndpoint = !isOfficialVeniceEndpoint(this.baseUrl);
    this.isCustomEndpoint = this.customEndpoint;
    // Custom servers must never masquerade under Venice's name or branding when not pointing at api.venice.ai.
    this.label = rawLabel && (!this.customEndpoint || !/\bvenice\b/i.test(rawLabel)) ? rawLabel : endpointHostname(this.baseUrl) || "OpenAI-Compatible";
    this.capabilities = httpCapabilities({
      billingKind, maxContextTokens: opts.maxContextTokens ?? ASSUMED_CONTEXT_TOKENS,
      ...(billingKind === "local_free" && loopback ? { zeroNetwork: true } : {}),
    });
    const configuredKey = opts.apiKey;
    if (typeof configuredKey === "string") modelKey(configuredKey);
    this.getApiKey = () => modelKey(typeof configuredKey === "function" ? configuredKey() : configuredKey);
    this.defaultModel = opts.defaultModel?.trim() || undefined;
    this.extraHeaders = { ...(opts.extraHeaders ?? {}) };
    this.extraBody = opts.extraBody;
    this.includeStreamUsage = opts.includeStreamUsage ?? true;
    this.probeTimeoutMs = opts.probeTimeoutMs ?? 5_000;
    this.idleTimeoutMs = opts.idleTimeoutMs;
    this.maxRetries = opts.maxRetries;
  }

  private buildHeaders(): Record<string, string> {
    const key = this.getApiKey()?.trim();
    return { ...this.extraHeaders, ...(key ? { Authorization: `Bearer ${key}` } : {}) };
  }

  private readonly models = new LiveModelList(() =>
    readOpenAiModels(this.baseUrl, {
      label: this.label, headers: this.buildHeaders(), timeoutMs: this.probeTimeoutMs,
      ...(this.defaultModel ? { chosen: this.defaultModel } : {}),
    }),
  );

  async probe(opts: { forceRefresh?: boolean } = {}): Promise<ProviderStatus> {
    // A local server's list changes whenever someone loads a model, so only remote ones are kept.
    const list = await this.models.get(opts.forceRefresh || this.capabilities.billingKind === "local_free");
    return buildHttpProbeStatus(this, list, { endpoint: this.baseUrl, isCustomEndpoint: this.customEndpoint });
  }

  private readonly images = new TtlCache<ImageSupport>(10 * 60_000);

  async imageSupport(opts: { forceRefresh?: boolean } = {}): Promise<ImageSupport> {
    const cached = opts.forceRefresh ? undefined : this.images.get();
    if (cached) return cached;
    try {
      const models = parseOpenAiImageModels(await readJson(`${this.baseUrl}/models`, { label: this.label, headers: this.buildHeaders(), timeoutMs: this.probeTimeoutMs }));
      if (models.length > 0) return this.images.set({ ready: true, models });
      return { ready: false, models, reason: `${this.label} lists no models that make images.` };
    } catch (err) {
      return { ready: false, models: [], reason: err instanceof Error ? err.message : String(err) };
    }
  }

  async makeImage(req: MakeImageRequest): Promise<MadeImage> {
    const model = req.model?.trim() || (await this.imageSupport()).models[0]?.id;
    if (!model) throw new ProviderError(`${this.label} lists no models that make images.`, { code: "model_unavailable", provider: this.id, retryable: false });
    const said = this.capabilities.zeroNetwork ? req.prompt : redactSecrets(req.prompt).text;
    const server = createOpenAICompatible({ name: this.id, baseURL: this.baseUrl, headers: this.buildHeaders(), fetch: (url, init) => fetch(url, { ...init, redirect: "error" }) });
    try {
      const { image } = await generateImage({
        model: server.imageModel(model),
        // Each model takes its own list of sizes, but all of them read.
        prompt: req.aspectRatio ? `${said}\n\nShape of the image: ${req.aspectRatio}.` : said,
        maxRetries: 1,
        ...(req.signal ? { abortSignal: req.signal } : {}),
      });
      const bytes = image.uint8Array;
      const mimeType = imageTypeOf(bytes);
      if (!mimeType) throw new ProviderError(`${this.label} sent something that is not an image.`, { code: "provider_error", provider: this.id, retryable: true });
      return { bytes, mimeType, model };
    } catch (err) {
      if (req.signal?.aborted) throw new ProviderError(`${this.label} was stopped.`, { code: "aborted", provider: this.id, retryable: false, cause: err });
      throw toProviderError(this.id, err, this.label) ?? err;
    }
  }

  runTurn(req: ProviderTurnRequest, callbacks: ProviderTurnCallbacks = {}): Promise<ProviderTurnResult> {
    return runHttpAdapterTurn(this, {
      baseURL: this.baseUrl, isCustomEndpoint: this.customEndpoint, headers: this.buildHeaders(),
      includeStreamUsage: this.includeStreamUsage, extraBody: this.extraBody, maxRetries: this.maxRetries, req, callbacks,
      ...(this.idleTimeoutMs !== undefined ? { idleTimeoutMs: this.idleTimeoutMs } : {}),
    });
  }
}
