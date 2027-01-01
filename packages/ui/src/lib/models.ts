import type { ProviderId, ProviderModelInfo, ProviderStatus } from "@dranz-oss/protocol";

/** Who makes a family. It widens search and decides when icons help; no model name comes from here. */
const MAKERS: Array<[RegExp, string]> = [
  [/gemini|gemma/i, "Google"],
  [/claude|opus|sonnet|haiku|fable/i, "Anthropic"],
  [/gpt/i, "OpenAI"],
  [/grok/i, "xAI"],
  [/llama|muse/i, "Meta"],
  [/qwen/i, "Alibaba"],
  [/deepseek/i, "DeepSeek"],
  [/glm/i, "Z.ai Zhipu"],
  [/kimi/i, "Moonshot"],
  [/mistral|mixtral|codestral/i, "Mistral"],
  [/minimax/i, "MiniMax"],
  [/nemotron/i, "NVIDIA"],
];

export function makerOf(model: ProviderModelInfo): string {
  const name = `${model.id} ${model.label}`;
  return MAKERS.filter(([family]) => family.test(name))
    .map(([, maker]) => maker)
    .join(" ");
}

/** The live entry for a model name, which may be a short name or the exact model behind one. Undefined when the provider does not list it. */
export function findModel(
  providers: ProviderStatus[],
  provider: ProviderId,
  model: string,
): ProviderModelInfo | undefined {
  const models = providers.find((p) => p.id === provider)?.models;
  return models?.find((m) => m.id === model) ?? models?.find((m) => m.resolvesTo === model);
}

/** The same rule as the protocol's `pickDefaultModel`, kept here so a copied component has no unpublished import. */
export function defaultModel(models: ProviderModelInfo[]): ProviderModelInfo | undefined {
  return models.find((m) => m.isDefault) ?? models.find((m) => !m.older) ?? models[0];
}
