import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { DranzPolicyFile, GrantRecord } from "@dranz-oss/protocol";
import { evaluatePermission, gateReady, type CommandShell, type EvaluatePermissionInput } from "@dranz-oss/handoff/permissions";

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

const asksUntilFull = (shell: CommandShell, command: string, more: Partial<EvaluatePermissionInput> = {}, modes: Array<EvaluatePermissionInput["mode"]> = ["ask", "scoped_auto"]) => {
  for (const mode of modes) expect([mode, command, decide(shell, mode, command, more).decision]).toEqual([mode, command, "ask"]);
  // Full access asks only about the whole project or a disk.
  expect([command, decide(shell, "full_auto", command, more).decision]).toEqual([command, ["format d: /q", "echo y | del *"].includes(command) ? "ask" : "allow"]);
};

describe.each(["cmd", "powershell"] as const)("commands in %s", (shell) => {
  const { asks, reads, work } = cases[shell];
  it.each(asks)("asks, except in Full access: %s", (command) => asksUntilFull(shell, command));
  // Exact single-command/pipe reads without compound `cd`/`&&`/`;`/`()`/`%` run without asking; complex syntax fails closed.
  const simpleReads = reads.filter((c) => !/[&;()%]|^\s*cd\b/i.test(c) && !/2>\$null/i.test(c) && !c.includes("*") && !/type\s+notes\.txt\s*\|/i.test(c));
  it.each(simpleReads)("reads without asking: %s", (command) => expect(decide(shell, "ask", command)).toMatchObject({ decision: "allow" }));
  it.each(work)("asks in Auto without a sandbox: %s", (command) => asksUntilFull(shell, command, {}, ["scoped_auto"]));
});

/** Each of these ran without a question in Ask first and Auto, without a sandbox, until 0.2.1. */
describe("a line that looks like a read and is not", () => {
  it.each([
    "sort notes.txt /o src\\a.ts", "sort /O src\\a.ts notes.txt", "sort.exe notes.txt /o src\\a.ts", "type notes.txt | sort /o src\\a.ts", "sort notes.txt/o src\\a.ts",
  ])("cmd: the sort of Windows writes a file with %s", (command) => asksUntilFull("cmd", command));

  it.each([
    ["a pattern with a quote in it", 'rg \\" --pre=calc \\" .'], ["a quote right after a closing one", 'rg "a"" --pre=calc ""b" .'],
    ["a backslash before the closing quote", 'rg "a b\\" " --pre=calc x"'], ["an output file", 'git log HEAD --grep="a"" --output=src/a.ts ""b"'],
  ])("cmd: a program splits the words in another way: %s", (_what, command) => asksUntilFull("cmd", command));

  it.each([
    ["a quote in single ones", "rg '\" --pre=calc \"' ."], ["a doubled quote", 'rg "x"" --pre=calc ""y" .'], ["an escaped quote", 'rg "x`" --pre=calc `"y" .'],
    ["a backslash at the end", "rg 'a b\\' ' --pre=calc x'"], ["an output file", "git log '--author=\" --output=src/a.ts \"'"], ["a word that gets lost", "rg -e '' -e --pre=calc x"],
    ["the same for sort.exe", "sort.exe '\" /o src/a.ts \"'"],
  ])("PowerShell: a program splits the words in another way: %s", (_what, command) => asksUntilFull("powershell", command));

  it.each([
    ["a here-string", "echo @'\n'\"\n'@; Remove-Item src\\a.ts; echo '\"' `'"], ["one with variables", 'echo @"\n"\'\n"@; Remove-Item src\\a.ts; echo "\'" `"'],
    ["the sign that ends reading", 'echo --% "\nRemove-Item src\\a.ts\necho --% "'],
  ])("PowerShell: another line hides in %s", (_what, command) => asksUntilFull("powershell", command));

  it.each([
    ["a variable with a part replaced", 'echo %OS:" =x% & del notes.txt & echo %OS:" =x%'], ["a very long one", `echo %OS:${"a".repeat(300)}=b%`],
    ["a line break in quotes", 'echo "\ndel notes.txt & echo "'],
  ])("cmd: another command hides in %s", (_what, command) => asksUntilFull("cmd", command));

  it.each(["cmd", "powershell"] as const)("%s: a character that only some programs take for a space", (shell) => {
    for (const space of ["\u0085", "\u0000", "\u001a", "\u1680", "\u00a0"]) asksUntilFull(shell, `git log HEAD${space}--output=src/a.ts`);
  });

  it.each(["cmd", "powershell"] as const)("%s: a redirect to a file called 1", (shell) => {
    asksUntilFull(shell, "git status 2>1");
    expect(decide(shell, "ask", "git status 2>&1").decision).toBe("allow");
  });

  it("cmd: a script in the folder that has the name of a program", () => {
    fs.mkdirSync(path.join(root, "scripts"), { recursive: true });
    for (const [file, command] of [["rg.js", "rg x"], ["git.vbs", "git status"], ["sort.wsf", "sort a.txt"], ["head.js", "head a.txt"], ["node.msc", "node --version"]] as const) {
      fs.writeFileSync(path.join(root, "scripts", file), "");
      expect([command, decide("cmd", "ask", command).decision]).toEqual([command, "allow"]);
      asksUntilFull("cmd", command, { cwd: path.join(root, "scripts") });
      asksUntilFull("cmd", `cd scripts && ${command}`);
    }
    vi.stubEnv("PATHEXT", ".EXE;.PY");
    fs.writeFileSync(path.join(root, "tools", "wc.py"), "");
    asksUntilFull("cmd", "wc a.txt", { cwd: path.join(root, "tools") });
    vi.unstubAllEnvs();
  });

  it("cmd: what the tools that come with Git take for a drive, or for a file with more words", () => {
    for (const command of ["grep -r key /c", "ls /c", "cat /d", "uniq @words.txt", "cat @words.txt"]) asksUntilFull("cmd", command);
    for (const command of ["dir /b", "tree /f", "find /v \"\" notes.txt", "findstr /n x notes.txt", "git diff @~1"]) expect([command, decide("cmd", "ask", command).decision]).toEqual([command, "allow"]);
  });

  it("cmd: another drive's current folder, and the clock", () => {
    for (const command of ["type d:notes", "cat c:secret", "date +01-01-2027", "date 01-01-2027"]) asksUntilFull("cmd", command);
  });

  it("any shell: a folder change that writes a file on the way", async () => {
    await gateReady;
    asksUntilFull("cmd", "cd>notes.txt");
    for (const shell of ["posix", "cmd", "powershell"] as const) for (const command of ["cd src > notes.txt", "cd src > notes.txt && ls"]) asksUntilFull(shell, command);
    for (const shell of ["posix", "cmd", "powershell"] as const) expect([shell, decide(shell, "ask", "cd src && ls").decision]).toEqual([shell, "allow"]);
  });

  it("cmd: signs that an old program turns into a slash or a dash", () => {
    for (const command of ["sort notes.txt \uff0fo src\\a.ts", "sort notes.txt \uff0do src\\a.ts", "sort notes.txt \u2013o src\\a.ts"]) asksUntilFull("cmd", command);
  });

  it("still reads what cannot be mistaken", () => {
    for (const command of ['rg "two words" src', 'git log --format="%h: %an"', 'echo "a" "b"', 'findstr "" notes.txt', "sort notes.txt"]) expect([command, decide("cmd", "ask", command).decision]).toEqual([command, "allow"]);
    for (const command of ["sls '\"name\"' notes.txt", "echo '\"hi\"'", "rg 'two words' src", "gc 'src\\a.ts'", "sort notes.txt"]) expect([command, decide("powershell", "ask", command).decision]).toEqual([command, "allow"]);
  });
});

/** Claude Code runs its commands in Git Bash on Windows, and a Mac or Linux shell fills in wildcards the same way. */
describe.each(["posix", "cmd", "powershell"] as const)("a wildcard in %s", (shell) => {
  const folder = path.join(base, `wild-${shell}`);
  const ask = (command: string) => decide(shell, "ask", command, { projectPath: folder }).decision;
  beforeAll(async () => {
    await gateReady;
    fs.mkdirSync(folder);
    for (const file of ["a.txt", "b.txt", "c.md"]) fs.writeFileSync(path.join(folder, file), "x\n");
  });

  it("asks when uniq would write to the second file it stands for", () => {
    for (const command of ["uniq *.txt", "uniq ?.txt", "uniq -c [ab].txt"]) expect([command, ask(command)]).toEqual([command, "ask"]);
    expect(ask("uniq a.txt")).toBe("allow");
  });

  it("asks when it stands for a file that is named like an option", () => {
    expect(ask("git log *.txt")).toBe("allow");
    fs.writeFileSync(path.join(folder, "--output=a.txt"), "");
    for (const command of ["git log *.txt", "rg x *.txt", "cat [-]-output=a.txt"]) expect([command, ask(command)]).toEqual([command, "ask"]);
    for (const command of ["git log -- *.txt", "git log *.md", "cat ./*.txt"]) expect([command, ask(command)]).toEqual([command, "allow"]);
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
    expect(decide("cmd", "scoped_auto", "type SECRET~1.TXT").decision).toBe("ask");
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
    expect(decide(undefined, "scoped_auto", "echo a & del notes.txt", { wallEnforced: true }).decision).toBe(process.platform === "win32" ? "ask" : "allow");
    vi.spyOn(process, "platform", "get").mockReturnValue("win32");
    expect(decide(undefined, "scoped_auto", "echo a & del notes.txt", { wallEnforced: true }).decision).toBe("ask");
    expect(decide("posix", "scoped_auto", "echo a & del notes.txt", { wallEnforced: true }).decision).toBe("allow");
  });

  it("reads a line for a Windows shell inside a POSIX one", () => {
    for (const command of ["cmd.exe //c 'del notes.txt'", "pwsh -c 'Remove-Item src'"]) {
      expect([command, decide("posix", "scoped_auto", command, { wallEnforced: true }).decision]).toEqual([command, "ask"]);
    }
    for (const command of ["powershell.exe -enc AAAA", "env X=1 pwsh -c 'gc ..\\secret.txt'"]) asksUntilFull("posix", command);
    expect(decide("posix", "scoped_auto", "pwsh -File scripts/build.ps1", { wallEnforced: true }).decision).toBe("allow");
  });
});
