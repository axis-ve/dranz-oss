import { z } from "zod";
import { DeliveredArtifactSchema } from "./artifacts.js";
import { ModelPinSchema, PrivacyTierSchema, ProviderIdSchema, type ModelPin, type PermissionMode, type ProviderId } from "./base.js";
import { HandoffMemoryContextSchema } from "./memory.js";
import type { RefusedBy } from "./permissions.js";
import type { ProviderTurnResult } from "./provider.js";
import type { UsageRecord } from "./records.js";

/** Checks a `DecisionStatus`. */
export const DecisionStatusSchema = z.enum(["active", "superseded"]);
/** Whether a decision still holds. */
export type DecisionStatus = z.infer<typeof DecisionStatusSchema>;

/** Checks a `Decision`. */
export const DecisionSchema = z.object({
  id: z.string().min(1),
  threadId: z.string().min(1),
  statement: z.string().min(1),
  rationale: z.string().optional(),
  scope: z.string().min(1),
  status: DecisionStatusSchema,
  sourceProvider: ProviderIdSchema,
  /** "agent" when an agent wrote it down itself. Models are told the user did not confirm it. */
  recordedBy: z.enum(["user", "agent"]).optional(),
  createdAt: z.string().min(1),
});
/** Something settled in a thread that later agents must keep to. */
export type Decision = z.infer<typeof DecisionSchema>;

/** Checks a `CheckoutSnapshot`. */
export const CheckoutSnapshotSchema = z.object({
  projectPath: z.string().min(1),
  isGitRepo: z.boolean(),
  branch: z.string(),
  headSha: z.string(),
  dirtyFiles: z.array(
    z.object({
      path: z.string(),
      status: z.string(),
    }),
  ),
  diffStat: z.string(),
  diffExcerpt: z.string(),
  truncated: z.boolean(),
});
/** The state of a Git checkout at one moment. */
export type CheckoutSnapshot = z.infer<typeof CheckoutSnapshotSchema>;

/** Checks a `VerificationStatus`. */
export const VerificationStatusSchema = z.enum(["passed", "failed"]);
/** Whether a recorded verification command passed (exit 0) or failed (non-zero). */
export type VerificationStatus = z.infer<typeof VerificationStatusSchema>;

/** Checks a `VerificationEntry`. */
export const VerificationEntrySchema = z.object({
  command: z.string().min(1),
  exitCode: z.number().int(),
  /** Derived strictly from real tool execution exit code. */
  status: VerificationStatusSchema.optional(),
  summary: z.string(),
  excerpt: z.string(),
  /** ISO timestamp of when the check finished (mirrors `at`). */
  recordedAt: z.string().min(1).optional(),
  at: z.string().min(1),
});
/** A check that was run, such as a test command, and how it went. */
export type VerificationEntry = z.infer<typeof VerificationEntrySchema>;

/** Checks a `HandoffBrief`. */
export const HandoffBriefSchema = z.object({
  goal: z.string().min(1),
  rules: z.array(z.string()),
  decisions: z.array(z.string()),
  openWork: z.array(z.string()),
  testResults: z.array(VerificationEntrySchema),
  summary: z.string().optional(),
});
/** Structured outgoing brief passed between agents and editable by the user before handoff. */
export type HandoffBrief = z.infer<typeof HandoffBriefSchema>;

/** Checks `HandoffBriefEdits`. */
export const HandoffBriefEditsSchema = z.object({
  goal: z.string().optional(),
  request: z.string().optional(),
  rules: z.array(z.string()).optional(),
  openWork: z.array(z.string()).optional(),
  summary: z.string().optional(),
});
/** User overrides applied on top of a compiled handoff brief before sending it to the next agent. */
export type HandoffBriefEdits = z.infer<typeof HandoffBriefEditsSchema>;

/** Checks a `ConversationTurn`. */
export const ConversationTurnSchema = z.object({
  role: z.enum(["user", "assistant", "delegate"]),
  provider: ProviderIdSchema.optional(),
  model: z.string().optional(),
  content: z.string(),
});
/** One message of a conversation. */
export type ConversationTurn = z.infer<typeof ConversationTurnSchema>;

/** The version written into every handoff packet. */
export const HANDOFF_PACKET_SCHEMA_VERSION = "1.0" as const;

/** Checks a `HandoffPacketV1`. */
export const HandoffPacketV1Schema = z.object({
  version: z.literal("1.0"),
  packetId: z.string().min(1),
  createdAt: z.string().min(1),
  mode: z.enum(["handoff", "delegate"]),
  source: z.object({
    provider: ProviderIdSchema,
    model: z.string().min(1),
    threadId: z.string().min(1),
    turnId: z.string().optional(),
  }),
  target: ModelPinSchema,
  privacy: z.object({
    tier: PrivacyTierSchema,
    allowedProviders: z.array(ProviderIdSchema),
    redactionApplied: z.boolean(),
  }),
  checkout: CheckoutSnapshotSchema,
  /** What the thread is about: the first thing the user asked for. For a delegated task, that task. */
  goal: z.string().min(1),
  /** What the user asks of the next agent now. Packets from before this was kept have it as the goal. */
  request: z.string().min(1).optional(),
  acceptanceCriteria: z.array(z.string()),
  /** Explicit rules and constraints to keep in effect after the handoff. */
  rules: z.array(z.string()).optional(),
  /** Remaining open work items for the incoming agent. */
  openWork: z.array(z.string()).optional(),
  decisions: z.array(DecisionSchema),
  artifacts: z.array(DeliveredArtifactSchema),
  verificationTrail: z.array(VerificationEntrySchema),
  /** Structured recorded test runs grounded strictly in real tool execution (mirrors `verificationTrail`). */
  testRuns: z.array(VerificationEntrySchema).optional(),
  /** Structured outgoing handoff brief (including any user edits). */
  brief: HandoffBriefSchema.optional(),
  /** Number of set-aside/wrong turns excluded from this packet. */
  setAsideCount: z.number().int().nonnegative().optional(),
  conversationDigest: z.object({
    recentTurns: z.array(ConversationTurnSchema),
    omittedTurnCount: z.number().int().nonnegative(),
    /** What the user wrote in the turns that were left out, oldest first. The goal is not repeated here. */
    earlierUserMessages: z.array(z.string()).optional(),
    /** What the agents said in the turns that were left out, shortened. `before` is the place in `earlierUserMessages` it comes before. */
    earlierAgentNotes: z.array(z.object({ before: z.number().int().nonnegative(), text: z.string() })).optional(),
    /** What was said in the omitted turns about the thing that is asked now, word for word. */
    aboutRequest: z.array(z.object({ turn: z.number().int().nonnegative(), role: z.string(), text: z.string() })).optional(),
    /** How many of those did not fit either. */
    unfitUserMessages: z.number().int().positive().optional(),
    /** What the leaving agent wrote down for the next one. */
    summaryText: z.string().optional(),
    charBudget: z.number().int().positive(),
  }),
  memoryContext: HandoffMemoryContextSchema.optional(),
  tokenEstimate: z.number().int().nonnegative(),
});
/** Everything one agent passes to the next: the task, recent turns, decisions, files and the state of the checkout. */
export type HandoffPacketV1 = z.infer<typeof HandoffPacketV1Schema>;

/** The handoff packet as JSON Schema, for tools that do not use Zod. */
export function exportHandoffPacketJsonSchema(): Record<string, unknown> {
  return z.toJSONSchema(HandoffPacketV1Schema) as Record<string, unknown>;
}

/** A task for another agent, whose answer comes back to this thread. */
export interface DelegateRequest {
  threadId: string;
  projectId: string;
  /** Folder to work in. Omitted, or the project's own folder, means wherever the thread works. */
  projectPath?: string;
  /** The folder that `projectPath` is a temporary copy of. The copy goes by its branch and by what was allowed there. */
  copyOf?: string;
  sourceProvider: ProviderId;
  sourceModel: string;
  target: ModelPin;
  goal: string;
  /** What the person wrote, tags and all. It is saved in the conversation before the work starts, like any message. */
  message?: string;
  /** The group this is one part of. */
  swarmId?: string;
  acceptanceCriteria?: string[];
  artifactIds?: string[];
  permissionMode?: PermissionMode;
  /** It can look and not touch: every question it has is answered with no, and nothing that was allowed before counts. Being refused then does not mean that it could not do its work. */
  readOnly?: boolean;
  maxPromptChars?: number;
  signal?: AbortSignal;
}

/** What the other agent answered, and what it cost. */
export interface DelegateResult {
  packet: HandoffPacketV1;
  result: ProviderTurnResult;
  usage: UsageRecord;
  /** Set when it was not allowed to do its work. Its answer then tells of no change. */
  refusedBy?: RefusedBy;
}
