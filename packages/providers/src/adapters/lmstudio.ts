import type {
  ProviderAdapter,
  ProviderCapabilities,
  ProviderModelInfo,
  ProviderStatus,
  ProviderTurnCallbacks,
  ProviderTurnRequest,
  ProviderTurnResult,
} from "@dranz-oss/protocol";
import { LiveModelList, readJson, withoutUnset } from "../model-list.js";
import { buildHttpProbeStatus, localHttpCapabilities, runHttpAdapterTurn } from "../openai-loop.js";
import { readOpenAiModels } from "./openai-compat.js";

/** Options for `LmStudioAdapter`. */
export interface LmStudioAdapterOptions {
  endpoint?: string;
  /** Tries again after a rate limit, a server error or a lost connection. Defaults to 2. */
  maxRetries?: number;
}

interface RawLmStudioModel {
  type?: string;
  key?: string;
  display_name?: string;
  description?: string | null;
  max_context_length?: number | null;
  capabilities?: { vision?: boolean; trained_for_tool_use?: boolean; reasoning?: unknown };
}

/** Efforts are left out: LM Studio does not document a way to set one on the endpoint turns use. */
function parseLmStudioModels(models: RawLmStudioModel[]): ProviderModelInfo[] {
  return models.flatMap((m) =>
    m.key && (!m.type || m.type === "llm")
      ? [
          withoutUnset({
            id: m.key,
            label: m.display_name?.trim() || m.key,
            description: m.description ?? undefined,
            vision: m.capabilities?.vision,
            tools: m.capabilities?.trained_for_tool_use,
            reasoning: m.capabilities?.reasoning ? true : undefined,
            maxContextTokens: m.max_context_length ?? undefined,
          }),
        ]
      : [],
  );
}

async function readLmStudioModels(endpoint: string): Promise<ProviderModelInfo[]> {
  const opts = { label: "LM Studio", timeoutMs: 2_000 };
  try {
    const { models } = (await readJson(`${endpoint}/api/v1/models`, opts)) as { models?: RawLmStudioModel[] };
    if (Array.isArray(models)) return parseLmStudioModels(models);
  } catch {
    // Older versions do not have it. If the server is down, the next request says so.
  }
  // They only have the OpenAI-style list, which gives names and nothing else.
  return readOpenAiModels(`${endpoint}/v1`, opts);
}

/** Runs turns with a model loaded in LM Studio via Vercel AI SDK. */
export class LmStudioAdapter implements ProviderAdapter {
  readonly id = "lmstudio" as const;
  readonly label = "LM Studio";
  readonly capabilities: ProviderCapabilities;
  readonly endpoint: string;

  private readonly maxRetries?: number;
  private readonly models: LiveModelList;

  constructor(opts: LmStudioAdapterOptions = {}) {
    this.endpoint = (opts.endpoint ?? "http://127.0.0.1:1234").replace(/\/+$/, "");
    this.maxRetries = opts.maxRetries;
    this.capabilities = localHttpCapabilities(this.endpoint);
    this.models = new LiveModelList(() => readLmStudioModels(this.endpoint));
  }

  async probe(_opts?: { forceRefresh?: boolean }): Promise<ProviderStatus> {
    return buildHttpProbeStatus(this, await this.models.get(true), { endpoint: this.endpoint });
  }

  runTurn(
    req: ProviderTurnRequest,
    callbacks: ProviderTurnCallbacks = {},
  ): Promise<ProviderTurnResult> {
    return runHttpAdapterTurn(this, {
      baseURL: `${this.endpoint}/v1`,
      endpoint: this.endpoint,
      maxRetries: this.maxRetries,
      req,
      callbacks,
    });
  }
}
