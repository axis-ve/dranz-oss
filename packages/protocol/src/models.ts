import type { ProviderModelInfo } from "./provider.js";

/** The model to start with: the account's default, else the first current one. Undefined when the list is empty. */
export function pickDefaultModel(models: ProviderModelInfo[]): ProviderModelInfo | undefined {
  return models.find((m) => m.isDefault) ?? models.find((m) => !m.older) ?? models[0];
}
