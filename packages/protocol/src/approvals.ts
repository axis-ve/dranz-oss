/** One step of an approval chain: who may approve it, and how many of them it needs. */
export interface ApprovalStepRule {
  id: string;
  label: string;
  /** Different people needed. Defaults to 1. */
  needed?: number;
  /** Ids of the people who may approve this step. */
  approverIds: string[];
}

/** Who must approve something, step by step. */
export interface ApprovalChainRule {
  /** The person the request is for. They can never approve it. For an agent's request, the person who started the agent. */
  requestedBy: string;
  /** Steps in order. A step opens when the one before it is complete. */
  steps: ApprovalStepRule[];
}

/** One person's answer to one step. */
export interface ApprovalVote {
  stepId: string;
  personId: string;
  decision: "approve" | "reject";
  at: string;
}

/** Why a vote did not count. */
export type VoteIgnoredReason = "own_request" | "not_an_approver" | "already_approved" | "step_not_open" | "already_decided";

/** Where an approval chain stands. */
export interface ApprovalChainResult {
  state: "approved" | "rejected" | "waiting";
  steps: Array<{
    id: string;
    state: "approved" | "rejected" | "waiting" | "later";
    approvedBy: string[];
    /** Approvals this step still needs. */
    missing: number;
    /** False when too few people are left to finish this step, so the chain is stuck until its rule changes. */
    possible: boolean;
  }>;
  /** Votes that did not count, and why. */
  ignored: Array<{ vote: ApprovalVote; reason: VoteIgnoredReason }>;
}

/**
 * Works out where an approval chain stands from its rule and the votes, in the order they were made.
 * One person counts once in the whole chain, so two steps always mean two people.
 * It trusts `personId`: check who is voting before you record the vote.
 */
export function evaluateApprovalChain(rule: ApprovalChainRule, votes: ApprovalVote[]): ApprovalChainResult {
  const approvals: string[][] = rule.steps.map(() => []);
  const used = new Set<string>();
  const ignored: ApprovalChainResult["ignored"] = [];
  const isDone = (index: number) => approvals[index]!.length >= Math.max(1, rule.steps[index]!.needed ?? 1);
  const openIndex = () => rule.steps.findIndex((_, index) => !isDone(index));
  let rejectedIndex: number | undefined;

  for (const vote of votes) {
    const idx = openIndex();
    const open = idx >= 0 ? rule.steps[idx] : undefined;
    const reason: VoteIgnoredReason | undefined =
      rejectedIndex !== undefined || !open
        ? "already_decided"
        : vote.personId === rule.requestedBy
          ? "own_request"
          : vote.stepId !== open.id
            ? "step_not_open"
            : !open.approverIds.includes(vote.personId)
              ? "not_an_approver"
              : used.has(vote.personId)
                ? "already_approved"
                : undefined;
    if (reason) ignored.push({ vote, reason });
    else if (vote.decision === "reject") rejectedIndex = idx;
    else {
      used.add(vote.personId);
      approvals[idx]!.push(vote.personId);
    }
  }

  const openIdx = openIndex();
  return {
    // A chain with no steps has nobody to approve it, so it is never approved.
    state: rejectedIndex !== undefined ? "rejected" : openIdx >= 0 || rule.steps.length === 0 ? "waiting" : "approved",
    steps: rule.steps.map((step, index) => {
      const approvedBy = approvals[index]!;
      const missing = Math.max(0, Math.max(1, step.needed ?? 1) - approvedBy.length);
      const free = new Set(step.approverIds.filter((id) => id !== rule.requestedBy && !used.has(id)));
      return {
        id: step.id,
        state: index === rejectedIndex ? "rejected" : missing === 0 ? "approved" : index === openIdx && rejectedIndex === undefined ? "waiting" : "later",
        approvedBy,
        missing,
        possible: free.size >= missing,
      };
    }),
    ignored,
  };
}

/** The step this person can decide on now, if there is one. */
export function openStepFor(rule: ApprovalChainRule, votes: ApprovalVote[], personId: string): string | undefined {
  const result = evaluateApprovalChain(rule, votes);
  const openIdx = result.steps.findIndex((step) => step.state === "waiting");
  const step = openIdx >= 0 ? rule.steps[openIdx] : undefined;
  const counted = result.steps.some((s) => s.approvedBy.includes(personId));
  return step && personId !== rule.requestedBy && !counted && step.approverIds.includes(personId) ? step.id : undefined;
}

/** Why most requests are asked. What is asked for already shows it, so a card can leave these out. */
export const USUAL_REASONS = { command: "Runs a command.", edit: "Edits a file in this folder." } as const;
