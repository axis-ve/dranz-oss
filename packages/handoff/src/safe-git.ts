import { execFile, execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { isInside, physicalPath } from "./path-scope.js";
import { assertNoSymlinkEscape } from "./safe-fs.js";

/**
 * Runs Git safely inside untrusted repositories: neutralizes repo-local hooks, filters,
 * diff/ssh/credential helpers, and nested submodule configs unless explicitly allowed by hash.
 */

const execFileAsync = promisify(execFile);
const MAX_BUFFER = 50 * 1024 * 1024;
const MAX_NESTED = 200;
const SAFE_CWD = path.dirname(process.execPath);
const NO_HOOKS = "/dev/null";

export interface GitResult {
  ok: boolean;
  stdout: string;
  stderr: string;
  code?: string;
}

export interface GitOptions {
  env?: Record<string, string>;
  input?: string;
  timeoutMs?: number;
  hooks?: boolean;
}

export interface ProjectProgram {
  id: string;
  name: string;
  allowed: boolean;
}

const allowed = new Set<string>();
export function allowPrograms(ids: Iterable<string>): void {
  for (const id of ids) allowed.add(id);
}

/** Finds a program on PATH, never one inside the project or relative to it. */
export function findProgram(name: string, project?: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  const names = process.platform === "win32" ? [".com", ".exe", ".cmd", ".bat"].map((end) => name + end) : [name];
  for (const dir of safePath(project, env)) {
    for (const file of names.map((n) => path.join(dir, n))) {
      try {
        if (fs.statSync(file).isFile()) { fs.accessSync(file, fs.constants.X_OK); return file; }
      } catch { /* next dir */ }
    }
  }
  return undefined;
}

function projectTop(folder: string): string {
  const start = physicalPath(folder);
  for (let dir = start; ; dir = path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, ".git"))) return dir;
    if (path.dirname(dir) === dir) return start;
  }
}

function safePath(project: string | undefined, env: NodeJS.ProcessEnv): string[] {
  const key = Object.keys(env).find((name) => name.toUpperCase() === "PATH") ?? "PATH";
  const dirs = (env[key] ?? "").split(path.delimiter).filter((dir) => path.isAbsolute(dir));
  if (!project) return dirs;
  const top = projectTop(project);
  return dirs.filter((dir) => !dir.split(/[\\/]/).includes("node_modules") && !isInside(physicalPath(dir), top) && !isInside(path.resolve(dir), path.resolve(project)));
}

const KEPT_ENV =
  /^GIT_(?:(?:AUTHOR|COMMITTER|HTTP|SSL|LFS)_\w+|SSH|SSH_COMMAND|SSH_VARIANT|ASKPASS|TERMINAL_PROMPT|CONFIG_(?:GLOBAL|SYSTEM|NOSYSTEM|COUNT|KEY_\d+|VALUE_\d+)|EXEC_PATH|PROXY_COMMAND|ALLOW_PROTOCOL|CEILING_DIRECTORIES|DISCOVERY_ACROSS_FILESYSTEM|TEMPLATE_DIR)$/i;

type Setting = [key: string, value: string];

function environment(cwd: string, settings: Setting[], extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(process.env)) {
    if (name.toUpperCase() !== "PATH" && (!/^GIT_/i.test(name) || KEPT_ENV.test(name))) env[name] = value;
  }
  Object.assign(env, {
    PATH: safePath(cwd, process.env).join(path.delimiter),
    GIT_PAGER: "cat", GIT_EDITOR: ":", GIT_SEQUENCE_EDITOR: ":",
    ...(process.platform === "win32" ? { NoDefaultCurrentDirectoryInExePath: "1" } : {}),
    ...extra,
  });
  let count = Number(env.GIT_CONFIG_COUNT) || 0;
  for (const [key, value] of settings) {
    env[`GIT_CONFIG_KEY_${count}`] = key;
    env[`GIT_CONFIG_VALUE_${count++}`] = value;
  }
  env.GIT_CONFIG_COUNT = String(count);
  return env;
}

const ALWAYS: Setting[] = [["safe.bareRepository", "explicit"], ["diff.submodule", "short"]];
const PROGRAMS: ReadonlyArray<[key: RegExp, instead: string, hidden?: boolean]> = [
  [/^core\.sshcommand$/, "ssh"],
  [/^core\.askpass$/, ""],
  [/^gpg\.(?:openpgp\.)?program$/, "gpg"],
  [/^gpg\.x509\.program$/, "gpgsm"],
  [/^gpg\.ssh\.program$/, "ssh-keygen"],
  [/^gpg\.ssh\.defaultkeycommand$/, ""],
  [/^filter\..+\.(?:clean|smudge|process)$/s, ""],
  [/^merge\..+\.driver$/s, "git merge-file -q --marker-size=%L %A %O %B"],
  [/^lfs\.(?:.+\.)?standalonetransferagent$|^lfs\.customtransfer\..+\.path$|^lfs\.extension\..+\.(?:clean|smudge)$/s, ""],
  [/^diff\.external$|^diff\..+\.command$/s, "", true],
  [/^diff\..+\.textconv$/s, "cat", true],
  [/^core\.alternaterefscommand$|^trailer\..+\.(?:command|cmd)$/s, "", true],
  [/^uploadpack\.packobjectshook$|^sendemail\.(?:smtpserver|validate|tocmd|cccmd)$|^imap\.tunnel$|^alias\..+$|^pager\..+$|^(?:diff|merge)tool\..+\.cmd$/s, "", true],
];

/** Git takes the first of these it reads, which is the project's, so ours can't replace it. It runs here only when the other end is a folder here. */
const REMOTE_PROGRAM = /^remote\..+\.(?:uploadpack|receivepack)$/s;
const GIT_LFS = /^git-lfs (?:clean|smudge(?: --skip)?) -- %f$|^git-lfs filter-process(?: --skip)?$/;
const YES_OR_NO = /^(?:true|false|yes|no|on|off|0|1|)$/i;

interface Config { own: Setting[]; project: Setting[]; }

function readConfig(raw: string): Config {
  const config: Config = { own: [], project: [] };
  const fields = raw.split("\0");
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const entry = fields[i + 1]!;
    const cut = entry.indexOf("\n");
    const setting: Setting = cut < 0 ? [entry, "true"] : [entry.slice(0, cut), entry.slice(cut + 1)];
    config[/^(?:system|global|command)$/.test(fields[i]!) ? "own" : "project"].push(setting);
  }
  return config;
}

const lastOf = (settings: Setting[], key: string): string | undefined => {
  for (let i = settings.length - 1; i >= 0; i--) if (settings[i]![0] === key) return settings[i]![1];
  return undefined;
};
const idOf = (repository: string, name: string, content: string | Buffer) =>
  crypto.createHash("sha256").update(`${repository}\0${name}\0`).update(content).digest("hex");

function neutralize(config: Config, projects: { settings: Setting[]; repository: string }[]): { settings: Setting[]; programs: ProjectProgram[]; noProxy: boolean; noFolders: boolean } {
  const settings: Setting[] = [];
  const programs: ProjectProgram[] = [];
  const own = (key: string) => lastOf(config.own, key);
  let resetHelpers = false, resetCleanup = false, noProxy = false, noFolders = false;

  for (const { settings: theirs, repository } of projects) {
    const isAllowed = (key: string, value: string) => {
      const id = idOf(repository, key, value);
      const known = repository !== "" && allowed.has(id);
      if (repository !== "" && !programs.some((p) => p.id === id)) programs.push({ id, name: key, allowed: known });
      return known;
    };
    for (const [key, value] of theirs) {
      const rule = PROGRAMS.find(([re]) => re.test(key));
      if (rule) {
        if (value === own(key) || value === "" || GIT_LFS.test(value) || (!rule[2] && isAllowed(key, value))) continue;
        settings.push([key, own(key) ?? rule[1]]);
        const filter = /^(filter\..+\.)[a-z]+$/s.exec(key)?.[1];
        if (filter) settings.push([`${filter}required`, own(`${filter}required`) ?? "false"]);
      } else if (/^credential\.(?:.+\.)?helper$/s.test(key)) {
        if (value !== "" && !isAllowed(key, value)) resetHelpers = true;
      } else if (/^hook\..+\.command$/s.test(key)) {
        if (value === own(key) || isAllowed(key, value)) continue;
        const kept = own(key);
        settings.push(kept === undefined ? [key.replace(/command$/, "enabled"), "false"] : [key, kept]);
      } else if (REMOTE_PROGRAM.test(key)) {
        if (own(key) === undefined && value !== "" && !isAllowed(key, value)) noFolders = true;
      } else if (key === "core.gitproxy") noProxy = true;
      else if (key === "gc.recentobjectshook") resetCleanup = true;
    }
  }
  const putBack = (key: RegExp) => config.own.filter(([k]) => key.test(k));
  if (resetHelpers) settings.push(["credential.helper", ""], ...putBack(/^credential\.(?:.+\.)?helper$/s));
  if (resetCleanup) settings.push(["gc.recentObjectsHook", ""], ...putBack(/^gc\.recentobjectshook$/));

  const watcher = [...config.own, ...projects.flatMap((p) => p.settings)].filter(([k]) => k === "core.fsmonitor").map(([, v]) => v);
  if (watcher.length > 0 && !watcher.every((v) => YES_OR_NO.test(v))) settings.push(["core.fsmonitor", own("core.fsmonitor") ?? "false"]);
  settings.push(["protocol.ext.allow", own("protocol.ext.allow") ?? "never"]);
  if (noFolders) settings.push(["protocol.file.allow", "never"]);
  return { settings, programs, noProxy, noFolders };
}

const HOOKS =
  /^(?:applypatch-msg|pre-applypatch|post-applypatch|pre-commit|pre-merge-commit|prepare-commit-msg|commit-msg|post-commit|pre-rebase|post-checkout|post-merge|pre-push|post-rewrite|pre-auto-gc|reference-transaction|post-index-change|push-to-checkout|sendemail-validate)(?:\.exe)?$/i;

function readHooks(dir: string, repository: string): ProjectProgram[] {
  let entries: string[];
  try { entries = fs.readdirSync(dir); } catch { return []; }
  const hooks = entries.filter((name) => {
    if (!HOOKS.test(name)) return false;
    const stat = fs.statSync(path.join(dir, name), { throwIfNoEntry: false });
    return Boolean(stat?.isFile() && (process.platform === "win32" || (stat.mode & 0o111) !== 0));
  });
  if (hooks.length === 0) return [];
  const parent = path.basename(dir) === "_" ? path.dirname(dir) : undefined;
  return hooks.map((name) => {
    const parts = [path.join(dir, name), ...(parent ? [path.join(dir, "h"), path.join(parent, name)] : [])];
    const id = idOf(repository, name, Buffer.concat(parts.map((f) => (fs.existsSync(f) ? fs.readFileSync(f) : Buffer.alloc(0)))));
    return { id, name, allowed: allowed.has(id) };
  });
}

const ONLY_NAMES = new Set(["symbolic-ref", "config", "version"]);
const NOT_NESTED = new Set([...ONLY_NAMES, "rev-parse", "show-ref", "for-each-ref", "cat-file", "hash-object", "rev-list", "write-tree", "remote", "branch"]);
const SHOWS_DIFF = new Set(["diff", "show", "log"]);
const FIRST: Setting[] = [...ALWAYS, ["core.fsmonitor", "false"], ["core.hooksPath", NO_HOOKS], ["protocol.ext.allow", "never"], ["diff.external", ""]];

interface Step { args: string[]; env: NodeJS.ProcessEnv; }
type Steps<T> = Generator<Step, T, GitResult>;

const GLOBAL_VALUE_OPTS = new Set(["-c", "-C", "--git-dir", "--work-tree", "--namespace", "--exec-path", "--config-env"]);

const commandIn = (args: string[]) => {
  let i = 0;
  while (args[i]?.startsWith("-")) {
    const arg = args[i]!;
    if (arg === "--") return i + 1;
    i += !arg.includes("=") && GLOBAL_VALUE_OPTS.has(arg) ? 2 : 1;
  }
  return i;
};

function* readSettings(cwd: string): Steps<Config | undefined> {
  const env = environment(cwd, []);
  const list = ["config", "--list", "--includes", "-z"];
  const res = yield { args: ["-C", cwd, ...list, "--show-scope"], env };
  if (res.ok) return readConfig(res.stdout);
  const all = yield { args: ["-C", cwd, ...list], env };
  if (!all.ok) return undefined;
  const outside = yield { args: ["-C", SAFE_CWD, ...list], env };
  const own = new Set(outside.stdout.split("\0"));
  return readConfig(all.stdout.split("\0").filter(Boolean).map((entry) => `${own.has(entry) ? "global" : "local"}\0${entry}\0`).join(""));
}

function* readNested(cwd: string, extra: Record<string, string>): Steps<Setting[][] | undefined> {
  const found: Setting[][] = [];
  const seen = new Set<string>();
  const folders = [cwd];
  for (let folder = folders.pop(); folder !== undefined; folder = folders.pop()) {
    const env = environment(cwd, FIRST, folder === cwd ? extra : {});
    const top = yield { args: ["-C", folder, "rev-parse", "--show-toplevel"], env };
    const root = top.stdout.replace(/\r?\n$/, "");
    if (!top.ok || !root) continue;
    const files = yield { args: ["-C", root, "ls-files", "-s", "-z"], env };
    if (!files.ok) return undefined;
    for (const line of files.stdout.split("\0")) {
      if (!line.startsWith("160000 ")) continue;
      const inner = path.join(root, line.slice(line.indexOf("\t") + 1));
      if (seen.has(inner) || !fs.existsSync(path.join(inner, ".git"))) continue;
      if (seen.add(inner).size > MAX_NESTED) return undefined;
      const config = yield* readSettings(inner);
      if (!config) return undefined;
      found.push(config.project);
      folders.push(inner);
    }
  }
  return found;
}

type Ask = (...args: string[]) => Steps<string | undefined>;

const LISTED = /([^\0]+)\0 {2}ctime: (\d+):(\d+)\n {2}mtime: (\d+):(\d+)\n {2}dev: \d+\tino: (\d+)\n {2}uid: .*\n {2}size: \d+\tflags: \w+(?:\n|$)/g;

/** Whether a file that Git saw in this repository is the very same file in `top`, and not just one of that name. */
function holdsSameFile(top: string, listing: string): boolean {
  for (const [, name, created, createdNs, changed, changedNs, inode] of listing.matchAll(LISTED)) {
    const file = path.join(top, name!);
    const stat = fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });
    if (!stat?.isFile() || stat.nlink !== 1n) continue;
    // Git keeps the lower half of the number. On Windows it keeps none, but the times when the file was made and changed.
    const time = (ns: bigint) => `${ns / 1_000_000_000n}:${ns % 1_000_000_000n}`;
    const same = inode !== "0"
      ? BigInt.asUintN(32, stat.ino) === BigInt(inode!)
      : process.platform === "win32" && time(stat.birthtimeNs) === `${created}:${createdNs}` && time(stat.mtimeNs) === `${changed}:${changedNs}`;
    if (!same) continue;
    try { assertNoSymlinkEscape(top, file); return true; } catch { /* reached through a link, so it is somewhere else */ }
  }
  return false;
}

const linked = new Map<string, string>();

/**
 * Whether the Git folder that `top/.git` names belongs to `top`. A worktree and a submodule each name their folder there.
 * `--separate-git-dir` names it nowhere, but Git's list of files says which ones it saw.
 */
function* linkBack(top: string, dotGit: fs.Stats, gitDir: string, config: Config, ask: Ask): Steps<"worktree" | "own" | undefined> {
  const pointer = path.join(gitDir, "gitdir");
  if (fs.existsSync(pointer)) {
    try {
      return physicalPath(path.resolve(gitDir, fs.readFileSync(pointer, "utf8").trim())) === path.join(top, ".git") ? "worktree" : undefined;
    } catch { return undefined; }
  }
  const named = lastOf(config.project, "core.worktree");
  if (named !== undefined) return physicalPath(path.resolve(gitDir, named)) === top ? "own" : undefined;

  const key = `${top}\0${gitDir}`, version = `${dotGit.ino}:${dotGit.ctimeMs}`;
  if (linked.get(key) === version) return "own";
  const listing = yield* ask("ls-files", "--debug", "-z");
  if (listing === undefined) return undefined;
  if (listing === "") {
    // A new project. A folder that is itself called `.git` belongs to the one it is in.
    return path.basename(gitDir).toLowerCase() !== ".git" && (yield* ask("for-each-ref", "--count=1")) === "" ? "own" : undefined;
  }
  if (!holdsSameFile(top, listing)) return undefined;
  linked.set(key, version);
  return "own";
}

interface Checked { config: Config; repository: string; programs: ProjectProgram[]; settings: Setting[]; noProxy: boolean; noFolders: boolean; hooksDir?: string; }

function* check(cwd: string, opts: { nested: boolean; hooks: boolean; env: Record<string, string> }): Steps<Checked | string> {
  const config = yield* readSettings(cwd);
  if (!config) return "Git could not read this folder's settings.";
  const env = environment(cwd, FIRST);
  const ask: Ask = function* (...args) {
    const res = yield { args: ["-C", cwd, ...args], env };
    return res.ok ? res.stdout.replace(/\r?\n$/, "") : undefined;
  };
  const expectedTop = projectTop(cwd);
  const dotGitPath = path.join(expectedTop, ".git");
  const dotGitStat = fs.lstatSync(dotGitPath, { throwIfNoEntry: false });
  const hasLocalDotGit = dotGitStat !== undefined;
  const gitDirRaw = hasLocalDotGit ? yield* ask("rev-parse", "--git-dir") : undefined;
  const gitDir = gitDirRaw ? physicalPath(path.resolve(cwd, gitDirRaw)) : "";
  let link: "worktree" | "own" | undefined;
  if (gitDir && !isInside(gitDir, expectedTop)) {
    // The `.git` of a submodule, a worktree or `--separate-git-dir` is a file. Anyone can write one that names somebody else's repository.
    if (dotGitStat?.isFile()) link = yield* linkBack(expectedTop, dotGitStat, gitDir, config, ask);
    if (!link) return "This repository's .git directory points outside this folder, and nothing there says that it belongs to this folder.";
  }
  const commonRaw = hasLocalDotGit ? yield* ask("rev-parse", "--git-common-dir") : undefined;
  if (commonRaw) {
    const commonDir = physicalPath(path.resolve(cwd, commonRaw));
    const expected = link === "worktree" ? isInside(gitDir, path.join(commonDir, "worktrees")) : link === "own" ? commonDir === gitDir : isInside(commonDir, expectedTop);
    if (!expected) return "This repository's .git/commondir points outside this folder.";
  }
  if (dotGitStat?.isDirectory() && !dotGitStat.isSymbolicLink()) {
    const commondirFile = path.join(dotGitPath, "commondir");
    if (fs.lstatSync(commondirFile, { throwIfNoEntry: false })) {
      try {
        const rawPtr = fs.readFileSync(commondirFile, "utf8").trim();
        const ptrTarget = physicalPath(path.resolve(dotGitPath, rawPtr));
        if (!isInside(ptrTarget, expectedTop)) {
          return "This repository's .git/commondir points outside this folder.";
        }
      } catch {
        return "This repository's .git/commondir could not be verified.";
      }
    }
  }
  // A worktree of a submodule shares the submodule's settings, where Git itself passes over this one.
  const worktreeSetting = link === "worktree" ? undefined : lastOf(config.project, "core.worktree");
  if (worktreeSetting !== undefined) {
    const resolvedWorktree = physicalPath(path.resolve(gitDir || dotGitPath, worktreeSetting));
    if (!isInside(resolvedWorktree, expectedTop)) {
      return "This repository's core.worktree points outside this folder.";
    }
  }
  const actualTopRaw = yield* ask("rev-parse", "--show-toplevel");
  if (link && (!actualTopRaw || physicalPath(actualTopRaw) !== expectedTop)) return "This repository's working tree points outside this folder.";
  if (actualTopRaw && path.isAbsolute(actualTopRaw) && hasLocalDotGit) {
    const actualTop = physicalPath(actualTopRaw);
    if (actualTop !== expectedTop && !isInside(actualTop, expectedTop)) {
      return "This repository's working tree points outside this folder.";
    }
  }
  const named = config.project.some(([k]) => PROGRAMS.some(([re]) => re.test(k)) || REMOTE_PROGRAM.test(k) || /^(?:credential|hook)\./.test(k));
  const common = commonRaw ?? (named || opts.hooks ? yield* ask("rev-parse", "--git-common-dir") : undefined);
  const repository = common ? physicalPath(path.resolve(cwd, common)) : "";
  const nested = opts.nested ? yield* readNested(cwd, opts.env) : [];
  if (!nested) return "Git could not look into the repositories in this folder.";

  const { settings, programs, noProxy, noFolders } = neutralize(config, [...nested.map((s) => ({ settings: s, repository: "" })), { settings: config.project, repository }]);
  for (const [key, value] of config.project) {
    if (nested.length > 0 && PROGRAMS.some(([re]) => re.test(key)) && allowed.has(idOf(repository, key, value))) settings.push([key, value]);
  }
  const ownHooks = lastOf(config.own, "core.hookspath");
  const theirHooks = lastOf(config.project, "core.hookspath");
  if (!opts.hooks || (theirHooks === undefined && ownHooks !== undefined)) {
    settings.push(["core.hooksPath", ownHooks ?? NO_HOOKS]);
    return { config, repository, programs, settings, noProxy, noFolders };
  }
  const top = (yield* ask("rev-parse", "--show-toplevel")) ?? cwd;
  const set = theirHooks?.replace(/^~(?=[\\/])/, process.env.HOME ?? "~");
  const hooksDir = set === undefined ? path.join(repository, "hooks") : path.resolve(top, set);
  settings.push(["core.hooksPath", set === "" ? NO_HOOKS : hooksDir]);
  return { config, repository, programs: [...programs, ...(set === "" ? [] : readHooks(hooksDir, repository))], settings, noProxy, noFolders, hooksDir };
}

function* prepare(cwd: string, args: string[], opts: GitOptions): Steps<Step | string> {
  const at = commandIn(args);
  const command = args[at] ?? "";
  const full = [...args];
  if (SHOWS_DIFF.has(command)) full.splice(at + 1, 0, "--no-ext-diff", "--no-textconv");
  const gitArgs = ["-C", cwd, ...full];
  if (ONLY_NAMES.has(command)) return { args: gitArgs, env: environment(cwd, FIRST, opts.env) };
  const checked = yield* check(cwd, { nested: !NOT_NESTED.has(command), hooks: opts.hooks === true, env: opts.env ?? {} });
  if (typeof checked === "string") return checked;
  if (opts.hooks && checked.programs.some((p) => !p.allowed)) return "This project's own programs have changed. Try again.";
  // Where this one is set, Git no longer reads `protocol.*.allow`.
  const protocols = checked.noFolders ? process.env.GIT_ALLOW_PROTOCOL?.split(":").filter((name) => name !== "file").join(":") : undefined;
  return {
    args: gitArgs,
    env: environment(cwd, [...ALWAYS, ...checked.settings], { ...(checked.noProxy ? { GIT_PROXY_COMMAND: "" } : {}), ...(protocols === undefined ? {} : { GIT_ALLOW_PROTOCOL: protocols }), ...opts.env }),
  };
}

const NOT_INSTALLED: GitResult = { ok: false, stdout: "", stderr: "Git is not installed.", code: "ENOENT" };
const errorResult = (stderr: string): GitResult => ({ ok: false, stdout: "", stderr });

function failure(err: unknown): GitResult {
  const e = err as { stdout?: string | Buffer; stderr?: string | Buffer; message?: string; code?: unknown };
  return { ok: false, stdout: String(e.stdout ?? ""), stderr: String(e.stderr || (e.message ?? "Git failed.")), ...(typeof e.code === "string" ? { code: e.code } : {}) };
}

async function start(git: string, step: Step, opts: GitOptions = {}): Promise<GitResult> {
  try {
    const running = execFileAsync(git, step.args, { cwd: SAFE_CWD, timeout: opts.timeoutMs ?? 30_000, maxBuffer: MAX_BUFFER, windowsHide: true, env: step.env });
    running.child.stdin?.on("error", () => {}).end(opts.input ?? "");
    const { stdout, stderr } = await running;
    return { ok: true, stdout, stderr };
  } catch (err) {
    return failure(err);
  }
}

function startSync(git: string, step: Step, opts: GitOptions = {}): GitResult {
  try {
    const stdout = execFileSync(git, step.args, { cwd: SAFE_CWD, encoding: "utf8", input: opts.input ?? "", stdio: "pipe", timeout: opts.timeoutMs, maxBuffer: MAX_BUFFER, windowsHide: true, env: step.env });
    return { ok: true, stdout, stderr: "" };
  } catch (err) {
    return failure(err);
  }
}

async function finish<T>(git: string, steps: Steps<T>): Promise<T> {
  let next = steps.next();
  while (!next.done) next = steps.next(await start(git, next.value));
  return next.value;
}

/** Runs Git without starting any program that the folder brings along. A failure is a result, not a throw. */
export async function safeGit(cwd: string, args: string[], opts: GitOptions = {}): Promise<GitResult> {
  const git = findProgram("git", cwd);
  if (!git) return NOT_INSTALLED;
  const step = await finish(git, prepare(cwd, args, opts));
  return typeof step === "string" ? errorResult(step) : start(git, step, opts);
}

/** The same, for code that cannot wait. */
export function safeGitSync(cwd: string, args: string[], opts: GitOptions = {}): GitResult {
  const git = findProgram("git", cwd);
  if (!git) return NOT_INSTALLED;
  const steps = prepare(cwd, args, opts);
  const stepOpts = opts.timeoutMs ? { timeoutMs: opts.timeoutMs } : undefined;
  let next = steps.next();
  while (!next.done) next = steps.next(startSync(git, next.value, stepOpts));
  return typeof next.value === "string" ? errorResult(next.value) : startSync(git, next.value, opts);
}

/** The environment for another program that runs Git in this folder by itself, such as `gh`. */
export async function safeGitEnv(cwd: string): Promise<NodeJS.ProcessEnv> {
  const git = findProgram("git", cwd);
  const checked = git ? await finish(git, check(cwd, { nested: true, hooks: false, env: {} })) : "";
  if (typeof checked === "string") return environment(cwd, FIRST);
  return environment(cwd, [...ALWAYS, ...checked.settings], checked.noProxy ? { GIT_PROXY_COMMAND: "" } : {});
}

/** The programs this project's Git settings and hooks would start when committing, merging, or pushing. */
export async function projectPrograms(cwd: string): Promise<ProjectProgram[]> {
  const git = findProgram("git", cwd);
  const checked = git ? await finish(git, check(cwd, { nested: false, hooks: true, env: {} })) : "";
  return typeof checked === "string" ? [] : checked.programs;
}
