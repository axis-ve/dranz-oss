import { configuredRepoHooksPaths } from "@dranz-oss/handoff/git";
import { effectiveMode } from "@dranz-oss/handoff/permissions";
import type { ComputerKind, DranzPolicyFile, McpServerSpec, PermissionMode, PrivacyTier } from "@dranz-oss/protocol";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { withoutModelKeys } from "./model-keys.js";
import { run } from "./process.js";
import { buildBwrapArgs, buildSeatbeltProfile, bwrapVersion, CONTROL_FILES_AND_DIRS, expandProjectGlobs, findEscapingControlSymlink, GIT_RUNS, hasBwrap, hasSeatbelt, linkedGit, lockGitFiles, portsInUse, PRIVATE_IN_HOME, privateFolders, SANDBOX_EXEC, walkProjectSpecials, type LinkedGit } from "./sandbox.js";
import { withoutSecrets } from "./sandbox-env.js";
import type { MissingServer } from "./reply-text.js";
import { toolCache } from "./sandbox-tools.js";
import { startWallProxy, type WallNetworkRequest, type WallProxy } from "./wall-proxy.js";

/** Where a command or tool server is confined by an OS sandbox. */
export type WallBackendId = "seatbelt" | "bwrap" | "docker" | "none";

export interface WallAvailability {
  available: boolean;
  backend: WallBackendId;
  reason?: string;
  installHint?: string;
}

/** Filesystem & network boundaries compiled into the OS sandbox wall. */
export interface WallPolicyOptions {
  /** Project paths that cannot be read OR written (e.g. `.dranzpolicy.json` `denyPaths`). */
  denyReadWrite?: string[];
  /** Project paths that cannot be written until approved (e.g. `.dranzpolicy.json` `requireApprovalPatterns`). */
  denyWrite?: string[];
  /** Network mode: `"none"` (offline), `"ask"` (per-website callback through loopback proxy), or `"full"` (internet open). */
  network?: "none" | "ask" | "full";
  /** Hosts already approved for this thread/branch in `"ask"` mode. */
  allowedHosts?: Iterable<string>;
  /** Async callback invoked in `"ask"` mode when a sandboxed command tries to reach a new website. */
  onNetworkRequest?: (req: WallNetworkRequest) => Promise<boolean | { allowed: boolean; remember?: boolean }>;
  /** Protected files or folders that the person said yes to for this one command. */
  openPaths?: string[];
}

export interface WrappedProgram {
  command: string;
  args: string[];
  env: Record<string, string>;
  backend: WallBackendId;
  cleanup: () => Promise<void>;
}

/** Extracts filesystem deny rules from a loaded `.dranzpolicy.json` for direct OS wall enforcement. */
export function wallRulesFromPolicy(policy: DranzPolicyFile | null | undefined): Pick<WallPolicyOptions, "denyReadWrite" | "denyWrite"> {
  if (!policy) return {};
  const denyReadWrite = policy.denyPaths.filter(Boolean);
  const denyWrite = policy.requireApprovalPatterns.filter((p) => {
    const trimmed = p.trim();
    if (!trimmed) return false;
    return trimmed.includes("/") || trimmed.includes("\\") || trimmed.startsWith(".") || /\.[a-z0-9]{1,8}$/i.test(trimmed);
  });
  return {
    ...(denyReadWrite.length > 0 ? { denyReadWrite } : {}),
    ...(denyWrite.length > 0 ? { denyWrite } : {}),
  };
}

/**
 * Checks whether an OS sandbox wall is available on this machine.
 * Never silently falls back to unsandboxed execution: when `available` is `false`, callers must ask before running commands
 * and show `reason` / `installHint`.
 */
export async function checkWallAvailability(
  probes: {
    platform?: NodeJS.Platform;
    hasSeatbelt?: () => Promise<boolean>;
    bwrapVersion?: () => Promise<string | undefined>;
    hasBwrap?: () => Promise<boolean>;
  } = {},
): Promise<WallAvailability> {
  const platform = probes.platform ?? process.platform;
  if (platform === "darwin") {
    if (await (probes.hasSeatbelt ?? hasSeatbelt)()) return { available: true, backend: "seatbelt" };
    return {
      available: false,
      backend: "none",
      reason: "macOS sandbox-exec is unavailable in this environment.",
      installHint: "Run this app directly on macOS outside a nested sandbox so commands can run inside the OS sandbox.",
    };
  }
  if (platform === "linux") {
    if (await (probes.hasBwrap ?? hasBwrap)()) return { available: true, backend: "bwrap" };
    if ((await (probes.bwrapVersion ?? bwrapVersion)()) !== undefined) {
      return {
        available: false,
        backend: "none",
        reason: "Linux bubblewrap (bwrap) is installed, but this kernel or container blocks unprivileged user namespaces.",
        installHint: "Allow unprivileged user namespaces for bubblewrap (or use Docker) so commands can run inside the OS sandbox; until then every command asks first.",
      };
    }
    return {
      available: false,
      backend: "none",
      reason: "Linux sandbox requires bubblewrap (bwrap), which is not installed.",
      installHint: "Install bubblewrap (for example: sudo apt install bubblewrap socat) and restart the app.",
    };
  }
  if (platform === "win32") {
    return {
      available: false,
      backend: "none",
      reason: "Windows OS sandbox is not set up on this computer yet, so every command asks first.",
      installHint: "Commands on Windows ask before running until a Windows sandbox backend or Docker container is configured.",
    };
  }
  return { available: false, backend: "none", reason: `No OS sandbox backend is available for ${platform}.` };
}

export const wallBackendToComputerKind = (backend: WallBackendId): ComputerKind => (backend === "none" ? "host" : backend);
export async function hasSocat(): Promise<boolean> { return process.platform === "linux" && (await run("socat", ["-V"])) !== undefined; }

const SCRIPT_RUNTIMES = new Set(["node", "nodejs", "tsx", "ts-node", "bun", "deno", "python", "python3", "ruby", "perl", "php", "sh", "bash", "zsh"]);
const BROAD_HOME_DIRS = new Set(["desktop", "documents", "downloads", "pictures", "movies", "music", "library", "public"]);

function resolveScriptReadPaths(command: string, args: string[], projectPath: string): string[] {
  const projReal = fs.existsSync(projectPath) ? fs.realpathSync.native(projectPath) : path.resolve(projectPath);
  const homeReal = fs.existsSync(os.homedir()) ? fs.realpathSync.native(os.homedir()) : path.resolve(os.homedir());
  const out = new Set<string>();
  const isBroadUserFolder = (dir: string) => {
    if (dir === homeReal || dir === path.parse(dir).root || dir === "/tmp" || dir === "/private/tmp" || dir === "/var" || dir === "/etc") return true;
    if (path.dirname(dir) === homeReal && BROAD_HOME_DIRS.has(path.basename(dir).toLowerCase())) return true;
    return false;
  };
  const addEntryTarget = (candidate: string) => {
    if (!candidate || candidate.startsWith("-")) return;
    if (!path.isAbsolute(candidate) && !candidate.includes(path.sep)) return;
    try {
      if (!fs.existsSync(candidate)) return;
      const real = fs.realpathSync.native(candidate);
      if (real === projReal || real.startsWith(projReal + path.sep)) return;
      if (fs.statSync(real).isDirectory()) {
        if (!isBroadUserFolder(real)) out.add(real);
        return;
      }
      out.add(real);
      // Only open the script's parent directory if it looks like an actual package/server directory (not $HOME/Documents etc.).
      const dir = path.dirname(real);
      if (!isBroadUserFolder(dir) && (fs.existsSync(path.join(dir, "package.json")) || fs.existsSync(path.join(dir, "pyproject.toml")) || fs.existsSync(path.join(dir, "node_modules")))) {
        out.add(dir);
      }
    } catch {
      // Ignore unresolvable arguments.
    }
  };
  addEntryTarget(command);
  const binName = path.basename(command).replace(/\.(?:exe|cmd|bat)$/i, "").toLowerCase();
  if (SCRIPT_RUNTIMES.has(binName)) {
    // Only inspect the entry script argument (first non-flag positional), never arbitrary data arguments.
    const entryArg = args.find((a) => a && !a.startsWith("-"));
    if (entryArg) addEntryTarget(entryArg);
  }
  return [...out];
}

/**
 * Wraps an arbitrary executable + argv (such as a stdio MCP tool server or custom ACP agent) inside the OS sandbox wall.
 * When no OS wall is available, returns `{ error }` rather than silently running unsandboxed unless explicitly approved via
 * `onUnsandboxedFallback` or `allowUnsandboxedFallback: true`.
 */
export async function wrapProgramWithWall(opts: {
  name?: string;
  projectPath: string;
  command: string;
  args?: string[];
  env?: Record<string, string>;
  policy?: WallPolicyOptions;
  allowUnsandboxedFallback?: boolean;
  onUnsandboxedFallback?: (info: { name?: string; command: string; reason: string }) => Promise<boolean>;
}): Promise<WrappedProgram | { error: string }> {
  const availability = await checkWallAvailability();
  const baseEnv: Record<string, string> = {};
  for (const [k, v] of Object.entries({ ...withoutModelKeys(withoutSecrets(process.env)), ...(opts.env ?? {}) })) {
    if (typeof v === "string") baseEnv[k] = v;
  }

  if (!availability.available) {
    const reason = `${availability.reason ?? "OS sandbox unavailable."}${availability.installHint ? ` ${availability.installHint}` : ""}`;
    if (opts.allowUnsandboxedFallback) {
      return { command: opts.command, args: opts.args ?? [], env: baseEnv, backend: "none", cleanup: async () => {} };
    }
    if (opts.onUnsandboxedFallback && opts.policy?.network !== "none") {
      const approved = await opts.onUnsandboxedFallback({ name: opts.name, command: opts.command, reason }).catch(() => false);
      if (approved) {
        return { command: opts.command, args: opts.args ?? [], env: baseEnv, backend: "none", cleanup: async () => {} };
      }
    }
    return { error: reason };
  }

  const badLink = findEscapingControlSymlink(opts.projectPath);
  if (badLink) return { error: `Workspace contains an escaping control symlink (${badLink}).` };
  const network = opts.policy?.network ?? "none";
  const allowReadPaths = resolveScriptReadPaths(opts.command, opts.args ?? [], opts.projectPath);
  let proxy: WallProxy | undefined;
  const cleanupFns: Array<() => Promise<void> | void> = [];
  const cleanup = async () => {
    for (const fn of cleanupFns.reverse()) {
      try { await fn(); } catch { /* Best-effort teardown. */ }
    }
  };

  try {
    if (availability.backend === "seatbelt") {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "dranz-wall-"));
      cleanupFns.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
      const cache = toolCache(opts.projectPath);
      cleanupFns.push(() => cache.cleanup());

      if (network === "ask") {
        proxy = await startWallProxy({ mode: "ask", allowedHosts: opts.policy?.allowedHosts, onNetworkRequest: opts.policy?.onNetworkRequest });
        cleanupFns.push(() => proxy!.close());
      }
      const ports = await portsInUse();
      const profile = buildSeatbeltProfile(opts.projectPath, tmpDir, os.homedir(), {
        allowNetwork: network === "full",
        noNetwork: network === "none",
        cacheDir: cache.dir,
        configDir: cache.configDir,
        allowReadPaths,
        readOnlyGit: true,
        ...(proxy ? { proxyPort: proxy.port } : {}),
        ...(opts.policy?.denyReadWrite?.length ? { denyReadPaths: opts.policy.denyReadWrite } : {}),
        ...(opts.policy?.denyWrite?.length ? { denyWritePaths: opts.policy.denyWrite } : {}),
        ...ports,
      });
      if (!profile) {
        await cleanup();
        return { error: "Could not build macOS sandbox profile for this project path." };
      }
      return {
        command: SANDBOX_EXEC,
        args: ["-p", profile, opts.command, ...(opts.args ?? [])],
        env: { ...baseEnv, ...cache.env, ...(proxy ? proxy.env() : {}), TMPDIR: tmpDir, XDG_CONFIG_HOME: path.join(tmpDir, ".config") },
        backend: "seatbelt",
        cleanup,
      };
    }

    if (availability.backend === "bwrap") {
      // Lock missing `.git` subdirs/files before `bwrap` starts so existing `.git` cannot be poisoned with hooks/config.worktree.
      const unlockGit = lockGitFiles(opts.projectPath);
      cleanupFns.push(unlockGit);
      const cache = toolCache(opts.projectPath);
      cleanupFns.push(() => cache.cleanup());
      const bwrapArgs = buildBwrapArgs(opts.projectPath, "", {
        allowNetwork: network === "full",
        noNetwork: network !== "full",
        cacheDir: cache.dir,
        configDir: cache.configDir,
        allowReadPaths,
        readOnlyGit: true,
        ...(opts.policy?.denyReadWrite?.length ? { denyReadPaths: opts.policy.denyReadWrite } : {}),
        ...(opts.policy?.denyWrite?.length ? { denyWritePaths: opts.policy.denyWrite } : {}),
        program: [opts.command, ...(opts.args ?? [])],
      });
      return { command: "bwrap", args: bwrapArgs, env: { ...baseEnv, ...cache.env, TMPDIR: "/tmp", XDG_CONFIG_HOME: "/tmp/.config" }, backend: "bwrap", cleanup };
    }

    await cleanup();
    return { error: `Unsupported wall backend: ${availability.backend}` };
  } catch (err) {
    await cleanup();
    return { error: err instanceof Error ? err.message : String(err) };
  }
}

/** Wraps stdio MCP server specs inside the OS sandbox wall; returns transformed specs, those that cannot start and why, and a single `cleanup()`. */
export async function wrapMcpSpecsWithWall(
  specs: McpServerSpec[],
  opts: {
    projectPath: string;
    policy?: WallPolicyOptions;
    allowUnsandboxedFallback?: boolean;
    onUnsandboxedFallback?: (info: { name?: string; command: string; reason: string }) => Promise<boolean>;
  },
): Promise<{ specs: McpServerSpec[]; failed: MissingServer[]; cleanup: () => Promise<void> }> {
  const cleanups: Array<() => Promise<void>> = [];
  const wrapped: McpServerSpec[] = [];
  const failed: MissingServer[] = [];
  for (const spec of specs) {
    if (!spec.command) {
      wrapped.push(spec);
      continue;
    }
    const res = await wrapProgramWithWall({
      name: spec.name,
      projectPath: opts.projectPath,
      command: spec.command,
      args: spec.args,
      env: spec.env,
      policy: opts.policy,
      allowUnsandboxedFallback: opts.allowUnsandboxedFallback,
      onUnsandboxedFallback: opts.onUnsandboxedFallback,
    });
    if ("error" in res) {
      failed.push({ name: spec.name, reason: res.error });
      continue;
    }
    cleanups.push(res.cleanup);
    wrapped.push({ ...spec, command: res.command, args: res.args, env: res.env });
  }
  return {
    specs: wrapped,
    failed,
    cleanup: async () => { await Promise.allSettled(cleanups.map((fn) => fn())); },
  };
}

/** Shared private & data-dir paths denied to sandboxed commands across Seatbelt, Claude sandbox, and Codex sandbox. */
function wallDeniedHomePaths(): string[] {
  const home = os.homedir();
  const raw = [...PRIVATE_IN_HOME.map((p) => path.join(home, ...p.split("/"))), ...privateFolders()];
  const out = new Set<string>();
  for (const p of raw) {
    out.add(p);
    try { if (fs.existsSync(p)) out.add(fs.realpathSync.native(p)); } catch { /* ignore */ }
  }
  return [...out];
}

function projectPatternsToPaths(projectReal: string, patterns: readonly string[]): string[] {
  const expanded = expandProjectGlobs(projectReal, patterns);
  return [...new Set([...expanded.literals, ...expanded.dirs, ...expanded.files])];
}

function projectProtectedControlPaths(projectReal: string): string[] {
  const out = new Set<string>(CONTROL_FILES_AND_DIRS.map((name) => path.join(projectReal, name)));
  // Always include ALL root `.git/*` executable/config paths AND repo-configured `core.hooksPath`
  // BEFORE capping nested entries, and prioritize nested `gitRoots` ahead of nested `controlPaths`.
  for (const name of GIT_RUNS) out.add(path.join(projectReal, ".git", name));
  for (const hookRel of configuredRepoHooksPaths(projectReal)) {
    out.add(path.join(projectReal, ...hookRel.split("/")));
  }
  const tmpReal = fs.existsSync(os.tmpdir()) ? fs.realpathSync.native(os.tmpdir()) : path.resolve(os.tmpdir());
  // Skip deep nested enumeration when projectPath is the shared OS tmpdir (avoids argv E2BIG on Claude SDK `--settings`),
  // and cap nested entries so `--settings` stays well under OS ARG_MAX even on giant monorepos.
  if (fs.existsSync(projectReal) && projectReal !== tmpReal && projectReal !== "/tmp" && projectReal !== "/private/tmp") {
    const { gitRoots, controlPaths } = walkProjectSpecials(projectReal);
    const MAX_NESTED = 512;
    for (const gitParent of gitRoots) {
      if (out.size >= MAX_NESTED) break;
      const gitPath = path.join(gitParent, ".git");
      const st = fs.lstatSync(gitPath, { throwIfNoEntry: false });
      if (st?.isFile() || st?.isSymbolicLink()) out.add(gitPath);
      else for (const name of GIT_RUNS) out.add(path.join(gitPath, name));
    }
    for (const p of controlPaths) {
      if (out.size >= MAX_NESTED) break;
      out.add(p);
    }
  }
  return [...out];
}

/** Where Git writes for a linked copy. macOS can also open the lock Git takes for a moment at each commit, which is not there yet. */
const gitWrites = (linked: LinkedGit | undefined): string[] =>
  linked ? [...linked.write, ...(process.platform === "darwin" ? [path.join(linked.common, "packed-refs.lock")] : [])] : [];

/** Builds Claude Agent SDK `sandbox` settings enforcing Dranz's wall (`PRIVATE_IN_HOME`, control files, `.dranzpolicy.json`, network). */
export function buildClaudeSandboxSettings(opts: {
  projectPath: string;
  mode: PermissionMode;
  privacyTier?: PrivacyTier;
  repoPolicy?: DranzPolicyFile | null;
  proxyPort?: number;
}) {
  const projectReal = fs.existsSync(opts.projectPath) ? fs.realpathSync.native(opts.projectPath) : path.resolve(opts.projectPath);
  const wallRules = wallRulesFromPolicy(opts.repoPolicy);
  const denyRead = [
    ...wallDeniedHomePaths(),
    ...projectPatternsToPaths(projectReal, wallRules.denyReadWrite ?? []),
  ];
  const denyWrite = [
    ...projectProtectedControlPaths(projectReal),
    ...projectPatternsToPaths(projectReal, wallRules.denyReadWrite ?? []),
    ...projectPatternsToPaths(projectReal, wallRules.denyWrite ?? []),
  ];
  const linked = linkedGit(projectReal);
  if (linked) denyWrite.push(...linked.locked);
  const mode = effectiveMode(opts.mode, opts.repoPolicy);
  const openInternet = mode === "full_auto" && opts.privacyTier !== "strict_local";
  return {
    enabled: true,
    failIfUnavailable: true,
    autoAllowBashIfSandboxed: mode !== "ask",
    allowUnsandboxedCommands: true,
    filesystem: { denyRead, denyWrite, ...(linked ? { allowWrite: gitWrites(linked) } : {}) },
    network: {
      allowLocalBinding: opts.privacyTier !== "strict_local",
      ...(openInternet ? { allowedDomains: ["*"] } : opts.proxyPort ? { httpProxyPort: opts.proxyPort } : {}),
    },
  };
}

/**
 * The same wall for Antigravity's own sandbox, as settings. It keeps the network, the home folder and all of `.git` shut by
 * itself, so a commit needs `.git` opened, less the places where Git keeps what it runs. Its `deny` rules hold in the sandbox.
 */
export function buildAgySandboxSettings({ projectPath, repoPolicy }: { projectPath: string; repoPolicy?: DranzPolicyFile | null }) {
  const projectReal = fs.existsSync(projectPath) ? fs.realpathSync.native(projectPath) : path.resolve(projectPath);
  const rules = wallRulesFromPolicy(repoPolicy);
  const hidden = projectPatternsToPaths(projectReal, rules.denyReadWrite ?? []);
  const linked = linkedGit(projectReal);
  const locked = [...projectProtectedControlPaths(projectReal), ...projectPatternsToPaths(projectReal, rules.denyWrite ?? []), ...hidden, ...(linked?.locked ?? [])];
  const git = path.join(projectReal, ".git");
  const opened = [...(fs.lstatSync(git, { throwIfNoEntry: false })?.isDirectory() ? [git] : []), ...gitWrites(linked)];
  return {
    enableTerminalSandbox: true,
    permissions: {
      allow: opened.map((place) => `write_file(${place})`),
      deny: [...[...wallDeniedHomePaths().filter((place) => place !== projectReal && !projectReal.startsWith(place + path.sep)), ...hidden].map((place) => `read_file(${place})`), ...locked.map((place) => `write_file(${place})`)],
    },
  };
}

/**
 * Builds Codex 0.180+ `config` permissions profile (`default_permissions: "dranz"`) enforcing Dranz's wall.
 * Callers MUST omit the top-level `sandbox` param in `thread/start` and `thread/resume` so `default_permissions` takes effect.
 */
export function buildCodexPermissionsConfig(opts: {
  projectPath: string;
  mode: PermissionMode;
  privacyTier?: PrivacyTier;
  repoPolicy?: DranzPolicyFile | null;
  /** True when the live Codex binary is confirmed to support `features.network_proxy` (>= 0.180). Fails closed to offline if false. */
  supportsNetworkProxy?: boolean;
}): Record<string, unknown> {
  const projectReal = fs.existsSync(opts.projectPath) ? fs.realpathSync.native(opts.projectPath) : path.resolve(opts.projectPath);
  const wallRules = wallRulesFromPolicy(opts.repoPolicy);
  const fsMap: Record<string, "read" | "write" | "none"> = {
    "/": "read",
    [projectReal]: "write",
  };
  // Allow ordinary git commits (`.git/index.lock`, objects, refs) in the project's own `.git` directory
  // while keeping executable/config `.git/*` paths (`GIT_RUNS`: hooks, config, config.worktree, commondir, gitdir,
  // modules, worktrees, info/attributes, objects/info/alternates) strictly read-only. Never open a symlink or worktree `.git` file.
  const rootGit = path.join(projectReal, ".git");
  const rootGitSt = fs.lstatSync(rootGit, { throwIfNoEntry: false });
  const hasRootGitDir = Boolean(rootGitSt?.isDirectory() && !rootGitSt.isSymbolicLink());
  if (hasRootGitDir) {
    fsMap[rootGit] = "write";
  }
  // A copy made with `git worktree add` has its Git folder elsewhere.
  const linked = linkedGit(projectReal);
  for (const p of gitWrites(linked)) fsMap[p] = "write";
  for (const p of linked?.locked ?? []) fsMap[p] = "read";
  for (const p of wallDeniedHomePaths()) {
    if (p !== projectReal && !projectReal.startsWith(p + path.sep)) fsMap[p] = "none";
  }
  for (const p of projectPatternsToPaths(projectReal, wallRules.denyReadWrite ?? [])) fsMap[p] = "none";
  for (const p of projectProtectedControlPaths(projectReal)) {
    if (fsMap[p] !== "none") fsMap[p] = "read";
  }
  for (const p of projectPatternsToPaths(projectReal, wallRules.denyWrite ?? [])) {
    if (fsMap[p] !== "none") fsMap[p] = "read";
  }
  const mode = effectiveMode(opts.mode, opts.repoPolicy);
  const strictLocal = opts.privacyTier === "strict_local";
  const openInternet = mode === "full_auto" && !strictLocal;
  // Keep `"ask"` and `strict_local` strictly offline (`network.enabled = false`).
  // In `"scoped_auto"` (non-strict_local), enable Codex's managed `network_proxy` with `allow_local_binding: true` and
  // `allowed_domains: []` ONLY when the Codex binary confirms `network_proxy` support, so local dev servers work on 127.0.0.1
  // while external domains and raw TCP stay blocked and ask before retrying.
  const allowLocalOnly = mode === "scoped_auto" && !strictLocal && opts.supportsNetworkProxy !== false;
  return {
    features: { network_proxy: allowLocalOnly },
    default_permissions: "dranz",
    permissions: {
      dranz: {
        filesystem: fsMap,
        network: openInternet
          ? { enabled: true }
          : allowLocalOnly
            ? { enabled: true, allow_local_binding: true, allowed_domains: [] }
            : { enabled: false },
      },
    },
  };
}
