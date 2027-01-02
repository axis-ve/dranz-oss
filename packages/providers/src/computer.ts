import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { configuredRepoHooksPaths } from "@dranz-oss/handoff/git";
import { quoteFor } from "@dranz-oss/handoff/permissions";
import type { ComputerKind } from "@dranz-oss/protocol";
import { run, startProgram, terminateProcessGroup, trackChildProcess } from "./process.js";
import { withoutModelKeys } from "./model-keys.js";
import { sandboxEnv, withoutSecrets } from "./sandbox-env.js";
import { buildBwrapArgs, buildOfflineProfile, buildSeatbeltProfile, expandProjectGlobs, findEscapingControlSymlink, GIT_RUNS, hasBwrap, hasSeatbelt, isSafeBindTarget, linkedGit, portsInUse, lockGitFiles, openedPlaces, SANDBOX_EXEC, walkProjectSpecials } from "./sandbox.js";
import { NO_RETRIES, repositoriesIn, tidyNewRepositories, toolCache, watchSettings } from "./sandbox-tools.js";
import type { WallPolicyOptions } from "./wall.js";
import { startWallProxy, type WallProxy } from "./wall-proxy.js";

/** A command, and the computer it should run on. Without one it runs on this computer. */
export interface ComputerExecRequest {
  computer?: { kind: ComputerKind; id?: string };
  projectPath: string;
  command: string;
  /** Optional wall-clock timeout in ms. Omitted or <= 0 lets silent commands run until completion or abort. */
  timeoutMs?: number;
  maxOutputBytes?: number;
  /**
   * Lets a sandbox or container reach the internet. Off by default. On macOS that leaves out programs already listening
   * on this computer. bubblewrap and Docker share or bridge this computer's network, so there it includes them.
   */
  allowNetwork?: boolean;
  /**
   * Wins over `allowNetwork`. On this computer, without a sandbox, the command keeps its files and its local servers and
   * loses the internet. Inside a sandbox, blocks all IP networking completely. Where that cannot be done, on Windows or
   * without bubblewrap on Linux, it does not run.
   */
  noNetwork?: boolean;
  /** Project rules and per-website network approval callback enforced directly inside the OS wall. */
  wall?: WallPolicyOptions;
  signal?: AbortSignal;
  /** Variables for this command, on top of those it gets anyway. */
  env?: Record<string, string>;
  /** Gets what it prints while it runs. */
  onOutput?: (text: string) => void;
}

/** How a command ended, with the start of what it printed. */
export interface ComputerExecResult {
  ok: boolean;
  exitCode: number | null;
  timedOut: boolean;
  aborted: boolean;
  durationMs: number;
  stdout: string;
  stderr: string;
  computerKind: ComputerKind;
  /** Hosts refused by the per-domain wall proxy during this run. */
  blockedHosts?: string[];
  error?: string;
}

const TERMINATE_GRACE_MS = 1_500;
const POST_SIGKILL_SETTLE_GUARD_MS = 3_000;

/** What Git says when it may not change its settings. */
const GIT_REFUSED = /\.git\/(?:config|hooks)\S*'?: (?:Operation not permitted|Read-only file system|Device or resource busy|Permission denied)/;
const GIT_NOTE = "\nThe sandbox keeps .git/config and .git/hooks as they are, because Git runs programs named there. Run the command that changes them on its own, and the person is asked.\n";

/** What Git says when another branch brings its own settings files, which the sandbox leaves as they are. */
const LEFT_AS_IT_WAS = /(?:unable to (?:unlink old|create file)|cannot (?:unlink|create)) '?([^'\n:]+)'?: (?:Operation not permitted|Read-only file system|Device or resource busy|Permission denied)/g;
const settingsNote = (files: string[]) =>
  `\nThis brings its own version of ${files.join(", ")}. The sandbox left ${files.length === 1 ? "it as it was, because it" : "them as they were, because they"} can start programs. To take over the new version, run: git restore ${files.map((f) => quoteFor(f, "posix")).join(" ")}\nThe person is asked first.\n`;

/** After a commit in a linked copy, Git also wants to lock the list of branches, which stays shut. The commit is whole, so nobody needs to read of it. */
const BRANCH_LIST_LOCK = /^error: Unable to create '[^'\n]*\/packed-refs\.lock': (?:Read-only file system|Permission denied)\r?\n/gm;

/**
 * Apple's git, python3, make and others look up where they are in a file of the person's, and want to write it anew when another
 * program changed it. The sandbox keeps it shut, because Git outside trusts it. They work without it, so nobody needs to read of it.
 */
const TOOL_LOOKUP = /^[\w.+-]+: error: couldn't create cache file '[^'\n]*\/xcrun_db-[^'\n]*' \(errno=Operation not permitted\)\r?\n/gm;

/** What programs say when they cannot reach the internet. */
const NO_INTERNET = /ENOTFOUND|EAI_AGAIN|ENETUNREACH|Could not resolve (?:host|proxy)|Temporary failure in name resolution|nodename nor servname|Network is unreachable|connect EPERM/i;
const NETWORK_NOTE = "\nThe sandbox has no internet connection. Allow the website or run in Full access to reach it.\n";

/** What commands say that the sandbox kept off the network, or from a file. */
export const NEEDED_NETWORK = /ENOTFOUND|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|getaddrinfo|could not resolve|couldn't resolve|name resolution|network is unreachable|failed to lookup|dns error|connect EPERM|failed to verify certificate|no matching distribution found|(?:could not|couldn't|failed to|cannot) connect/i;
const WALL_FS_BLOCKED = /Operation not permitted|Read-only file system|\bEPERM\b|\bEROFS\b/i;
const NOT_THERE = /\bENOENT\b|No such file or directory/i;
/** What the sandbox of Linux shows of this computer. `/tmp` is one of its own. */
const SHOWN = /^\/(?:(?:usr|lib|lib64|bin|sbin|etc|opt|nix|dev|proc)(?:\/|$)|[^/]*$|tmp\/[^/]*$)/;

/**
 * Whether the sandbox kept a command from a file, by what the command said. On Linux a folder outside the project isn't there
 * at all, so programs say that it does not exist. It counts when the folder is there on this computer.
 */
export function stoppedAtFile(said: string, kind: ComputerKind | undefined, projectPath: string): boolean {
  if (WALL_FS_BLOCKED.test(said)) return true;
  if (kind !== "bwrap") return false;
  const project = fs.existsSync(projectPath) ? fs.realpathSync.native(projectPath) : path.resolve(projectPath);
  return said.split("\n").some((line) => NOT_THERE.test(line) && [...line.matchAll(/(?<![\w.:/-])\/[^\s'"`:;,()]+/g)].some(([place]) =>
    !SHOWN.test(place) && place !== project && !place.startsWith(project + path.sep) && fs.existsSync(path.dirname(place))));
}

interface Launch {
  cmd: string;
  args: string[];
  cwd: string;
  tmpDir?: string;
  verbatim?: boolean;
  /** Left out, the command gets this app's own environment, less the keys of its models. */
  env?: NodeJS.ProcessEnv;
  /** What it started ends with it. */
  contained?: boolean;
  /** Per-domain proxy started for this run, if any. */
  proxy?: WallProxy;
  /** Runs when the command has ended. Returns what the person should know about it. */
  after?: () => Promise<string | void> | string | void;
}

/**
 * How cmd.exe has to be started. Node would escape the quotes in the command for a C program, and cmd.exe reads them
 * its own way, so the command goes over untouched. After a line break cmd.exe drops the rest without a word.
 */
function cmdLaunch(command: string, cwd: string): Launch | { error: string } {
  const line = command.trim();
  if (/[\r\n]/.test(line)) {
    return { error: "Commands on Windows run in cmd.exe and must be a single line. Join steps with && or write a script file." };
  }
  return { cmd: process.env.ComSpec ?? "cmd.exe", args: ["/d", "/s", "/c", `"${line}"`], cwd, verbatim: true };
}

/** Ends what a finished command left in its process group. */
function endGroup(pid: number | undefined): void {
  try { if (pid) process.kill(-pid, "SIGKILL"); } catch { /* Nothing was left. */ }
}

/** Ends programs that left the group, such as a build tool's daemon. They still carry the command's own temporary folder. */
async function endLeftovers(tmpDir: string): Promise<void> {
  const list = await run("/bin/ps", ["-Axww", "-E", "-o", "pid=,command="]);
  for (const line of list?.split("\n") ?? []) {
    const pid = Number.parseInt(line, 10);
    if (!line.includes(`TMPDIR=${tmpDir}`) || pid === process.pid) continue;
    try { process.kill(pid, "SIGKILL"); } catch { /* Already ended. */ }
  }
}

/** The process to start for a request, or the reason it cannot run there. It never falls back to this computer. */
async function launchFor(req: ComputerExecRequest): Promise<Launch | { error: string }> {
  const { projectPath: cwd, command, noNetwork, allowNetwork, wall } = req;
  const refuse = (why: string) => ({ error: `${why}; refusing silent Host fallback.` });
  const kind = req.computer?.kind ?? "host";
  const effectiveNetwork: "none" | "ask" | "full" =
    noNetwork ? "none"
    : wall?.network ? wall.network
    : allowNetwork ? "full"
    : "none";

  switch (kind) {
    case "bwrap": {
      if (!(await hasBwrap())) return refuse("Linux bubblewrap (bwrap) sandbox is unavailable");
      const badLink = findEscapingControlSymlink(cwd);
      if (badLink) return refuse(`Workspace contains an escaping control symlink (${badLink})`);
      const repositories = repositoriesIn(cwd);
      // These can lock only what is there. A settings file that appears is told, see `watchSettings`.
      const settingsSince = watchSettings(cwd);
      const cache = toolCache(cwd);
      const unlockGit = lockGitFiles(cwd);
      const env = { ...(await sandboxEnv(cwd)), ...cache.env, ...(effectiveNetwork === "full" ? {} : NO_RETRIES), TMPDIR: "/tmp", XDG_CONFIG_HOME: "/tmp/.config" };
      return {
        cmd: "bwrap",
        args: buildBwrapArgs(cwd, command, {
          allowNetwork: effectiveNetwork === "full",
          noNetwork: effectiveNetwork !== "full",
          cacheDir: cache.dir,
          configDir: cache.configDir,
          ...(wall?.denyReadWrite?.length ? { denyReadPaths: wall.denyReadWrite } : {}),
          ...(wall?.denyWrite?.length ? { denyWritePaths: wall.denyWrite } : {}),
          ...(wall?.openPaths?.length ? { openPaths: wall.openPaths } : {}),
        }),
        cwd,
        env,
        contained: true,
        after: async () => {
          for (const fn of [
            () => cache.cleanup(),
            () => unlockGit(),
            () => tidyNewRepositories(cwd, repositories),
          ]) {
            try { fn(); } catch { /* Best-effort isolated teardown. */ }
          }
          return settingsSince(wall?.openPaths);
        },
      };
    }
    case "seatbelt": {
      if (!(await hasSeatbelt())) return refuse("macOS Seatbelt sandbox is unavailable");
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "dranz-sb-"));
      const repositories = repositoriesIn(cwd);
      const settingsSince = watchSettings(cwd, { movedIn: true });
      const cache = toolCache(cwd);
      let proxy: WallProxy | undefined;
      try {
        if (effectiveNetwork === "ask") {
          proxy = await startWallProxy({
            mode: "ask",
            allowedHosts: wall?.allowedHosts,
            onNetworkRequest: wall?.onNetworkRequest,
          });
        }
        const [ports, env] = await Promise.all([portsInUse(), sandboxEnv(cwd)]);
        const profile = buildSeatbeltProfile(cwd, tmpDir, os.homedir(), {
          allowNetwork: effectiveNetwork === "full",
          noNetwork: noNetwork === true,
          ...(proxy ? { proxyPort: proxy.port } : {}),
          cacheDir: cache.dir,
          configDir: cache.configDir,
          ...(wall?.denyReadWrite?.length ? { denyReadPaths: wall.denyReadWrite } : {}),
          ...(wall?.denyWrite?.length ? { denyWritePaths: wall.denyWrite } : {}),
          ...(wall?.openPaths?.length ? { openPaths: wall.openPaths } : {}),
          ...ports,
        });
        if (!profile) {
          await proxy?.close();
          cache.cleanup();
          fs.rmSync(tmpDir, { recursive: true, force: true });
          return refuse("Could not build Seatbelt profile for workspace path");
        }
        return {
          cmd: SANDBOX_EXEC,
          args: ["-p", profile, "/bin/sh", "-c", command],
          cwd,
          tmpDir,
          proxy,
          env: {
            ...env,
            ...cache.env,
            ...(effectiveNetwork === "none" ? NO_RETRIES : {}),
            ...(proxy ? proxy.env() : {}),
            TMPDIR: tmpDir,
            XDG_CONFIG_HOME: path.join(tmpDir, ".config"),
          },
          contained: true,
          after: async () => {
            await proxy?.close();
            cache.cleanup();
            tidyNewRepositories(cwd, repositories);
            return settingsSince(wall?.openPaths);
          },
        };
      } catch (err) {
        await proxy?.close().catch(() => {});
        cache.cleanup();
        fs.rmSync(tmpDir, { recursive: true, force: true });
        return refuse(err instanceof Error ? err.message : "Failed to initialize macOS Seatbelt sandbox");
      }
    }
    case "docker": {
      if ((await run("docker", ["info", "--format", "{{.ServerVersion}}"])) === undefined) return refuse("Docker daemon is unavailable");
      const resolvedCwd = fs.existsSync(cwd) ? fs.realpathSync.native(cwd) : path.resolve(cwd);
      const badLink = findEscapingControlSymlink(resolvedCwd);
      if (badLink) return refuse(`Workspace contains an escaping control symlink (${badLink})`);
      const repositories = repositoriesIn(cwd);
      // These can lock only what is there. A settings file that appears is told, see `watchSettings`.
      const settingsSince = watchSettings(cwd);
      const unlockGit = lockGitFiles(cwd);
      const roMounts: string[] = [];
      const toRelPosix = (abs: string) => path.relative(resolvedCwd, abs).split(path.sep).join("/");
      const open = new Set(openedPlaces(resolvedCwd, wall?.openPaths));
      const addRoAbs = (hostPath: string) => {
        if (open.has(hostPath)) return;
        // Never pass host symlinks or out-of-workspace paths into Docker `-v` (Docker dereferences host symlinks).
        if (!isSafeBindTarget(resolvedCwd, hostPath)) return;
        const rel = toRelPosix(hostPath);
        if (rel && !rel.startsWith("..")) roMounts.push("-v", `${hostPath}:/workspace/${rel}:ro`);
      };
      const { gitRoots, controlPaths } = walkProjectSpecials(resolvedCwd);
      for (const controlPath of controlPaths) addRoAbs(controlPath);
      for (const gitParent of gitRoots) {
        const gitPath = path.join(gitParent, ".git");
        const gitSt = fs.lstatSync(gitPath, { throwIfNoEntry: false });
        if (gitSt?.isFile()) addRoAbs(gitPath);
        else if (gitSt?.isDirectory()) {
          for (const name of GIT_RUNS) addRoAbs(path.join(gitPath, name));
        }
      }
      if (wall?.denyReadWrite?.length) {
        const denied = expandProjectGlobs(resolvedCwd, wall.denyReadWrite);
        for (const d of denied.dirs) {
          if (!isSafeBindTarget(resolvedCwd, d)) continue;
          const rel = toRelPosix(d);
          if (rel && !rel.startsWith("..")) roMounts.push("--tmpfs", `/workspace/${rel}:ro,size=1m`);
        }
        for (const f of denied.files) {
          if (!isSafeBindTarget(resolvedCwd, f)) continue;
          const rel = toRelPosix(f);
          if (rel && !rel.startsWith("..")) roMounts.push("-v", `/dev/null:/workspace/${rel}:ro`);
        }
      }
      const allDenyWrite = [...(wall?.denyWrite ?? []), ...configuredRepoHooksPaths(resolvedCwd)];
      if (allDenyWrite.length) {
        const denyW = expandProjectGlobs(resolvedCwd, allDenyWrite);
        for (const target of [...denyW.dirs, ...denyW.files]) addRoAbs(target);
      }
      // At the same address as here, because that is what the copy's `.git` file names.
      const linked = linkedGit(resolvedCwd);
      const gitMounts = linked
        ? [`${linked.common}:${linked.common}:ro`, ...linked.write.map((dir) => `${dir}:${dir}`), ...linked.locked.filter((place) => fs.existsSync(place)).map((place) => `${place}:${place}:ro`)].flatMap((mount) => ["-v", mount])
        : [];
      const userArgs =
        typeof process.getuid === "function" && typeof process.getgid === "function"
          ? ["--user", `${process.getuid()}:${process.getgid()}`]
          : [];
      return {
        cmd: "docker",
        args: [
          // `--init`, or the shell is process 1 in the container and ignores the signal that ends a command.
          "run", "--rm", "--init", "--cap-drop=ALL", "--security-opt=no-new-privileges:true",
          // The person's own user has no home in the container.
          ...userArgs, "-e", "HOME=/tmp",
          ...(effectiveNetwork === "full" ? [] : ["--network=none", ...Object.entries(NO_RETRIES).flatMap(([name, value]) => ["-e", `${name}=${value}`])]),
          "--pids-limit=256", "--memory=2g", "-v", `${resolvedCwd}:/workspace`, ...gitMounts, ...roMounts, "-w", "/workspace",
          "node:22-bookworm", "sh", "-lc", command,
        ],
        cwd: os.tmpdir(),
        after: async () => {
          for (const fn of [
            () => unlockGit(),
            () => tidyNewRepositories(cwd, repositories),
          ]) {
            try { fn(); } catch { /* Best-effort isolated teardown. */ }
          }
          return settingsSince(wall?.openPaths);
        },
      };
    }
    case "codespace":
      if (noNetwork) return refuse("Codespace executes remotely and cannot run in Local-only offline mode");
      if (!req.computer?.id) return refuse("Codespace ID missing");
      return { cmd: "gh", args: ["codespace", "ssh", "-c", req.computer.id, "--", command], cwd: os.tmpdir() };
    case "host":
      if (noNetwork) return offlineLaunch(cwd, command);
      return process.platform === "win32"
        ? { ...cmdLaunch(command, cwd), env: withoutSecrets(process.env) }
        : { cmd: "/bin/sh", args: ["-lc", command], cwd, env: withoutSecrets(process.env) };
    default:
      return refuse(`Unknown computer kind: ${String(kind)}`);
  }
}

async function offlineLaunch(cwd: string, command: string): Promise<Launch | { error: string }> {
  const shell = ["/bin/sh", "-lc", command];
  if (await hasSeatbelt()) {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "dranz-off-"));
    const profile = buildOfflineProfile(cwd, tmpDir);
    if (profile) {
      return {
        cmd: SANDBOX_EXEC,
        args: ["-p", profile, ...shell],
        cwd,
        tmpDir,
        env: { ...(await sandboxEnv(cwd)), TMPDIR: tmpDir },
      };
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
  if (await hasBwrap()) {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "dranz-off-"));
    const project = fs.existsSync(cwd) ? fs.realpathSync.native(cwd) : cwd;
    return {
      cmd: "bwrap",
      args: [
        "--die-with-parent", "--dev-bind", "/", "/", "--tmpfs", "/run", "--bind", tmpDir, "/tmp",
        // The new /tmp hides a project that lies in the old one, such as the copy an agent in a team works in.
        "--bind", project, project, "--unshare-net", "--chdir", project, "--", ...shell,
      ],
      cwd,
      tmpDir,
      env: { ...(await sandboxEnv(cwd)), TMPDIR: "/tmp" },
    };
  }
  const missing = process.platform === "linux" ? " Install bubblewrap (bwrap) to make it possible." : "";
  return { error: `This thread stays on this computer, and commands here cannot be kept off the internet, so it did not run.${missing}` };
}

/** Runs a shell command on the chosen computer and waits for it to end, time out or be cancelled. */
export async function executeInComputer(req: ComputerExecRequest): Promise<ComputerExecResult> {
  const maxLength = req.maxOutputBytes ?? 24 * 1024;
  const started = Date.now();
  const output = { stdout: "", stderr: "" };
  let timedOut = false, aborted = false;
  const result = (exitCode: number | null, error?: string, blockedHosts?: string[]): ComputerExecResult => ({
    ok: exitCode === 0 && !timedOut && !aborted && !error, exitCode, timedOut, aborted, durationMs: Date.now() - started,
    ...output, computerKind: req.computer?.kind ?? "host",
    ...(blockedHosts && blockedHosts.length > 0 ? { blockedHosts } : {}),
    ...(error ? { error } : {}),
  });

  const launch = await launchFor(req);
  if ("error" in launch) return result(null, launch.error);
  let afterDone = false;
  const runAfter = async (): Promise<string> => {
    if (afterDone) return "";
    afterDone = true;
    try { return (await launch.after?.()) || ""; } catch { return ""; /* The command has ended either way. */ }
  };
  try {
    const execResult = await new Promise<ComputerExecResult>((resolve) => {
      const child = startProgram(launch.cmd, launch.args, {
        cwd: launch.cwd, env: withoutModelKeys({ ...(launch.env ?? process.env), ...req.env }), stdio: ["ignore", "pipe", "pipe"], windowsVerbatimArguments: launch.verbatim,
      });
      trackChildProcess(child, { command: launch.cmd, args: launch.args, cwd: launch.cwd });
      let settle: NodeJS.Timeout | undefined;
      const finish = (value: ComputerExecResult) => {
        if (timer) clearTimeout(timer);
        clearTimeout(settle);
        req.signal?.removeEventListener("abort", onAbort);
        resolve(value);
      };
      const end = () => {
        void terminateProcessGroup(child, TERMINATE_GRACE_MS);
        // A process that left the group can hold the output open for ever.
        settle ??= setTimeout(() => {
          child.stdout.destroy();
          child.stderr.destroy();
          finish(result(child.exitCode));
        }, TERMINATE_GRACE_MS + POST_SIGKILL_SETTLE_GUARD_MS);
      };
      const timer = typeof req.timeoutMs === "number" && Number.isFinite(req.timeoutMs) && req.timeoutMs > 0
        ? setTimeout(() => { timedOut = true; end(); }, req.timeoutMs)
        : undefined;
      const onAbort = () => { aborted = true; end(); };
      if (req.signal?.aborted) onAbort();
      else req.signal?.addEventListener("abort", onAbort, { once: true });

      for (const name of ["stdout", "stderr"] as const) {
        child[name].setEncoding("utf8").on("data", (text: string) => { output[name] += text.slice(0, maxLength - output[name].length); req.onOutput?.(text); });
      }
      child.on("error", (err) => finish(result(null, err.message)));
      child.on("exit", () => launch.contained && endGroup(child.pid));
      child.on("close", (code) => {
        const blocked = launch.proxy ? [...launch.proxy.blockedHosts] : [];
        if (launch.contained) output.stderr = output.stderr.replace(TOOL_LOOKUP, "");
        if (launch.contained && code === 0) output.stderr = output.stderr.replace(BRANCH_LIST_LOCK, "");
        if (launch.contained && GIT_REFUSED.test(output.stderr)) output.stderr += GIT_NOTE;
        const left = launch.contained ? [...new Set([...output.stderr.matchAll(LEFT_AS_IT_WAS)].map((m) => m[1]!))] : [];
        if (left.length > 0) output.stderr += settingsNote(left);
        if (blocked.length > 0 && code !== 0) {
          output.stderr += `\nThe sandbox stopped this command before reaching: ${blocked.join(", ")}.\n`;
        } else {
          const offline = launch.contained && !req.allowNetwork && !req.noNetwork && req.wall?.network !== "full";
          if (offline && code !== 0 && NO_INTERNET.test(output.stderr + output.stdout)) output.stderr += NETWORK_NOTE;
        }
        finish(result(code, undefined, blocked));
      });
    });
    const notice = await runAfter();
    if (notice) execResult.stderr += `${execResult.stderr && !execResult.stderr.endsWith("\n") ? "\n" : ""}${notice}\n`;
    return execResult;
  } finally {
    // Wrap post-run cleanup in try/catch so a hostile directory mode can never abort leftover/tmpDir teardown.
    await runAfter();
    if (launch.tmpDir) {
      await endLeftovers(launch.tmpDir).catch(() => {});
      try { fs.rmSync(launch.tmpDir, { recursive: true, force: true }); } catch { /* Best-effort. */ }
    }
  }
}
