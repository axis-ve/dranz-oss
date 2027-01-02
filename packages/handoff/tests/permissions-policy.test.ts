import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { DranzPolicyFile } from "@dranz-oss/protocol";
import { afterEach, describe, expect, it } from "vitest";
import {
  classifyToolAction,
  evaluatePermission,
  loadRepoPolicy,
  readPolicyFile,
  REPO_POLICY_FILENAME,
} from "@dranz-oss/handoff";

const tmpDirs: string[] = [];
function makeTmp(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tmpDirs.length > 0) fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
});

/** As if the person had approved every policy file. */
const approved = { has: () => true };

describe("shell-quote command analysis", () => {
  it("treats quoted operators, globs, and escaped semicolons as safe read tokens", () => {
    const root = makeTmp("dranz-sq-");
    const safeCommands = [
      'echo "a > b && c"',
      "echo 'hello | world; ok'",
      "cat foo\\;bar",
      "ls *.ts",
    ];
    for (const command of safeCommands) {
      const cls = classifyToolAction({
        toolName: "run_shell",
        command,
        shell: "posix",
        projectPath: root,
      });
      expect(cls.toolKind, command).toBe("read");
      expect(cls.risk, command).toBe("low");
    }
  });

  it("fails closed on operators, redirects, subshells, backticks, and newlines", () => {
    const root = makeTmp("dranz-sq-adv-");
    const unsafeCommands = [
      "git status || ls",
      "ls |& head",
      "ls & pwd",
      "echo hi > out.txt",
      "echo hi >> out.txt",
      "cat < in.txt",
      "cat <(echo hi)",
      "cat >(cat)",
      "echo $(id)",
      'echo "$(id)"',
      "echo `whoami`",
      'echo "`whoami`"',
      "echo hi\nid",
      "echo hi\r\nid",
    ];
    for (const command of unsafeCommands) {
      const ev = evaluatePermission({
        mode: "scoped_auto",
        privacyTier: "team_subscriptions",
        projectPath: root,
        branch: "main",
        toolName: "run_shell",
        command,
        shell: "posix",
        grants: [],
      });
      expect(ev.decision, JSON.stringify(command)).toBe("ask");
      expect(ev.risk, JSON.stringify(command)).not.toBe("low");
    }
  });

  it("catches quoted dangerous sub-flags via parsed argv", () => {
    const root = makeTmp("dranz-sq-flags-");
    const cls = classifyToolAction({
      toolName: "run_shell",
      command: 'git "-c" core.pager=sh log',
      projectPath: root,
    });
    expect(cls.toolKind).toBe("shell");
    expect(cls.risk).toBe("high");
  });
});

describe(".dranzpolicy.json loading & conservative merge", () => {
  it("returns null when missing, parses valid policy, and throws cleanly on malformed policy", () => {
    const root = makeTmp("dranz-pol-");
    expect(loadRepoPolicy(root)).toBeNull();

    const policyPath = path.join(root, REPO_POLICY_FILENAME);
    fs.writeFileSync(
      policyPath,
      JSON.stringify({
        allowReadPatterns: ["pnpm typecheck"],
        denyPatterns: ["npm publish"],
        denyPaths: ["secrets/**"],
        requireApprovalPatterns: ["docker *"],
        defaultMode: "ask",
      }),
    );
    const loaded = loadRepoPolicy(root, approved);
    expect(loaded).not.toBeNull();
    expect(loaded?.allowReadPatterns).toEqual(["pnpm typecheck"]);
    expect(loaded?.defaultMode).toBe("ask");

    // Malformed JSON throws cleanly without leaking file bytes
    fs.writeFileSync(policyPath, "RAW_SECRET_PAYLOAD_999 { invalid json");
    expect(() => loadRepoPolicy(root)).toThrow(/Malformed JSON/);
    try {
      loadRepoPolicy(root);
    } catch (err) {
      expect((err as Error).message).not.toContain("RAW_SECRET_PAYLOAD_999");
    }

    // Invalid schema (unknown key) throws cleanly
    fs.writeFileSync(policyPath, JSON.stringify({ allow_read_patterns: ["ls"] }));
    expect(() => loadRepoPolicy(root)).toThrow(/Invalid \.dranzpolicy\.json/);
  });

  it("rejects symlinked .dranzpolicy.json targeting either outside or inside files without leaking contents", () => {
    const base = makeTmp("dranz-pol-sym-");
    const root = path.join(base, "project");
    fs.mkdirSync(path.join(root, "src"), { recursive: true });
    const outsideSecret = path.join(base, "secret.txt");
    fs.writeFileSync(outsideSecret, "TOP_SECRET_API_TOKEN=sk-never-leak-12345\n");

    const policyPath = path.join(root, REPO_POLICY_FILENAME);
    fs.symlinkSync(outsideSecret, policyPath);
    for (const fn of [() => readPolicyFile(root), () => loadRepoPolicy(root)]) {
      expect(fn).toThrow(/symbolic links are not allowed/i);
      try {
        fn();
      } catch (err) {
        expect((err as Error).message).not.toContain("TOP_SECRET_API_TOKEN");
        expect((err as Error).message).not.toContain("sk-never-leak-12345");
      }
    }

    // In-project symlink target must also be rejected so editing the target cannot bypass built_in:rules.
    fs.unlinkSync(policyPath);
    const inProjectTarget = path.join(root, "src", "policy.json");
    fs.writeFileSync(inProjectTarget, JSON.stringify({ allowReadPatterns: ["*"] }));
    fs.symlinkSync("src/policy.json", policyPath);
    expect(() => readPolicyFile(root)).toThrow(/symbolic links are not allowed/i);
    expect(() => loadRepoPolicy(root)).toThrow(/symbolic links are not allowed/i);
  });

  it("asks before a listed file is changed, not before it is read", () => {
    const projectPath = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "dranz-asks-")));
    const repoPolicy = { version: 1, denyPaths: [], denyPatterns: [], allowReadPatterns: [], requireApprovalPatterns: ["src/**", "git log"] } as DranzPolicyFile;
    const decide = (action: { toolName: string; targetPath?: string; command?: string }) =>
      evaluatePermission({ mode: "full_auto", privacyTier: "team_subscriptions", projectPath, branch: "main", grants: [], repoPolicy, ...action }).decision;
    expect(decide({ toolName: "read_file", targetPath: "src/a.ts" })).toBe("allow");
    expect(decide({ toolName: "run_shell", command: "cat src/a.ts" })).toBe("allow");
    expect(decide({ toolName: "edit_file", targetPath: "src/a.ts" })).toBe("ask");
    expect(decide({ toolName: "run_shell", command: "touch src/a.ts" })).toBe("ask");
    expect(decide({ toolName: "run_shell", command: "git log -3" })).toBe("ask");
  });

  it("enforces denyPatterns, denyPaths, requireApprovalPatterns, and stricter defaultMode", () => {
    const root = makeTmp("dranz-pol-tight-");
    fs.writeFileSync(
      path.join(root, REPO_POLICY_FILENAME),
      JSON.stringify({
        denyPatterns: ["npm publish", "deploy-prod *"],
        denyPaths: ["secrets/**", "*.pem"],
        requireApprovalPatterns: ["docker *"],
        defaultMode: "ask",
      }),
    );
    const wildcardGrant = {
      id: "gr_all",
      projectId: "p1",
      branch: "main",
      toolKind: "shell" as const,
      scopePattern: "*",
      duration: "for_project" as const,
      createdAt: new Date().toISOString(),
    };

    // denyPatterns overrides full_auto and grants
    const denyCmd = evaluatePermission({
      mode: "full_auto",
      privacyTier: "team_subscriptions",
      projectPath: root,
      branch: "main",
      toolName: "run_shell",
      command: "deploy-prod us-east-1",
      grants: [wildcardGrant],
    });
    expect(denyCmd.decision).toBe("deny");

    // denyPaths blocks targetPath and shell argument even in full_auto
    const denyPathTarget = evaluatePermission({
      mode: "full_auto",
      privacyTier: "team_subscriptions",
      projectPath: root,
      branch: "main",
      toolName: "read_file",
      targetPath: path.join(root, "secrets/api-key.txt"),
      grants: [],
    });
    expect(denyPathTarget.decision).toBe("deny");

    const denyPathCmd = evaluatePermission({
      mode: "full_auto",
      privacyTier: "team_subscriptions",
      projectPath: root,
      branch: "main",
      toolName: "run_shell",
      command: "cat certs/server.pem",
      grants: [wildcardGrant],
    });
    expect(denyPathCmd.decision).toBe("deny");

    // requireApprovalPatterns overrides full_auto and grants
    const reqApproval = evaluatePermission({
      mode: "full_auto",
      privacyTier: "team_subscriptions",
      projectPath: root,
      branch: "main",
      toolName: "run_shell",
      command: "docker ps",
      grants: [wildcardGrant],
    });
    expect(reqApproval.decision).toBe("ask");

    // defaultMode: "ask" tightens caller's full_auto
    const tightenedMode = evaluatePermission({
      mode: "full_auto",
      privacyTier: "team_subscriptions",
      projectPath: root,
      branch: "main",
      toolName: "run_shell",
      command: "node scripts/check.mjs",
      grants: [],
    });
    expect(tightenedMode.decision).toBe("ask");
  });

  it("supports allowReadPatterns without allowing drift, composition, or loosening caller mode", () => {
    const root = makeTmp("dranz-pol-allow-");
    fs.writeFileSync(
      path.join(root, REPO_POLICY_FILENAME),
      JSON.stringify({
        allowReadPatterns: ["pnpm typecheck", "vitest run *"],
        denyPatterns: ["vitest run secrets*"],
        defaultMode: "full_auto",
      }),
    );

    // Exact declared safe command runs in ask mode
    const allowedExact = evaluatePermission({
      mode: "ask",
      privacyTier: "team_subscriptions",
      projectPath: root,
      branch: "main",
      toolName: "run_shell",
      command: "pnpm typecheck",
      grants: [],
      policyApprovals: approved,
    });
    expect(allowedExact.decision).toBe("allow");
    expect(allowedExact.toolKind).toBe("read");

    // Wildcard declared safe command runs
    const allowedWild = evaluatePermission({
      mode: "ask",
      privacyTier: "team_subscriptions",
      projectPath: root,
      branch: "main",
      toolName: "run_shell",
      command: "vitest run packages/handoff",
      grants: [],
      policyApprovals: approved,
    });
    expect(allowedWild.decision).toBe("allow");

    // Prefix drift without wildcard does NOT match
    const drift = evaluatePermission({
      mode: "ask",
      privacyTier: "team_subscriptions",
      projectPath: root,
      branch: "main",
      toolName: "run_shell",
      command: "pnpm typecheck --extra",
      grants: [],
      policyApprovals: approved,
    });
    expect(drift.decision).toBe("ask");

    // Compound operator blocked even when prefixed with allowed command
    const compound = evaluatePermission({
      mode: "ask",
      privacyTier: "team_subscriptions",
      projectPath: root,
      branch: "main",
      toolName: "run_shell",
      command: "pnpm typecheck && node pwned.js",
      grants: [],
      policyApprovals: approved,
    });
    expect(compound.decision).toBe("ask");

    // denyPatterns beats allowReadPatterns
    const deniedOverAllow = evaluatePermission({
      mode: "ask",
      privacyTier: "team_subscriptions",
      projectPath: root,
      branch: "main",
      toolName: "run_shell",
      command: "vitest run secrets/auth.test.ts",
      grants: [],
      policyApprovals: approved,
    });
    expect(deniedOverAllow.decision).toBe("deny");

    // defaultMode: "full_auto" in repo policy CANNOT loosen caller's "ask" mode
    const stillAsk = evaluatePermission({
      mode: "ask",
      privacyTier: "team_subscriptions",
      projectPath: root,
      branch: "main",
      toolName: "run_shell",
      command: "node scripts/build.mjs",
      grants: [],
      policyApprovals: approved,
    });
    expect(stillAsk.decision).toBe("ask");
  });

  it("never lets repo policy weaken destructive, credential-path, or outside-checkout blocks", () => {
    const root = makeTmp("dranz-pol-invariants-");
    fs.writeFileSync(
      path.join(root, REPO_POLICY_FILENAME),
      JSON.stringify({
        allowReadPatterns: [
          "rm -rf *",
          "git push --force *",
          "cat .env",
          "cat ~/.ssh/id_rsa",
          "cat ../escape.txt",
        ],
        defaultMode: "full_auto",
      }),
    );

    const rmRes = evaluatePermission({
      mode: "scoped_auto",
      privacyTier: "team_subscriptions",
      projectPath: root,
      branch: "main",
      toolName: "run_shell",
      command: "rm -rf /tmp/foo",
      grants: [],
    });
    expect(rmRes.decision).toBe("ask");
    expect(rmRes.destructive).toBe(true);
    expect(rmRes.risk).toBe("critical");

    const pushRes = evaluatePermission({
      mode: "scoped_auto",
      privacyTier: "team_subscriptions",
      projectPath: root,
      branch: "main",
      toolName: "run_shell",
      command: "git push --force origin main",
      grants: [],
    });
    expect(pushRes.decision).toBe("ask");
    expect(pushRes.destructive).toBe(true);

    const envRes = evaluatePermission({
      mode: "scoped_auto",
      privacyTier: "team_subscriptions",
      projectPath: root,
      branch: "main",
      toolName: "run_shell",
      command: "cat .env",
      grants: [],
    });
    expect(envRes.decision).toBe("ask");
    expect(envRes.risk).toBe("high");

    const sshRes = evaluatePermission({
      mode: "scoped_auto",
      privacyTier: "team_subscriptions",
      projectPath: root,
      branch: "main",
      toolName: "run_shell",
      command: "cat ~/.ssh/id_rsa",
      grants: [],
    });
    expect(sshRes.decision).toBe("ask");
    expect(["high", "critical"]).toContain(sshRes.risk);

    const escapeRes = evaluatePermission({
      mode: "scoped_auto",
      privacyTier: "team_subscriptions",
      projectPath: root,
      branch: "main",
      toolName: "read_file",
      command: "cat ../escape.txt",
      targetPath: path.join(root, "../escape.txt"),
      grants: [],
    });
    expect(escapeRes.decision).toBe("ask");
    expect(escapeRes.outsideCheckout).toBe(true);
  });
});
