import type { ProviderId, ProviderStatus } from "@dranz-oss/protocol";
import { defaultModel } from "./models.js";
import { isGenuineVenice, providerShortLabel } from "./providers.js";
import { escapeRegExp } from "./regexp.js";

/** Someone a single turn can be handed to by typing their name. */
export interface DelegatePreset {
  /** What a person types: "@claude". */
  mention: string;
  /** Other names that mean the same one: "@gemini". */
  also?: readonly string[];
  provider: ProviderId;
  model: string;
  label: string;
  /** The provider's own name for `model`. */
  modelLabel?: string;
  /** Why it can't answer now, in a few words. It then has no model. */
  unavailable?: string;
}

/** Who can be delegated to. The model is never named here: it comes from the provider's live list. */
export const DEFAULT_DELEGATE_PRESETS: ReadonlyArray<Omit<DelegatePreset, "model" | "modelLabel" | "unavailable">> = [
  { mention: "@claude", provider: "claude", label: providerShortLabel("claude") },
  { mention: "@codex", provider: "codex", label: providerShortLabel("codex") },
  { mention: "@agy", also: ["@antigravity", "@gemini"], provider: "agy", label: providerShortLabel("agy") },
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

/** Why nobody of this provider can answer. Left short for a chip: the provider's own words say it in full. */
function whyNot(status: ProviderStatus | undefined): string {
  if (!status) return "Not available here";
  const why = [status.available ? undefined : status.reason, status.modelsError].filter(Boolean).join(" ");
  if (/\bnot (?:installed|found)\b/i.test(why)) return "Not installed";
  return /\b(?:sign(?:ed)?|log(?:ged)?)[ -]?in\b|\bauth/i.test(why) ? "Not signed in" : /\bkey\b/i.test(why) ? "No key yet" : "Not ready";
}

/** Everyone who can be named in a message. Those who can't answer now are in it too, with the reason. */
export function everyDelegate(providers: ProviderStatus[]): DelegatePreset[] {
  const ready = delegatePresetsFrom(providers);
  return DEFAULT_DELEGATE_PRESETS.map((target) =>
    ready.find((one) => one.provider === target.provider) ?? { ...target, model: "", unavailable: whyNot(providers.find((p) => p.id === target.provider)) });
}

const namesOf = ({ mention, also = [] }: DelegatePreset) => `(?:${[mention, ...also].map(escapeRegExp).join("|")})`;
/** A name on its own: not a part of an address, a path, a package or code. */
const alone = (names: string) => `(?<![\\w@/.\`'"-])${names}(?![\\w/@\`'"-]|\\.\\w)`;
const tag = (preset: DelegatePreset) => new RegExp(alone(namesOf(preset)), "gi");

/** The agents a text names with their tags, each once, in the order they come. */
export function taggedIn(text: string, delegates: readonly DelegatePreset[]): DelegatePreset[] {
  return delegates
    .map((preset) => ({ preset, at: text.search(tag(preset)) }))
    .filter(({ at }) => at >= 0)
    .sort((a, b) => a.at - b.at)
    .map(({ preset }) => preset);
}

/** What is asked, for the one who is asked: without the tags it starts with, and with names for the others. */
export function withoutTags(text: string, delegates: readonly DelegatePreset[]): string {
  if (delegates.length === 0) return text;
  const any = alone(`(?:${delegates.map(namesOf).join("|")})`);
  const rest = text.trim().replace(new RegExp(`^(?:${any}\\s*(?:[,:;&+]|and(?=\\s+${any}))?\\s*)+`, "i"), "");
  return delegates.reduce((all, preset) => all.replace(tag(preset), () => preset.label), rest).trim();
}

/** The text without one agent's tag. */
export const withoutTag = (text: string, preset: DelegatePreset): string => text.replace(new RegExp(`${alone(namesOf(preset))}[,:;]?[^\\S\\n]?`, "gi"), "");
