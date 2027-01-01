import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { configuredRepoHooksPaths } from "@dranz-oss/handoff/git";
import { physicalPath } from "@dranz-oss/handoff/permissions";
import { run } from "./process.js";
import { foldersUpFrom } from "./repository-files.js";
import { clearMacFlags, CONTROL_FILES_AND_DIRS, tidyNewRepository } from "./sandbox-tools.js";

export { CONTROL_FILES_AND_DIRS };

export const SANDBOX_EXEC = "/usr/bin/sandbox-exec";

let seatbelt: Promise<boolean> | undefined;

/** Whether macOS lets this process start a sandbox. Checked once. */
export function hasSeatbelt(): Promise<boolean> {
  if (process.platform !== "darwin") return Promise.resolve(false);
  return (seatbelt ??= run(SANDBOX_EXEC, ["-p", "(version 1)(allow default)", "/usr/bin/true"]).then((out) => out !== undefined));
}

/** The version of bubblewrap, or undefined when it is not there. */
export function bwrapVersion(): Promise<string | undefined> {
  return process.platform === "linux" ? run("bwrap", ["--version"]) : Promise.resolve(undefined);
}

let bwrapProbe: Promise<boolean> | undefined;

/** Whether Linux lets this process start a bubblewrap sandbox with isolated namespaces. Checked once. */
export function hasBwrap(): Promise<boolean> {
  if (process.platform !== "linux") return Promise.resolve(false);
  return (bwrapProbe ??= probeBwrap());
}

async function probeBwrap(): Promise<boolean> {
  const trueBin = ["/bin/true", "/usr/bin/true"].find((p) => fs.existsSync(p)) ?? "true";
  const out = await run("bwrap", [
    "--die-with-parent", "--new-session", "--unshare-user-try", "--unshare-pid",
    "--unshare-ipc", "--unshare-uts", "--unshare-cgroup-try", "--unshare-net",
    "--cap-drop", "ALL", "--ro-bind", "/", "/", "--", trueBin,
  ]);
  return out !== undefined;
}

/** Files and folders in a home folder that hold keys, passwords or sign-ins. */
export const PRIVATE_IN_HOME = [
  ".ssh", ".aws", ".gnupg", ".kube", ".netrc", "_netrc", ".npmrc", ".yarnrc", ".yarnrc.yml", ".pypirc", ".git-credentials", ".docker", ".azure",
  ".claude", ".claude.json", ".codex", ".gemini", ".grok", ".grokbot", ".cloaky", ".cloaky-next", ".cloaky-base", ".cloaky-base-demo", ".dranz", ".dranz-oss", ".venice", ".ollama/id_ed25519", ".lmstudio/.internal",
  ".config/gh", ".config/gcloud", ".config/git/credentials", ".config/op", ".config/hub", ".config/doctl", ".config/rclone", ".config/configstore",
  ".config/github-copilot", ".config/heroku", ".config/fly", ".config/stripe", ".config/netlify", ".config/goose", ".config/opencode", ".config/sops",
  ".config/age", ".config/fish", ".config/containers", ".config/helm", ".config/google-chrome", ".config/chromium", ".config/BraveSoftware",
  ".config/Cloaky", ".config/Cloaky Next", ".config/Cloaky Companion", ".config/cloaky",
  ".local/share/opencode", ".local/share/keyrings", ".local/share/com.vercel.cli", ".mozilla", ".password-store", ".terraform.d", ".terraformrc",
  ".vault-token", ".cargo/credentials", ".cargo/credentials.toml", ".gem/credentials", ".composer/auth.json", ".m2/settings.xml",
  ".m2/settings-security.xml", ".gradle/gradle.properties", ".bundle/config", ".nuget/NuGet", ".pgpass", ".my.cnf", ".mylogin.cnf", ".boto", ".s3cfg",
  ".fly", ".railway", ".wrangler", ".supabase", ".oci", ".databrickscfg", ".snowflake", ".huggingface", ".cache/huggingface/token",
  ".cache/huggingface/stored_tokens", ".kaggle", ".modal.toml", ".replicate", ".electrum", ".bitcoin", ".ethereum", ".config/solana",
  ".profile", ".bash_profile", ".bash_login", ".bashrc", ".zshrc", ".zshenv", ".zprofile", ".zlogin", ".env",
  "Library/Keychains", "Library/Cookies", "Library/HTTPStorages", "Library/Safari", "Library/Messages", "Library/Mail", "Library/Accounts",
  "Library/Containers", "Library/Group Containers", "Library/Preferences/.wrangler",
  "Library/Application Support/Google/Chrome", "Library/Application Support/Chromium", "Library/Application Support/Arc",
  "Library/Application Support/BraveSoftware", "Library/Application Support/Microsoft Edge", "Library/Application Support/Vivaldi",
  "Library/Application Support/Firefox", "Library/Application Support/com.operasoftware.Opera", "Library/Application Support/Dia",
  "Library/Application Support/Claude", "Library/Application Support/com.apple.TCC", "Library/Application Support/1Password",
  "Library/Application Support/Bitwarden", "Library/Application Support/Slack", "Library/Application Support/discord",
  "Library/Application Support/Signal", "Library/Application Support/Cloaky", "Library/Application Support/Cloaky Next", "Library/Application Support/Cloaky Companion", "Library/Application Support/cloaky",
  "Library/Application Support/gh", "Library/Application Support/doctl",
  "Library/Application Support/com.vercel.cli", "Library/Application Support/sops", "Library/Application Support/Code/User/globalStorage",
  "Library/Application Support/Cursor/User/globalStorage",
];

/** Names that hold keys wherever they are in a home folder. A name that code also uses, such as `credentials.js`, is not here. */
const PRIVATE_NAMES = [
  String.raw`credentials(\.(json|toml|ya?ml|ini|xml|db|tfrc\.json))?`,
  String.raw`auth\.json`,
  String.raw`id_(rsa|dsa|ecdsa|ed25519)(_sk)?`,
  String.raw`\.[a-z_]*_?history`,
  String.raw`[^/]*\.(keychain|keychain-db|kdbx)`,
];

const named = new Set<string>();

/**
 * Keeps a folder with keys or chats from every agent and every command in a sandbox, wherever it is. An app that lets people
 * choose where its data goes names that folder here when it starts.
 */
export function keepPrivate(folder: string): void {
  named.add(path.resolve(folder));
}

/** The folders of an app's own data: the ones it named, and the ones the environment names. */
export const privateFolders = (): string[] => [
  ...[process.env.CLOAKY_BASE_DATA_DIR, process.env.CLOAKY_BASE_OLD_DATA_DIR, process.env.DRANZ_DATA_DIR, process.env.DRANZ_HOME].flatMap((d) => (d?.trim() ? [path.resolve(d)] : [])),
  ...named,
];

/** The private places that are there now, or could be, for a sandbox to hide (including symlink targets). */
function privatePaths(homeDir = os.homedir()): string[] {
  const raw = [...PRIVATE_IN_HOME.map((p) => path.join(homeDir, ...p.split("/"))), ...privateFolders()];
  const out = new Set<string>();
  for (const p of raw) {
    out.add(p);
    if (fs.existsSync(p)) out.add(real(p));
  }
  return [...out];
}

/** Files a browser keeps for each site. */
const BROWSER_FILES =
  "Local Storage|Session Storage|Sessions|IndexedDB|History|Cookies|Login Data|Web Data|storage/default|(places|cookies|webappsstore)[.]sqlite";

/** Git runs programs or resolves objects named in these. A command that could write them would run outside the sandbox at the next `git status`. */
export const GIT_RUNS = ["config", "config.worktree", "hooks", "commondir", "gitdir", "modules", "worktrees", "info/attributes", "objects/info/alternates"] as const;

const CONTROL_LOWER = new Set<string>(CONTROL_FILES_AND_DIRS.map((n) => n.toLowerCase()));

/** Converts a relative `.dranzpolicy.json` glob into a case-insensitive RegExp anchored on POSIX relative paths. */
function compileRelativeGlob(rawPattern: string): { re: RegExp; hasWildcard: boolean; clean: string; literalPath?: string } | undefined {
  const clean = rawPattern.trim().replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\/+/, "").replace(/(?:\/\*\*)+$/, "").replace(/\/+$/, "");
  if (!clean) return undefined;
  const hasWildcard = /[*?[\]{}]/.test(clean);
  let body = "";
  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i]!;
    if (ch === "*" && clean[i + 1] === "*") {
      if (clean[i + 2] === "/") { body += "(.*/)?"; i += 2; }
      else { body += ".*"; i += 1; }
    } else if (ch === "*") body += "[^/]*";
    else if (ch === "?") body += "[^/]";
    else body += escapeRegex(ch);
  }
  const hasSlash = clean.includes("/");
  return {
    re: new RegExp(`^${hasSlash ? "" : "(.*/)?"}${body}(/|$)`, "i"),
    hasWildcard,
    clean,
    ...(!hasWildcard ? { literalPath: clean } : {}),
  };
}

const isSharedTempRoot = (p: string): boolean => {
  const tmpReal = fs.existsSync(os.tmpdir()) ? fs.realpathSync.native(os.tmpdir()) : path.resolve(os.tmpdir());
  return p === tmpReal || p === "/tmp" || p === "/private/tmp";
};

/** True only when `target` is a non-symlink whose canonical path stays inside `projectReal` and never hits `PRIVATE_IN_HOME`. */
export function isSafeBindTarget(projectReal: string, target: string, homeDir = os.homedir()): boolean {
  try {
    const st = fs.lstatSync(target);
    if (st.isSymbolicLink()) return false;
    const resolved = fs.realpathSync.native(target);
    if (resolved !== projectReal && !resolved.startsWith(projectReal + path.sep)) return false;
    const priv = privatePaths(homeDir);
    if (priv.some((p) => resolved === p || resolved.startsWith(p + path.sep) || p.startsWith(resolved + path.sep))) return false;
    return true;
  } catch {
    return false;
  }
}

/** Returns a relative path if the workspace contains a `.git` or control-file symlink escaping `projectPath`. */
export function findEscapingControlSymlink(projectPath: string): string | undefined {
  const projectReal = fs.existsSync(projectPath) ? fs.realpathSync.native(projectPath) : path.resolve(projectPath);
  const { escapingSymlinks } = walkProjectSpecials(projectReal);
  return escapingSymlinks[0];
}

/** Walks `projectReal` once to find existing `.git` parents and non-symlink control files/dirs at any depth. */
export function walkProjectSpecials(projectReal: string, unreadable?: (dir: string) => void): {
  gitRoots: Set<string>;
  controlPaths: Set<string>;
  escapingSymlinks: string[];
  truncated: boolean;
} {
  const gitRoots = new Set<string>();
  const controlPaths = new Set<string>();
  const escapingSymlinks: string[] = [];
  if (isSharedTempRoot(projectReal)) {
    // Shared OS temp roots can hold tens of thousands of unrelated test dirs; signal truncated so SBPL adds the O(1) nested `.git` regex rule.
    if (fs.existsSync(path.join(projectReal, ".git"))) gitRoots.add(projectReal);
    return { gitRoots, controlPaths, escapingSymlinks, truncated: true };
  }
  const checkSymlinkEscape = (full: string) => {
    try {
      const target = fs.readlinkSync(full);
      const realTarget = fs.existsSync(full) ? fs.realpathSync.native(full) : physicalPath(target, path.dirname(full));
      if (realTarget !== projectReal && !realTarget.startsWith(projectReal + path.sep)) {
        escapingSymlinks.push(path.relative(projectReal, full));
      }
    } catch {
      escapingSymlinks.push(path.relative(projectReal, full));
    }
  };
  let dirsLeft = MOST_ENTRIES;
  const walk = (dir: string) => {
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch {
      if (!unreadable) return;
      unreadable(dir);
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    }
    for (const entry of entries) {
      const lower = entry.name.toLowerCase();
      const full = path.join(dir, entry.name);
      if (lower === ".git") {
        if (entry.isSymbolicLink()) checkSymlinkEscape(full);
        else {
          gitRoots.add(dir);
          // Also check `.git/{GIT_RUNS}` children for escaping symlinks.
          if (entry.isDirectory()) {
            for (const child of GIT_RUNS) {
              const cFull = path.join(full, child);
              const cst = fs.lstatSync(cFull, { throwIfNoEntry: false });
              if (cst?.isSymbolicLink()) checkSymlinkEscape(cFull);
            }
          }
        }
        continue;
      }
      if (CONTROL_LOWER.has(lower)) {
        if (entry.isSymbolicLink()) checkSymlinkEscape(full);
        else controlPaths.add(full);
        continue;
      }
      if (lower === "node_modules") continue;
      if (entry.isDirectory() && !entry.isSymbolicLink()) {
        if (--dirsLeft < 0) continue;
        walk(full);
      }
    }
  };
  walk(projectReal);
  return { gitRoots, controlPaths, escapingSymlinks, truncated: dirsLeft < 0 };
}

/**
 * Expands `.dranzpolicy.json` relative patterns (including globs like `*.env` or `a/*\/secret.txt`) against real
 * non-symlink files and directories inside `projectReal`, plus non-wildcard literal paths so even not-yet-created literal
 * targets stay protected. Never returns host-dereferencing symlinks in `files` or `dirs`.
 */
export function expandProjectGlobs(
  projectReal: string,
  patterns: readonly string[],
  exists: (p: string) => boolean = fs.existsSync,
): { files: string[]; dirs: string[]; literals: string[] } {
  const compiled = patterns.map(compileRelativeGlob).filter((c): c is NonNullable<typeof c> => Boolean(c));
  const files = new Set<string>();
  const dirs = new Set<string>();
  const literals = new Set<string>();
  const needWalk: RegExp[] = [];
  for (const c of compiled) {
    if (c.literalPath) {
      const candidate = path.resolve(projectReal, c.literalPath);
      if (candidate.startsWith(projectReal + path.sep)) {
        literals.add(candidate);
        if (exists(candidate)) {
          try {
            const st = fs.lstatSync(candidate);
            if (!st.isSymbolicLink()) {
              if (st.isDirectory()) dirs.add(candidate);
              else if (st.isFile()) files.add(candidate);
            }
          } catch { /* ignore */ }
        }
      }
      // Slashless patterns (e.g. `.env`, `package.json`) match at ANY depth, so also walk nested folders.
      if (!c.clean.includes("/")) needWalk.push(c.re);
    } else {
      needWalk.push(c.re);
    }
  }
  if (needWalk.length > 0 && exists === fs.existsSync && fs.existsSync(projectReal)) {
    const mentionsNodeModules = patterns.some((p) => p.toLowerCase().includes("node_modules"));
    let left = MOST_ENTRIES;
    const walk = (dir: string, relPrefix: string) => {
      let entries: fs.Dirent[];
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const entry of entries) {
        const lower = entry.name.toLowerCase();
        if (lower === ".git" || (!mentionsNodeModules && lower === "node_modules")) continue;
        if (entry.isSymbolicLink()) continue;
        const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
        const full = path.join(dir, entry.name);
        if (needWalk.some((re) => re.test(rel))) {
          if (entry.isDirectory()) dirs.add(full);
          else if (entry.isFile()) files.add(full);
          if (entry.isDirectory()) continue;
        }
        if (entry.isDirectory() && --left >= 0) {
          walk(full, rel);
        }
      }
    };
    walk(projectReal, "");
  }
  return { files: [...files], dirs: [...dirs], literals: [...literals] };
}

/**
 * What a yes to these protected files opens for one command: the settings folder or Git file they are in, because an editor
 * or Git writes a second file beside the first and then swaps the two.
 */
export function openedPlaces(projectReal: string, files: readonly string[] = []): string[] {
  const places = new Set<string>();
  for (const file of files) {
    if (!file.startsWith(projectReal + path.sep)) continue;
    const parts = path.relative(projectReal, file).split(path.sep);
    const git = parts.findIndex((part) => part.toLowerCase() === ".git");
    const settings = parts.findIndex((part) => CONTROL_LOWER.has(part.toLowerCase()));
    // Never the whole `.git`: only what was named in it.
    if (git >= 0 && parts.length > git + 1) {
      const place = path.join(projectReal, ...parts.slice(0, git + 2));
      places.add(place);
      if (parts[git + 1] === "config") places.add(`${place}.lock`);
    } else if (git < 0) places.add(path.join(projectReal, ...(settings >= 0 ? parts.slice(0, settings + 1) : parts)));
  }
  return [...places];
}

export interface LinkedGit {
  /** The Git folder of the repository this copy was made from. Git reads its history and settings there. */
  common: string;
  /** Where Git writes for this copy: its own index and place in the history, new objects, and the branch it is on, if any. */
  write: string[];
  /** What stays as it is inside those. */
  locked: string[];
}

/**
 * The repository behind a project that is a copy made with `git worktree add`, as each agent in a group gets. Its `.git` is a
 * file with an address, and anyone can write one that names somebody else's repository. So that repository has to name this
 * project too. The branches, settings and hooks of the repository stay closed, unless the copy is on a branch of its own.
 */
export function linkedGit(projectPath: string, homeDir = os.homedir()): LinkedGit | undefined {
  try {
    const project = fs.realpathSync.native(projectPath), file = path.join(project, ".git");
    const firstLine = (name: string) => {
      const st = fs.lstatSync(name);
      if (!st.isFile() || st.size > 8192) throw new Error("not a Git address");
      return fs.readFileSync(name, "utf8").split(/\r?\n/)[0]!.trim();
    };
    const named = /^gitdir: (.+)$/.exec(firstLine(file))?.[1];
    if (!named) return undefined;
    const own = fs.realpathSync.native(path.resolve(project, named));
    const common = path.dirname(path.dirname(own));
    if (path.basename(path.dirname(own)) !== "worktrees" || fs.realpathSync.native(path.resolve(own, firstLine(path.join(own, "commondir")))) !== common) return undefined;
    const back = path.resolve(own, firstLine(path.join(own, "gitdir")));
    if (path.basename(back) !== ".git" || fs.realpathSync.native(path.dirname(back)) !== project) return undefined;
    if (privatePaths(homeDir).some((p) => common === p || common.startsWith(p + path.sep) || p.startsWith(common + path.sep))) return undefined;
    const objects = path.join(common, "objects");
    const onBranch = firstLine(path.join(own, "HEAD")).startsWith("ref: refs/heads/");
    const write = [own, objects, ...(onBranch ? [path.join(common, "refs"), path.join(common, "logs")] : [])];
    if (!write.every((dir) => fs.lstatSync(dir, { throwIfNoEntry: false })?.isDirectory() || dir.endsWith("logs"))) return undefined;
    return {
      common,
      write: write.filter((dir) => fs.existsSync(dir)),
      locked: [...GIT_RUNS.map((name) => path.join(own, name)), path.join(objects, "info"), path.join(objects, "pack")],
    };
  } catch {
    return undefined;
  }
}

/** Folders and empty placeholder files a repository gets later. bubblewrap/Docker/Linux Codex can only lock what exists first; Git treats empty placeholders for these files as harmless no-ops. */
const LATER_FOLDERS = ["hooks", "modules", "worktrees", "info", path.join("objects", "info")];
const LATER_EMPTY_FILES = ["config.worktree", path.join("info", "attributes"), path.join("objects", "info", "alternates")];

/**
 * Prepares a repository for a command in bubblewrap, Docker, or Linux Codex, and returns what to do once the command has ended.
 * Only a file no one else makes is taken away again: a worktree that appears meanwhile belongs to another thread.
 */
export function lockGitFiles(projectPath: string): () => void {
  const root = fs.existsSync(projectPath) ? fs.realpathSync.native(projectPath) : path.resolve(projectPath);
  const topGit = path.join(root, ".git");
  const { gitRoots } = fs.existsSync(root) ? walkProjectSpecials(root) : { gitRoots: new Set<string>() };
  const gitDirs = new Set<string>([...gitRoots].map((p) => path.join(p, ".git")));
  const linked = linkedGit(root);
  const ownSettings = linked && path.join(linked.write[0]!, "config.worktree");
  let madeOwnSettings = false;
  if (linked && ownSettings) {
    for (const name of ["info", "pack"]) try { fs.mkdirSync(path.join(linked.common, "objects", name), { recursive: true }); } catch { /* ignore */ }
    try { fs.writeFileSync(ownSettings, "", { flag: "wx", mode: 0o444 }); madeOwnSettings = true; } catch { /* It has some. */ }
  }
  if (fs.lstatSync(topGit, { throwIfNoEntry: false })) gitDirs.add(topGit);
  if (gitDirs.size === 0) return () => tidyNewRepository(topGit);
  const locked: Array<{ git: string; missing: string[] }> = [];
  for (const git of gitDirs) {
    const st = fs.lstatSync(git, { throwIfNoEntry: false });
    if (!st || st.isSymbolicLink() || !st.isDirectory()) continue;
    for (const name of LATER_FOLDERS) {
      try { fs.mkdirSync(path.join(git, name), { recursive: true }); } catch { /* ignore */ }
    }
    const missing: string[] = [];
    // Pre-create empty read-only placeholder files for `config.worktree`, `info/attributes`, and
    // `objects/info/alternates` so bwrap/Docker/Linux Codex bind-mount them read-only during execution.
    for (const rel of LATER_EMPTY_FILES) {
      const file = path.join(git, rel);
      if (!fs.lstatSync(file, { throwIfNoEntry: false })) {
        try {
          fs.writeFileSync(file, "", { flag: "wx", mode: 0o444 });
          missing.push(file);
        } catch { /* ignore */ }
      }
    }
    for (const name of ["commondir", "gitdir"]) {
      const file = path.join(git, name);
      if (!fs.lstatSync(file, { throwIfNoEntry: false })) missing.push(file);
    }
    locked.push({ git, missing });
  }
  return () => {
    if (madeOwnSettings) try { fs.rmSync(ownSettings!, { force: true }); } catch { /* ignore */ }
    for (const { git, missing } of locked) {
      // Restore owner rwx (and clear macOS uchg) on `.git` before unlinking.
      if (process.platform !== "win32") {
        try {
          const st = fs.lstatSync(git, { throwIfNoEntry: false });
          if (st?.isDirectory() && !st.isSymbolicLink()) {
            try { fs.chmodSync(git, (st.mode & 0o777) | 0o700); }
            catch { clearMacFlags(git); fs.chmodSync(git, (st.mode & 0o777) | 0o700); }
          }
        } catch { /* ignore */ }
      }
      for (const file of missing) {
        try { fs.rmSync(file, { recursive: true, force: true }); }
        catch { clearMacFlags(file); try { fs.rmSync(file, { recursive: true, force: true }); } catch { /* ignore */ } }
      }
    }
  };
}

/**
 * Minimal read-only runtime toolchain folders under a home folder, so node/pnpm/cargo/python/go/ruby
 * binaries still execute when the home folder itself is denied by default. Never includes config roots,
 * dotfiles, shell histories or credential stores (e.g. `.cargo/credentials`, `.local/share/mise/x`).
 */
const HOME_TOOLCHAIN_DIRS = [
  ".nvm/versions", ".fnm/aliases", ".fnm/node-versions", ".local/share/fnm/aliases", ".local/share/fnm/node-versions",
  ".local/state/fnm_multishells", "Library/Application Support/fnm/aliases", "Library/Application Support/fnm/node-versions",
  ".volta/bin", ".volta/tools", ".asdf/shims", ".asdf/installs", ".local/share/mise/shims", ".local/share/mise/installs",
  ".nodenv/shims", ".nodenv/versions", ".cargo/bin", ".rustup/toolchains", ".pyenv/shims", ".pyenv/versions",
  ".rbenv/shims", ".rbenv/versions", "go/bin", ".goenv/shims", ".goenv/versions", ".bun/bin", ".deno/bin",
  ".local/share/pnpm/nodejs", "Library/pnpm/nodejs", ".homebrew", "homebrew", ".linuxbrew",
  // What a person puts on their own PATH, and where uv and pipx keep the programs that are linked from there.
  "bin", ".local/bin", ".local/share/uv/python", ".local/share/uv/tools", ".local/pipx/venvs", ".local/share/pipx/venvs",
  "miniconda3", "miniforge3", "anaconda3", ".sdkman/candidates",
];

/** Exact standalone runtime binaries under a home folder. */
const HOME_TOOLCHAIN_FILES = [".local/share/pnpm/pnpm", "Library/pnpm/pnpm"];

/** Existing read-only runtime toolchain paths under `home`, plus the running Node prefix when nested there. */
function homeToolchainPaths(home: string, exists: (p: string) => boolean = fs.existsSync): { dirs: string[]; files: string[] } {
  const dirs = new Set<string>(), files = new Set<string>();
  const homePrefix = home + path.sep;
  const priv = privatePaths(home);
  const isPrivate = (c: string) => priv.some((p) => c === p || c.startsWith(p + path.sep) || p.startsWith(c + path.sep));
  const addDir = (candidate: string) => {
    if (!exists(candidate)) return;
    for (const p of [real(candidate, exists), candidate]) {
      if (p !== home && p.startsWith(homePrefix) && !isPrivate(p)) dirs.add(p);
    }
  };

  for (const rel of HOME_TOOLCHAIN_DIRS) addDir(path.join(home, ...rel.split("/")));
  for (const rel of HOME_TOOLCHAIN_FILES) {
    const candidate = path.join(home, ...rel.split("/"));
    if (exists(candidate) && !isPrivate(candidate)) files.add(candidate);
  }

  // If the running Node binary or fnm multishell lives under home, allow its runtime prefix and symlink hops.
  const depthInHome = (p: string) => (p.startsWith(homePrefix) ? path.relative(home, p).split(path.sep).filter(Boolean).length : 0);
  const allowRuntimePrefix = (candidate: string) => {
    if (!candidate.startsWith(homePrefix)) return;
    const binDir = path.dirname(candidate), parent = path.dirname(binDir);
    const prefix = path.basename(binDir) === "bin" && depthInHome(parent) >= 2 ? parent : binDir;
    if (depthInHome(prefix) >= 2 && !isPrivate(prefix)) addDir(prefix);
  };
  const walkSymlinkChain = (startPath: string) => {
    if (exists !== fs.existsSync || !startPath) return;
    let current = startPath;
    const seen = new Set<string>();
    for (let hop = 0; hop < 16 && current && !seen.has(current); hop++) {
      seen.add(current);
      allowRuntimePrefix(current);
      const parts = current.split(path.sep);
      let prefix = path.isAbsolute(current) ? path.sep : "", advanced = false;
      for (let i = 0; i < parts.length; i++) {
        if (!parts[i]) continue;
        prefix = path.join(prefix, parts[i]!);
        try {
          if (!fs.lstatSync(prefix).isSymbolicLink()) continue;
          const linkDir = path.dirname(prefix);
          if (linkDir.startsWith(homePrefix) && depthInHome(linkDir) >= 2 && !isPrivate(linkDir)) addDir(linkDir);
          const resolvedLink = path.resolve(linkDir, fs.readlinkSync(prefix));
          const rest = parts.slice(i + 1);
          current = rest.length > 0 ? path.join(resolvedLink, ...rest) : resolvedLink;
          advanced = true;
          break;
        } catch {
          break;
        }
      }
      if (!advanced) break;
    }
  };

  for (const execCandidate of [process.execPath, exists(process.execPath) ? real(process.execPath, exists) : ""]) {
    allowRuntimePrefix(execCandidate);
    walkSymlinkChain(execCandidate);
  }
  for (const entry of (process.env.PATH ?? "").split(path.delimiter)) {
    if (entry.startsWith(homePrefix) && (entry.includes("fnm_multishells") || entry.includes(`${path.sep}fnm${path.sep}`))) {
      walkSymlinkChain(path.join(entry, "node"));
      walkSymlinkChain(entry);
    }
  }
  return { dirs: [...dirs], files: [...files] };
}

/** Exact ancestor directories inside `home` (including `home`) needed for `stat`/`realpath` traversal only. */
function ancestorsInHome(home: string, targets: string[]): string[] {
  const dirs = new Set<string>();
  for (const target of targets) {
    if (!target.startsWith(home + path.sep)) continue;
    for (const dir of foldersUpFrom(path.dirname(target))) {
      if (dir === home || dir.startsWith(home + path.sep)) dirs.add(dir);
      if (dir === home) break;
    }
  }
  return [...dirs];
}

const real = (p: string, exists: (p: string) => boolean = fs.existsSync) => {
  if (!exists(p)) return path.resolve(p);
  try { return fs.realpathSync.native(p); } catch { return path.resolve(p); }
};

/**
 * Arguments for bubblewrap: only `projectPath` can be written, the home folder is not mounted (except minimal
 * read-only runtime toolchains that exist there), the rest of the computer is not there or read-only, and
 * there is no network. The command cannot see other processes. With `allowNetwork` it shares this computer's network,
 * so it also reaches services on localhost.
 */
export function buildBwrapArgs(
  projectPath: string,
  command: string,
  opts?: {
    allowNetwork?: boolean;
    noNetwork?: boolean;
    cwd?: string;
    homeDir?: string;
    cacheDir?: string;
    configDir?: string;
    denyReadPaths?: string[];
    denyWritePaths?: string[];
    allowReadPaths?: string[];
    /** Protected files that the person said yes to for this one command. */
    openPaths?: string[];
    /** Mount all `.git` directories read-only (used for long-running stdio MCP tool servers). */
    readOnlyGit?: boolean;
    program?: string[];
    existsSync?: (p: string) => boolean;
  },
): string[] {
  const exists = opts?.existsSync ?? fs.existsSync;
  const project = real(projectPath, exists), home = real(opts?.homeDir ?? os.homedir(), exists);
  const unshareNet = opts?.noNetwork === true || opts?.allowNetwork !== true;
  const readOnly = (dir: string) => ["--ro-bind", dir, dir];

  const args: string[] = [
    // `--new-session` gives it its own terminal session, or it could type into the terminal that started the app.
    "--die-with-parent", "--new-session", "--unshare-user-try", "--unshare-pid", "--unshare-ipc", "--unshare-uts", "--unshare-cgroup-try",
    ...(unshareNet ? ["--unshare-net"] : []),
    "--cap-drop", "ALL", ...readOnly("/usr"), ...readOnly("/lib"),
  ];
  for (const dir of ["/lib64", "/bin", "/sbin", "/etc", "/opt", "/nix/store", "/home/linuxbrew/.linuxbrew"]) {
    if (exists(dir)) args.push(...readOnly(dir));
  }
  const { dirs, files } = homeToolchainPaths(home, exists);
  for (const toolPath of [...dirs, ...files]) {
    if (project !== toolPath && !project.startsWith(toolPath + path.sep)) args.push(...readOnly(toolPath));
  }
  const priv = privatePaths(home);
  const isPrivate = (c: string) => priv.some((p) => c === p || c.startsWith(p + path.sep) || p.startsWith(c + path.sep));
  for (const rawAllow of opts?.allowReadPaths ?? []) {
    const resolved = real(rawAllow, exists);
    if (exists(resolved) && resolved !== project && !resolved.startsWith(project + path.sep) && !isPrivate(resolved)) {
      args.push(...readOnly(resolved));
    }
  }
  args.push(
    "--dev", "/dev", "--proc", "/proc", "--tmpfs", "/tmp",
    ...(opts?.cacheDir ? ["--bind", opts.cacheDir, opts.cacheDir] : []),
    ...(opts?.configDir ? readOnly(opts.configDir) : []),
    "--bind", project, project,
  );
  const linked = exists === fs.existsSync ? linkedGit(project, home) : undefined;
  if (linked) {
    args.push(...readOnly(linked.common));
    if (!opts?.readOnlyGit) {
      for (const dir of linked.write) args.push("--bind", dir, dir);
      for (const place of linked.locked) if (exists(place)) args.push(...readOnly(place));
    }
  }

  const safeBind = (target: string) => (exists === fs.existsSync ? isSafeBindTarget(project, target, home) : exists(target));
  const open = new Set(openedPlaces(project, opts?.openPaths));
  const mountGitDir = (git: string) => {
    if (!safeBind(git)) return;
    // A worktree has a file here that says where its repository is; a dir is mounted on itself so it cannot be swapped.
    if (opts?.readOnlyGit || fs.lstatSync(git, { throwIfNoEntry: false })?.isFile()) args.push(...readOnly(git));
    else {
      args.push("--bind", git, git);
      for (const name of GIT_RUNS) {
        const child = path.join(git, name);
        if (safeBind(child) && !open.has(child)) args.push(...readOnly(child));
      }
    }
  };
  if (exists === fs.existsSync && fs.existsSync(project)) {
    const { gitRoots, controlPaths } = walkProjectSpecials(project);
    for (const gitParent of gitRoots) mountGitDir(path.join(gitParent, ".git"));
    for (const controlTarget of controlPaths) if (safeBind(controlTarget) && !open.has(controlTarget)) args.push(...readOnly(controlTarget));
  } else {
    mountGitDir(path.join(project, ".git"));
    for (const controlName of CONTROL_FILES_AND_DIRS) {
      const target = path.join(project, controlName);
      if (safeBind(target) && !open.has(target)) args.push(...readOnly(target));
    }
  }
  // Enforce literal AND glob project denyPaths, requireApprovalPatterns, and repo-configured core.hooksPath inside bwrap.
  const denyReadExpanded = expandProjectGlobs(project, opts?.denyReadPaths ?? [], exists);
  for (const d of denyReadExpanded.dirs) if (safeBind(d)) args.push("--tmpfs", d);
  for (const f of denyReadExpanded.files) if (safeBind(f)) args.push("--ro-bind", "/dev/null", f);
  const hookDirs = exists === fs.existsSync && fs.existsSync(project) ? configuredRepoHooksPaths(project) : [];
  const denyWriteExpanded = expandProjectGlobs(project, [...(opts?.denyWritePaths ?? []), ...hookDirs], exists);
  for (const target of [...denyWriteExpanded.dirs, ...denyWriteExpanded.files]) if (safeBind(target) && !open.has(target)) args.push(...readOnly(target));
  // Only a project that holds the home folder has these inside.
  for (const secret of privatePaths(home)) {
    if (!secret.startsWith(project + path.sep) || !exists(secret)) continue;
    args.push(...(fs.statSync(secret).isDirectory() ? ["--tmpfs", secret] : ["--ro-bind", "/dev/null", secret]));
  }

  const execArgs = opts?.program && opts.program.length > 0 ? opts.program : ["/bin/sh", "-lc", command];
  args.push("--chdir", opts?.cwd ? real(opts.cwd, exists) : project, "--", ...execArgs);
  return args;
}

/** Text in a sandbox profile. Undefined for a path no profile can name. */
const quoteSbpl = (raw: string): string | undefined => (/[\p{Cc}]/u.test(raw) ? undefined : `"${raw.replace(/["\\]/g, "\\$&")}"`);
const escapeRegex = (raw: string) => raw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** The disk ignores case, and a profile's pattern does not. */
const anyCase = (raw: string) => escapeRegex(raw).replace(/[a-z]/gi, (c) => `[${c.toUpperCase()}${c.toLowerCase()}]`);

/** The parts of macOS that ordinary command-line programs ask. Keychain, the clipboard, opening apps and the rest stay shut. */
const MAC_SERVICES = [
  "com.apple.system.opendirectoryd.libinfo", "com.apple.system.opendirectoryd.membership", "com.apple.system.DirectoryService.libinfo_v1",
  "com.apple.system.DirectoryService.membership_v1", "com.apple.bsd.dirhelper", "com.apple.system.logger", "com.apple.logd", "com.apple.diagnosticd",
  "com.apple.system.notification_center", "com.apple.FSEvents", "com.apple.fonts", "com.apple.FontObjectsServer", "com.apple.PowerManagement.control",
  "com.apple.lsd.mapdb", "com.apple.CoreServices.coreservicesd",
];
/** Checking certificates and reading proxy settings in Full mode only (never exposed in Scoped/offline; never Keychain or URLSession daemon). */
const MAC_NETWORK_SERVICES = [
  "com.apple.trustd",
  "com.apple.trustd.agent",
  "com.apple.TrustEvaluationAgent",
  "com.apple.SystemConfiguration.configd",
  "com.apple.networkd",
];

/** Compiles a `.dranzpolicy.json` relative path or glob into a case-insensitive Seatbelt regex anchored at `projectReal`. */
function compileProjectPatternToSbpl(projectReal: string, rawPattern: string): { regex: string; anchorDir?: string } | undefined {
  const clean = rawPattern.trim().replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\/+/, "").replace(/(?:\/\*\*)+$/, "").replace(/\/+$/, "");
  if (!clean) return undefined;
  let globRegex = "";
  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i]!;
    if (ch === "*" && clean[i + 1] === "*") {
      if (clean[i + 2] === "/") {
        globRegex += "(.*/)?";
        i += 2;
      } else {
        globRegex += ".*";
        i += 1;
      }
    } else if (ch === "*") {
      globRegex += "[^/]*";
    } else if (ch === "?") {
      globRegex += "[^/]";
    } else {
      globRegex += anyCase(ch);
    }
  }
  const hasSlash = clean.includes("/");
  const base = `^${anyCase(projectReal)}/${hasSlash ? "" : "(.*/)?"}${globRegex}(/|$)`;
  // Find the longest literal directory prefix inside `projectReal` for ancestor move-blocking.
  let anchorDir: string | undefined;
  if (hasSlash) {
    const segs = clean.split("/");
    const literalSegs: string[] = [];
    for (const seg of segs) {
      if (/[*?[\]{}]/.test(seg)) break;
      literalSegs.push(seg);
    }
    if (literalSegs.length > 0) anchorDir = path.join(projectReal, ...literalSegs);
  }
  return { regex: base, anchorDir };
}

export interface SeatbeltOptions {
  /** Let it reach the internet directly (Full mode). Off by default. */
  allowNetwork?: boolean;
  /** Wins over `allowNetwork` and `proxyPort`. Strict offline: zero IP sockets at all. */
  noNetwork?: boolean;
  /** Loopback HTTP/CONNECT proxy port for Scoped per-website approval. */
  proxyPort?: number;
  /** A folder besides the project that it may read and write, see `toolCache`. */
  cacheDir?: string;
  /** Fresh per-run read-only folder holding host-written `gitconfig`/`rustup` shims. */
  configDir?: string;
  /** Project paths from `.dranzpolicy.json` `denyPaths` (no read, no write). */
  denyReadPaths?: string[];
  /** Project paths from `.dranzpolicy.json` `requireApprovalPatterns` (no write). */
  denyWritePaths?: string[];
  /** Extra read-only executable/script paths outside `projectPath` (e.g. stdio MCP server entry scripts); never overrides `PRIVATE_IN_HOME`. */
  allowReadPaths?: string[];
  /** Protected files that the person said yes to for this one command. `denyReadPaths` stay shut. */
  openPaths?: string[];
  /** Deny all writes inside `.git` directories (used for long-running stdio MCP tool servers). */
  readOnlyGit?: boolean;
  /** Ports of this computer it may not reach, for programs that were there before it. Left out, no port of this computer is reachable. */
  busyPorts?: number[];
  /** Ports this app itself listens on. Shut under every address. */
  ownPorts?: number[];
}

/** How many files and folders are looked at to find the repositories inside a project. */
const MOST_ENTRIES = 40_000;

/**
 * A macOS sandbox profile. The command may write in `projectPath`, `tmpDir`, and `cacheDir` only.
 * Reading the home folder is denied by default, opening only `projectPath`, `tmpDir`, `cacheDir`, read-only `configDir`,
 * ancestor metadata needed for traversal, and minimal read-only runtime toolchains.
 * Protected control files (`.git/hooks`, `.git/config`, `.dranzpolicy.json`, `.mcp.json`, `.vscode`, `.idea`, `.claude`,
 * `.codex`, `.agents`, `.cloaky`) and project `denyPaths`/`requireApprovalPatterns` are enforced in the kernel.
 */
export function buildSeatbeltProfile(projectPath: string, tmpDir: string, homeDir = os.homedir(), opts: SeatbeltOptions = {}): string | undefined {
  const projectReal = real(projectPath), tmpReal = real(tmpDir), home = real(homeDir), homeResolved = path.resolve(homeDir);
  const root = quoteSbpl(projectReal), tmp = quoteSbpl(tmpReal), homeQ = quoteSbpl(home);
  if (!root || !tmp || !homeQ) return undefined;
  const cacheReal = opts.cacheDir ? real(opts.cacheDir) : undefined;
  const cache = cacheReal ? quoteSbpl(cacheReal) : undefined;
  if (opts.cacheDir && !cache) return undefined;
  const configRo = opts.configDir ? quoteSbpl(real(opts.configDir)) : undefined;
  if (opts.configDir && !configRo) return undefined;
  // Never expose a shared cross-project `/private/tmp/pnpm-store-operation-locks-<uid>` directory;
  // keep every writable root strictly scoped to this run's `tmpDir` and this project's `cacheDir`.
  const ownWrite = `(subpath ${tmp})${cache ? ` (subpath ${cache})` : ""}`;
  const ownRead = `${ownWrite}${configRo ? ` (subpath ${configRo})` : ""}`;
  const strictOffline = opts.noNetwork === true;
  const online = !strictOffline && opts.allowNetwork === true;
  const hasProxy = !strictOffline && !online && typeof opts.proxyPort === "number" && opts.proxyPort > 0;
  const pattern = (source: string) => `(regex ${quoteSbpl(source)})`;
  const quoted = (paths: Iterable<string>) => [...new Set(paths)].map(quoteSbpl).filter((q): q is string => q !== undefined);
  const denyRead = (expr: string) => `(deny file-read* file-link ${expr})`;
  // Only grant network Mach services in Full direct-internet mode (never in Scoped proxy or strict offline modes).
  const machServices = [...MAC_SERVICES, ...(online ? MAC_NETWORK_SERVICES : [])].map((name) => `(global-name "${name}")`).join(" ");

  const rules: string[] = [
    "(version 1)", "(allow default)",
    // Ways to have a program outside the sandbox do the work.
    "(deny appleevent-send lsopen job-creation file-mount file-unmount mach-lookup mach-register mach-priv-task-port mach-task-read mach-task-name)",
    "(deny user-preference-write nvram* system-privilege)",
    // A debugger may open what the command started itself, never the app outside: it could read its keys and run code in it.
    "(allow mach-priv-task-port mach-task-read mach-task-name (target same-sandbox))",
    `(allow mach-lookup ${machServices})`,
    "(deny signal)", "(allow signal (target same-sandbox))",
    // The arguments and environment of other programs.
    "(deny process-info* (target others))",
    '(deny sysctl-read (sysctl-name-prefix "kern.procargs"))',
    '(deny file-ioctl (regex #"^/dev/bpf"))',
    "(deny file-write*)",
    `(allow file-write* (subpath ${root}) ${ownWrite} (literal "/dev/null") (literal "/dev/zero") (literal "/dev/tty") (literal "/dev/stdout") (literal "/dev/stderr") (regex #"^/dev/fd/"))`,
  ];

  // Deny reading or hardlinking anything in the home folder, shared temp roots, or external volumes by default.
  rules.push(
    denyRead(quoted([home, homeResolved, "/private/tmp", "/private/var/tmp", "/private/var/folders", "/Volumes"]).map((q) => `(subpath ${q})`).join(" ")),
    denyRead(pattern(`^${anyCase(home)}(/|$)`)),
    // Apple's /usr/bin/git shim reads its xcrun tool lookup cache in DARWIN_USER_TEMP_DIR; allow read-only access to xcrun_db only.
    '(allow file-read* (regex #"^/private/var/folders/[^/]+/[^/]+/T/xcrun_db"))',
    // cargo asks whether this is there before it makes a project. What is in it stays closed.
    `(allow file-read-metadata (literal ${quoteSbpl(path.join(home, ".gitconfig"))}))`,
  );

  // `mktemp` goes to the user's own temp folder on macOS, whatever TMPDIR says. Its names are random, and the folder cannot be listed.
  // Seatbelt knows no `{10}`.
  rules.push(`(allow file-read* file-write* (regex #"^/private/var/folders/[^/]+/[^/]+/T/tmp[.]${"[A-Za-z0-9]".repeat(10)}(/|$)"))`);

  // Allow stat/lstat metadata only on exact ancestor directories leading to the project, temp dir, configDir, runtime toolchains, or extra read-only scripts.
  const { dirs: toolchainDirs, files: toolchainFiles } = homeToolchainPaths(home, fs.existsSync);
  const extraReadFiles: string[] = [];
  const extraReadDirs: string[] = [];
  const privList = [...privatePaths(home), ...(home === homeDir ? [] : privatePaths(homeDir))];
  const hitsPrivate = (c: string) => privList.some((p) => c === p || c.startsWith(p + path.sep) || p.startsWith(c + path.sep));
  for (const rawAllow of opts.allowReadPaths ?? []) {
    if (!fs.existsSync(rawAllow)) continue;
    const target = real(rawAllow);
    if (hitsPrivate(target) || target === home) continue;
    if (fs.statSync(target).isDirectory()) extraReadDirs.push(target);
    else extraReadFiles.push(target);
  }
  const linked = linkedGit(projectReal, home);
  const ancestorRoots = new Set<string>(ancestorsInHome(home, [
    projectReal,
    path.resolve(projectPath),
    tmpReal,
    ...(opts.cacheDir ? [real(opts.cacheDir)] : []),
    ...(opts.configDir ? [real(opts.configDir)] : []),
    ...(linked ? [linked.common] : []),
    ...toolchainDirs,
    ...toolchainFiles,
    ...extraReadDirs,
    ...extraReadFiles,
  ]));
  for (const target of [projectReal, tmpReal, ...(opts.cacheDir ? [real(opts.cacheDir)] : []), ...(opts.configDir ? [real(opts.configDir)] : []), ...(linked ? [linked.common] : []), ...extraReadDirs, ...extraReadFiles]) {
    for (const dir of foldersUpFrom(path.dirname(target))) {
      if (dir.startsWith("/private/tmp") || dir.startsWith("/private/var/tmp") || dir.startsWith("/private/var/folders") || dir.startsWith("/Volumes")) ancestorRoots.add(dir);
    }
  }
  const metadataAncestors = quoted(ancestorRoots);
  if (metadataAncestors.length > 0) rules.push(`(allow file-read-metadata ${metadataAncestors.map((q) => `(literal ${q})`).join(" ")})`);

  // Allow read-only access to minimal existing runtime toolchains and exact MCP script paths (never home root, dotfiles or configs).
  const toolAllow = [
    ...quoted([...toolchainDirs, ...extraReadDirs]).map((q) => `(subpath ${q})`),
    ...quoted([...toolchainFiles, ...extraReadFiles]).map((q) => `(literal ${q})`),
  ];
  if (toolAllow.length > 0) rules.push(`(allow file-read* ${toolAllow.join(" ")})`);

  // Open only the active project, the command's own temp folder, cacheDir, and read-only configDir.
  rules.push(`(allow file-read* file-link (subpath ${root}) ${ownRead})`);
  if (linked) {
    rules.push(`(allow file-read* ${quoted([linked.common]).map((q) => `(subpath ${q})`).join(" ")})`);
    if (!opts.readOnlyGit) {
      rules.push(`(allow file-write* file-link ${quoted(linked.write).map((q) => `(subpath ${q})`).join(" ")})`);
      // Git locks its list of branches for a moment at each commit. The list itself stays as it is.
      rules.push(`(allow file-write* ${quoted([path.join(linked.common, "packed-refs.lock")]).map((q) => `(literal ${q})`).join(" ")})`);
      // What is in the history already can be read and added to, never changed or taken away.
      const stored = `^${anyCase(path.join(linked.common, "objects"))}/[0-9a-fA-F][0-9a-fA-F]/[0-9a-fA-F]+$`;
      rules.push(`(deny file-write-data file-write-unlink ${pattern(stored)})`);
      for (const place of linked.locked) rules.push(`(deny file-write* file-link file-write-unlink ${pattern(`^${anyCase(place)}(/|$)`)})`);
    }
  }

  // --- All restrictive rules follow the allows above (Seatbelt is last-match-wins) ---

  // In a repository nothing can be made immutable, so tidying up after a command always works. Elsewhere it is allowed,
  // because every copy that keeps a file's dates sets its flags too: `cp -p`, Python's `shutil.copy2` and many installers.
  rules.push(`(deny file-write-flags ${pattern(`/${anyCase(".git")}(/|$)`)})`);

  // Defense-in-depth: keep explicit private locations and app data dirs shut (case-insensitively on read AND write) even if projectPath is $HOME or an ancestor.
  const allPriv = [...new Set([...privatePaths(home), ...(home === homeDir ? [] : privatePaths(homeDir))])];
  if (projectReal === home || home.startsWith(projectReal + path.sep)) {
    rules.push(
      denyRead(pattern(`^${anyCase(home)}/(.*/)?(${PRIVATE_NAMES.map(anyCase).join("|")})$`)),
      denyRead(pattern(`^${anyCase(home)}/Library/Application Support/.*/(${BROWSER_FILES})(/|-|$)`)),
    );
  }
  const places = quoted(allPriv);
  rules.push(
    denyRead(places.map((q) => `(subpath ${q})`).join("\n  ")),
    denyRead(pattern(`^${anyCase(home)}/Library/Application Support/Cloaky[^/]*(/|$)`)),
  );
  // When any private/data path falls inside `projectReal`, add case-insensitive read+write denies for APFS safety.
  const overlappingPriv = allPriv.filter((p) => p === projectReal || p.startsWith(projectReal + path.sep) || p.toLowerCase().startsWith(projectReal.toLowerCase() + path.sep));
  for (const p of overlappingPriv) {
    rules.push(`(deny file-read* file-write* file-link file-write-unlink ${pattern(`^${anyCase(p)}(/|$)`)})`);
  }

  // Protect EVERY existing .git (at any depth, plus unconditional protection inside node_modules); newly created ones are tidied post-run.
  const { gitRoots, controlPaths, truncated } = walkProjectSpecials(projectReal);
  const blockedAncestors = new Set<string>();
  const blockAncestorsUnlink = (targetDir: string) => {
    let cur = targetDir;
    while (cur.startsWith(projectReal + path.sep)) {
      if (!blockedAncestors.has(cur)) {
        blockedAncestors.add(cur);
        const curQ = quoteSbpl(cur);
        if (curQ) rules.push(`(deny file-write-unlink (literal ${curQ}))`);
      }
      const next = path.dirname(cur);
      if (next === cur) break;
      cur = next;
    }
  };
  // Never allow creating or mutating `.git` inside `node_modules` at any depth (or anywhere when `readOnlyGit` is set for MCP servers).
  if (opts.readOnlyGit) {
    rules.push(`(deny file-write* file-link file-write-unlink ${pattern(`^${anyCase(projectReal)}/(.*/)?${anyCase(".git")}(/|$)`)})`);
  }
  rules.push(
    `(deny file-write* file-link file-write-unlink ${pattern(`^${anyCase(projectReal)}/(.*/)?${anyCase("node_modules")}/(.*/)?${anyCase(".git")}(/|$)`)})`,
  );
  if (truncated) {
    rules.push(`(deny file-write* file-link file-write-unlink ${pattern(`^${anyCase(projectReal)}/(.*/)?${anyCase(".git")}/(${GIT_RUNS.map(anyCase).join("|")})(/|$)`)})`);
  }
  for (const gitParent of gitRoots) {
    const gitStart = `^${anyCase(gitParent)}/${anyCase(".git")}`;
    rules.push(
      `(deny file-write-unlink ${pattern(`${gitStart}$`)})`,
      `(deny file-write* file-link ${pattern(`${gitStart}/(${GIT_RUNS.map(anyCase).join("|")})(/|$)`)})`,
    );
    if (gitParent !== projectReal) blockAncestorsUnlink(gitParent);
    const gitPath = path.join(gitParent, ".git");
    const gitSt = fs.lstatSync(gitPath, { throwIfNoEntry: false });
    if (gitSt && (gitSt.isFile() || gitSt.isSymbolicLink())) {
      rules.push(`(deny file-write* file-link ${pattern(`${gitStart}$`)})`);
    }
  }
  // Block writing data into or linking any `.git` gitfile anywhere inside the workspace (still permits `mkdir .git` for `git init`).
  rules.push(`(deny file-write-data file-link ${pattern(`^${anyCase(projectReal)}/(.*/)?${anyCase(".git")}$`)})`);

  // Block writes, hardlinks, and unlinks on all control files/folders at ANY depth inside the workspace. In the temporary
  // folder and the tool caches they are allowed: a clone has a `.git`, and many packages bring a `.gitattributes` or `.vscode`,
  // so cargo, go and uv would stop. A folder moved from there into the project can hold one, and `watchSettings` then tells it.
  // What the project's own rules name stays shut there too, see `denyInStagingRoots`.
  const stagingRoots = [tmpReal, ...(cacheReal ? [cacheReal] : [])];
  const controlAlternation = CONTROL_FILES_AND_DIRS.map(anyCase).join("|");
  rules.push(
    `(deny file-write* file-link file-write-unlink ${pattern(`^${anyCase(projectReal)}/(.*/)?(${controlAlternation})(/|$)`)})`,
  );
  for (const controlPath of controlPaths) blockAncestorsUnlink(path.dirname(controlPath));

  // Helper: mirror every concrete suffix of a protected relative pattern onto `tmpReal` and `cacheReal` so
  // `mv $TMPDIR/parent $PROJECT/parent` cannot smuggle policy-protected files or custom `core.hooksPath` directories.
  const denyInStagingRoots = (rawPattern: string) => {
    const clean = rawPattern.trim().replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\/+/, "").replace(/(?:\/\*\*)+$/, "").replace(/\/+$/, "");
    if (!clean) return;
    const segs = clean.split("/").filter(Boolean);
    const suffixes = new Set<string>();
    for (let idx = 0; idx < segs.length; idx++) {
      const tail = segs.slice(idx).join("/");
      // Skip bare wildcard-only tails (`*`, `**`, `?`) so normal staging dirs remain usable.
      if (/^[?*]+$/.test(tail)) continue;
      suffixes.add(tail);
    }
    for (const suffix of suffixes) {
      let globRegex = "";
      for (let i = 0; i < suffix.length; i++) {
        const ch = suffix[i]!;
        if (ch === "*" && suffix[i + 1] === "*") {
          if (suffix[i + 2] === "/") { globRegex += "(.*/)?"; i += 2; }
          else { globRegex += ".*"; i += 1; }
        } else if (ch === "*") globRegex += "[^/]*";
        else if (ch === "?") globRegex += "[^/]";
        else globRegex += anyCase(ch);
      }
      for (const staging of stagingRoots) {
        rules.push(`(deny file-write* file-link file-write-unlink ${pattern(`^${anyCase(staging)}/(.*/)?${globRegex}(/|$)`)})`);
      }
    }
  };

  // When a multi-segment rule's ancestor directory does not exist yet inside `projectReal`
  // (e.g. `migrations/*`, `scripts/hooks`, `vault/secret.txt`), deny creating/renaming that first missing ancestor
  // in the kernel so `mkdir stage && mv stage migrations` cannot bypass Seatbelt's regex via directory `rename(2)`.
  const blockedMissingAncestors = new Set<string>();
  const blockMissingAncestorCreate = (anchorPath: string | undefined) => {
    if (!anchorPath || !anchorPath.startsWith(projectReal + path.sep)) return;
    const rel = path.relative(projectReal, anchorPath);
    const segs = rel.split(path.sep).filter(Boolean);
    let cur = projectReal;
    for (const seg of segs) {
      cur = path.join(cur, seg);
      if (!fs.lstatSync(cur, { throwIfNoEntry: false })) {
        const lower = cur.toLowerCase();
        if (!blockedMissingAncestors.has(lower)) {
          blockedMissingAncestors.add(lower);
          rules.push(`(deny file-write-create file-write-unlink ${pattern(`^${anyCase(cur)}$`)})`);
        }
        break;
      }
    }
  };

  // What the person said yes to. The project's `denyPaths` come after it, so they stay shut.
  for (const place of openedPlaces(projectReal, opts.openPaths)) rules.push(`(allow file-write* file-link file-write-unlink ${pattern(`^${anyCase(place)}(/|$)`)})`);

  // Enforce `.dranzpolicy.json` `denyPaths` (no read AND no write) and `requireApprovalPatterns` (no write) in the kernel,
  // and block unlinking/renaming any ancestor directory of existing glob matches so `mv parent other` cannot defeat the regex.
  for (const raw of opts.denyReadPaths ?? []) {
    const compiled = compileProjectPatternToSbpl(projectReal, raw);
    if (!compiled) continue;
    rules.push(`(deny file-read* file-write* file-link file-write-unlink ${pattern(compiled.regex)})`);
    if (compiled.anchorDir) {
      blockAncestorsUnlink(compiled.anchorDir);
      blockMissingAncestorCreate(compiled.anchorDir);
    }
    denyInStagingRoots(raw);
  }
  if (opts.denyReadPaths?.length) {
    const expanded = expandProjectGlobs(projectReal, opts.denyReadPaths);
    for (const match of [...expanded.files, ...expanded.dirs]) blockAncestorsUnlink(path.dirname(match));
  }
  const allDenyWrite = [...(opts.denyWritePaths ?? []), ...(fs.existsSync(projectReal) ? configuredRepoHooksPaths(projectReal) : [])];
  for (const raw of allDenyWrite) {
    const compiled = compileProjectPatternToSbpl(projectReal, raw);
    if (!compiled || opts.openPaths?.some((file) => new RegExp(compiled.regex, "i").test(file))) continue;
    rules.push(`(deny file-write* file-link file-write-unlink ${pattern(compiled.regex)})`);
    if (compiled.anchorDir) {
      blockAncestorsUnlink(compiled.anchorDir);
      blockMissingAncestorCreate(compiled.anchorDir);
    }
    denyInStagingRoots(raw);
  }
  if (allDenyWrite.length) {
    const expanded = expandProjectGlobs(projectReal, allDenyWrite);
    for (const match of [...expanded.files, ...expanded.dirs]) blockAncestorsUnlink(path.dirname(match));
  }

  // --- Network rules ---
  rules.push(
    "(deny network*)",
    `(allow network-bind network-outbound network-inbound (subpath ${tmp}))`,
  );
  if (strictOffline) {
    // Local-only / strict_local allows ZERO IP sockets (blocks 0.0.0.0 bind and localhost TOCTOU completely).
  } else {
    // A server the command starts itself on localhost.
    rules.push('(allow network-bind network-inbound (local ip "localhost:*"))');
    if (online) {
      // `com.apple.netsrc` lets the system pick a routed address so programs do not hang on IPv6 first.
      rules.push('(allow network-outbound (remote ip "*:*"))', '(allow network-outbound (literal "/private/var/run/mDNSResponder"))', '(allow network-outbound (control-name "com.apple.netsrc"))');
    }
    if (opts.busyPorts) {
      // A test may start a server and call it. What was already listening here is not the command's: databases, model servers, other apps.
      if (!online) rules.push('(allow network-outbound (remote ip "localhost:*"))');
      for (const port of opts.busyPorts) {
        rules.push(`(deny network-outbound (remote ip "localhost:${port}"))`);
        // Also deny non-standard busy ports on `*` in Full mode to stop LAN-IP hairpinning to 0.0.0.0-bound local services.
        if (online && port !== 80 && port !== 443 && port !== 53) {
          rules.push(`(deny network-outbound (remote ip "*:${port}"))`);
        }
      }
      for (const port of opts.ownPorts ?? []) rules.push(`(deny network-outbound (remote ip "*:${port}"))`);
    } else {
      rules.push('(deny network-outbound (remote ip "localhost:*"))');
    }
    if (hasProxy) {
      // Scoped mode: direct internet stays denied; only the authenticated per-domain proxy port is reachable.
      rules.push(`(allow network-outbound (remote ip "localhost:${opts.proxyPort}"))`);
    }
  }
  return rules.join("\n");
}

/**
 * A macOS profile that changes one thing about an ordinary command: it cannot reach another computer. Files, tools and
 * servers on this computer work as usual. It also cannot ask a program outside to fetch or send something for it.
 */
export function buildOfflineProfile(projectPath: string, tmpDir?: string): string | undefined {
  const root = quoteSbpl(real(projectPath));
  if (!root) return undefined;
  const tmp = tmpDir ? quoteSbpl(real(tmpDir)) : undefined;
  if (tmpDir && !tmp) return undefined;
  const machServices = MAC_SERVICES.map((name) => `(global-name "${name}")`).join(" ");
  return [
    "(version 1)",
    "(allow default)",
    "(deny appleevent-send lsopen job-creation mach-lookup mach-register mach-priv-task-port mach-task-read mach-task-name)",
    "(allow mach-priv-task-port mach-task-read mach-task-name (target same-sandbox))",
    `(allow mach-lookup ${machServices})`,
    "(deny signal)",
    "(allow signal (target same-sandbox))",
    "(deny network-bind network-inbound network-outbound)",
    '(allow network-bind network-inbound (local ip "localhost:*"))',
    // Sockets included: looking up a name sends that name out, and Docker/tmux sockets outside the command's tmpDir can escape.
    `(allow network-outbound (remote ip "localhost:*") (subpath ${root})${tmp ? ` (subpath ${tmp})` : ""})`,
  ].join("\n");
}

/** The TCP and UDP ports in use on this Mac now, and those of this process. Undefined when they cannot be listed. */
export async function portsInUse(): Promise<{ busyPorts: number[]; ownPorts: number[] } | undefined> {
  const [tcp, udp, own] = await Promise.all([
    run("/usr/sbin/netstat", ["-an", "-p", "tcp"]),
    run("/usr/sbin/netstat", ["-an", "-p", "udp"]),
    run("/usr/sbin/lsof", ["-nP", "-a", "-p", String(process.pid), "-iTCP", "-sTCP:LISTEN", "-Fn"]),
  ]);
  if (tcp === undefined || udp === undefined) return undefined;
  const ports = (text: string, line: RegExp) => [...new Set([...text.matchAll(line)].map((m) => Number(m[1])))].filter((p) => p > 0 && p < 65_536);
  return {
    busyPorts: [...new Set([...ports(tcp, /^tcp\S*\s+\d+\s+\d+\s+\S*\.(\d+)\s.*LISTEN/gm), ...ports(udp, /^udp\S*\s+\d+\s+\d+\s+\S*\.(\d+)\s/gm)])],
    // lsof fails when this process listens on nothing.
    ownPorts: ports(own ?? "", /^n.*:(\d+)$/gm),
  };
}
