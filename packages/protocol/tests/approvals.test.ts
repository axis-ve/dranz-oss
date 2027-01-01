import { describe, expect, it } from "vitest";
import { evaluateApprovalChain, openStepFor, type ApprovalChainRule, type ApprovalVote } from "@dranz-oss/protocol";

const rule: ApprovalChainRule = {
  requestedBy: "ana",
  steps: [
    { id: "owner", label: "Code owner", approverIds: ["ana", "ben", "cy"] },
    { id: "security", label: "Security", needed: 2, approverIds: ["ben", "dee", "eli"] },
  ],
};
const vote = (stepId: string, personId: string, decision: ApprovalVote["decision"] = "approve"): ApprovalVote => ({ stepId, personId, decision, at: "2030-01-01T00:00:00Z" });

describe("approval chain", () => {
  it("is approved only when every step has enough different people", () => {
    const votes = [vote("owner", "ben"), vote("security", "dee")];
    expect(evaluateApprovalChain(rule, votes)).toMatchObject({ state: "waiting", steps: [{ state: "approved" }, { state: "waiting", missing: 1, possible: true }] });
    expect(evaluateApprovalChain(rule, [...votes, vote("security", "eli")]).state).toBe("approved");
  });

  it("ignores votes that break the two-person rule, and says why", () => {
    const result = evaluateApprovalChain(rule, [
      vote("owner", "ana"),
      vote("security", "dee"),
      vote("owner", "zed"),
      vote("owner", "ben"),
      vote("security", "ben"),
    ]);
    expect(result.ignored.map((i) => i.reason)).toEqual(["own_request", "step_not_open", "not_an_approver", "already_approved"]);
    expect(result.state).toBe("waiting");
  });

  it("stops at a rejection, and nothing after it counts", () => {
    const result = evaluateApprovalChain(rule, [vote("owner", "ben"), vote("security", "dee", "reject"), vote("security", "eli")]);
    expect(result).toMatchObject({ state: "rejected", steps: [{ state: "approved" }, { state: "rejected" }], ignored: [{ reason: "already_decided" }] });
  });

  it("says when too few people are left to finish", () => {
    const small = { requestedBy: "ana", steps: [{ id: "one", label: "One", approverIds: ["ana"] }] };
    expect(evaluateApprovalChain(small, []).steps[0]!.possible).toBe(false);
  });

  it("never approves a chain without steps", () => {
    expect(evaluateApprovalChain({ requestedBy: "ana", steps: [] }, []).state).toBe("waiting");
  });

  it("finds the step a person can decide on", () => {
    expect(openStepFor(rule, [], "ana")).toBeUndefined();
    expect(openStepFor(rule, [], "ben")).toBe("owner");
    expect(openStepFor(rule, [], "dee")).toBeUndefined();
    expect(openStepFor(rule, [vote("owner", "ben")], "ben")).toBeUndefined();
    expect(openStepFor(rule, [vote("owner", "ben")], "dee")).toBe("security");
  });
});
