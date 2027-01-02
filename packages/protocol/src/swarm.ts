import { z } from "zod";
import { ProviderIdSchema } from "./base.js";

/** Checks a `SwarmPhase`. */
export const SwarmPhaseSchema = z.enum(["planning", "working", "joining", "done", "failed", "stopped"]);
/** Where a swarm is: splitting the goal, working, joining the results, or how it ended. */
export type SwarmPhase = z.infer<typeof SwarmPhaseSchema>;

/** Checks a `SwarmTaskState`. */
export const SwarmTaskStateSchema = z.enum(["waiting", "working", "asking", "done", "failed", "stopped"]);
/** Where one task of a swarm is. `asking` waits for a person to answer an approval. */
export type SwarmTaskState = z.infer<typeof SwarmTaskStateSchema>;

/** Checks a `SwarmTask`. */
export const SwarmTaskSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  brief: z.string().optional(),
  provider: ProviderIdSchema,
  /** Empty for an agent of a council that could not start, because it has no model to offer. */
  model: z.string(),
  state: SwarmTaskStateSchema,
  /** The tool it used last, or the one it asks about, with the file, command or address it was for. */
  step: z.object({ tool: z.string().min(1), target: z.string().optional(), finished: z.boolean().optional() }).optional(),
  /** About how many tokens it sent in each `activityMs` since it started. Long tasks get longer stretches, not more of them. */
  activity: z.array(z.number().nonnegative()),
  activityMs: z.number().int().positive(),
  startedAt: z.string().optional(),
  durationMs: z.number().int().nonnegative().optional(),
  /** Read and written, as the provider counts them. Grows as it works, or is known at the end, as the provider says it. */
  tokens: z.number().int().nonnegative().optional(),
  /** It works in the project's own folder, not in a separate copy. */
  sharedFolder: z.boolean().optional(),
  changes: z.object({ files: z.array(z.string()), insertions: z.number().int(), deletions: z.number().int() }).optional(),
  /** What became of its changes when the work was joined. */
  joined: z.enum(["applied", "conflict", "no_changes", "skipped"]).optional(),
  conflictFiles: z.array(z.string()).optional(),
  /** What it said at the end. */
  summary: z.string().optional(),
  /** In a council, what it said after reading the others' answers. */
  reply: z.string().optional(),
  error: z.string().optional(),
  /** The file its changes are kept in while they are not in the project. */
  keptIn: z.string().optional(),
});
/** One task of a swarm and the agent that does it. */
export type SwarmTask = z.infer<typeof SwarmTaskSchema>;

/** Checks a `SwarmSnapshot`. */
export const SwarmSnapshotSchema = z.object({
  swarmId: z.string().min(1),
  threadId: z.string().min(1),
  /** `council` when every agent answers the same question. Without it, each does its own part of a job. */
  kind: z.literal("council").optional(),
  goal: z.string().min(1),
  phase: SwarmPhaseSchema,
  /** How many work at once. */
  maxWorkers: z.number().int().min(1).max(8),
  /** Every task, in the order they were planned, the waiting ones too. */
  tasks: z.array(SwarmTaskSchema),
  /** Of the tasks that have ended. */
  tokens: z.number().int().nonnegative(),
  /** Of the tasks that have ended. Null when one of them has no known price. */
  costUsd: z.number().nonnegative().nullable(),
  /** One sentence about the whole of it, such as why it ended early. */
  note: z.string().optional(),
  /** It was stopped before all of the job was split into tasks. Going on plans what is missing. */
  unplanned: z.literal(true).optional(),
  startedAt: z.string().min(1),
  updatedAt: z.string().min(1),
});
/** The whole state of a swarm at one moment. */
export type SwarmSnapshot = z.infer<typeof SwarmSnapshotSchema>;

/** Checks a `PromptRefinementResult`. */
export const PromptRefinementResultSchema = z.object({
  original: z.string(),
  refined: z.string().min(1),
  summary: z.string().min(1),
  suggestedWorkers: z.number().int().min(1).max(8),
  suggestedTasks: z.array(
    z.object({
      title: z.string().min(1),
      brief: z.string().min(1),
    }),
  ),
  provider: ProviderIdSchema,
  model: z.string().min(1),
});
/** A rewritten prompt, with what was assumed. */
export type PromptRefinementResult = z.infer<typeof PromptRefinementResultSchema>;
