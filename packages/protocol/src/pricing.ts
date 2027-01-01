import type { BillingKind, ProviderId } from "./base.js";
import type { ProviderModelInfo } from "./provider.js";

/** Prices in US dollars per million tokens. */
export interface ModelRate {
  inputPerMillionUsd: number;
  cachedInputPerMillionUsd: number;
  outputPerMillionUsd: number;
}

/** The reference that savings are measured against (USD per 1M tokens). Not the price of any model we run. */
export const FRONTIER_BASELINE_RATE: ModelRate = {
  inputPerMillionUsd: 5.0,
  cachedInputPerMillionUsd: 0.5,
  outputPerMillionUsd: 25.0,
};

/** How a provider is paid for. */
export function billingKindForProvider(provider: ProviderId): BillingKind {
  switch (provider) {
    case "venice":
      return "api_metered";
    case "claude":
    case "codex":
    case "agy":
    case "grok":
      return "subscription";
    case "ollama":
    case "lmstudio":
      return "local_free";
    default:
      return "subscription";
  }
}

/** The provider's live price for a model, or undefined when it does not give one. */
export function rateForModel(model: ProviderModelInfo | undefined): ModelRate | undefined {
  const input = model?.inputPricePerMillionUsd;
  const output = model?.outputPricePerMillionUsd;
  if (input === undefined || output === undefined) return undefined;
  return {
    inputPerMillionUsd: input,
    // No cached price listed means cached tokens are not discounted.
    cachedInputPerMillionUsd: model?.cachedInputPricePerMillionUsd ?? input,
    outputPerMillionUsd: output,
  };
}

/** The cost of some tokens at a given price, in US dollars. */
export function computeRateUsd(
  rate: ModelRate,
  inputTokens: number,
  outputTokens: number,
  cachedInputTokens = 0,
): number {
  const uncachedInput = Math.max(0, inputTokens - cachedInputTokens);
  const cost =
    (uncachedInput * rate.inputPerMillionUsd +
      cachedInputTokens * rate.cachedInputPerMillionUsd +
      outputTokens * rate.outputPerMillionUsd) /
    1_000_000;
  return Math.round(cost * 1_000_000) / 1_000_000;
}

/**
 * Metered cost of a turn at the model's live price. Local and subscription turns cost 0.
 * Null means unknown: no price listed, no tokens reported, or a request long enough to cost more.
 */
export function estimateCostUsd(
  billingKind: BillingKind,
  model: ProviderModelInfo | undefined,
  inputTokens: number,
  outputTokens: number,
  cachedInputTokens = 0,
): number | null {
  if (billingKind !== "api_metered") return 0;
  const rate = rateForModel(model);
  if (!rate || inputTokens + outputTokens === 0) return null;
  if (inputTokens > (model?.priceAppliesUpToTokens ?? Infinity)) return null;
  return computeRateUsd(rate, inputTokens, outputTokens, cachedInputTokens);
}

/** What the same tokens would have cost at FRONTIER_BASELINE_RATE, minus the real cost. */
export function estimateSavingsUsd(
  billingKind: BillingKind,
  model: ProviderModelInfo | undefined,
  inputTokens: number,
  outputTokens: number,
  cachedInputTokens = 0,
): number | null {
  if (billingKind === "subscription") return 0;
  const actual = estimateCostUsd(billingKind, model, inputTokens, outputTokens, cachedInputTokens);
  if (actual === null) return null;
  const baseline = computeRateUsd(FRONTIER_BASELINE_RATE, inputTokens, outputTokens, 0);
  return Math.max(0, Math.round((baseline - actual) * 1_000_000) / 1_000_000);
}

/** A rough token count: four characters a token. For budgets, not for bills. */
export function roughTokenEstimate(text: string): number {
  if (!text) return 0;
  return Math.ceil(text.length / 4);
}

const dollars = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });

/** An amount in words for people: "$1,240.50". A cost under a cent is not rounded to nothing. */
export function moneyText(usd: number): string {
  return usd > 0 && usd < 0.01 ? "under $0.01" : dollars.format(usd);
}
