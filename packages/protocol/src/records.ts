import { z } from "zod";
import { BillingKindSchema, ProviderIdSchema, type ComputerKind, type PermissionMode, type PrivacyTier, type ProviderId } from "./base.js";

/** A folder that agents work in. */
export interface ProjectRecord {
  id: string;
  name: string;
  path: string;
  privacyTier: PrivacyTier;
  createdAt: string;
}

/** A conversation in a project, with the agent it is on now. */
export interface ThreadRecord {
  id: string;
  projectId: string;
  title: string;
  activeProvider: ProviderId;
  /** Empty until a model is chosen or the provider's list can be read. */
  activeModel: string;
  /** Reasoning effort for this thread's model. Omitted means the provider's default. */
  activeEffort?: string;
  permissionMode: PermissionMode;
  privacyTier: PrivacyTier;
  computerKind?: ComputerKind;
  computerId?: string;
  createdAt: string;
  updatedAt: string;
}

/** The kinds of event in a thread. */
export type ThreadEventType =
  | "user_message"
  | "assistant_message"
  | "delegate_started"
  | "delegate_completed"
  | "delegate_failed"
  | "handoff_created"
  | "handoff_applied"
  | "artifact_attached"
  | "decision_recorded"
  | "approval_requested"
  | "approval_resolved"
  | "tool_event"
  | "swarm_started"
  | "swarm_completed"
  | "swarm_failed"
  /** The job was not split, and `text` says so. The thread's own agent answers it. */
  | "swarm_skipped"
  | "memory_updated"
  | "memory_quarantined"
  | "memory_conflict"
  | "checkpoint_reverted"
  | "turn_quarantined"
  | "turn_interrupted"
  | "error";

/** Something that happened in a thread, in order. */
export interface ThreadEvent {
  seq: number;
  id: string;
  threadId: string;
  type: ThreadEventType;
  provider?: ProviderId;
  model?: string;
  payload: Record<string, unknown>;
  createdAt: string;
}

/** Checks an `UsageRecord`. */
export const UsageRecordSchema = z.object({
  id: z.string().min(1),
  projectId: z.string().min(1),
  threadId: z.string().min(1),
  provider: ProviderIdSchema,
  model: z.string().min(1),
  billingKind: BillingKindSchema,
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  cachedInputTokens: z.number().int().nonnegative().default(0),
  /** Null when the provider gives no price for the model. Show it as unknown, never as zero. */
  estimatedCostUsd: z.number().nonnegative().nullable(),
  estimatedSavingsUsd: z.number().nonnegative().nullable(),
  sharedKvReads: z.number().int().nonnegative().optional(),
  naiveKvReads: z.number().int().nonnegative().optional(),
  durationMs: z.number().int().nonnegative().optional(),
  createdAt: z.string().min(1),
});
/** The tokens and cost of one turn. */
export type UsageRecord = z.infer<typeof UsageRecordSchema>;

/** What one model used, added up. */
export interface ModelUsage {
  provider: ProviderId;
  model: string;
  billingKind: UsageRecord["billingKind"];
  turns: number;
  inputTokens: number;
  outputTokens: number;
  /** Turns whose price was not known. They are missing from `costUsd`. */
  unknownCostTurns: number;
  costUsd: number;
}

/** Tokens and cost added up. */
export interface UsageSummary {
  totalTurns: number;
  localFreeTurns: number;
  subscriptionTurns: number;
  apiMeteredTurns: number;
  /** Metered turns whose price was not known. They are missing from the totals below. */
  unknownCostTurns: number;
  totalVeniceUsd: number;
  totalSavingsUsd: number;
  totalInputTokens: number;
  totalOutputTokens: number;
  totalCachedTokens: number;
  totalSharedKvReads: number;
  totalNaiveKvReads: number;
  byProvider: Record<
    string,
    {
      turns: number;
      inputTokens: number;
      outputTokens: number;
      cachedTokens: number;
      unknownCostTurns: number;
      costUsd: number;
      savingsUsd: number;
    }
  >;
}
