import type { ProviderId, ProviderModelInfo, ProviderStatus } from "@dranz-oss/protocol";
import { countText, priceText } from "./format.js";
import { findModel, makerOf } from "./models.js";
import { isCustomServer, isGenuineVenice, isLocalProvider, providerDisplayName } from "./providers.js";

/** The model that answers, and how hard it thinks. */
export interface ModelRoute {
  provider: ProviderId;
  model: string;
  /** Left out while the provider's own default applies. */
  effort?: string;
}

export type ProviderState = "ready" | "preview" | "setup" | "loading" | "error" | "empty";

/** "preview" lists models that cannot be used until the provider is connected. */
export function providerState(p: ProviderStatus, refreshing: boolean): ProviderState {
  if (!p.available) return p.models.length > 0 ? "preview" : "setup";
  if (p.models.length > 0) return "ready";
  if (refreshing) return "loading";
  return p.modelsError ? "error" : "empty";
}

const STATE_WORD: Partial<Record<ProviderState, string>> = { loading: "Reading", error: "Failed", empty: "None" };

/** One word or number beside a provider's name. */
export function stateLabel(p: ProviderStatus, state: ProviderState): string {
  if (state === "ready") return String(p.models.length);
  if (STATE_WORD[state]) return STATE_WORD[state]!;
  if (isGenuineVenice(p)) return "Add key";
  return isCustomServer(p) || p.id === "ollama" || p.id === "lmstudio" ? "Offline" : "Not found";
}

export function priceOf(m: ProviderModelInfo): string | undefined {
  if (m.inputPricePerMillionUsd === undefined) return undefined;
  const input = priceText(m.inputPricePerMillionUsd);
  return m.outputPricePerMillionUsd === undefined ? input : `${input} / ${priceText(m.outputPricePerMillionUsd)}`;
}

const SETUP_BY_ID: Partial<Record<ProviderId, { body: string; command?: string }>> = {
  venice: { body: "Add your Venice API key to use its models." },
  ollama: { body: "Ollama is not running. Start it to use the models on this computer.", command: "ollama serve" },
  lmstudio: { body: "LM Studio's server is not running. Load a model there and start the server." },
};

/** Why a provider cannot be used yet, and the command that helps when there is one. */
export function setupText(p: ProviderStatus): { body: string; command?: string } {
  if (isCustomServer(p)) return { body: p.reason ?? `Check ${providerDisplayName(p)} in Settings to use its models.` };
  return SETUP_BY_ID[p.id] ?? { body: p.reason ?? `${providerDisplayName(p)} was not found on this computer.` };
}

const EMPTY_BY_ID: Partial<Record<ProviderId, { body: string; command?: string }>> = {
  ollama: { body: "Ollama is running but has no models yet. Pull a model, then refresh.", command: "ollama pull <name>" },
  lmstudio: { body: "LM Studio is running but has no model loaded. Load one, then refresh." },
};

export function emptyText(p: ProviderStatus): { body: string; command?: string } {
  if (isCustomServer(p)) return { body: `${providerDisplayName(p)} lists no models right now.` };
  return EMPTY_BY_ID[p.id] ?? { body: `${providerDisplayName(p)} lists no models for this account.` };
}

/** What holds for a provider's whole list, said once instead of on every row. Short enough for one line on a phone. */
export function listFact(p: ProviderStatus): string {
  if (p.billingKind === "subscription") return "Included in your subscription";
  if (isLocalProvider(p)) {
    return p.models.some((m) => Boolean(m.remoteHost))
      ? "Local models run here; cloud models leave this computer"
      : "Runs on this computer";
  }
  return isGenuineVenice(p) ? "Billed per token, privacy varies" : "Billed per token";
}

export interface ModelRow {
  key: string;
  provider: ProviderId;
  model: ProviderModelInfo;
  /** It can be chosen. */
  ready: boolean;
  /** True when this row belongs to a custom OpenAI-compatible server occupying a built-in slot. */
  custom?: boolean;
}

export interface ModelSection {
  id: string;
  title: string;
  detail?: string;
  /** The list carries more than one maker, so icons tell the rows apart. */
  icons: boolean;
  rows: ModelRow[];
}

export const modelKey = (provider: ProviderId, model: string) => `${provider}:${model}`;

const toRows = (p: ProviderStatus, models: ProviderModelInfo[], ready: boolean): ModelRow[] =>
  models.map((model) => ({
    key: modelKey(p.id, model.id),
    provider: p.id,
    model,
    ready,
    custom: isCustomServer(p),
  }));
const manyMakers = (models: ProviderModelInfo[]) => new Set(models.map(makerOf)).size > 1;

/** One provider's list: the default first, older models apart. */
export function modelsOf(p: ProviderStatus): { section: ModelSection; older: ModelRow[] } {
  const priced = p.models.some((m) => m.inputPricePerMillionUsd !== undefined);
  return {
    section: {
      id: p.id,
      title: priced ? countText(p.models.length, "model") : `${providerDisplayName(p)} models`,
      detail: priced ? "Input / output per 1M tokens" : undefined,
      icons: manyMakers(p.models),
      rows: toRows(p, [...p.models.filter((m) => m.isDefault), ...p.models.filter((m) => !m.isDefault && !m.older)], p.available),
    },
    older: toRows(p, p.models.filter((m) => !m.isDefault && m.older), p.available),
  };
}

/** Every model whose name, id, maker or provider holds all the words, grouped by provider. */
export function searchModels(providers: ProviderStatus[], query: string, inUse?: ProviderId): ModelSection[] {
  const words = query.trim().toLowerCase().split(/\s+/);
  const sections = providers.flatMap((p): ModelSection[] => {
    const display = providerDisplayName(p);
    const name = `${p.id} ${p.label} ${display}`;
    const found = p.models.filter((m) => {
      const text = `${m.label} ${m.id} ${makerOf(m)} ${name}`.toLowerCase();
      return words.every((word) => text.includes(word));
    });
    if (found.length === 0) return [];
    return [
      {
        id: p.id,
        title: display,
        detail: p.available ? undefined : stateLabel(p, "preview"),
        icons: manyMakers(p.models),
        rows: toRows(p, found, p.available),
      },
    ];
  });
  // The provider in use comes first, so Enter never lands on another one's bill by surprise.
  const rank = (s: ModelSection) => (s.detail === undefined ? 2 : 0) + (s.id === inUse ? 1 : 0);
  return sections.sort((a, b) => rank(b) - rank(a));
}

const isLocalOrPrivate = (p: ProviderStatus): boolean => isLocalProvider(p) || isGenuineVenice(p);

const GROUP_LABELS = ["Private and local", "Custom servers", "Custom agents", "Subscriptions"] as const;

/** Providers grouped honestly: custom remote servers never sit under "Private and local". */
export function providerGroups(providers: ProviderStatus[]): Array<{ label: string; providers: ProviderStatus[] }> {
  const groups = GROUP_LABELS.map((label) => ({ label, providers: [] as ProviderStatus[] }));
  for (const p of providers) {
    const slot = isLocalOrPrivate(p) ? 0 : isCustomServer(p) ? 1 : p.isCustomAcp ? 2 : 3;
    groups[slot]!.providers.push(p);
  }
  return groups.filter((group) => group.providers.length > 0);
}

/** Only a list that was read can say a model is gone. A failed or unfinished read says nothing. */
export function isGone(providers: ProviderStatus[], route: ModelRoute, refreshing: boolean): boolean {
  // Nothing chosen yet is not a model that went away.
  if (!route.model) return false;
  const p = providers.find((other) => other.id === route.provider);
  return p !== undefined && providerState(p, refreshing) === "ready" && !findModel(providers, route.provider, route.model);
}
