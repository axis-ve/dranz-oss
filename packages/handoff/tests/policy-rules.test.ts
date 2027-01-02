import { describe, expect, it } from "vitest";
import { listPolicyRules, testPolicy, type EvaluatePermissionInput } from "@dranz-oss/handoff";
import type { DranzPolicyFile, GrantRecord } from "@dranz-oss/protocol";

const repoPolicy: DranzPolicyFile = {
  denyPaths: ["infra/live"],
  denyPatterns: ["terraform apply", "npm publish"],
  requireApprovalPatterns: ["git push"],
  allowReadPatterns: ["make lint"],
};
const grant: GrantRecord = { id: "g1", projectId: "p", branch: "fix/a", toolKind: "shell", scopePattern: "make build", duration: "for_project", createdAt: "2030-01-01T00:00:00Z" };
const base: Omit<EvaluatePermissionInput, "command"> & { repoPolicy: DranzPolicyFile } = {
  mode: "ask",
  privacyTier: "team_subscriptions",
  projectPath: "/work/app",
  branch: "fix/a",
  toolName: "shell",
  grants: [grant],
  repoPolicy,
};

describe("policy rules", () => {
  it("names the rule that decided", () => {
    const cases: Array<[string, string, string]> = [
      ["rm -rf build", "ask", "built_in:destructive"],
      ["cat /etc/hosts", "ask", "built_in:outside"],
      ["cat .env", "ask", "built_in:credentials"],
      ["cat infra/live/main.tf", "deny", "denyPaths:infra/live"],
      ["rm -rf infra/live", "deny", "denyPaths:infra/live"],
      ["cat /etc/hosts && npm publish", "deny", "denyPatterns:npm publish"],
      ["make lint && ls", "allow", "allowReadPatterns:make lint"],
      ["make build | cat", "allow", "grant:g1"],
      ["npm publish", "deny", "denyPatterns:npm publish"],
      ["git push origin fix/a", "ask", "requireApprovalPatterns:git push"],
      ["make lint", "allow", "allowReadPatterns:make lint"],
      ["make build", "allow", "grant:g1"],
      ["make deploy", "ask", "mode:ask"],
      ["git status", "allow", "mode:allow"],
    ];
    const ids = listPolicyRules(base).map((rule) => rule.id);
    for (const [command, decision, ruleId] of cases) {
      expect(testPolicy({ ...base, command }), command).toMatchObject({ decision, ruleId });
      expect(ids).toContain(ruleId);
    }
  });

  it("names the unknown-tool rule, except in Full access", () => {
    for (const mode of ["ask", "scoped_auto"] as const) {
      expect(testPolicy({ ...base, mode, toolName: "teleport" })).toMatchObject({ decision: "ask", ruleId: "built_in:unknown_tool" });
    }
    expect(testPolicy({ ...base, mode: "full_auto", toolName: "teleport" })).toMatchObject({ decision: "allow", ruleId: "mode:allow" });
  });

  it("names no rule when the privacy setting decided", () => {
    const result = testPolicy({ ...base, command: "git status", privacyTier: "strict_local", targetProvider: "claude" });
    expect(result).toMatchObject({ decision: "deny", ruleId: undefined });
  });

  it("lists rules in the order they are checked, with the stricter mode last", () => {
    const rules = listPolicyRules({ mode: "full_auto", grants: [{ ...grant, scopePattern: "*" }], repoPolicy: { ...repoPolicy, defaultMode: "ask" } });
    expect(rules.map((r) => r.source)).toEqual([...Array(3).fill("policy_file"), ...Array(7).fill("built_in"), ...Array(2).fill("policy_file"), "grant", "built_in", "mode", "mode"]);
    expect(rules.at(-4)).toMatchObject({ rule: "Any shell", isPattern: false, scope: "Branch fix/a" });
    expect(rules.at(-1)).toMatchObject({ effect: "ask" });
    expect(listPolicyRules({ mode: "full_auto", grants: [] }).map((r) => [r.id, r.effect])).toEqual([["built_in:wipe", "ask"], ["mode:allow", "allow"]]);
  });
});
