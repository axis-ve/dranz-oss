import { spawn, type ChildProcess, type ChildProcessWithoutNullStreams, type SpawnOptions } from "node:child_process";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { findProgram } from "@dranz-oss/handoff/git";
import crossSpawn from "cross-spawn";

/** Metadata recorded for a spawned agent or tool child process so a restarted daemon can clean up orphans safely. */
export interface SpawnedProcessInfo {
  pid: number;
  command: string;
  args: string[];
  cwd?: string;
  startedAt: string;
  detached: boolean;
}

/** Optional host hook notified whenever a long-lived agent or command child process starts and exits. */
export interface ProcessObserver {
  onSpawn(info: SpawnedProcessInfo): void;
  onExit(pid: number): void;
}

let processObserver: ProcessObserver | null = null;

/** Registers (or clears) the host observer for spawned agent and command child processes. */
export function setProcessObserver(observer: ProcessObserver | null): void {
  processObserver = observer;
}

/** Reports a spawned child process to the active `ProcessObserver` until it exits or errors. */
export function trackChildProcess(
  child: ChildProcess,
  info: { command: string; args?: string[]; cwd?: string; detached?: boolean },
): void {
  const pid = child.pid;
  if (typeof pid !== "number" || pid <= 0) return;
  const observer = processObserver;
  if (!observer) return;
  let cleared = false;
  const done = () => {
    if (cleared) return;
    cleared = true;
    observer.onExit(pid);
  };
  observer.onSpawn({
    pid,
    command: info.command,
    args: info.args ?? [],
    ...(info.cwd ? { cwd: info.cwd } : {}),
    startedAt: new Date().toISOString(),
    detached: info.detached ?? process.platform !== "win32",
  });
  child.once("exit", done);
  child.once("error", done);
}

/**
 * Starts a program with its own process group, so `terminateProcessGroup` can end all of it, and without a console
 * window. On Windows, npm installs programs as `.cmd` files, which Node does not start: cross-spawn does, with the
 * arguments escaped, so no text of a user ever reaches a shell. The streams are there unless `stdio` says otherwise.
 */
export function startProgram(program: string, args: string[], options: SpawnOptions = {}): ChildProcessWithoutNullStreams {
  return crossSpawn(findInstalled(program, options), args, { detached: process.platform !== "win32", windowsHide: true, ...options }) as ChildProcessWithoutNullStreams;
}

/**
 * The full path of an installed program. Windows looks in the working folder first, so a project could bring its own
 * `codex.cmd`. One that is not installed gets a path where nothing is, and fails to start as it should.
 */
function findInstalled(program: string, { env }: SpawnOptions): string {
  if (/[\\/]/.test(program)) return program;
  const found = findProgram(program.replace(/\.exe$/i, ""), undefined, env ?? process.env);
  return found ?? (process.platform === "win32" ? path.join(path.dirname(process.execPath), program) : program);
}

/** Runs a program to its end and returns what it printed. Rejects when it fails, is not there or takes too long. */
export function runProgram(
  program: string,
  args: string[],
  opts: { timeoutMs: number; cwd?: string; env?: NodeJS.ProcessEnv; signal?: AbortSignal },
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    opts.signal?.throwIfAborted();
    const child = startProgram(program, args, { cwd: opts.cwd, ...(opts.env ? { env: opts.env } : {}), stdio: ["ignore", "pipe", "pipe"] });
    const output = { stdout: "", stderr: "" };
    for (const name of ["stdout", "stderr"] as const) {
      child[name].setEncoding("utf8").on("data", (text: string) => {
        if (output[name].length < MAX_OUTPUT_CHARS) output[name] += text;
      });
    }
    let stopped = false;
    const stop = (why: string) => {
      stopped = true;
      void terminateProcessGroup(child).then(() => reject(new Error(`${program} ${why}`)));
    };
    const timer = setTimeout(() => stop("took too long."), opts.timeoutMs);
    const onAbort = () => stop("was stopped.");
    opts.signal?.addEventListener("abort", onAbort, { once: true });
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      opts.signal?.removeEventListener("abort", onAbort);
      if (stopped) return; // `stop` says why it ended.
      if (code === 0) resolve(output);
      else reject(Object.assign(new Error(`${program} exited with code ${code}.`), output));
    });
  });
}

const MAX_OUTPUT_CHARS = 1024 * 1024;

/**
 * Runs a short check and returns what it printed, or undefined when it failed, is not installed or took too long. It
 * runs in Node's own folder: Windows looks for a program in the working folder first, and a repository could bring one.
 */
export async function run(cmd: string, args: string[]): Promise<string | undefined> {
  try {
    return (await runProgram(cmd, args, { cwd: path.dirname(process.execPath), timeoutMs: 3_000 })).stdout.trim();
  } catch {
    return undefined;
  }
}

const isRunning = (pid: number): boolean => {
  try { return process.kill(pid, 0); } catch { return false; }
};

/** The longest that anyone waits for a process that Windows was told to end. */
const WINDOWS_END_MS = 5_000;

/**
 * Ends a process on Windows and everything it started, and waits until all of it is gone. Windows has no process groups, and
 * ending a parent spares its children. Until a process is gone, nobody can move or delete the folder it ran in.
 */
export async function endWindowsTree(pid: number, onFail: () => void = () => {}): Promise<void> {
  const taskkill = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "taskkill.exe");
  // It names each process that it ends, in the language of the computer. Only the numbers count.
  const said = await new Promise<string>((resolve) => {
    let text = "";
    const ending = spawn(taskkill, ["/PID", String(pid), "/T", "/F"], { stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
    ending.stdout.setEncoding("utf8").on("data", (part: string) => { text += part; });
    ending.on("error", () => { onFail(); resolve(text); }).on("close", () => resolve(text));
  });
  const ended = new Set([pid, ...(said.match(/\d+/g) ?? []).map(Number)]);
  ended.delete(process.pid);
  for (const until = Date.now() + WINDOWS_END_MS; Date.now() < until && [...ended].some(isRunning); ) await sleep(20);
}

/**
 * Asks a process and everything it started to stop, and kills them after `graceMs`. Works when it was spawned with
 * `detached`. On Windows there is no asking, so all of it is ended at once, and the promise waits until it is gone.
 * Elsewhere a folder can be deleted while a program runs in it, so nobody waits.
 */
export async function terminateProcessGroup(child: ChildProcess, graceMs = 2_000): Promise<void> {
  if (process.platform === "win32") {
    if (child.pid !== undefined && child.exitCode === null) await endWindowsTree(child.pid, () => child.kill());
    return;
  }
  const sendSignal = (sig: NodeJS.Signals) => {
    if (typeof child.pid === "number" && child.pid > 0) {
      try {
        process.kill(-child.pid, sig);
        return;
      } catch {
        // Process group may already be gone or child was not detached; fall back to direct kill.
      }
    }
    if (child.exitCode !== null) return;
    try {
      child.kill(sig);
    } catch {
      // Already exited.
    }
  };
  sendSignal("SIGTERM");
  const timer = setTimeout(() => {
    sendSignal("SIGKILL");
  }, graceMs);
  timer.unref?.();
}
