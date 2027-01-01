import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { configuredRepoHooksPaths, safeGit, safeGitSync } from "@dranz-oss/handoff/git";
import { isInside, physicalPath } from "@dranz-oss/handoff/permissions";

/** Where each copy started and the folder made for it. Kept here, because an agent can change what Git has saved in its copy. */
const worktreeState = new Map<string, { startSha: string; parentDir: string }>();

/** Names that can start programs or change the rules. They count in any folder, and in any case. */
const PROTECTED_MERGE_PATH =
  /(?:^|\/)(?:\.git[. ]*|git~\d+|\.githooks|\.gitmodules|\.gitattributes|\.dranz|\.dranzpolicy\.json|\.cloaky|\.claude|\.mcp\.json|\.codex|[._]agents?|\.husky|\.vscode|\.idea)(?:\/|$)/i;

function isProtectedPath(relPosix: string, extraHookPrefixes: readonly string[] = []): boolean {
  const clean = relPosix.replace(/\\/g, "/").replace(/^\/+/, "");
  if (!clean) return false;
  if (PROTECTED_MERGE_PATH.test(clean)) return true;
  const lower = clean.toLowerCase();
  return extraHookPrefixes.some((p) => {
    const lp = p.toLowerCase();
    return lower === lp || lower.startsWith(`${lp}/`);
  });
}

export interface WorktreePatchResult {
  patch: Buffer;
  filesChanged: string[];
  insertions: number;
  deletions: number;
  /** Folders with a repository of their own. A patch names them and does not hold what is in them. */
  nested: string[];
}

export interface WorktreeApplyResult {
  applied: boolean;
  /** The files that do not fit. One of them holds up the whole patch. */
  conflictFiles: string[];
  /** What a person has to add, when there is any. The other files are not held up by it. */
  leftOut?: Array<{ path: string; why: string }>;
  /** What is not in the project now. */
  patch: string | Buffer;
  error?: string;
}

/** Runs Git in a folder without starting programs that the folder names. Throws with what Git said. */
function git(cwd: string, args: string[], options?: Parameters<typeof safeGitSync>[2]): string {
  const res = safeGitSync(cwd, args, options);
  if (!res.ok) throw new Error(res.stderr);
  return res.stdout;
}

/** The same without holding up everything else while Git works. */
async function gitSoon(cwd: string, args: string[], options?: Parameters<typeof safeGit>[2]): Promise<string> {
  const res = await safeGit(cwd, args, options);
  if (!res.ok) throw new Error(res.stderr);
  return res.stdout;
}

/** The same patch whatever the user's own Git settings say about how a diff looks. */
const PATCH = ["diff", "--binary", "--find-renames", "--no-color", "--unified=3", "--src-prefix=a/", "--dst-prefix=b/"];
/** Paths and modes, a renamed file as one that went and one that came. */
const RAW = ["diff", "--raw", "-z", "--no-renames", "--no-abbrev"];

function inScratch<T>(run: (folder: string) => T): T {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "dranz-patch-"));
  try { return run(folder); }
  finally { fs.rmSync(folder, { recursive: true, force: true }); }
}

/** A patch as the bytes that Git writes, because not every file is UTF-8. */
const makePatch = (cwd: string, from: string, to?: string): Buffer =>
  inScratch((folder) => {
    const file = path.join(folder, "patch");
    git(cwd, [...PATCH, `--output=${file}`, from, ...(to ? [to] : [])]);
    return fs.readFileSync(file);
  });

interface Change { path: string; mode: string; hash: string; oldMode: string; oldHash: string }

/** Reads what `RAW` prints: the modes and hashes, then the path. */
function readChanges(raw: string): Change[] {
  const fields = raw.split("\0");
  return Array.from({ length: Math.floor(fields.length / 2) }, (_, i) => {
    const [oldMode = "", mode = "", oldHash = "", hash = ""] = fields[i * 2]!.slice(1).split(" ");
    return { path: fields[i * 2 + 1]!, mode, hash, oldMode, oldHash };
  });
}

const LINK = "120000";
const NESTED_REPOSITORY = "160000";

/** Why a person has to add this file, or undefined when it can go in. Follows links as they are on disk now. */
function whyLeftOut(root: string, { path: file, mode, hash }: Change, hookPrefixes: readonly string[]): string | undefined {
  if (isProtectedPath(file, hookPrefixes)) return "can start programs or change what agents may do";
  if (mode === NESTED_REPOSITORY) return "a repository of its own";
  if (mode !== LINK) return undefined;
  const target = git(root, ["cat-file", "blob", hash]);
  const leadsTo = physicalPath(target, physicalPath(path.dirname(path.join(root, file))));
  if (path.isAbsolute(target) || !isInside(leadsTo, root)) return "a link that leads outside the project";
  return isProtectedPath(path.relative(root, leadsTo), hookPrefixes) ? "a link to a file that can start programs or change what agents may do" : undefined;
}

function sanitizeSegment(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_-]+/g, "-").replace(/^-+|-+$/g, "") || "swarm";
}

const CONFLICT = /^error: (?:patch failed: (.+):\d+|(.+): (?:patch does not apply|already exists in (?:working directory|index)|does not exist in index|No such file or directory|cannot read the current contents.*))$/gm;

/** The top folder of the repository, which is what a worktree copies. Undefined outside of one. */
export async function repositoryRoot(dir: string): Promise<string | undefined> {
  const said = await gitSoon(dir, ["rev-parse", "--is-inside-work-tree", "--show-toplevel"]).catch(() => "");
  const [inside, top] = said.split(/\r?\n/);
  if (inside !== "true" || !top) return undefined;
  return fs.realpathSync.native(dir) === fs.realpathSync.native(top) ? dir : path.normalize(top);
}

/** A very large project takes a while. */
const COPY_TIMEOUT_MS = 10 * 60_000;

/** A copy of the last commit in a folder of its own. Several can be made at the same time. */
export async function createSliceWorktree(repoPath: string, swarmId: string, slot: number): Promise<string> {
  const parentDir = fs.mkdtempSync(path.join(os.tmpdir(), "dranz-wt-"));
  try { fs.chmodSync(parentDir, 0o700); } catch { /* Windows */ }
  let startSha: string;
  const worktreePath = path.join(parentDir, `${sanitizeSegment(swarmId)}-slot-${slot}-${crypto.randomBytes(4).toString("hex")}`);
  try {
    startSha = (await gitSoon(repoPath, ["rev-parse", "HEAD"])).trim();
    await gitSoon(repoPath, ["worktree", "add", "--detach", worktreePath, startSha], { timeoutMs: COPY_TIMEOUT_MS });
  } catch (err) {
    fs.rmSync(parentDir, { recursive: true, force: true });
    throw err;
  }
  const realPath = fs.realpathSync.native(worktreePath);
  worktreeState.set(realPath, { startSha, parentDir });
  return realPath;
}

const startOf = (worktreePath: string): string => {
  const key = fs.existsSync(worktreePath) ? fs.realpathSync.native(worktreePath) : path.resolve(worktreePath);
  return worktreeState.get(key)?.startSha ?? "HEAD";
};

export function hasWorktreeChanges(worktreePath: string): boolean {
  try { return git(worktreePath, ["status", "--porcelain"]).trim() !== "" || git(worktreePath, ["diff", "--name-only", startOf(worktreePath)]).trim() !== ""; }
  catch { return false; }
}

export function captureWorktreePatch(worktreePath: string): WorktreePatchResult {
  git(worktreePath, ["add", "-N", "."]);
  const start = startOf(worktreePath);
  const result: WorktreePatchResult = { patch: makePatch(worktreePath, start), filesChanged: [], insertions: 0, deletions: 0, nested: [] };
  if (result.patch.length === 0) return result;

  const fields = git(worktreePath, ["diff", "--numstat", "-z", "--find-renames", start]).split("\0");
  for (let i = 0; i < fields.length - 1; i++) {
    const [, added, removed, file] = /^(\S+)\t(\S+)\t(.*)$/s.exec(fields[i]!)!;
    // A binary file has no lines. A renamed one has its old and its new name in the next two fields.
    result.insertions += Number(added) || 0;
    result.deletions += Number(removed) || 0;
    result.filesChanged.push(file || fields[(i += 2)]!);
  }
  result.nested = readChanges(git(worktreePath, [...RAW, start])).filter((change) => change.mode === NESTED_REPOSITORY).map((change) => change.path);
  return result;
}

/** Adds a patch to the project's files, except for what a person has to add. */
export function applyWorktreePatch(repoPath: string, patch: string | Buffer): WorktreeApplyResult {
  if (!patch.toString().trim()) return { applied: true, conflictFiles: [], patch: "" };
  const leftOut: NonNullable<WorktreeApplyResult["leftOut"]> = [];
  let open: Change[] = [];
  const result = (rest: Omit<WorktreeApplyResult, "leftOut">): WorktreeApplyResult => ({ ...rest, ...(leftOut.length > 0 ? { leftOut } : {}) });
  return inScratch((scratch) => {
    // An index of its own shows what the patch holds and splits it. The project's own index stays as it is.
    const onIndex = (args: string[], input?: string) => git(repoPath, args, { input, env: { GIT_INDEX_FILE: path.join(scratch, "index") } });
    const inFile = (content: string | Buffer) => {
      fs.writeFileSync(path.join(scratch, "patch"), content);
      return path.join(scratch, "patch");
    };
    try {
      const root = fs.realpathSync.native(repoPath);
      const hookPrefixes = configuredRepoHooksPaths(repoPath);
      onIndex(["read-tree", "HEAD"]);
      onIndex(["apply", "--cached", "--whitespace=nowarn", inFile(patch)]);
      const everything = onIndex(["write-tree"]).trim();
      open = readChanges(onIndex([...RAW, "HEAD", everything]));
      const refuse = () => open.flatMap((change) => {
        const why = whyLeftOut(root, change, hookPrefixes);
        return why ? [{ path: change.path, why }] : [];
      });

      let joined = "HEAD";
      let refused = refuse();
      // Again when the files are there: links that arrive together can lead out together.
      do {
        leftOut.push(...refused);
        // The files of a folder that a refused link took the place of stay too.
        const stays = open.filter(({ path: file }) => refused.some((one) => file === one.path || file.startsWith(`${one.path}/`)));
        open = open.filter((change) => !stays.includes(change));
        onIndex(["update-index", "--replace", "-z", "--index-info"], stays.map((change) => `${change.oldMode} ${change.oldHash}\t${change.path}\0`).join(""));
        const next = onIndex(["write-tree"]).trim();
        const step = makePatch(repoPath, joined, next);
        if (step.length > 0) git(repoPath, ["apply", "--whitespace=nowarn", inFile(step)]);
        joined = next;
        refused = refuse();
      } while (refused.length > 0);
      return result({ applied: open.length > 0, conflictFiles: [], patch: makePatch(repoPath, joined, everything) });
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      const named = [...error.matchAll(CONFLICT)].map((match) => (match[1] ?? match[2])!);
      return result({ applied: false, conflictFiles: named.length > 0 ? [...new Set(named)] : open.map((change) => change.path), patch, error });
    }
  });
}

/** Keeps a patch in the user's own folder, which commands of agents can neither read nor change. */
export function keepPatch(name: string, patch: Buffer): string {
  const home = process.env.DRANZ_HOME ? path.resolve(process.env.DRANZ_HOME) : path.join(os.homedir(), ".dranz-oss");
  const folder = path.join(home, "kept-changes");
  fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
  const file = path.join(folder, `${sanitizeSegment(name).slice(0, 80)}.patch`);
  fs.writeFileSync(file, patch, { mode: 0o600 });
  return file;
}

export function removeSliceWorktree(repoPath: string, worktreePath: string): void {
  const key = fs.existsSync(worktreePath) ? fs.realpathSync.native(worktreePath) : path.resolve(worktreePath);
  const state = worktreeState.get(key);
  worktreeState.delete(key);
  const bestEffort = (fn: () => void) => { try { fn(); } catch { /* Best-effort teardown. */ } };
  let removed = false;
  try {
    git(repoPath, ["worktree", "remove", "--force", worktreePath]);
    removed = true;
  } catch {
    // Fall back to manual removal + prune only if `git worktree remove` failed.
  }
  bestEffort(() => fs.rmSync(worktreePath, { recursive: true, force: true }));
  if (state?.parentDir) bestEffort(() => fs.rmSync(state.parentDir, { recursive: true, force: true }));
  if (!removed) bestEffort(() => git(repoPath, ["worktree", "prune"]));
}
