import { isBuiltInProviderId, type PrivacyTier, type ProviderId } from "./base.js";
import { isLoopbackUrl, isOfficialVeniceEndpoint } from "./provider.js";

const LOCAL_PROVIDERS: readonly ProviderId[] = ["ollama", "lmstudio"];
const VENICE_AND_LOCAL: readonly ProviderId[] = ["venice", ...LOCAL_PROVIDERS];
const ALL_TEAM_PROVIDERS: readonly ProviderId[] = [
  "venice",
  "claude",
  "codex",
  "agy",
  "grok",
  ...LOCAL_PROVIDERS,
];

/** Optional metadata for evaluating whether a provider (built-in slot, custom endpoint, or ACP agent) fits a privacy tier. */
export interface ProviderPrivacyContext {
  localOnly?: boolean;
  privacyTier?: PrivacyTier;
  isCustomEndpoint?: boolean;
  endpoint?: string;
  genuineVenice?: boolean;
  remoteHost?: string;
}

/** The built-in providers a privacy setting allows. */
export function allowedProvidersForTier(tier: PrivacyTier): ProviderId[] {
  switch (tier) {
    case "strict_local":
      return [...LOCAL_PROVIDERS];
    case "venice_plus_local":
      return [...VENICE_AND_LOCAL];
    case "team_subscriptions":
      return [...ALL_TEAM_PROVIDERS];
  }
}

/** Whether a privacy setting allows a provider (built-in or custom). Custom servers and non-local slots fail closed under strict_local / venice_plus_local. */
export function isProviderAllowed(
  tier: PrivacyTier,
  provider: ProviderId,
  ctx?: ProviderPrivacyContext,
): boolean {
  if (tier === "team_subscriptions") return true;

  if (ctx?.remoteHost) {
    return tier === "venice_plus_local" && isOfficialVeniceEndpoint(ctx.remoteHost);
  }

  const endpointIsLoopback = ctx?.endpoint ? isLoopbackUrl(ctx.endpoint) : undefined;
  const endpointIsVenice = ctx?.endpoint ? isOfficialVeniceEndpoint(ctx.endpoint) : undefined;

  if (tier === "strict_local") {
    if (ctx?.localOnly === false || endpointIsLoopback === false) return false;
    if (isBuiltInProviderId(provider)) {
      return allowedProvidersForTier(tier).includes(provider);
    }
    return Boolean(ctx?.localOnly || ctx?.privacyTier === "strict_local");
  }

  // venice_plus_local
  if (provider === "venice") {
    if (ctx?.isCustomEndpoint || ctx?.genuineVenice === false || (ctx?.endpoint && !endpointIsVenice && !endpointIsLoopback)) {
      return Boolean(ctx?.localOnly && endpointIsLoopback !== false);
    }
    return true;
  }
  if (LOCAL_PROVIDERS.includes(provider)) {
    if (ctx?.localOnly === false || endpointIsLoopback === false) {
      return Boolean(endpointIsVenice);
    }
    return true;
  }
  if (isBuiltInProviderId(provider)) {
    return allowedProvidersForTier(tier).includes(provider);
  }
  return Boolean(ctx?.localOnly || ctx?.privacyTier === "strict_local" || ctx?.privacyTier === "venice_plus_local");
}

/** Thrown when a turn would go to a provider the privacy setting does not allow. */
export class PrivacyViolationError extends Error {
  readonly code = "PRIVACY_TIER_BLOCKED";
  readonly tier: PrivacyTier;
  readonly provider: ProviderId;

  constructor(tier: PrivacyTier, provider: ProviderId) {
    super(
      `Provider "${provider}" is blocked under privacy tier "${tier}". Allowed: ${allowedProvidersForTier(tier).join(", ")}.`,
    );
    this.name = "PrivacyViolationError";
    this.tier = tier;
    this.provider = provider;
  }
}

/** Throws a `PrivacyViolationError` when a privacy setting does not allow a provider. */
export function assertProviderAllowed(
  tier: PrivacyTier,
  provider: ProviderId,
  ctx?: ProviderPrivacyContext,
): void {
  if (!isProviderAllowed(tier, provider, ctx)) {
    throw new PrivacyViolationError(tier, provider);
  }
}

const STRICTNESS: readonly PrivacyTier[] = ["strict_local", "venice_plus_local", "team_subscriptions"];

/** The one of these that allows the least. Without any, everything is allowed. */
export const strictestTier = (...tiers: ReadonlyArray<PrivacyTier | undefined>): PrivacyTier => STRICTNESS.find((tier) => tiers.includes(tier)) ?? "team_subscriptions";
