import type realFs from "node:fs";
import type realPath from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { evaluatePermission, gateReady, type CommandShell } from "../src/permissions.js";

const looked = vi.hoisted(() => [] as string[]);

// Paths as Windows has them, and a note of every place on another computer that is looked at.
vi.mock("node:path", async (original) => {
  const { win32 } = (await original<{ default: typeof realPath }>()).default;
  return { ...win32, default: win32 };
});
vi.mock("node:fs", async (original) => {
  const { default: fs } = await original<{ default: typeof realFs }>();
  const watched = <T extends (...args: never[]) => unknown>(run: T) =>
    Object.assign((...args: Parameters<T>) => {
      if (!/^[\\/]{2}[^\\/?.]/.test(String(args[0]))) return run(...args);
      // Noted, and not looked up: no such computer is there, and Windows would search the network for it.
      looked.push(String(args[0]));
      if (run.name === "existsSync") return false;
      if ((args.at(-1) as { throwIfNoEntry?: boolean } | undefined)?.throwIfNoEntry === false) return undefined;
      throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
    }, run);
  const windows: Record<string, unknown> = { ...fs };
  for (const [name, value] of Object.entries(fs)) if (typeof value === "function" && /^[a-z]/.test(name)) windows[name] = watched(value as never);
  windows.realpathSync = Object.assign(watched(fs.realpathSync), { native: watched(fs.realpathSync.native) });
  return { ...windows, default: windows };
});

const decide = (more: { projectPath?: string; toolName?: string; command?: string; shell?: CommandShell; targetPath?: string; cwd?: string }, repoPolicy: object | null = null) =>
  evaluatePermission({ mode: "scoped_auto", privacyTier: "any_cloud", projectPath: "C:\\work\\app", branch: "main", toolName: "run_shell", grants: [], repoPolicy: repoPolicy as never, ...more }).decision;

/** Windows signs in to another computer as soon as a path on it is looked at, which hands that computer something to guess the password from. */
describe("a path on another computer", () => {
  beforeAll(async () => { await gateReady; });

  it.each(["posix", "cmd", "powershell"] as const)("is asked about before anyone looks there: %s", (shell) => {
    const there = shell === "posix" ? "//evil/share/x" : "\\\\evil\\share\\x";
    for (const command of [
      `cat ${there}`, `ls ${there}`, `cd ${there}`, `cd ${there} && ls`, `grep -r key ${there}`, `rg key ${there}`, `git -C ${there} status`, `git diff --output=${there}`, `sh ${there}`, `${there}.exe`, `tool --file=${there}`,
      `cat "${there}"`, `cat ${there}*`, `echo hi > ${there}`, `find ${there} -name a`, `node ${there}`,
    ]) {
      looked.length = 0;
      expect([command, decide({ command, shell }), looked]).toEqual([command, "ask", []]);
      // With rules of the project as well. Those forbid some of them.
      const withRules = decide({ command, shell }, { version: 1, denyPaths: ["secret/**"], denyPatterns: [], requireApprovalPatterns: ["src/**"], allowReadPatterns: [] });
      expect([command, withRules === "allow", looked]).toEqual([command, false, []]);
    }
  });

  it("is asked about by a file tool as well", () => {
    for (const targetPath of ["\\\\evil\\share\\x", "//evil/share/x"]) {
      for (const toolName of ["Read", "Write", "Grep"]) {
        looked.length = 0;
        expect([toolName, decide({ toolName, targetPath }), looked]).toEqual([toolName, "ask", []]);
      }
    }
  });

  it("is an ordinary one when the project itself is there", () => {
    looked.length = 0;
    const projectPath = "\\\\office\\team\\app";
    expect(decide({ projectPath, toolName: "Read", targetPath: "\\\\office\\team\\app\\src\\a.ts" })).toBe("allow");
    expect(decide({ projectPath, command: "cat src/a.ts", shell: "posix" })).toBe("allow");
    expect(looked.length).toBeGreaterThan(0);
    for (const targetPath of ["\\\\office\\team\\other\\a.ts", "\\\\evil\\share\\x"]) expect(decide({ projectPath, toolName: "Read", targetPath })).toBe("ask");
    expect(looked.filter((place) => /evil/.test(place))).toEqual([]);
  });
});
