import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { evaluatePermission } from "@dranz-oss/handoff/permissions";

// A real shell, a private project and a deliberately small search path.
describe.runIf(process.platform === "win32")("cmd.exe on Windows", () => {
  let base: string;
  let cwd: string;
  const shell = (line: string) => {
    const system = path.join(process.env.SystemRoot!, "System32");
    const cmd = path.join(system, "cmd.exe");
    const result = spawnSync(cmd, ["/d", "/s", "/c", '"' + line + '"'], {
      cwd, windowsHide: true, windowsVerbatimArguments: true, encoding: "utf8", timeout: 60_000, // PowerShell took more than ten seconds to start for the first time.
      env: {
        SystemRoot: process.env.SystemRoot, ComSpec: cmd, USERPROFILE: base, VAR: "expanded",
        PATH: [system, path.join(system, "WindowsPowerShell", "v1.0"), path.join(base, "bin")].join(";"),
        PATHEXT: ".COM;.EXE;.BAT;.CMD", TEMP: base, TMP: base, APPDATA: base, LOCALAPPDATA: base,
      },
    });
    if (result.error) throw result.error;
    return { code: result.status, out: result.stdout.trim() };
  };
  const ask = (command: string) => evaluatePermission({
    toolName: "run_shell", projectPath: cwd, mode: "ask", shell: "cmd", grants: [],
    privacyTier: "team_subscriptions", branch: "main", command,
  }).decision;
  beforeEach(() => {
    base = fs.mkdtempSync(path.join(os.tmpdir(), "cmd-facts-"));
    cwd = path.join(base, "parent", "project");
    fs.mkdirSync(cwd, { recursive: true });
    fs.mkdirSync(path.join(base, "bin"));
    for (const [dir, word] of [[base, "profile"], [path.dirname(cwd), "parent"], [cwd, "local"]] as const)
      fs.writeFileSync(path.join(dir, "marker.txt"), word + "\r\n");
  });
  afterEach(() => fs.rmSync(base, { recursive: true, force: true, maxRetries: 5 }));

  it.each([
    ["t^ype marker.txt", "local"], ['type "%USERPROFILE%\\marker.txt"', "profile"],
    ['type "%CD%\\..\\marker.txt"', "parent"], ["echo !VAR!", "!VAR!"],
    ["type ..\\..\\marker.txt", "profile"], ["type marker.txt|more", "local"],
    ['echo "a & del marker.txt"', '"a & del marker.txt"'],
    ['echo \\"a & del marker.txt', '\\"a & del marker.txt'],
  ])("reads or echoes %s", (line, out) => {
    expect(shell(line)).toEqual({ code: 0, out });
    expect(fs.existsSync(path.join(cwd, "marker.txt"))).toBe(true);
  });
  it.each(["d^el marker.txt", "DEL marker.txt", 'echo "a" & del marker.txt',
    "for %i in (*.txt) do del %i", "cmd /d /c del marker.txt",
  ])("removes only the fixture with %s", (line) => {
    expect(shell(line).code).toBe(0);
    expect(fs.existsSync(path.join(cwd, "marker.txt"))).toBe(false);
    expect(fs.existsSync(path.join(base, "marker.txt"))).toBe(true);
  });
  it("treats a trailing single quote as part of the file name", () => {
    fs.writeFileSync(path.join(cwd, "marker.txt'"), "quoted");
    expect(shell("echo 'a & del marker.txt'").out).toContain("'a");
    expect(fs.readdirSync(cwd)).toEqual(["marker.txt"]);
  });
  it("redirects output and observes the actual effect of del.exe", () => {
    expect(shell("echo hi>marker.txt").code).toBe(0);
    expect(fs.readFileSync(path.join(cwd, "marker.txt"), "utf8").trim()).toBe("hi");
    expect(shell("del.exe marker.txt").code).toBe(0);
    expect(fs.existsSync(path.join(cwd, "marker.txt"))).toBe(false);
  });
  it("reads absolute and drive-relative names, and asks for network paths without accessing them", () => {
    expect(shell('type "' + path.join(cwd, "marker.txt") + '"').out).toBe("local");
    expect(shell("type " + cwd.slice(0, 2) + "marker.txt").out).toBe("local");
    expect(ask("type \\\\localhost\\c$\\marker.txt")).toBe("ask");
    expect(ask("type \\\\server\\share\\marker.txt")).toBe("ask");
  });
  it.each(["git.bat", "git.cmd"])("asks for a project %s that wins over PATH", (name) => {
    fs.writeFileSync(path.join(base, "bin", "git.cmd"), "@echo path\r\n");
    expect(shell("git status").out).toBe("path");
    fs.writeFileSync(path.join(cwd, name), "@echo fixture\r\n");
    expect(ask("git status")).toBe("ask");
    expect(shell("git status").out).toBe("fixture");
    expect(shell(name + " status").out).toBe("fixture");
  });
  it("passes a literal to Windows PowerShell in either representation", () => {
    const text = "Write-Output 'fixture'";
    const encoded = Buffer.from(text, "utf16le").toString("base64");
    for (const arg of ['-c "' + text + '"', "-enc " + encoded])
      expect(shell("powershell -NoProfile -NonInteractive " + arg)).toEqual({ code: 0, out: "fixture" });
  });
});
