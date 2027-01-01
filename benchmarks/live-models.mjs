/** Model names and prices for the benchmarks, always read from the provider at run time. */
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const { pickDefaultModel } = await import(`${ROOT}/packages/protocol/dist/index.js`);

export const PRICE_SOURCE = "https://api.venice.ai/api/v1/models?type=text";
export const PRICE_RULE =
  "Cheapest and dearest tool-capable text model on the live list, by input plus output price per 1M tokens. " +
  "Offline and deprecated models are left out, and a tie goes to the first id in alphabetical order.";

const usd = (price) => (Number.isFinite(price?.usd) ? price.usd : undefined);

/** Applies PRICE_RULE to the provider's answer. */
export function pickPricedModels(list) {
  const priced = list
    .filter(({ model_spec: spec }) => spec?.capabilities?.supportsFunctionCalling && !spec.offline && !spec.deprecation)
    .map(({ id, model_spec: { pricing } }) => ({
      id,
      inputPerMillionUsd: usd(pricing?.input),
      outputPerMillionUsd: usd(pricing?.output),
    }))
    .filter((m) => m.inputPerMillionUsd !== undefined && m.outputPerMillionUsd !== undefined)
    .sort((a, b) => a.id.localeCompare(b.id));
  if (priced.length === 0) throw new Error("the live list has no priced tool-capable model");
  const total = (m) => m.inputPerMillionUsd + m.outputPerMillionUsd;
  return {
    cheapest: priced.reduce((best, m) => (total(m) < total(best) ? m : best)),
    dearest: priced.reduce((best, m) => (total(m) > total(best) ? m : best)),
  };
}

/** Today's prices, or the reason there are none. Never a stored price. */
export async function fetchPrices(fetchImpl = fetch) {
  const basis = { source: PRICE_SOURCE, rule: PRICE_RULE, checkedAt: new Date().toISOString() };
  try {
    const res = await fetchImpl(PRICE_SOURCE, { signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return { ...basis, ...pickPricedModels((await res.json()).data ?? []) };
  } catch (err) {
    return { ...basis, unavailable: `No live prices, so costs are left out: ${err.message}` };
  }
}

export function costUsd(model, inputTokens, outputTokens) {
  const total = inputTokens * model.inputPerMillionUsd + outputTokens * model.outputPerMillionUsd;
  return Number((total / 1_000_000).toFixed(6));
}

/** The model this account starts with, as the adapter reports it. */
export async function defaultModel(adapter) {
  const status = await adapter.probe();
  const model = pickDefaultModel(status.models ?? []);
  if (!model) {
    throw new Error(`${adapter.label} listed no models (${status.modelsError ?? "no reason given"}). Name one on the command line.`);
  }
  return model.id;
}
