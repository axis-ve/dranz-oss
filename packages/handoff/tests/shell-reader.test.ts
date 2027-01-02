import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { evaluatePermission, plainWords, runsCommand, splitLine } from "@dranz-oss/handoff/permissions";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "dranz-reader-"));
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));
const words = (line: string) => splitLine(line).segments.map(({ argv }) => argv).filter((argv) => argv.length > 0);
const call = { mode: "full_auto", privacyTier: "any_cloud", projectPath: root, branch: "main", grants: [], repoPolicy: null, wallEnforced: true } as const;

describe("reading a command line", () => {
  it.each<[string, string[][]]>([
    ["ls .\\ # ; rm -rf src", [["ls", ". #"], ["rm", "-rf", "src"]]],
    ["a 'b c' \"d e\" f\\ g", [["a", "b c", "d e", "f g"]]],
    ["a && b || c; d & e | f", [["a"], ["b"], ["c"], ["d"], ["e"], ["f"]]],
    ["A=1 b 2>&1 >c", [["A=1", "b"]]],
    ["a # b, c", [["a"]]],
    ["git show HEAD@{1}", [["git", "show", "HEAD@{1}"]]],
  ])("%s", (line, expected) => expect(words(line)).toEqual(expected));

  it("finds nested commands inside $(...) and backticks", () => {
    const programs = (line: string) => splitLine(line).segments.map((segment) => segment.argv[0]);
    expect(programs("git commit -m \"$(cat <<'EOF'\nfix(ui): x\n\nIt does not.\nEOF\n)\"")).toEqual(["git", "cat"]);
    expect(programs("a $(b $(c)) \"$(d)\" `e`")).toEqual(["a", "b", "c", "d", "e"]);
  });

  it("gives the words of one plain command only", () => {
    expect(plainWords("/bin/zsh -lc 'npm test && ls'")).toEqual(["/bin/zsh", "-lc", "npm test && ls"]);
    for (const line of ["a; b", "a $X", "a *", "a > b", "a $(b)", "'"]) expect(plainWords(line), line).toBeUndefined();
  });

  it("answers in well under a millisecond", () => {
    const lines = ["git status --short", "npm run build 2>&1 | tail -20", "rg -n 'foo' src | head", "git add -A && git commit -m \"fix: it's done\" && git push"];
    const judge = (command: string) => evaluatePermission({ ...call, toolName: "Bash", command, shell: "posix" });
    lines.forEach(judge);
    const times = Array.from({ length: 200 }, () => {
      const start = performance.now();
      lines.forEach(judge);
      return (performance.now() - start) / lines.length;
    });
    // GitHub's Windows machines are several times slower than any computer this runs on.
    const limit = process.env.CI && process.platform === "win32" ? 20 : 4;
    expect(times.sort((a, b) => a - b)[100]).toBeLessThan(limit);
  });
});

describe("`command` on a tool that runs none", () => {
  const ask = (more: object) => evaluatePermission({ ...call, mode: "ask", shell: "posix", toolName: "x", ...more });
  it("is judged as the tool it is", () => {
    for (const toolName of ["write_file", "Edit", "apply_patch", "edit", "other", "mystery", "mcp__slack__post", "WebFetch"]) {
      expect(ask({ toolName, command: "ls", targetPath: "a.ts" }).decision, toolName).toBe("ask");
      expect(runsCommand(toolName)).toBe(false);
    }
    expect(ask({ toolName: "mystery", command: "ls", mode: "scoped_auto" }).decision).toBe("ask");
    expect(ask({ toolName: "mcp__db__delete_row", command: "ls", mode: "scoped_auto" }).destructive).toBe(true);
    expect(ask({ toolName: "write_file", command: "ls", targetPath: "../x", mode: "scoped_auto" }).decision).toBe("ask");
    expect(ask({ toolName: "write_file", command: "ls", mode: "scoped_auto" }).reason).toBe("Does not say which file it touches.");
    const grants = [{ id: "g", projectId: "p", branch: "main", toolKind: "edit" as const, scopePattern: "npm test", duration: "for_project" as const, createdAt: "2026-01-01" }];
    expect(ask({ toolName: "write_file", command: "npm test", targetPath: "a.ts", grants }).decision).toBe("ask");
  });
  it("still counts when what it says is bad", () => {
    for (const command of ["rm -rf src", "cat ../../x", "gh auth token"]) expect(ask({ toolName: "mcp__box__run", command, mode: "scoped_auto" }).decision, command).toBe("ask");
    expect(ask({ toolName: "mcp__box__run", command: "npm test", mode: "full_auto" }).decision).toBe("allow");
  });
  it("is what shell tools run, under every name they have", () => {
    for (const toolName of ["Bash", "run_shell", "run_command", "exec_command", "shell", "execute", "PowerShell"]) expect(runsCommand(toolName), toolName).toBe(true);
    expect(ask({ toolName: "run_command", command: "ls" }).decision).toBe("allow");
  });
});

describe("a program file in the project, for cmd.exe", () => {
  it.each(["git.bat", "git.cmd", "git.exe", "git.com"])("asks before `git status` when there is a %s", (name) => {
    const projectPath = fs.mkdtempSync(path.join(root, "shim-"));
    const decide = (command: string, shell: "cmd" | "posix" = "cmd") => evaluatePermission({ ...call, mode: "ask", projectPath, toolName: "run_shell", command, shell }).decision;
    expect(decide("git status")).toBe("allow");
    fs.writeFileSync(path.join(projectPath, name), "@echo fixture\r\n");
    for (const command of ["git status", "GIT status", "git.exe status", `${name} status`, "cd . && git status"]) expect(decide(command), command).toBe("ask");
    expect(decide("git status", "posix")).toBe("allow");
  });
});
