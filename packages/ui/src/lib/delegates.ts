import type { ProviderId, ProviderStatus } from "@dranz-oss/protocol";
import { defaultModel } from "./models.js";
import { isGenuineVenice, providerShortLabel } from "./providers.js";

/** Someone a single turn can be handed to by typing their name. */
export interface DelegatePreset {
  /** What a person types: "@claude". */
  mention: string;
  provider: ProviderId;
  model: string;
  label: string;
  /** The provider's own name for `model`. */
  modelLabel?: string;
}

/** Who can be delegated to. The model is never named here: it comes from the provider's live list. */
export const DEFAULT_DELEGATE_PRESETS: ReadonlyArray<Omit<DelegatePreset, "model" | "modelLabel">> = [
  { mention: "@claude", provider: "claude", label: providerShortLabel("claude") },
  { mention: "@codex", provider: "codex", label: providerShortLabel("codex") },
  { mention: "@agy", provider: "agy", label: providerShortLabel("agy") },
  { mention: "@grok", provider: "grok", label: providerShortLabel("grok") },
  { mention: "@venice", provider: "venice", label: providerShortLabel("venice") },
];

/** The delegates on offer now, each with its provider's default model. An empty list means no offer. */
export function delegatePresetsFrom(providers: ProviderStatus[]): DelegatePreset[] {
  return DEFAULT_DELEGATE_PRESETS.flatMap((target) => {
    const status = providers.find((p) => p.id === target.provider);
    if (target.provider === "venice" && status && !isGenuineVenice(status)) return [];
    const model = status?.available ? defaultModel(status.models) : undefined;
    return model ? [{ ...target, model: model.id, modelLabel: model.label }] : [];
  });
}
