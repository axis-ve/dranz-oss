import { z } from "zod";
import { ProviderIdSchema } from "./base.js";

/** Checks a `RunResult`. */
export const RunResultSchema = z.enum(["running", "finished", "failed", "stopped", "blocked", "interrupted"]);
/** How a run ended, or whether it is still in flight. `stopped` means by the user, `blocked` that something other than the model was in the way, `interrupted` that it ended before it was finished: the app closed, or the answer was cut off. */
export type RunResult = z.infer<typeof RunResultSchema>;

/** Checks a `RunKind`. */
export const RunKindSchema = z.enum(["message", "delegate", "handoff", "history"]);
/** What a run was for. `history` is usage from before runs were recorded: it counts as use and is never graded. */
export type RunKind = z.infer<typeof RunKindSchema>;

/** Checks a `RunRecord`. */
export const RunRecordSchema = z.object({
  id: z.string().min(1),
  projectId: z.string().min(1),
  threadId: z.string().min(1),
  provider: ProviderIdSchema,
  model: z.string(),
  kind: RunKindSchema,
  result: RunResultSchema,
  /** The kind of problem, such as `rate_limited` or `refused`. Never its text. */
  reason: z.string().optional(),
  startedAt: z.string().min(1),
  durationMs: z.number().int().nonnegative().optional(),
  /** When the user went back to a point before this run. */
  undoneAt: z.string().optional(),
});
/** One time an agent was put to work, and how that ended. */
export type RunRecord = z.infer<typeof RunRecordSchema>;

/** Checks a `ReportGrade`. */
export const ReportGradeSchema = z.enum(["A", "B", "C", "D"]);
/** The share of graded runs whose work was kept: A from 95%, B from 85%, C from 70%, D below that. */
export type ReportGrade = z.infer<typeof ReportGradeSchema>;

/** Checks a `ModelReport`. */
export const ModelReportSchema = z.object({
  provider: ProviderIdSchema,
  model: z.string(),
  /** Every run but the blocked ones. */
  runs: z.number().int().nonnegative(),
  /** The runs that say something about the model: `kept`, `undone` and `failed`. */
  graded: z.number().int().nonnegative(),
  /** Finished, and not undone. */
  kept: z.number().int().nonnegative(),
  undone: z.number().int().nonnegative(),
  failed: z.number().int().nonnegative(),
  stopped: z.number().int().nonnegative(),
  blocked: z.number().int().nonnegative(),
  /** What was in the way of the blocked ones, by the `reason` of the run: `refused`, `auth_failed`, `rate_limited`, `network_error` and so on. Without it they all count as refused. */
  blockedBy: z.record(z.string(), z.number().int().positive()).optional(),
  /** Missing until enough runs are graded. */
  grade: ReportGradeSchema.optional(),
  /** Graded runs still needed for a grade. */
  toGo: z.number().int().nonnegative(),
  /** The middle one of the times that finished runs took. */
  typicalMs: z.number().int().nonnegative().optional(),
  lastUsedAt: z.string(),
});
/** How one model has done for this user. It says nothing about how the model does for others. */
export type ModelReport = z.infer<typeof ModelReportSchema>;

/** Checks a `ReportCard`. */
export const ReportCardSchema = z.object({
  /** Most used first. */
  models: z.array(ModelReportSchema),
  runsToGrade: z.number().int().positive(),
  /** Missing unless one model is ahead by more than chance explains. */
  best: z.object({ provider: ProviderIdSchema, model: z.string() }).optional(),
  /** At least two models have a grade, and they are too close to call. */
  tied: z.boolean(),
});
/** How every model has done for this user, from the runs on this computer. */
export type ReportCard = z.infer<typeof ReportCardSchema>;
