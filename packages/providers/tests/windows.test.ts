import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createModelPin } from "@dranz-oss/protocol";
import { createAcpAdapter, executeInComputer, executeLocalTool } from "../src/index.js";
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

/** A stand-in for a Windows program that prints the arguments it was given. */
const standIn = (file: string, body = 'printf "%s\\n" "$@"') => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  return file;
};

describe.skipIf(process.platform === "win32")("what Windows is asked to do, seen from another system", () => {
  const pretendWindows = () => vi.spyOn(process, "platform", "get").mockReturnValue("win32");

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
    await terminateProcessGroup(child);
    await closed;
    expect(fs.readFileSync(log, "utf8").trim()).toBe(`/PID ${child.pid} /T /F`);
  });

  const isRunning = (pid: number) => { try { return process.kill(pid, 0); } catch { return false; } };

  it("waits for what it ended, and for what that had started", async () => {
    const root = tempDir();
    const child = startProgram("sh", ["-c", "sleep 20 & echo $!; wait"]);
    const inner = Number(String(await new Promise((resolve) => child.stdout.once("data", resolve))).trim());
    // It says what it ends before that is gone, in the words of the computer.
    standIn(path.join(root, "System32", "taskkill.exe"), `echo "ERFOLG: Der Prozess mit PID ${inner} (untergeordnet PID $2) wurde beendet."; (sleep 0.4; kill -9 $2 ${inner}) > /dev/null 2>&1 &`);
    vi.stubEnv("SystemRoot", root);
    pretendWindows();
    await terminateProcessGroup(child);
    expect([isRunning(child.pid!), isRunning(inner)]).toEqual([false, false]);
  });

  it("gives a turn's folder back when it says that the turn is over", async () => {
    const root = tempDir();
    const project = path.join(root, "project");
    fs.mkdirSync(project);
    standIn(path.join(root, "System32", "taskkill.exe"), "(sleep 0.4; kill -9 $2) > /dev/null 2>&1 &");
    vi.stubEnv("SystemRoot", root);
    const agent = path.join(root, "agent.mjs");
    fs.writeFileSync(agent, `#!/usr/bin/env node
import fs from "node:fs";
import readline from "node:readline";
fs.writeFileSync(${JSON.stringify(path.join(root, "pid"))}, String(process.pid));
setInterval(() => {}, 1000);
const answers = { initialize: { protocolVersion: 1, agentCapabilities: {} }, "session/new": { sessionId: "s" }, "session/prompt": { stopReason: "end_turn" } };
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method } = JSON.parse(line);
  if (method === "session/prompt") console.log(JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "s", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Done." } } } }));
  if (id !== undefined) console.log(JSON.stringify({ jsonrpc: "2.0", id, result: answers[method] ?? {} }));
});
`, { mode: 0o755 });
    pretendWindows();
    const { text } = await createAcpAdapter({ id: "goose", label: "Goose", command: agent }).runTurn({
      threadId: "t", projectId: "p", projectPath: project, branch: "main", pin: createModelPin("goose", "any"), prompt: "go", permissionMode: "ask",
    });
    expect(text).toBe("Done.");
    expect(isRunning(Number(fs.readFileSync(path.join(root, "pid"), "utf8")))).toBe(false);
  });

  it("says that a program took too long, and not with which code it was ended", async () => {
    const root = tempDir();
    standIn(path.join(root, "System32", "taskkill.exe"), 'kill -9 "$2"; sleep 0.3');
    vi.stubEnv("SystemRoot", root);
    const slow = standIn(path.join(root, "slow"), "exec sleep 20");
    pretendWindows();
    await expect(runProgram(slow, [], { timeoutMs: 200 })).rejects.toThrow("took too long");
  });
});

describe("which shell a command is judged for", () => {
  it("counts a line of another agent as a read on Windows only when each shell there reads it as one", async () => {
    const root = tempDir();
    if (process.platform !== "win32") {
      standIn(path.join(root, "System32", "taskkill.exe"), 'kill -9 "$2"');
      vi.stubEnv("SystemRoot", root);
    }
    fs.mkdirSync(path.join(root, "project"));
    const lines = ["ls", "git status", "echo ' & del notes.txt & echo '", 'echo "a" `; del notes.txt', "echo \"$(del notes.txt)\"", "echo \"x `rm notes.txt` y\"", ["echo", "a & b"]];
    const agent = path.join(root, "agent.mjs");
    fs.writeFileSync(agent, `#!/usr/bin/env node
import readline from "node:readline";
const say = (m) => console.log(JSON.stringify({ jsonrpc: "2.0", ...m }));
const lines = ${JSON.stringify(lines)};
const answers = { initialize: { protocolVersion: 1, agentCapabilities: {} }, "session/new": { sessionId: "s" } };
let prompt, open = lines.length;
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method, result } = JSON.parse(line);
  if (method === "session/prompt") {
    prompt = id;
    lines.forEach((command, i) => say({ id: 100 + i, method: "session/request_permission", params: { sessionId: "s", toolCall: { toolCallId: "c" + i, title: "run", kind: "execute", rawInput: { command } }, options: [{ optionId: "y", name: "Yes", kind: "allow_once" }, { optionId: "n", name: "No", kind: "reject_once" }] } }));
  } else if (method) say({ id, result: answers[method] ?? {} });
  else if (result && --open === 0) say({ id: prompt, result: { stopReason: "end_turn" } });
});
`, { mode: 0o755 });
    vi.spyOn(process, "platform", "get").mockReturnValue("win32");
    const turn = async (shell?: "powershell") => {
      const asked: string[] = [];
      await createAcpAdapter({ id: "goose", label: "Goose", command: agent, ...(shell ? { shell } : {}) }).runTurn({
        threadId: "t", projectId: "p", projectPath: path.join(root, "project"), branch: "main", pin: createModelPin("goose", "any"), prompt: "go", permissionMode: "scoped_auto",
      }, { onPermissionRequest: async (request) => (asked.push(request.detail ?? ""), { approved: false }) });
      return asked;
    };
    // The last one is a list of words, so no shell can take one of them apart.
    expect(await turn()).toEqual(lines.slice(2, 6));
    // Of an agent that says which shell it uses, only that one counts.
    expect(await turn("powershell")).toEqual(lines.slice(3, 5));
  });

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
      threadId: "t", projectPath, branch: "main", provider: "ollama" as const, permissionMode: "scoped_auto" as const,
      callbacks: { onPermissionRequest: async (request: { title: string }) => (asked.push(request.title), { approved: false }) },
    };
    const command = "echo 'a & del notes.txt'";
    expect(await executeLocalTool(context, "1", "run_shell", { command })).toMatchObject({ ok: false, denied: true });
    await executeLocalTool({ ...context, computer: { kind: "codespace" } }, "2", "run_shell", { command });
    expect(asked).toEqual([`Run ${command}`]);
    expect(new PermissionGate({ ...context, wallEnforced: true }).evaluate({ toolName: "Bash", command, shell: "posix" }).decision).toBe("allow");
    // Without a sandbox commands ask in Auto, and not in Full access.
    expect(new PermissionGate(context).evaluate({ toolName: "Bash", command: "npm test", shell: "posix" }).decision).toBe("ask");
    expect(new PermissionGate({ ...context, permissionMode: "full_auto" }).evaluate({ toolName: "Bash", command: "npm test", shell: "posix" }).decision).toBe("allow");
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
