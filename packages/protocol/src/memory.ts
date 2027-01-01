import { z } from "zod";
import { PrivacyTierSchema, ProviderIdSchema } from "./base.js";

/** Checks a `MemoryScope`. */
export const MemoryScopeSchema = z.enum(["global", "project"]);
/** Whether a memory belongs to one project or to all of them. */
export type MemoryScope = z.infer<typeof MemoryScopeSchema>;

/** Checks a `MemoryCategory`. */
export const MemoryCategorySchema = z.enum([
  "preference",
  "workflow",
  "standard",
  "errand",
  "context",
]);
/** The broad group a memory is in. */
export type MemoryCategory = z.infer<typeof MemoryCategorySchema>;

/** Checks a `MemoryKind`. */
export const MemoryKindSchema = z.enum([
  "preference",
  "workflow",
  "standard",
  "fact",
  "episode",
  "procedure",
  "errand",
  "context",
]);
/** What a memory is, such as a preference, a fact or a standard. */
export type MemoryKind = z.infer<typeof MemoryKindSchema>;

/** Checks a `MemoryTrustTier`. */
export const MemoryTrustTierSchema = z.enum([
  "user_verified",
  "tool_verified",
  "agent_inferred",
  "external_untrusted",
]);
/** How far a memory is trusted, which depends on who wrote it. */
export type MemoryTrustTier = z.infer<typeof MemoryTrustTierSchema>;

/** Checks a `MemoryStatus`. */
export const MemoryStatusSchema = z.enum([
  "active",
  "superseded",
  "stale",
  "expired",
  "quarantined",
]);
/** Whether a memory is in use. */
export type MemoryStatus = z.infer<typeof MemoryStatusSchema>;

/** Checks a `MemoryRelationType`. */
export const MemoryRelationTypeSchema = z.enum(["updates", "extends", "derives", "contradicts"]);
/** How two saved memories relate to each other in the memory graph. */
export type MemoryRelationType = z.infer<typeof MemoryRelationTypeSchema>;

/** Checks a `MemoryEdge`. */
export const MemoryEdgeSchema = z.object({
  id: z.string().min(1),
  fromId: z.string().min(1),
  toId: z.string().min(1),
  relation: MemoryRelationTypeSchema,
  reason: z.string().min(1).optional(),
  createdAt: z.string().min(1),
});
/** A directed link between two memories: update, extension, derivation or contradiction. */
export type MemoryEdge = z.infer<typeof MemoryEdgeSchema>;

/** Checks a `MemoryAnchorState`. */
export const MemoryAnchorStateSchema = z.enum([
  "verified",
  "stale",
  "missing",
  "unanchored",
]);
/** Whether the files a memory is about are still as they were. */
export type MemoryAnchorState = z.infer<typeof MemoryAnchorStateSchema>;

/** Checks a `CodeAnchor`. */
export const CodeAnchorSchema = z.object({
  path: z.string().min(1),
  sha256: z.string().min(1),
  symbol: z.string().min(1).optional(),
});
/** A file a memory is about, with its hash at the time. */
export type CodeAnchor = z.infer<typeof CodeAnchorSchema>;

/** Checks a `MemoryQuarantineFinding`. */
export const MemoryQuarantineFindingSchema = z.object({
  severity: z.enum(["high", "medium"]),
  rule: z.string().min(1),
  message: z.string().min(1),
});
/** Something suspicious in a memory, and the rule that found it. */
export type MemoryQuarantineFinding = z.infer<typeof MemoryQuarantineFindingSchema>;

/** Checks a `MemoryRecord`. */
export const MemoryRecordSchema = z.object({
  id: z.string().min(1),
  projectId: z.string().min(1).optional(),
  scope: MemoryScopeSchema,
  /** The coarser grouping settings screens show. Follows from `kind`. */
  category: MemoryCategorySchema,
  kind: MemoryKindSchema,
  key: z.string().min(1),
  value: z.string().min(1),
  tags: z.array(z.string().min(1)).default([]),
  trustTier: MemoryTrustTierSchema,
  status: MemoryStatusSchema,
  isLatest: z.boolean(),
  version: z.number().int().positive(),
  rootId: z.string().min(1),
  supersedesId: z.string().min(1).optional(),
  source: z.enum(["user", "commander", "tool", "reflector", "external"]),
  sourceThreadId: z.string().min(1).optional(),
  sourceProvider: ProviderIdSchema.optional(),
  /** Where it may go: only to models that this setting allows. A note from a chat that stays on this computer stays there too. */
  privacyTier: PrivacyTierSchema.optional(),
  /** When it was replaced, removed or ran out. */
  validUntil: z.string().min(1).optional(),
  /** ISO date after which it is no longer used. */
  forgetAfter: z.string().min(1).optional(),
  anchorBranch: z.string().min(1).optional(),
  anchorCommitSha: z.string().min(1).optional(),
  anchorFiles: z.array(CodeAnchorSchema).default([]),
  quarantineReason: z.string().min(1).optional(),
  quarantineFindings: z.array(MemoryQuarantineFindingSchema).default([]),
  redactionCount: z.number().int().nonnegative().default(0),
  /** How many times this memory was recalled into a turn. */
  accessCount: z.number().int().nonnegative().optional(),
  /** When this memory was last recalled. */
  lastAccessedAt: z.string().min(1).optional(),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
});
/** One saved memory. */
export type MemoryRecord = z.infer<typeof MemoryRecordSchema>;

/** Checks a `MemoryWriteAction`. */
export const MemoryWriteActionSchema = z.enum([
  "created",
  "updated",
  "extended",
  "reinforced",
  "conflict",
  "quarantined",
]);
/** What saving a memory did. */
export type MemoryWriteAction = z.infer<typeof MemoryWriteActionSchema>;

/** Checks a `MemoryWriteOutcome`. */
export const MemoryWriteOutcomeSchema = z.object({
  action: MemoryWriteActionSchema,
  memory: MemoryRecordSchema,
  previousMemory: MemoryRecordSchema.optional(),
  edge: MemoryEdgeSchema.optional(),
  contradictions: z.array(MemoryEdgeSchema).optional(),
  findings: z.array(MemoryQuarantineFindingSchema).default([]),
  redactionCount: z.number().int().nonnegative().default(0),
  reason: z.string().min(1).optional(),
});
/** The result of saving a memory. */
export type MemoryWriteOutcome = z.infer<typeof MemoryWriteOutcomeSchema>;

/** Checks a `MemoryRetrievalHit`. */
export const MemoryRetrievalHitSchema = z.object({
  memory: MemoryRecordSchema,
  /** How well it matches the query, from 0 to 1, where 1 is the best match found. */
  score: z.number().min(0).max(1),
  anchorState: MemoryAnchorStateSchema,
  changedFiles: z.array(z.string()).optional(),
  missingFiles: z.array(z.string()).optional(),
});
/** A memory found by a search, with its score and the state of its files. */
export type MemoryRetrievalHit = z.infer<typeof MemoryRetrievalHitSchema>;

/** Checks a `MemoryConflictPair`. */
export const MemoryConflictPairSchema = z.object({
  /** Stable id for this disagreement. */
  edgeId: z.string().min(1),
  active: MemoryRecordSchema,
  conflicting: MemoryRecordSchema,
  reason: z.string().optional(),
  createdAt: z.string().min(1),
});
/** Two memories that disagree, for the user to settle. */
export type MemoryConflictPair = z.infer<typeof MemoryConflictPairSchema>;

/** Checks a `MemoryProfile`. */
export const MemoryProfileSchema = z.object({
  staticMemories: z.array(MemoryRecordSchema),
  dynamicMemories: z.array(MemoryRetrievalHitSchema),
  staleMemories: z.array(MemoryRetrievalHitSchema),
  quarantinedCount: z.number().int().nonnegative(),
  expiredCount: z.number().int().nonnegative(),
  supersededCount: z.number().int().nonnegative(),
});
/** The memories that apply to one turn. */
export type MemoryProfile = z.infer<typeof MemoryProfileSchema>;

/** Checks a `ContextBudgetTelemetry`. */
export const ContextBudgetTelemetrySchema = z.object({
  rawHistoryTokens: z.number().int().nonnegative(),
  compiledHistoryTokens: z.number().int().nonnegative(),
  memoryTokens: z.number().int().nonnegative(),
  staticPrefixTokens: z.number().int().nonnegative(),
  dynamicTailTokens: z.number().int().nonnegative(),
  tokensSaved: z.number().int().nonnegative(),
  savingsPct: z.number().min(0).max(100),
  prefixCacheHash: z.string().min(1),
  memoriesInjected: z.number().int().nonnegative(),
  excludedStale: z.number().int().nonnegative(),
  excludedMissing: z.number().int().nonnegative(),
  excludedQuarantined: z.number().int().nonnegative(),
  excludedExpired: z.number().int().nonnegative(),
  excludedSuperseded: z.number().int().nonnegative(),
  excludedOverBudget: z.number().int().nonnegative(),
  quarantinedTurns: z.number().int().nonnegative(),
  /** Deduplicated failing tool/command guardrails carried to prevent repeat loops. */
  deadEndGuardrails: z.number().int().nonnegative().optional(),
});
/** How big the parts of a prompt were, and what was left out. */
export type ContextBudgetTelemetry = z.infer<typeof ContextBudgetTelemetrySchema>;

/** Checks a `MemoryHealthSummary`. */
export const MemoryHealthSummarySchema = z.object({
  totalNodes: z.number().int().nonnegative(),
  activeCount: z.number().int().nonnegative(),
  staticCount: z.number().int().nonnegative(),
  staleCount: z.number().int().nonnegative(),
  missingAnchorCount: z.number().int().nonnegative(),
  supersededCount: z.number().int().nonnegative(),
  expiredCount: z.number().int().nonnegative(),
  quarantinedCount: z.number().int().nonnegative(),
  conflictCount: z.number().int().nonnegative(),
  totalRedactions: z.number().int().nonnegative(),
  /** Total directed links in the memory graph for this scope. */
  edgeCount: z.number().int().nonnegative().optional(),
  /** Active memories with stored semantic vectors. */
  embeddingCount: z.number().int().nonnegative().optional(),
  byTrustTier: z.object({
    user_verified: z.number().int().nonnegative(),
    tool_verified: z.number().int().nonnegative(),
    agent_inferred: z.number().int().nonnegative(),
    external_untrusted: z.number().int().nonnegative(),
  }),
  byKind: z.record(z.string(), z.number().int().nonnegative()),
});
/** Counts for a view of a project's memory. */
export type MemoryHealthSummary = z.infer<typeof MemoryHealthSummarySchema>;

/** Checks a `HandoffMemoryItem`. */
export const HandoffMemoryItemSchema = z.object({
  id: z.string().min(1),
  scope: MemoryScopeSchema,
  kind: MemoryKindSchema,
  key: z.string().min(1),
  value: z.string().min(1),
  trustTier: MemoryTrustTierSchema,
  anchorState: MemoryAnchorStateSchema,
  changedFiles: z.array(z.string()).optional(),
});
/** A memory passed along in a handoff. */
export type HandoffMemoryItem = z.infer<typeof HandoffMemoryItemSchema>;

/** Checks a `HandoffMemoryContext`. */
export const HandoffMemoryContextSchema = z.object({
  memories: z.array(HandoffMemoryItemSchema),
  /** Deduplicated dead-end failures so the next agent does not repeat them. */
  deadEnds: z.array(z.string()).optional(),
});
/** The memories passed along in a handoff. */
export type HandoffMemoryContext = z.infer<typeof HandoffMemoryContextSchema>;

/** The category a kind of memory is grouped under. */
export function memoryKindToCategory(kind: MemoryKind): z.infer<typeof MemoryCategorySchema> {
  if (kind === "preference" || kind === "workflow" || kind === "standard" || kind === "errand" || kind === "context") {
    return kind;
  }
  if (kind === "procedure") return "workflow";
  return "context";
}
