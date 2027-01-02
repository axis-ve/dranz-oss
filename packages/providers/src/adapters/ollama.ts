import {
  ProviderError,
  remoteHostOf,
  type ProviderAdapter,
  type ProviderCapabilities,
  type ProviderModelInfo,
  type ProviderStatus,
  type ProviderTurnCallbacks,
  type ProviderTurnRequest,
  type ProviderTurnResult,
} from "@dranz-oss/protocol";
import { LiveModelList, namedEfforts, readJson, withoutUnset } from "../model-list.js";
import {
  assertLoopbackUrl,
  buildHttpProbeStatus,
  localHttpCapabilities,
  runHttpAdapterTurn,
} from "../openai-loop.js";
import { DEFAULT_STREAM_IDLE_TIMEOUT_MS, orStopped } from "../watchdog.js";

/** Options for `OllamaAdapter`. */
export interface OllamaAdapterOptions {
  endpoint?: string;
  idleTimeoutMs?: number;
  /** Tries again after a rate limit, a server error or a lost connection. Defaults to 2. */
  maxRetries?: number;
}

interface RawOllamaModel {
  name?: string;
  model?: string;
  remote_host?: string;
}

interface RawOllamaDetails {
  capabilities?: string[];
  thinking?: { values?: Array<boolean | string>; default?: boolean | string };
  model_info?: Record<string, unknown>;
  remote_host?: string;
}

/** Ollama's thinking control mixes on/off with named levels. */
const effortId = (value: boolean | string) => (typeof value === "string" ? value : value ? "on" : "off");
const ollamaReasoningEffort = (effort: string) => (effort === "off" ? "none" : effort === "on" ? "medium" : effort);

/** Reads what Ollama says about one model. */
function parseOllamaModel(id: string, details: RawOllamaDetails, remoteHost?: string): ProviderModelInfo {
  const has = (capability: string) => details.capabilities?.includes(capability);
  const efforts = (details.thinking?.values ?? []).map(effortId);
  const context = details.model_info?.[`${details.model_info["general.architecture"]}.context_length`];
  return withoutUnset({
    id,
    label: id,
    vision: has("vision"),
    tools: has("tools"),
    reasoning: has("thinking"),
    efforts: efforts.length > 1 ? namedEfforts(efforts) : undefined,
    defaultEffort: efforts.length > 1 && details.thinking?.default !== undefined ? effortId(details.thinking.default) : undefined,
    maxContextTokens: typeof context === "number" ? context : undefined,
    note: remoteHost ? `Runs on ${remoteHost}, not on this machine` : undefined,
    remoteHost,
  });
}

async function readOllamaModels(endpoint: string): Promise<ProviderModelInfo[]> {
  const opts = { label: "Ollama", timeoutMs: 2_000 };
  const { models } = (await readJson(`${endpoint}/api/tags`, opts)) as { models?: RawOllamaModel[] };
  if (!Array.isArray(models)) throw new Error("Ollama did not answer with a model list.");
  const rows = await Promise.all(
    models.map(async (m) => {
      const id = m.name ?? m.model;
      if (!id) return [];
      // Older servers say less about a model. It can still be used, so keep the row with what we know.
      const details = (await readJson(`${endpoint}/api/show`, { ...opts, body: { model: id } }).catch(() => ({}))) as RawOllamaDetails;
      if (details.capabilities && !details.capabilities.includes("completion")) return [];
      return [parseOllamaModel(id, details, m.remote_host ?? details.remote_host)];
    }),
  );
  return rows.flat();
}

/** Runs turns with a local Ollama model through Ollama's OpenAI-compatible `/v1` API via Vercel AI SDK. */
export class OllamaAdapter implements ProviderAdapter {
  readonly id = "ollama" as const;
  readonly label = "Ollama";
  readonly capabilities: ProviderCapabilities;
  readonly endpoint: string;

  private readonly idleTimeoutMs: number;
  private readonly maxRetries?: number;
  private readonly models: LiveModelList;

  constructor(opts: OllamaAdapterOptions = {}) {
    this.endpoint = (opts.endpoint ?? "http://127.0.0.1:11434").replace(/\/+$/, "");
    this.idleTimeoutMs = opts.idleTimeoutMs ?? DEFAULT_STREAM_IDLE_TIMEOUT_MS;
    this.maxRetries = opts.maxRetries;
    this.capabilities = localHttpCapabilities(this.endpoint);
    this.models = new LiveModelList(() => readOllamaModels(this.endpoint));
  }

  async probe(_opts?: { forceRefresh?: boolean }): Promise<ProviderStatus> {
    return buildHttpProbeStatus(this, await this.models.get(true), { endpoint: this.endpoint });
  }

  async runTurn(
    req: ProviderTurnRequest,
    callbacks: ProviderTurnCallbacks = {},
  ): Promise<ProviderTurnResult> {
    if (req.privacyTier === "strict_local") assertLoopbackUrl(this.endpoint, this.id);
    const aborted = () => new ProviderError(`${this.label} turn aborted`, { code: "aborted", provider: this.id, retryable: false });
    const remoteHost = await orStopped(this.remoteHost(req.pin.model, req.privacyTier), req.signal, aborted);
    if (remoteHost && (req.privacyTier === "strict_local" || req.privacyTier === "venice_plus_local")) {
      throw new ProviderError(`"${req.pin.model}" runs on ${remoteHost}, and this thread's privacy setting does not allow it.`, {
        code: "model_unavailable",
        provider: this.id,
        retryable: false,
      });
    }
    if (remoteHost && !remoteHostOf(this.id, (await this.models.get(false).catch(() => undefined))?.models, req.pin.model)) {
      // Everyone else took this name for a model on this computer, so nobody was asked whether the text may leave.
      throw new ProviderError(`"${req.pin.model}" runs on ${remoteHost}, not on this computer. Choose it by the name it has in the list of models.`, {
        code: "model_unavailable",
        provider: this.id,
        retryable: false,
      });
    }
    return runHttpAdapterTurn(this, {
      baseURL: `${this.endpoint}/v1`,
      endpoint: this.endpoint,
      remoteHost,
      effortMapper: ollamaReasoningEffort,
      idleTimeoutMs: this.idleTimeoutMs,
      maxRetries: this.maxRetries,
      req,
      callbacks,
    });
  }

  /** Ollama also lists models that run on its own servers. Undefined for one that runs here. Fails closed under strict privacy tiers. */
  private async remoteHost(model: string, privacyTier?: ProviderTurnRequest["privacyTier"]): Promise<string | undefined> {
    try {
      const details = (await readJson(`${this.endpoint}/api/show`, { label: "Ollama", body: { model } })) as RawOllamaModel;
      if (details.remote_host) return details.remote_host;
      return undefined;
    } catch (err) {
      // Check cached model metadata or cloud naming convention before deciding whether to fail closed.
      const listed = await this.models.get(false).catch(() => undefined);
      const elsewhere = remoteHostOf(this.id, listed?.models, model) ?? remoteHostOf(this.id, undefined, model);
      if (elsewhere) return elsewhere;
      if (privacyTier === "strict_local" && !listed?.models.some((m) => m.id === model)) {
        throw new ProviderError(`Could not verify whether Ollama model "${model}" runs strictly on this computer.`, {
          code: "network_error",
          provider: this.id,
          retryable: true,
          cause: err,
        });
      }
      return undefined;
    }
  }
}
