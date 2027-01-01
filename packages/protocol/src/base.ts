import { z } from "zod";

// On a page, zod would try whether it may make code while it runs. A page with strict rules says no, and puts an error in the
// console for it, although nothing is wrong. Our server sends such rules. Without the attempt, zod checks a little slower.
if ("document" in globalThis) z.config({ jitless: true });

/** The built-in provider identifiers shipped with Dranz OSS. */
export const BUILT_IN_PROVIDER_IDS = [
  "venice",
  "claude",
  "codex",
  "agy",
  "grok",
  "ollama",
  "lmstudio",
] as const;

/** Checks a built-in provider id. */
export const BuiltInProviderIdSchema = z.enum(BUILT_IN_PROVIDER_IDS);
/** A built-in provider id. */
export type BuiltInProviderId = z.infer<typeof BuiltInProviderIdSchema>;

const BUILT_IN_SET = new Set<string>(BUILT_IN_PROVIDER_IDS);

/** True when `id` is one of the built-in provider identifiers. */
export function isBuiltInProviderId(id: string): id is BuiltInProviderId {
  return BUILT_IN_SET.has(id);
}

/** Checks a `ProviderId` (any built-in id or custom provider/ACP agent slug). */
export const ProviderIdSchema = z
  .string()
  .trim()
  .regex(/^[a-z0-9][a-z0-9._-]{0,63}$/, "Provider id must use lowercase letters, digits, dots, dashes, or underscores.");
/** Any built-in or user-added provider/ACP agent identifier. */
export type ProviderId = BuiltInProviderId | (string & {});

/** Checks a `BillingKind`. */
export const BillingKindSchema = z.enum(["api_metered", "subscription", "local_free"]);
/** How a provider is paid for: per token, by subscription, or not at all because it runs locally. */
export type BillingKind = z.infer<typeof BillingKindSchema>;

/** Checks a `PrivacyTier`. */
export const PrivacyTierSchema = z.enum([
  "strict_local",
  "venice_plus_local",
  "team_subscriptions",
]);
/** How far a project's text may travel: this computer only, also Venice, or every provider. */
export type PrivacyTier = z.infer<typeof PrivacyTierSchema>;

/** Checks a `PermissionMode`. */
export const PermissionModeSchema = z.enum(["ask", "scoped_auto", "full_auto"]);
/** How much an agent may do without asking. */
export type PermissionMode = z.infer<typeof PermissionModeSchema>;

/** Checks a `ToolKind`. */
export const ToolKindSchema = z.enum([
  "read",
  "search",
  "edit",
  "shell",
  "network",
  "git_write",
  "delegate",
  "handoff",
]);
/** What an action does, as far as permissions are concerned. */
export type ToolKind = z.infer<typeof ToolKindSchema>;

/** Checks a `RiskLevel`. */
export const RiskLevelSchema = z.enum(["low", "medium", "high", "critical"]);
/** How much harm an action could do. */
export type RiskLevel = z.infer<typeof RiskLevelSchema>;

/** The kinds of place a command can run. */
export type ComputerKind = "host" | "seatbelt" | "bwrap" | "docker" | "codespace";

/** Checks a `ModelPin`. */
export const ModelPinSchema = z.object({
  provider: ProviderIdSchema,
  model: z.string().min(1),
  /** Reasoning effort, as the provider names it. Omitted means the provider's own default. */
  effort: z.string().min(1).optional(),
  pinned: z.literal(true),
  allowFallback: z.literal(false),
});
/** A provider and model chosen for a turn, with the effort level if one was set. */
export type ModelPin = z.infer<typeof ModelPinSchema>;

/** Names the provider and model a turn must use. A pinned model is never swapped for another one. */
export function createModelPin(provider: ProviderId, model: string, effort?: string): ModelPin {
  return ModelPinSchema.parse({
    provider,
    model,
    ...(effort ? { effort } : {}),
    pinned: true,
    allowFallback: false,
  });
}
