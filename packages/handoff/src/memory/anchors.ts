import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { CodeAnchor, MemoryAnchorState } from "@dranz-oss/protocol";
import { inspectCheckout } from "../git.js";
import { findSensitivePath, physicalPath } from "../path-scope.js";
import { isDeniedPath, loadRepoPolicy } from "../policy-file.js";

type LoadedPolicy = ReturnType<typeof loadRepoPolicy>;

const MAX_FILES = 12;
const MAX_FILE_BYTES = 1024 * 1024;
const hashes = new Map<string, { mtimeMs: number; size: number; sha256: string }>();

function realRoot(projectPath: string): string | undefined {
  try { return fs.realpathSync.native(path.resolve(projectPath)); } catch { return undefined; }
}

/** The real file behind a path, or undefined when it is sensitive, denied, or outside the project. */
function fileInside(root: string, candidate: string, policy?: LoadedPolicy): { path: string; full: string; stat: fs.Stats } | undefined {
  const wanted = candidate.replace(/\\/g, "/");
  if (!wanted || wanted.includes("\0") || path.isAbsolute(wanted) || path.win32.isAbsolute(wanted)) return undefined;
  try {
    const resolved = physicalPath(wanted, root);
    const full = fs.realpathSync.native(resolved);
    const relative = path.relative(root, full);
    const parts = relative.split(path.sep);
    if (!relative || path.isAbsolute(relative) || parts[0] === ".." || parts.some((p) => p.toLowerCase() === ".git")) return undefined;
    const relPosix = parts.join("/");
    if (findSensitivePath(`/${relPosix}`) || (policy && isDeniedPath(policy, root, full))) return undefined;
    const stat = fs.statSync(full);
    return stat.isFile() ? { path: relPosix, full, stat } : undefined;
  } catch {
    return undefined;
  }
}

/** A file's hash, read again only when its size or modified time changed. */
function hashFile(full: string, stat: fs.Stats): string | undefined {
  if (stat.size > MAX_FILE_BYTES) return undefined;
  const known = hashes.get(full);
  if (known?.mtimeMs === stat.mtimeMs && known.size === stat.size) return known.sha256;
  try {
    const sha256 = crypto.createHash("sha256").update(fs.readFileSync(full)).digest("hex");
    if (hashes.size >= 5_000) hashes.clear();
    hashes.set(full, { mtimeMs: stat.mtimeMs, size: stat.size, sha256 });
    return sha256;
  } catch {
    return undefined;
  }
}

const pathLikeWords = (text: string) =>
  text.split(/[\s`"'()[\]{}<>,;]+/).map((w) => w.replace(/[.:!?]+$/, "").replace(/(?::\d+){1,2}$/, "")).filter((w) => /[./]/.test(w) && !w.includes("://"));

/** Records hashed project files mentioned in `opts.paths` or `opts.text`. Anything outside the project is ignored. */
export function captureAnchors(projectPath: string, opts: { paths?: string[]; text?: string } = {}): CodeAnchor[] {
  const root = realRoot(projectPath);
  if (!root) return [];
  let policy: LoadedPolicy = null;
  try { policy = loadRepoPolicy(root); } catch { /* ignore malformed policy */ }
  const anchors = new Map<string, CodeAnchor>();
  for (const candidate of [...(opts.paths ?? []), ...pathLikeWords(opts.text ?? "")]) {
    if (anchors.size >= MAX_FILES) break;
    const file = fileInside(root, candidate, policy);
    const sha256 = file && hashFile(file.full, file.stat);
    if (file && sha256) anchors.set(file.path, { path: file.path, sha256 });
  }
  return [...anchors.values()];
}

/** The branch and commit a memory is recorded at. Empty outside git. */
export async function currentCommit(projectPath: string): Promise<{ anchorBranch?: string; anchorCommitSha?: string }> {
  const { branch, headSha } = await inspectCheckout(projectPath, 0);
  return { ...(branch ? { anchorBranch: branch } : {}), ...(headSha ? { anchorCommitSha: headSha } : {}) };
}

export interface AnchorCheck {
  state: MemoryAnchorState;
  changedFiles: string[];
  missingFiles: string[];
}

/** Compares the files a memory is about with what is in the project now. */
export function verifyCodeAnchors(projectPath: string | undefined, anchors: CodeAnchor[]): AnchorCheck {
  if (!projectPath || anchors.length === 0) return { state: "unanchored", changedFiles: [], missingFiles: [] };
  const root = realRoot(projectPath);
  let policy: LoadedPolicy = null;
  if (root) { try { policy = loadRepoPolicy(root); } catch { /* ignore */ } }
  const changedFiles: string[] = [];
  const missingFiles: string[] = [];
  for (const anchor of anchors) {
    const file = root ? fileInside(root, anchor.path, policy) : undefined;
    if (!file) missingFiles.push(anchor.path);
    else if (hashFile(file.full, file.stat) !== anchor.sha256) changedFiles.push(anchor.path);
  }
  const state = missingFiles.length === anchors.length ? "missing" : missingFiles.length + changedFiles.length > 0 ? "stale" : "verified";
  return { state, changedFiles, missingFiles };
}
