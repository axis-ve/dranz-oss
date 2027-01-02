import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { forgetCheckouts, getActiveBranch, runGit } from "./git.js";
import { assertNoSymlinkEscape } from "./safe-fs.js";

const MAX_DIFF_FILES = 60;
const MAX_PATCH_BYTES = 12 * 1024;
const EMPTY_TREE_SHA = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

export interface GitCheckpoint {
  id: string;
  treeSha: string;
  headSha: string;
  branch: string;
  label: string;
  createdAt: string;
}

export interface CheckpointDiffFile {
  path: string;
  status: "added" | "modified" | "deleted" | "renamed";
  insertions: number;
  deletions: number;
  patch: string;
}

export interface CheckpointDiffSummary {
  files: CheckpointDiffFile[];
  totalInsertions: number;
  totalDeletions: number;
  truncated: boolean;
}

const emptyDiff = (): CheckpointDiffSummary => ({ files: [], totalInsertions: 0, totalDeletions: 0, truncated: false });

async function withTempIndex<T>(fn: (indexPath: string, gitEnv: Record<string, string>) => Promise<T>): Promise<T> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dranz-idx-"));
  if (process.platform !== "win32") { try { fs.chmodSync(dir, 0o700); } catch { /* ignore */ } }
  const indexPath = path.join(dir, "index");
  try {
    return await fn(indexPath, { GIT_INDEX_FILE: indexPath });
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

function isSafeRepoRelativePath(relPath: string): boolean {
  if (!relPath || path.isAbsolute(relPath) || path.win32.isAbsolute(relPath)) return false;
  return !relPath.replace(/\\/g, "/").split("/").some((s) => !s || s === "." || s === ".." || s.toLowerCase() === ".git");
}

async function getRepoRoot(projectPath: string): Promise<string | null> {
  const resolved = path.resolve(projectPath);
  if (!fs.existsSync(resolved)) return null;
  const res = await runGit(resolved, ["rev-parse", "--show-toplevel"]);
  // Git for Windows writes `C:/work/app`. Below, this is compared with paths that Node made.
  const root = res.ok && res.stdout.trim() ? path.normalize(res.stdout.trim()) : "";
  return root && fs.existsSync(path.join(root, ".git")) ? root : null;
}

function truncateUtf8Bytes(input: string, maxBytes: number): { text: string; truncated: boolean } {
  const buf = Buffer.from(input, "utf8");
  if (buf.length <= maxBytes) return { text: input, truncated: false };
  let end = maxBytes;
  while (end > 0 && (buf[end]! & 0b1100_0000) === 0b1000_0000) end--;
  return { text: `${buf.subarray(0, end).toString("utf8")}\n… [patch truncated]`, truncated: true };
}

interface NameStatusEntry { status: CheckpointDiffFile["status"]; path: string; oldPath?: string; }

function parseNameStatusZ(raw: string): NameStatusEntry[] {
  const tokens = raw.split("\0");
  const entries: NameStatusEntry[] = [];
  for (let i = 0; i < tokens.length; ) {
    const code = tokens[i++];
    if (!code) break;
    const ch = code[0];
    if (ch === "R" || ch === "C") {
      const oldPath = tokens[i++], newPath = tokens[i++];
      if (!oldPath || !newPath) break;
      entries.push({ status: ch === "R" ? "renamed" : "added", path: newPath, oldPath: ch === "R" ? oldPath : undefined });
    } else {
      const filePath = tokens[i++];
      if (!filePath) break;
      entries.push({ status: ch === "A" ? "added" : ch === "D" ? "deleted" : "modified", path: filePath });
    }
  }
  return entries;
}

function parseNumstatZ(raw: string): Map<string, { insertions: number; deletions: number }> {
  const stats = new Map<string, { insertions: number; deletions: number }>();
  const tokens = raw.split("\0");
  for (let i = 0; i < tokens.length; ) {
    const entry = tokens[i++];
    if (!entry) break;
    const t1 = entry.indexOf("\t"), t2 = t1 === -1 ? -1 : entry.indexOf("\t", t1 + 1);
    if (t2 === -1) continue;
    const insRaw = entry.slice(0, t1), delRaw = entry.slice(t1 + 1, t2), pathPart = entry.slice(t2 + 1);
    const stat = { insertions: insRaw === "-" ? 0 : Number.parseInt(insRaw, 10) || 0, deletions: delRaw === "-" ? 0 : Number.parseInt(delRaw, 10) || 0 };
    if (pathPart === "") {
      const oldPath = tokens[i++], newPath = tokens[i++];
      if (newPath || oldPath) stats.set((newPath || oldPath)!, stat);
    } else {
      stats.set(pathPart, stat);
    }
  }
  return stats;
}

/** Records the files of a checkout as they are now, without a commit and without touching the index. */
export async function createGitCheckpoint(projectPath: string, label = "checkpoint"): Promise<GitCheckpoint | null> {
  const repoRoot = await getRepoRoot(projectPath);
  if (!repoRoot) return null;
  const headRes = await runGit(repoRoot, ["rev-parse", "HEAD"]);
  const hasHead = headRes.ok && Boolean(headRes.stdout.trim());
  const headSha = hasHead ? headRes.stdout.trim() : "unborn";
  const branch = (await getActiveBranch(repoRoot)) ?? "unborn";

  return withTempIndex(async (indexPath, gitEnv) => {
    if (hasHead && !(await runGit(repoRoot, ["read-tree", "HEAD"], 15_000, gitEnv)).ok) return null;
    if (!(await runGit(repoRoot, ["add", "-A"], 30_000, gitEnv)).ok) return null;
    let treeSha = EMPTY_TREE_SHA;
    if (fs.existsSync(indexPath)) {
      const writeRes = await runGit(repoRoot, ["write-tree"], 15_000, gitEnv);
      if (!writeRes.ok || !writeRes.stdout.trim()) return null;
      treeSha = writeRes.stdout.trim();
    }
    return { id: `ckpt_${crypto.randomUUID().slice(0, 12)}`, treeSha, headSha, branch, label, createdAt: new Date().toISOString() };
  });
}

/** What changed in a checkout since a checkpoint, file by file. */
export async function diffSinceCheckpoint(projectPath: string, checkpoint: GitCheckpoint): Promise<CheckpointDiffSummary> {
  const repoRoot = await getRepoRoot(projectPath);
  if (!repoRoot) return emptyDiff();
  const current = await createGitCheckpoint(repoRoot, "diff-snapshot");
  return current ? diffTrees(repoRoot, checkpoint.treeSha, current.treeSha) : emptyDiff();
}

/** What differs between two saved trees, file by file. `env` points Git at another store than the folder's own. */
export async function diffTrees(repoRoot: string, before: string, after: string, env?: Record<string, string>): Promise<CheckpointDiffSummary> {
  if (before === after) return emptyDiff();
  const [nameStatusRes, numstatRes] = await Promise.all([
    runGit(repoRoot, ["diff-tree", "-r", "-M", "--name-status", "-z", before, after], undefined, env),
    runGit(repoRoot, ["diff", "-M", "--numstat", "-z", "--no-color", before, after], undefined, env),
  ]);
  if (!nameStatusRes.ok) return emptyDiff();

  const allEntries = parseNameStatusZ(nameStatusRes.stdout);
  const numstats = numstatRes.ok ? parseNumstatZ(numstatRes.stdout) : new Map();
  let totalInsertions = 0, totalDeletions = 0;
  for (const entry of allEntries) {
    const stat = numstats.get(entry.path);
    if (stat) { totalInsertions += stat.insertions; totalDeletions += stat.deletions; }
  }

  let truncated = allEntries.length > MAX_DIFF_FILES;
  const limited = allEntries.slice(0, MAX_DIFF_FILES);
  const files: CheckpointDiffFile[] = new Array(limited.length);

  for (let start = 0; start < limited.length; start += 8) {
    await Promise.all(
      limited.slice(start, start + 8).map(async (entry, offset) => {
        const pathArgs = entry.oldPath ? [entry.oldPath, entry.path] : [entry.path];
        const diffRes = await runGit(repoRoot, ["--literal-pathspecs", "diff", "-M", "-U3", "--no-color", before, after, "--", ...pathArgs], undefined, env);
        const patchResult = truncateUtf8Bytes(diffRes.ok ? diffRes.stdout : "", MAX_PATCH_BYTES);
        if (patchResult.truncated) truncated = true;
        const stat = numstats.get(entry.path) ?? { insertions: 0, deletions: 0 };
        files[start + offset] = { path: entry.path, status: entry.status, insertions: stat.insertions, deletions: stat.deletions, patch: patchResult.text };
      }),
    );
  }
  return { files, totalInsertions, totalDeletions, truncated };
}

function hasLfEndings(absPath: string): boolean {
  try {
    if (!fs.lstatSync(absPath).isFile()) return false;
    const bytes = fs.readFileSync(absPath);
    return bytes.includes(0x0a) && !bytes.includes(0x0d);
  } catch { return false; }
}

async function restoreFromIndex(repoRoot: string, paths: string[], env: Record<string, string>): Promise<boolean> {
  const lf = new Set(paths.filter((f) => hasLfEndings(path.join(repoRoot, f))));
  for (const [config, files] of [[["-c", "core.autocrlf=false", "-c", "core.eol=lf"], [...lf]], [[], paths.filter((f) => !lf.has(f))]] as const) {
    if (files.length === 0) continue;
    if (!(await runGit(repoRoot, [...config, "checkout-index", "-f", "-z", "--stdin"], 30_000, env, files.map((f) => `${f}\0`).join(""))).ok) return false;
  }
  return true;
}

/** Puts the files of a checkout back as they were at a checkpoint. Files created since are deleted. */
export async function revertGitCheckpoint(
  projectPath: string, checkpoint: GitCheckpoint,
): Promise<{ ok: boolean; revertedFiles: number; removedFiles: number }> {
  const fail = (revertedFiles = 0, removedFiles = 0) => ({ ok: false, revertedFiles, removedFiles });
  const repoRoot = await getRepoRoot(projectPath);
  if (!repoRoot) return fail();

  const verifyTree = await runGit(repoRoot, ["cat-file", "-t", checkpoint.treeSha]);
  if (!verifyTree.ok || verifyTree.stdout.trim() !== "tree") return fail();

  const current = await createGitCheckpoint(repoRoot, "revert-snapshot");
  if (!current) return fail();
  if (current.treeSha === checkpoint.treeSha) return { ok: true, revertedFiles: 0, removedFiles: 0 };

  const diffRes = await runGit(repoRoot, ["diff-tree", "-r", "--no-renames", "--name-status", "-z", checkpoint.treeSha, current.treeSha]);
  if (!diffRes.ok) return fail();

  const addedPaths: string[] = [];
  const restorePaths: string[] = [];
  for (const entry of parseNameStatusZ(diffRes.stdout)) {
    if (!isSafeRepoRelativePath(entry.path)) continue;
    (entry.status === "added" ? addedPaths : restorePaths).push(entry.path);
  }

  let removedFiles = 0;
  for (const relPath of addedPaths) {
    const absPath = path.join(repoRoot, relPath);
    try {
      const parent = path.dirname(absPath);
      if (parent !== repoRoot) assertNoSymlinkEscape(repoRoot, parent);
      const stat = fs.lstatSync(absPath);
      if (stat.isFile() || stat.isSymbolicLink()) { fs.unlinkSync(absPath); removedFiles++; }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") return fail(0, removedFiles);
    }
  }

  let revertedFiles = 0;
  if (restorePaths.length > 0) {
    const ok = await withTempIndex(async (_indexPath, gitEnv) =>
      (await runGit(repoRoot, ["read-tree", checkpoint.treeSha], 15_000, gitEnv)).ok && (await restoreFromIndex(repoRoot, restorePaths, gitEnv)),
    );
    if (!ok) return fail(0, removedFiles);
    revertedFiles = restorePaths.length;
  }

  forgetCheckouts();
  return { ok: true, revertedFiles, removedFiles };
}
