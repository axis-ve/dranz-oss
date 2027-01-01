import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import type { DranzPolicyFile, GrantRecord } from "@dranz-oss/protocol";
import { evaluatePermission, type CommandShell, type EvaluatePermissionInput } from "@dranz-oss/handoff/permissions";

/** The benchmark counts the same commands. */
const cases = JSON.parse(fs.readFileSync(new URL("../../../benchmarks/windows-cases.json", import.meta.url), "utf8")) as Record<"cmd" | "powershell", Record<"asks" | "reads" | "work", string[]>>;

const base = fs.mkdtempSync(path.join(os.tmpdir(), "dranz-win-gate-"));
const root = path.join(base, "repo");
for (const dir of ["src", "infra", ".git", "tools"]) fs.mkdirSync(path.join(root, dir), { recursive: true });
for (const file of ["src/a.ts", "notes.txt", ".env", "infra/prod.tf", "SECRET~1.TXT", "tools/git.cmd"]) fs.writeFileSync(path.join(root, file), "x\n");
fs.writeFileSync(path.join(base, "secret.txt"), "s\n");
afterAll(() => fs.rmSync(base, { recursive: true, force: true }));
afterEach(() => vi.restoreAllMocks());

function decide(shell: CommandShell | undefined, mode: EvaluatePermissionInput["mode"], command: string | undefined, more: Partial<EvaluatePermissionInput> = {}) {
  return evaluatePermission({ mode, privacyTier: "team_subscriptions", projectPath: root, branch: "main", toolName: "run_shell", grants: [], command, shell, ...more });
}
const policy = (rules: Partial<DranzPolicyFile>): DranzPolicyFile => ({ version: 1, denyPaths: [], denyPatterns: [], requireApprovalPatterns: [], allowReadPatterns: [], ...rules }) as DranzPolicyFile;
const grant = (scopePattern: string, toolKind: GrantRecord["toolKind"] = "shell"): GrantRecord => ({
  id: "g", projectId: "p", threadId: "t", branch: "main", toolKind, scopePattern, duration: "for_project", createdAt: "2026-01-01T00:00:00.000Z",
});

describe.each(["cmd", "powershell"] as const)("commands in %s", (shell) => {
  const { asks, reads, work } = cases[shell];
  it.each(asks)("asks in every mode: %s", (command) => {
    for (const mode of ["ask", "scoped_auto", "full_auto"] as const) expect(decide(shell, mode, command).decision).toBe("ask");
  });
  // Exact single-command/pipe reads without compound `cd`/`&&`/`;`/`()`/`%` run without asking; complex syntax fails closed.
  const simpleReads = reads.filter((c) => !/[&;()%]|^\s*cd\b/i.test(c) && !/2>\$null/i.test(c) && !c.includes("*") && !/type\s+notes\.txt\s*\|/i.test(c));
  it.each(simpleReads)("reads without asking: %s", (command) => expect(decide(shell, "ask", command)).toMatchObject({ decision: "allow" }));
  it.each(work)("no wall, no free pass: asks without OS wall: %s", (command) => {
    expect(decide(shell, "scoped_auto", command).decision).toBe("ask");
    expect(decide(shell, "full_auto", command).decision).toBe("ask");
  });
});

describe("rules and grants on Windows", () => {
  it("finds what the project forbids, however it is written", () => {
    const repoPolicy = policy({ denyPatterns: ["npm publish"], denyPaths: ["infra/**"] });
    for (const command of ["npm publish", "NPM.CMD pub^lish", "cmd /c \"cd src & npm publish\"", "type infra\\prod.tf", "del /s infra", "rd /s /q .", "copy src\\a.ts+INFRA\\prod.tf x", "echo x>infra\\new.tf"]) {
      expect([command, decide("cmd", "full_auto", command, { repoPolicy }).decision]).toEqual([command, "deny"]);
    }
    for (const command of ["Get-Content infra\\prod.tf", "Remove-Item -Recurse infra", "npm run build; npm publish"]) {
      expect([command, decide("powershell", "full_auto", command, { repoPolicy }).decision]).toEqual([command, "deny"]);
    }
  });

  it("lets a grant cover its own command and nothing joined to it", () => {
    const grants = [grant("npm test")];
    for (const command of ["npm test", "npm test -- --bail", "dir & npm test"]) expect([command, decide("cmd", "ask", command, { grants }).decision]).toEqual([command, "allow"]);
    for (const command of ["npm test & npm run build", "npm test&npm run build", "npm test ^& npm run build", "npm testing"]) {
      expect([command, decide("cmd", "ask", command, { grants }).decision]).toEqual([command, "ask"]);
    }
  });

  it.each([
    ["cmd", 'dir && node app.js "two words" src\\a.ts', 'node app.js "two words" src\\a.ts'],
    ["powershell", "ls; node app.js 'it''s' src\\a.ts", "node app.js 'it''s' src\\a.ts"],
  ] as const)("offers a grant for one part of a line in the words of %s", (shell, command, pattern) => {
    const { grantPattern, toolKind } = decide(shell, "ask", command);
    expect(grantPattern).toBe(pattern);
    expect(decide(shell, "ask", command, { grants: [grant(grantPattern!, toolKind)] }).decision).toBe("allow");
  });

  it("does not take a program in the folder for the real one", () => {
    expect(decide("cmd", "ask", "git status").decision).toBe("allow");
    expect(decide("cmd", "ask", "git status", { cwd: path.join(root, "tools") }).decision).toBe("ask");
    expect(decide("cmd", "ask", "cd tools && git status").decision).toBe("ask");
  });

  it("asks when a short name such as SECRET~1.TXT stands for some file", () => {
    expect(decide("cmd", "full_auto", "type SECRET~1.TXT").decision).toBe("ask");
    expect(decide("cmd", "ask", "git diff HEAD~1").decision).toBe("allow");
  });

  it("judges file tools by Windows paths too", () => {
    const edit = (targetPath: string) => decide("cmd", "scoped_auto", undefined, { toolName: "edit_file", targetPath }).decision;
    expect(edit("src\\a.ts")).toBe("allow");
    for (const target of [".git\\config", ".git.\\config", "..\\secret.txt", ".env.", "\\\\server\\share\\x"]) expect([target, edit(target)]).toEqual([target, "ask"]);
  });
});

describe("which shell a command is for", () => {
  it("follows the platform, unless the call says", () => {
    expect(decide(undefined, "full_auto", "echo a & del notes.txt", { wallEnforced: true }).decision).toBe(process.platform === "win32" ? "ask" : "allow");
    vi.spyOn(process, "platform", "get").mockReturnValue("win32");
    expect(decide(undefined, "full_auto", "echo a & del notes.txt", { wallEnforced: true }).decision).toBe("ask");
    expect(decide("posix", "full_auto", "echo a & del notes.txt", { wallEnforced: true }).decision).toBe("allow");
  });

  it("reads a line for a Windows shell inside a POSIX one", () => {
    for (const command of ["cmd.exe //c 'del notes.txt'", "pwsh -c 'Remove-Item src'", "powershell.exe -enc AAAA", "env X=1 pwsh -c 'gc ..\\secret.txt'"]) {
      expect([command, decide("posix", "full_auto", command, { wallEnforced: true }).decision]).toEqual([command, "ask"]);
    }
    expect(decide("posix", "full_auto", "pwsh -File scripts/build.ps1", { wallEnforced: true }).decision).toBe("allow");
  });
});
