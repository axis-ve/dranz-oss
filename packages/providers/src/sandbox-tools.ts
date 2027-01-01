import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { safeGitSync } from "@dranz-oss/handoff/git";
import { GIT_RUNS, walkProjectSpecials } from "./sandbox.js";

/**
 * A folder of its own for each project, where the tools in a sandbox keep what they download and compile.
 * Host-generated config files (`gitconfig`, `rustup` pointers) live in a separate READ-ONLY `configDir`
 * so a sandboxed command can never symlink them onto host files.
 */
export interface ToolCache {
  /** Writable per-project package/build cache directory. Host code NEVER writes files inside this directory. */
  dir: string;
  /** Fresh per-run read-only directory containing host-generated `gitconfig` and `rustup` shims. */
  configDir: string;
  env: Record<string, string>;
  /** Removes the per-run `configDir`. Safe to call multiple times. */
  cleanup: () => void;
}

const cacheRoot = (home: string): string =>
  process.env.DRANZ_CACHE_DIR ? path.resolve(process.env.DRANZ_CACHE_DIR) :
  process.platform === "darwin" ? path.join(home, "Library", "Caches", "dranz-sandbox") : path.join(process.env.XDG_CACHE_HOME || path.join(home, ".cache"), "dranz-sandbox");

const KEPT_DAYS = 30;
let tidied = false;

/** Once per run, removes the caches of projects that no command has used for a month. */
function removeOldCaches(root: string): void {
  if (tidied) return;
  tidied = true;
  const oldest = Date.now() - KEPT_DAYS * 86_400_000;
  for (const name of fs.existsSync(root) ? fs.readdirSync(root) : []) {
    const dir = path.join(root, name);
    try {
      const st = fs.lstatSync(dir);
      if (!/^[0-9a-f]{16}$/.test(name) || st.isSymbolicLink() || st.mtimeMs > oldest) continue;
      fs.rmSync(dir, { recursive: true, force: true });
    } catch { /* Not this time. */ }
  }
}

/** Writes a brand-new regular file without following symlinks (`O_CREAT | O_EXCL | O_NOFOLLOW`). */
function writeNewFileNoFollow(filePath: string, content: string, mode = 0o600): void {
  const noFollow = typeof fs.constants.O_NOFOLLOW === "number" ? fs.constants.O_NOFOLLOW : 0;
  const fd = fs.openSync(filePath, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | noFollow, mode);
  try {
    fs.writeFileSync(fd, content, "utf8");
  } finally {
    fs.closeSync(fd);
  }
}

/** rustup writes beside its toolchains. It gets a read-only config folder that points at installed toolchains. */
function rustupHome(configDir: string, home: string): string | undefined {
  const own = process.env.RUSTUP_HOME || path.join(home, ".rustup");
  const toolchains = path.join(own, "toolchains");
  if (!fs.existsSync(toolchains)) return undefined;
  const copy = path.join(configDir, "rustup");
  // It stops when one of its own folders is missing.
  for (const name of ["update-hashes", "downloads", "tmp"]) fs.mkdirSync(path.join(copy, name), { recursive: true, mode: 0o700 });
  fs.symlinkSync(toolchains, path.join(copy, "toolchains"));
  const settings = path.join(own, "settings.toml");
  try {
    if (fs.lstatSync(settings).isFile()) {
      writeNewFileNoFollow(path.join(copy, "settings.toml"), fs.readFileSync(settings, "utf8"), 0o600);
    }
  } catch { /* Skip missing/non-regular rustup settings. */ }
  return copy;
}

const MAC_CERTIFICATES = "/etc/ssl/cert.pem";

/** Without the internet a second try helps nobody. npm alone would wait more than a minute before it says so. */
export const NO_RETRIES = { npm_config_fetch_retries: "0", PIP_RETRIES: "0", UV_HTTP_RETRIES: "0", CARGO_NET_RETRY: "0" };

export function toolCache(projectPath: string, home = os.homedir()): ToolCache {
  const dir = path.join(cacheRoot(home), crypto.createHash("sha256").update(path.resolve(projectPath)).digest("hex").slice(0, 16));
  removeOldCaches(path.dirname(dir));
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const now = new Date();
  try { fs.utimesSync(dir, now, now); } catch { /* Best-effort touch. */ }

  // Host-generated files (`gitconfig`, `rustup/settings.toml`) are ALWAYS written into a fresh per-run
  // read-only directory outside `cacheDir` so a sandboxed command can never plant a symlink to overwrite host files.
  const configDir = fs.mkdtempSync(path.join(os.tmpdir(), "dranz-cfg-"));
  try { fs.chmodSync(configDir, 0o700); } catch { /* Best-effort on Windows. */ }

  const atCache = (name: string) => path.join(dir, name);
  const gitconfig = path.join(configDir, "gitconfig");
  // Only who commits. A person's own Git settings can name programs, and those stay outside.
  const who = (key: string) => safeGitSync(projectPath, ["config", "--get", key]).stdout.trim();
  const identity = ["name", "email"].flatMap((key) => {
    const value = who(`user.${key}`);
    return value ? [`\t${key} = ${JSON.stringify(value)}`] : [];
  });
  writeNewFileNoFollow(gitconfig, identity.length > 0 ? `[user]\n${identity.join("\n")}\n` : "", 0o600);
  const rustup = rustupHome(configDir, home);

  let cleaned = false;
  return {
    dir,
    configDir,
    cleanup() {
      if (cleaned) return;
      cleaned = true;
      try { fs.rmSync(configDir, { recursive: true, force: true }); } catch { /* Best-effort cleanup. */ }
    },
    env: {
      GIT_CONFIG_GLOBAL: gitconfig,
      XDG_CACHE_HOME: atCache("cache"),
      npm_config_cache: atCache("npm"), npm_config_store_dir: atCache("pnpm"), pnpm_config_store_dir: atCache("pnpm"),
      YARN_CACHE_FOLDER: atCache("yarn"), BUN_INSTALL_CACHE_DIR: atCache("bun"),
      PIP_CACHE_DIR: atCache("pip"), UV_CACHE_DIR: atCache("uv"),
      GOPATH: atCache("go"), GOCACHE: atCache("go-build"), GOMODCACHE: atCache("go-mod"), GOFLAGS: `${process.env.GOFLAGS ?? ""} -modcacherw`.trim(),
      CARGO_HOME: atCache("cargo"), ...(rustup ? { RUSTUP_HOME: rustup } : {}),
      // go and uv would ask a service of macOS about a website's certificate, and that service is outside the sandbox.
      ...(process.platform === "darwin" && !process.env.SSL_CERT_FILE && fs.existsSync(MAC_CERTIFICATES) ? { SSL_CERT_FILE: MAC_CERTIFICATES } : {}),
      CLANG_MODULE_CACHE_PATH: atCache("clang"), SWIFT_MODULE_CACHE_PATH: atCache("swift"),
    },
  };
}

/** Control files and folders that can execute code or alter policy later: protected from writes at ANY depth inside a project. */
export const CONTROL_FILES_AND_DIRS = [
  ".dranzpolicy.json",
  ".mcp.json",
  ".vscode",
  ".idea",
  ".claude",
  ".codex",
  ".agents",
  ".grok",
  ".cloaky",
  ".gitmodules",
  ".gitattributes",
  ".githooks",
  ".husky",
] as const;

/** What a new repository may say in its settings. Everything else can name a program that Git then runs outside the sandbox. */
const PLAIN_SETTING =
  /^(?:core\.(?:repositoryformatversion|filemode|bare|logallrefupdates|ignorecase|precomposeunicode|symlinks|autocrlf|safecrlf|eol)|user\.(?:name|email)|init\.defaultbranch|extensions\.(?:objectformat|refstorage)|branch\..+\.(?:remote|merge|rebase)|remote\..+\.(?:url|pushurl|fetch)|submodule\..+\.(?:url|active)|(?:pull\.rebase|push\.(?:default|autosetupremote)))$/i;

/** Clears macOS BSD user immutable/append flags on one entry without following symlinks. */
export function clearMacFlags(entry: string): void {
  if (process.platform !== "darwin") return;
  try {
    const st = fs.lstatSync(entry, { throwIfNoEntry: false });
    if (!st || st.isSymbolicLink()) return;
    execFileSync("/usr/bin/chflags", ["-h", "nouchg,nouappnd", entry], { stdio: "ignore", timeout: 5_000 });
  } catch { /* Best-effort. */ }
}

function chmodWritable(entry: string, mode: number): void {
  try {
    fs.chmodSync(entry, mode);
  } catch {
    clearMacFlags(entry);
    try { fs.chmodSync(entry, mode); } catch { /* Best-effort. */ }
  }
}

function rmForceSafe(entry: string, recursive = false): void {
  try {
    fs.rmSync(entry, { recursive, force: true });
  } catch {
    clearMacFlags(entry);
    try { fs.rmSync(entry, { recursive, force: true }); } catch { /* Best-effort. */ }
  }
}

/** Restores owner read/write/traverse bits (and clears macOS uchg/uappnd) under `target` without following symlinks. */
function restoreOwnerWritable(target: string): void {
  if (process.platform === "win32") return;
  const st = fs.lstatSync(target, { throwIfNoEntry: false });
  if (!st || st.isSymbolicLink()) return;
  if (st.isDirectory()) {
    chmodWritable(target, (st.mode & 0o777) | 0o700);
    let entries: string[];
    try { entries = fs.readdirSync(target); } catch { return; }
    for (const name of entries) restoreOwnerWritable(path.join(target, name));
  } else if (st.isFile()) {
    chmodWritable(target, (st.mode & 0o777) | 0o600);
  }
}

const COUNTED_FILES = 2_000;

/** Every file below a folder, or the file itself, with what tells one version of it from the next. */
function fingerprints(target: string, into: Map<string, string>, depth = 0): void {
  const st = fs.lstatSync(target, { throwIfNoEntry: false });
  if (!st || into.size > COUNTED_FILES || depth > 16) return;
  if (!st.isDirectory()) return void into.set(target, `${st.ino}:${st.size}:${st.mtimeMs}`);
  for (const name of fs.readdirSync(target)) if (!name.endsWith(".sample")) fingerprints(path.join(target, name), into, depth + 1);
}

/** A second copy of a repository (`git worktree`) and a submodule have a file here that says where their repository is. */
const pointsElsewhere = (git: string): boolean => fs.lstatSync(git, { throwIfNoEntry: false })?.isFile() ?? false;

/** What a repository names that Git would run, beyond the settings every new one has. */
function runsSomething(git: string): string[] {
  if (pointsElsewhere(git)) return [git];
  const found = new Map<string, string>();
  fingerprints(path.join(git, "hooks"), found);
  const listed = safeGitSync(os.tmpdir(), ["config", "--file", path.join(git, "config"), "--name-only", "--list", "-z"]);
  const settings = listed.ok ? listed.stdout.split("\0").filter((name) => name && !PLAIN_SETTING.test(name)) : [];
  return [...found.keys(), ...(settings.length > 0 ? [path.join(git, "config")] : [])];
}

/**
 * Looks at the settings of a project that can start a program later. What it returns says which of them changed since, in words
 * for the person, leaving out what they said yes to. It only looks and never puts anything back: a sandbox already stops a
 * command from changing these files, so what changes meanwhile is mostly the person's own work. With `movedIn` it says only
 * which came along in a new folder: on macOS that is the one way in that is left to a command.
 */
export function watchSettings(projectPath: string, { movedIn = false } = {}): (approved?: Iterable<string>) => string {
  const root = fs.existsSync(projectPath) ? fs.realpathSync.native(projectPath) : path.resolve(projectPath);
  const look = () => {
    const files = new Map<string, string>();
    const { gitRoots, controlPaths } = walkProjectSpecials(root);
    for (const target of controlPaths) fingerprints(target, files);
    for (const git of [...gitRoots].map((parent) => path.join(parent, ".git"))) {
      if (pointsElsewhere(git)) fingerprints(git, files);
      else for (const name of GIT_RUNS) if (name !== "modules" && name !== "worktrees") fingerprints(path.join(git, name), files);
    }
    return { files, gitRoots, controlPaths };
  };
  const before = look();
  return (approved = []) => {
    const { files, gitRoots, controlPaths } = look();
    const yes = [...approved];
    const born = [...gitRoots].filter((parent) => !before.gitRoots.has(parent)).map((parent) => path.join(parent, ".git"));
    const inside = (file: string, folders: readonly string[]) => folders.some((dir) => file === dir || file.startsWith(dir + path.sep));
    const changed = [...files].filter(([file, print]) => before.files.get(file) !== print && !inside(file, born)).map(([file]) => file);
    const came = [...controlPaths].filter((target) => !before.controlPaths.has(target) && path.dirname(target) !== root);
    const told = [...(movedIn ? changed.filter((file) => inside(file, came)) : changed), ...born.flatMap(runsSomething)].filter((file) => !inside(file, yes)).map((file) => path.relative(root, file).split(path.sep).join("/")).toSorted();
    if (told.length === 0) return "";
    const shown = told.slice(0, 8).join(", ") + (told.length > 8 ? ` and ${told.length - 8} more` : "");
    return `Settings changed while the agent worked: ${shown}. Such files can start programs later. If it was not you, look at them before you go on.`;
  };
}

function tidyModulesTree(dir: string): void {
  const st = fs.lstatSync(dir, { throwIfNoEntry: false });
  if (!st || st.isSymbolicLink() || !st.isDirectory()) return;
  if (fs.lstatSync(path.join(dir, "config"), { throwIfNoEntry: false }) || fs.lstatSync(path.join(dir, "hooks"), { throwIfNoEntry: false })) {
    tidyNewRepository(dir);
  }
  for (const name of fs.readdirSync(dir)) {
    if (name === "hooks" || name === "objects" || name === "refs" || name === "logs") continue;
    tidyModulesTree(path.join(dir, name));
  }
}

/** The repositories in a project, and which folder on disk each one is, so that one put in another's place is seen as new. */
export function repositoriesIn(projectPath: string, unreadable?: (dir: string) => void): Map<string, number> {
  const root = fs.existsSync(projectPath) ? fs.realpathSync.native(projectPath) : path.resolve(projectPath);
  return new Map([...walkProjectSpecials(root, unreadable).gitRoots].map((parent) => [parent, fs.lstatSync(path.join(parent, ".git"), { throwIfNoEntry: false })?.ino ?? 0]));
}

/** Tidies the repositories that a sandboxed command made, at any depth. Those that were there before are left alone. */
export function tidyNewRepositories(projectPath: string, before: ReadonlyMap<string, number>): void {
  const openUp = (dir: string) => chmodWritable(dir, 0o700);
  for (const [parent, ino] of repositoriesIn(projectPath, openUp)) if (before.get(parent) !== ino) tidyNewRepository(path.join(parent, ".git"));
}

/** Leaves a repository that a sandboxed command made usable, without anything in it that Git would run outside. */
export function tidyNewRepository(git: string): void {
  // Restore owner write (and clear macOS uchg) on parent directory in case the sandboxed command locked it.
  if (process.platform !== "win32") {
    try {
      const parent = path.dirname(git);
      const pst = fs.lstatSync(parent, { throwIfNoEntry: false });
      if (pst?.isDirectory() && !pst.isSymbolicLink()) chmodWritable(parent, (pst.mode & 0o777) | 0o700);
    } catch { /* Best-effort. */ }
  }
  const made = fs.lstatSync(git, { throwIfNoEntry: false });
  if (!made) return;
  // A file or a link here points at a repository somewhere else.
  if (!made.isDirectory()) {
    rmForceSafe(git, false);
    return;
  }
  // Restore owner rwx/rw and clear uchg recursively before removing hooks or rewriting config.
  restoreOwnerWritable(git);
  for (const name of ["config.worktree", "commondir", "gitdir", "worktrees", path.join("info", "attributes"), path.join("objects", "info", "alternates")]) {
    rmForceSafe(path.join(git, name), true);
  }
  const hooks = path.join(git, "hooks");
  const hooksSt = fs.lstatSync(hooks, { throwIfNoEntry: false });
  if (hooksSt?.isDirectory() && !hooksSt.isSymbolicLink()) {
    for (const name of fs.readdirSync(hooks)) {
      if (!name.endsWith(".sample")) rmForceSafe(path.join(hooks, name), true);
    }
  } else if (hooksSt) {
    rmForceSafe(hooks, true);
  }
  const config = path.join(git, "config");
  const cfgSt = fs.lstatSync(config, { throwIfNoEntry: false });
  if (cfgSt?.isFile() && !cfgSt.isSymbolicLink()) {
    const listed = safeGitSync(os.tmpdir(), ["config", "--file", config, "--name-only", "--list", "-z"]);
    let cleanedOk = listed.ok;
    if (listed.ok) {
      const names = new Set(listed.stdout.split("\0").filter((name) => name && !PLAIN_SETTING.test(name)));
      for (const name of names) {
        const unset = safeGitSync(os.tmpdir(), ["config", "--file", config, "--unset-all", name]);
        if (!unset.ok) {
          cleanedOk = false;
          break;
        }
      }
    }
    if (!cleanedOk) rmForceSafe(config, false);
  } else if (cfgSt) {
    rmForceSafe(config, true);
  }
  const modules = path.join(git, "modules");
  if (fs.lstatSync(modules, { throwIfNoEntry: false })?.isDirectory()) {
    for (const name of fs.readdirSync(modules)) tidyModulesTree(path.join(modules, name));
  }
}
