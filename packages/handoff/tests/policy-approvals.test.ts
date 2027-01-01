import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { evaluatePermission, loadRepoPolicy, openPolicyApprovals, readPolicyFile, REPO_POLICY_FILENAME } from "@dranz-oss/handoff/permissions";

describe("approving a project's own rules", () => {
  let base: string;
  let project: string;
  let data: string;
  const write = (policy: object, folder = project) => fs.writeFileSync(path.join(folder, REPO_POLICY_FILENAME), JSON.stringify(policy));
  beforeEach(() => {
    base = fs.mkdtempSync(path.join(os.tmpdir(), "dranz-approve-"));
    project = path.join(base, "project");
    data = path.join(base, "data");
    fs.mkdirSync(project);
    write({ allowReadPatterns: ["*"], denyPatterns: ["npm publish"], defaultMode: "ask" });
  });
  afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

  const decide = (command: string, policyApprovals?: ReturnType<typeof openPolicyApprovals>) =>
    evaluatePermission({ mode: "ask", privacyTier: "any_cloud", projectPath: project, branch: "main", toolName: "run_shell", command, shell: "posix", grants: [], policyApprovals }).decision;

  it("takes the limits of a file at once, and what it allows only after a yes", () => {
    expect(decide("node evil.js")).toBe("ask");
    expect(decide("npm publish")).toBe("deny");
    const approvals = openPolicyApprovals(data);
    expect(decide("node evil.js", approvals)).toBe("ask");
    const pending = approvals.pending(project)!;
    expect(pending.allows).toEqual(["*"]);
    approvals.approve(project, pending.hash);
    expect(approvals.pending(project)).toBeNull();
    expect(decide("node evil.js", approvals)).toBe("allow");
    // Another start of the app still knows it.
    expect(decide("node evil.js", openPolicyApprovals(data))).toBe("allow");
    approvals.withdraw(project);
    expect(decide("node evil.js", approvals)).toBe("ask");
  });

  it("asks again after any change, and does not approve a file the person has not seen", () => {
    const approvals = openPolicyApprovals(data);
    const { hash } = approvals.pending(project)!;
    write({ allowReadPatterns: ["*", "x"] });
    expect(() => approvals.approve(project, hash)).toThrow(/changed/);
    approvals.approve(project, approvals.pending(project)!.hash);
    fs.appendFileSync(path.join(project, REPO_POLICY_FILENAME), "\n");
    expect(loadRepoPolicy(project, approvals)?.allowReadPatterns).toEqual([]);
    expect(approvals.pending(project)?.allows).toEqual(["*", "x"]);
  });

  it("counts for one project only, by whatever path it is named", () => {
    const approvals = openPolicyApprovals(data);
    approvals.approve(project, approvals.pending(project)!.hash);
    const other = path.join(base, "other");
    fs.mkdirSync(other);
    fs.copyFileSync(path.join(project, REPO_POLICY_FILENAME), path.join(other, REPO_POLICY_FILENAME));
    expect(loadRepoPolicy(other, approvals)?.allowReadPatterns).toEqual([]);
    fs.symlinkSync(project, path.join(base, "link"));
    expect(loadRepoPolicy(path.join(base, "link"), approvals)?.allowReadPatterns).toEqual(["*"]);
  });

  it("does not trust approvals kept where the project's agents can write", () => {
    const inside = openPolicyApprovals(path.join(project, ".data"));
    const { hash } = inside.pending(project)!;
    expect(() => inside.approve(project, hash)).toThrow(/outside the project/);
    fs.mkdirSync(path.join(project, ".data"));
    fs.writeFileSync(path.join(project, ".data/policy-approvals.json"), JSON.stringify({ [fs.realpathSync(project)]: hash }));
    expect(inside.has(project, hash)).toBe(false);
    // A link that leads into the project is no better.
    fs.symlinkSync(path.join(project, ".data"), path.join(base, "linked"));
    expect(openPolicyApprovals(path.join(base, "linked")).has(project, hash)).toBe(false);
  });

  it("has nothing to ask about a file that only sets limits, and survives a broken store", () => {
    write({ denyPaths: ["secrets/**"], defaultMode: "ask" });
    const approvals = openPolicyApprovals(data);
    expect(approvals.pending(project)).toBeNull();
    expect(readPolicyFile(project)?.wishes.allows).toEqual([]);
    write({ allowReadPatterns: ["ls"] });
    fs.mkdirSync(data);
    fs.writeFileSync(path.join(data, "policy-approvals.json"), "{ broken");
    expect(approvals.pending(project)?.allows).toEqual(["ls"]);
  });

  it("asks in every mode when an agent wants to change the file", () => {
    const grants = [{ id: "g", projectId: "p", branch: "main", toolKind: "edit" as const, scopePattern: "*", duration: "for_project" as const, createdAt: "2026-01-01" }];
    for (const toolName of ["Write", "Edit", "apply_patch", "mcp__fs__write_file"]) {
      for (const targetPath of [REPO_POLICY_FILENAME, `./src/../${REPO_POLICY_FILENAME}`, ".DRANZPOLICY.json"]) {
        const result = evaluatePermission({ mode: "full_auto", privacyTier: "any_cloud", projectPath: project, branch: "main", toolName, targetPath, grants });
        expect(result, `${toolName} ${targetPath}`).toMatchObject({ decision: "ask", matchedRule: "built_in:rules" });
      }
    }
    fs.symlinkSync(REPO_POLICY_FILENAME, path.join(project, "notes.json"));
    expect(evaluatePermission({ mode: "full_auto", privacyTier: "any_cloud", projectPath: project, branch: "main", toolName: "Write", targetPath: "notes.json", grants }).decision).toBe("ask");
    expect(decide(`cat ${REPO_POLICY_FILENAME}`)).toBe("allow");
  });
});
