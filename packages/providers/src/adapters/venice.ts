import { modelKey } from "../model-keys.js";
import { setTimeout as sleep } from "node:timers/promises";
import { redactSecrets } from "@dranz-oss/handoff/context";
import {
  ProviderError, type ImageSupport, type MadeImage, type MakeImageRequest, type ProviderAdapter, type ProviderCapabilities, type ProviderModelInfo, type ProviderStatus,
  type BalancePart, type ProviderBalance, type ProviderTurnCallbacks, type ProviderTurnRequest, type ProviderTurnResult,
} from "@dranz-oss/protocol";
import { z } from "zod";
import { ASSUMED_CONTEXT_TOKENS, HttpStatusError, LiveModelList, namedEfforts, readJson, withoutUnset } from "../model-list.js";
import { buildHttpProbeStatus, DEFAULT_MAX_RETRIES, httpCapabilities, httpStatusToProviderError, runHttpAdapterTurn, toProviderError } from "../openai-loop.js";
import { imageTypeOf } from "../images.js";
import { TtlCache } from "../ttl-cache.js";

const CATALOG_TTL_MS = 10 * 60_000;

/** Options for `VeniceAdapter`. */
export interface VeniceAdapterOptions {
  apiKey?: string | (() => string | undefined);
  baseUrl?: string;
  /** Tries again after a rate limit, a server error or a lost connection. Defaults to 2. */
  maxRetries?: number;
}

/** An image model Venice offers. */
export interface VeniceImageModelInfo {
  id: string;
  label: string;
  ratios?: string[];
  description?: string;
}

/** An image to make. */
export interface VeniceGenerateImageRequest {
  prompt: string;
  model?: string;
  aspectRatio?: string;
  format?: "webp" | "png";
  signal?: AbortSignal;
}

/** The images that were made. */
export interface VeniceGenerateImageResult {
  bytes: Buffer;
  mimeType: string;
  ext: "webp" | "png" | "jpg";
  model: string;
  seed?: number;
}

interface VenicePrices { input?: { usd?: number }; output?: { usd?: number }; cache_input?: { usd?: number }; }

interface RawVeniceModel {
  id?: string; type?: string; created?: number;
  model_spec?: {
    name?: string; description?: string; offline?: boolean; deprecation?: { date?: string };
    availableContextTokens?: number; traits?: string[];
    pricing?: VenicePrices & { extended?: VenicePrices & { context_token_threshold?: number } };
    capabilities?: {
      supportsVision?: boolean; supportsReasoning?: boolean; supportsFunctionCalling?: boolean;
      reasoningEffortOptions?: string[]; defaultReasoningEffort?: string;
    };
    constraints?: { aspectRatios?: string[] };
  };
}

/** Newest first, as Venice publishes them. */
function parseVeniceModels(raw: unknown): ProviderModelInfo[] {
  const list = (raw as { data?: RawVeniceModel[] } | null)?.data;
  if (!Array.isArray(list)) throw new Error("Venice did not answer with a model list.");
  return list
    .filter((m) => m?.id && (!m.type || m.type === "text") && m.model_spec?.offline !== true)
    .sort((a, b) => (b.created ?? 0) - (a.created ?? 0))
    .map((m) => {
      const spec = m.model_spec ?? {}, caps = spec.capabilities ?? {}, price = spec.pricing ?? {};
      const efforts = caps.reasoningEffortOptions ?? [];
      return withoutUnset({
        id: m.id!,
        label: spec.name?.trim() || m.id!,
        description: spec.description,
        isDefault: spec.traits?.includes("default") || undefined,
        older: spec.deprecation ? true : undefined,
        note: spec.deprecation?.date ? `Leaves Venice on ${spec.deprecation.date.slice(0, 10)}` : undefined,
        releasedAt: m.created ? new Date(m.created * 1000).toISOString().slice(0, 10) : undefined,
        vision: caps.supportsVision, reasoning: caps.supportsReasoning, tools: caps.supportsFunctionCalling,
        efforts: efforts.length > 0 ? namedEfforts(efforts) : undefined,
        defaultEffort: caps.defaultReasoningEffort,
        maxContextTokens: spec.availableContextTokens,
        inputPricePerMillionUsd: price.input?.usd,
        cachedInputPricePerMillionUsd: price.cache_input?.usd,
        outputPricePerMillionUsd: price.output?.usd,
        priceAppliesUpToTokens: price.extended?.context_token_threshold,
        traits: spec.traits,
      });
    });
}

const Amount = z.number().nullish().catch(undefined);
/** `/api_keys/rate_limits`: what this key may do, and until when. */
const KeyLimits = z.object({
  data: z.object({
    accessPermitted: z.boolean(),
    balances: z.object({ USD: Amount, DIEM: Amount, BUNDLED_CREDITS: Amount }).catch({}),
    keyExpiration: z.iso.datetime({ offset: true }).nullish().catch(undefined),
    nextEpochBegins: z.iso.datetime({ offset: true }).optional().catch(undefined),
  }),
});
/** `/billing/balance`: the account behind the key. Venice still calls it a beta, so nothing depends on it alone. */
const AccountBalance = z.object({
  canConsume: z.boolean(),
  balances: z.object({ earnedCredits: Amount }).catch({}),
  diemEpochAllocation: Amount,
});

async function fetchWithRetry(url: string, init: RequestInit, maxRetries: number, signal?: AbortSignal): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url, { ...init, signal });
    if (res.ok || (res.status !== 429 && res.status < 500) || attempt >= maxRetries) return res;
    const retryAfterSec = Number(res.headers.get("retry-after"));
    const delayMs = Number.isFinite(retryAfterSec) && retryAfterSec >= 0 ? Math.min(retryAfterSec * 1000, 5_000) : Math.min(250 * 2 ** attempt, 2_000);
    await sleep(delayMs, undefined, { signal });
  }
}

/** Runs turns, and makes images, with the Venice API via Vercel AI SDK. */
export class VeniceAdapter implements ProviderAdapter {
  readonly id = "venice" as const;
  readonly label = "Venice";
  readonly capabilities: ProviderCapabilities = httpCapabilities({ billingKind: "api_metered", maxContextTokens: ASSUMED_CONTEXT_TOKENS });

  private readonly getApiKey: () => string | undefined;
  readonly endpoint: string;
  private readonly baseUrl: string;
  private readonly maxRetries: number;
  private readonly models = new LiveModelList(() => this.readModels());
  private checkedKey?: string;
  private keyProblem?: string;
  private readonly imageCatalogCache = new TtlCache<VeniceImageModelInfo[]>(CATALOG_TTL_MS);

  constructor(opts: VeniceAdapterOptions = {}) {
    const configuredKey = opts.apiKey;
    if (typeof configuredKey === "string") modelKey(configuredKey);
    this.getApiKey = () => modelKey(typeof configuredKey === "function" ? configuredKey() : (configuredKey ?? process.env.VENICE_API_KEY));
    this.baseUrl = (opts.baseUrl ?? "https://api.venice.ai/api/v1").replace(/\/+$/, "");
    this.endpoint = this.baseUrl;
    this.maxRetries = opts.maxRetries ?? DEFAULT_MAX_RETRIES;
  }

  /** The list is public, and Venice gives it to a wrong key too. So the key is checked where only a right one gets an answer. */
  private async readModels(): Promise<ProviderModelInfo[]> {
    const key = this.getApiKey()?.trim();
    this.checkedKey = key;
    this.keyProblem = key ? undefined : "No Venice API key configured";
    const [raw, refused] = await Promise.all([
      readJson(`${this.baseUrl}/models?type=text`, { label: "Venice" }),
      // Out of reach or out of order says nothing about the key.
      key ? this.ask("/api_keys/rate_limits", key).then(() => false, (err) => err instanceof HttpStatusError && (err.status === 401 || err.status === 403)) : false,
    ]);
    if (refused) this.keyProblem = "Venice API key was rejected";
    const models = parseVeniceModels(raw);
    if (models.length === 0) throw new Error("Venice did not list any models.");
    return models;
  }

  async probe(opts: { forceRefresh?: boolean } = {}): Promise<ProviderStatus> {
    const list = await this.models.get(opts.forceRefresh || this.getApiKey()?.trim() !== this.checkedKey);
    return buildHttpProbeStatus(this, list, { endpoint: this.baseUrl, isCustomEndpoint: false, reason: this.keyProblem });
  }

  private ask(path: string, key: string): Promise<unknown> {
    return readJson(`${this.baseUrl}${path}`, { label: "Venice", headers: { Authorization: `Bearer ${key}` } });
  }

  /** The dollars, DIEM and credits left, whether the key may spend them, and when it ends. */
  async balance(): Promise<ProviderBalance | undefined> {
    const key = this.getApiKey()?.trim();
    if (!key) return undefined;
    const [limits, account] = await Promise.all([
      this.ask("/api_keys/rate_limits", key).then((raw) => KeyLimits.parse(raw).data),
      this.ask("/billing/balance", key).then((raw) => AccountBalance.safeParse(raw).data, () => undefined),
    ]);
    const { USD: usd, DIEM: diem, BUNDLED_CREDITS: bundled } = limits.balances;
    const daily = account?.diemEpochAllocation || undefined, earned = account?.balances.earnedCredits;
    const parts: BalancePart[] = [{ label: "Balance", left: usd ?? 0 }];
    if (diem || daily) parts.push({ label: "DIEM", unit: "DIEM", left: diem ?? 0, ...(daily ? { of: daily, refillsAt: limits.nextEpochBegins } : {}) });
    if (bundled) parts.push({ label: "Included credits", left: bundled });
    if (earned) parts.push({ label: "Earned credits", left: earned });
    return {
      canSpend: limits.accessPermitted && (account?.canConsume ?? parts.some(({ left }) => left > 0)),
      parts,
      ...(limits.keyExpiration === undefined ? {} : { keyExpiresAt: limits.keyExpiration }),
    };
  }

  async listImageModels(opts: { forceRefresh?: boolean } = {}): Promise<VeniceImageModelInfo[]> {
    const cached = !opts.forceRefresh ? this.imageCatalogCache.get() : undefined;
    if (cached) return cached;
    const res = await fetch(`${this.baseUrl}/models?type=image`, { signal: AbortSignal.timeout(6_000) });
    if (!res.ok) return this.imageCatalogCache.peek() ?? [];
    const body = (await res.json()) as { data?: RawVeniceModel[] };
    const models = (body.data ?? []).flatMap((e): VeniceImageModelInfo[] =>
      e?.id && e.model_spec?.offline !== true
        ? [{ id: e.id, label: e.model_spec?.name?.trim() || e.id, ratios: e.model_spec?.constraints?.aspectRatios, description: e.model_spec?.description }]
        : [],
    );
    if (models.length > 0) this.imageCatalogCache.set(models);
    return models;
  }

  async imageSupport(opts: { forceRefresh?: boolean } = {}): Promise<ImageSupport> {
    if (!this.getApiKey()?.trim()) return { ready: false, models: [], reason: "Add a Venice key." };
    const models = await this.listImageModels(opts).catch(() => []);
    return models.length > 0 ? { ready: true, models } : { ready: false, models, reason: "Venice did not list its image models. Try again in a moment." };
  }

  async makeImage(req: MakeImageRequest): Promise<MadeImage> {
    const { bytes, mimeType, model } = await this.generateImage(req);
    return { bytes, mimeType, model };
  }

  async generateImage(req: VeniceGenerateImageRequest): Promise<VeniceGenerateImageResult> {
    const key = this.getApiKey()?.trim();
    if (!key) {
      throw new ProviderError("Venice API key is missing. Configure a Venice API key to generate images.", {
        code: "auth_failed",
        provider: this.id,
        retryable: false,
      });
    }
    const model = req.model?.trim() || (await this.listImageModels())[0]?.id;
    if (!model) {
      throw new ProviderError("Venice did not list any image models. Try again in a moment.", {
        code: "model_unavailable",
        provider: this.id,
        retryable: true,
      });
    }
    const format = req.format ?? "webp";
    const body: Record<string, unknown> = {
      model,
      prompt: redactSecrets(req.prompt).text.slice(0, 2000),
      format,
      return_binary: false,
      hide_watermark: true,
      ...(req.aspectRatio ? { aspect_ratio: req.aspectRatio } : {}),
    };

    const res = await fetchWithRetry(
      `${this.baseUrl}/image/generate`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${key}`,
        },
        body: JSON.stringify(body),
      },
      this.maxRetries,
      req.signal,
    ).catch((err: unknown) => {
      if (req.signal?.aborted) {
        throw new ProviderError("Venice request aborted", { code: "aborted", provider: this.id, retryable: false, cause: err });
      }
      throw toProviderError(this.id, err, this.label) ?? err;
    });

    if (!res.ok) {
      throw httpStatusToProviderError(this.id, res.status, await res.text().catch(() => ""), { label: this.label });
    }

    if (res.headers.get("x-venice-is-content-violation") === "true") {
      throw new ProviderError("Venice content filter refused this image prompt.", {
        code: "provider_error",
        provider: this.id,
        retryable: false,
      });
    }
    const contentType = res.headers.get("content-type") ?? "";
    let bytes: Buffer;
    let seed: number | undefined;
    if (!contentType.includes("json")) {
      bytes = Buffer.from(await res.arrayBuffer());
    } else {
      const json = (await res.json()) as {
        images?: string[];
        image?: string;
        data?: Array<{ b64_json?: string }>;
        request?: { seed?: number };
      };
      const encoded = json.images?.[0] ?? json.image ?? json.data?.[0]?.b64_json;
      if (!encoded) {
        throw new ProviderError("Venice returned no image data.", {
          code: "provider_error",
          provider: this.id,
          retryable: false,
        });
      }
      bytes = Buffer.from(encoded.replace(/^data:image\/[a-z]+;base64,/, ""), "base64");
      if (typeof json.request?.seed === "number") seed = json.request.seed;
    }

    const mimeType = imageTypeOf(bytes) ?? "image/webp";
    const ext = mimeType === "image/png" ? "png" : mimeType === "image/jpeg" ? "jpg" : "webp";
    return { bytes, mimeType, ext, model, ...(seed != null ? { seed } : {}) };
  }

  async runTurn(req: ProviderTurnRequest, callbacks: ProviderTurnCallbacks = {}): Promise<ProviderTurnResult> {
    if (req.privacyTier === "strict_local") {
      throw new ProviderError("Venice is blocked on a Local only thread.", { code: "network_error", provider: this.id, retryable: false });
    }
    const key = this.getApiKey()?.trim();
    if (!key) {
      throw new ProviderError("Venice API key is missing. Configure a Venice API key to use Venice.", { code: "auth_failed", provider: this.id, retryable: false });
    }
    return runHttpAdapterTurn(this, {
      baseURL: this.baseUrl, isCustomEndpoint: false, headers: { Authorization: `Bearer ${key}` },
      extraBody: { venice_parameters: { include_venice_system_prompt: false } },
      req, callbacks, maxRetries: this.maxRetries,
    });
  }
}
