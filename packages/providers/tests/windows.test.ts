import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { executeInComputer, executeLocalTool } from "../src/index.js";
import { readShellCall } from "../src/adapters/codex-items.js";
import { PermissionGate } from "../src/permission-gate.js";
import { runProgram, startProgram, terminateProcessGroup } from "../src/process.js";

const dirs: string[] = [];
const tempDir = (prefix = "dranz-win-") => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

const run = (command: string, timeoutMs = 10_000) => executeInComputer({ projectPath: os.tmpdir(), command, timeoutMs });

describe.skipIf(process.platform === "win32")("what Windows is asked to do, seen from another system", () => {
  const pretendWindows = () => vi.spyOn(process, "platform", "get").mockReturnValue("win32");
  /** A stand-in for a Windows program that prints the arguments it was given. */
  const standIn = (file: string, body = 'printf "%s\\n" "$@"') => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    return file;
  };

  it("hands the command to cmd.exe untouched", async () => {
    vi.stubEnv("ComSpec", standIn(path.join(tempDir(), "cmd.exe")));
    pretendWindows();
    expect((await run(' node -e "console.log(1)" ')).stdout.split("\n")).toEqual(["/d", "/s", "/c", '"node -e "console.log(1)""', ""]);
  });

  it("refuses a multi-line command instead of running only its first line", async () => {
    vi.stubEnv("ComSpec", standIn(path.join(tempDir(), "cmd.exe")));
    pretendWindows();
    expect(await run("echo one\nexit 1")).toMatchObject({ ok: false, stdout: "", error: expect.stringMatching(/single line/) });
  });

  it("ends a process with everything it started", async () => {
    const root = tempDir();
    const log = path.join(root, "log");
    standIn(path.join(root, "System32", "taskkill.exe"), `echo "$@" > "${log}"; kill -9 "$2"`);
    vi.stubEnv("SystemRoot", root);
    const child = startProgram("sleep", ["20"]);
    pretendWindows();
    const closed = new Promise((resolve) => child.on("close", resolve));
    terminateProcessGroup(child);
    await closed;
    expect(fs.readFileSync(log, "utf8").trim()).toBe(`/PID ${child.pid} /T /F`);
  });
});

describe("which shell a command is judged for", () => {
  it.each([
    ["/bin/zsh -lc 'npm test'", "npm test", "posix"],
    [String.raw`'C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe' -NoProfile -Command 'Get-Content src\a.ts'`, String.raw`Get-Content src\a.ts`, "powershell"],
    ["pwsh.exe -Command 'npm test'", "npm test", "powershell"],
    ["cmd.exe /c 'dir src'", "dir src", "cmd"],
  ])("takes the script out of what Codex reports: %s", (call, command, shell) => {
    expect(readShellCall(call)).toEqual({ command, shell });
  });

  it("does not take the script out when an option changes what runs", () => {
    const call = "powershell.exe -EncodedCommand AAAA";
    expect(readShellCall(call).command).toBe(call);
  });

  it("judges a command for cmd.exe on this computer, and for sh in a container", async () => {
    vi.spyOn(process, "platform", "get").mockReturnValue("win32");
    const projectPath = tempDir();
    const asked: string[] = [];
    const context = {
      threadId: "t", projectPath, branch: "main", provider: "ollama" as const, permissionMode: "full_auto" as const,
      callbacks: { onPermissionRequest: async (request: { title: string }) => (asked.push(request.title), { approved: false }) },
    };
    const command = "echo 'a & del notes.txt'";
    expect(await executeLocalTool(context, "1", "run_shell", { command })).toMatchObject({ ok: false, denied: true });
    await executeLocalTool({ ...context, computer: { kind: "codespace" } }, "2", "run_shell", { command });
    expect(asked).toEqual([`Run ${command}`]);
    expect(new PermissionGate({ ...context, wallEnforced: true }).evaluate({ toolName: "Bash", command, shell: "posix" }).decision).toBe("allow");
    // No wall, no free pass: without wallEnforced, non-read commands ask even in full_auto.
    expect(new PermissionGate(context).evaluate({ toolName: "Bash", command: "npm test", shell: "posix" }).decision).toBe("ask");
  });
});

describe.runIf(process.platform === "win32")("commands on Windows", () => {
  it("keeps quoted arguments whole and reports the real exit code", async () => {
    expect((await run(`node -e "console.log('a b', 1+1)"`)).stdout.trim()).toBe("a b 2");
    expect(await run(`node -e "process.exit(3)"`)).toMatchObject({ ok: false, exitCode: 3 });
  });

  it("ends everything a timed-out command started", async () => {
    const dir = tempDir();
    const beat = path.join(dir, "beat.txt");
    const script = path.join(dir, "beat.cjs");
    fs.writeFileSync(script, `setInterval(() => require("fs").writeFileSync(${JSON.stringify(beat)}, String(Date.now())), 50);`);
    expect((await run(`node "${script}"`, 1_500)).timedOut).toBe(true);
    const last = fs.readFileSync(beat, "utf8");
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(fs.readFileSync(beat, "utf8")).toBe(last);
  });

  it("starts a program that npm installed as a .cmd file, with its arguments whole", async () => {
    const dir = tempDir("dranz shim ");
    fs.writeFileSync(path.join(dir, "cli.cjs"), "console.log(JSON.stringify(process.argv.slice(2)));");
    const shim = path.join(dir, "cli.cmd");
    fs.writeFileSync(shim, `@node "%~dp0cli.cjs" %*\r\n`);
    const args = ["app-server", "two words", 'say "hi"', "a&b", "%PATH%"];
    expect(JSON.parse((await runProgram(shim, args, { timeoutMs: 5_000 })).stdout)).toEqual(args);
  });
});
