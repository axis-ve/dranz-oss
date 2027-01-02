import { z } from "zod";
import { RiskLevelSchema, ToolKindSchema, type ProviderId, type RiskLevel, type ToolKind } from "./base.js";

/** Checks a `GrantDuration`. */
export const GrantDurationSchema = z.enum(["once", "for_thread", "for_project"]);
/** How long a grant lasts. */
export type GrantDuration = z.infer<typeof GrantDurationSchema>;

/** Checks a `GrantRecord`. */
export const GrantRecordSchema = z.object({
  id: z.string().min(1),
  projectId: z.string().min(1),
  threadId: z.string().optional(),
  branch: z.string().min(1),
  toolKind: ToolKindSchema,
  scopePattern: z.string().min(1),
  duration: GrantDurationSchema,
  createdAt: z.string().min(1),
});
/** A permission the user gave: which kind of action, for which pattern, on which branch and for how long. */
export type GrantRecord = z.infer<typeof GrantRecordSchema>;

/** A grant that no longer applies, with who ended it, when and why. */
export interface RevokedGrantRecord extends GrantRecord {
  revokedAt: string;
  /** A name or id from your app. Missing when it was not given. */
  revokedBy?: string;
  reason?: string;
}

/** Checks a `PolicyEvaluation`. */
export const PolicyEvaluationSchema = z.object({
  decision: z.enum(["allow", "ask", "deny"]),
  risk: RiskLevelSchema,
  toolKind: ToolKindSchema,
  reason: z.string().min(1),
  matchedGrantId: z.string().optional(),
  /** Id of the rule that decided, as `listPolicyRules` lists them. Missing when the privacy setting did. */
  matchedRule: z.string().optional(),
  /** The one part of a longer line that needed asking. Remember this instead of the whole line. */
  grantPattern: z.string().optional(),
  outsideCheckout: z.boolean().optional(),
  destructive: z.boolean().optional(),
});
/** The gate's answer for one action: allow, ask or deny, with the reason. */
export type PolicyEvaluation = z.infer<typeof PolicyEvaluationSchema>;

/** A question to the user about one action. The agent waits for the answer. */
export interface ApprovalRequest {
  id: string;
  threadId: string;
  projectPath: string;
  branch: string;
  provider: ProviderId;
  toolName: string;
  title: string;
  detail: string;
  /** What an app's own tool was given. */
  input?: Record<string, unknown>;
  /** What is in the file now, when all of it would be written over. Read from the disk, never told by the agent. Empty for a new file. */
  previousText?: string;
  /** What it is about, short enough for one line: the command, or the file as seen from the folder. */
  target?: string;
  /** What the asking agent works on, when several work at once. */
  task?: string;
  options: Array<{ id: string; label: string; kind: "allow_once" | "allow_always" | "deny" }>;
  risk?: RiskLevel;
  reason?: string;
  /** What choosing the "allow_always" option remembers for this branch. */
  grant?: { toolKind: ToolKind; scopePattern: string };
}

/** Who refused an action: the user, the rules, or nobody because no answer came. */
export type RefusedBy = "person" | "rules" | "nobody";

/** The user's answer to an approval request. */
export interface ApprovalDecision {
  approved: boolean;
  /** Set with `approved: false` when no person said no, for example because the question timed out. */
  unanswered?: boolean;
  /** Set with `approved: false` when it was decided without a person, for example `rules` when your app has a rule for it. */
  refusedBy?: RefusedBy;
  optionId?: string;
  reason?: string;
}
