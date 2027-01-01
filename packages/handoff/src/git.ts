import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { CheckoutSnapshot } from "@dranz-oss/protocol";
import { findSensitivePath, isInside, physicalPath, relativePath } from "./path-scope.js";
import { isDeniedPath, loadRepoPolicy } from "./policy-file.js";
import { safeGit, safeGitSync, type GitResult } from "./safe-git.js";

const CHECKOUT_CACHE_TTL_MS = 2_000;
const MAX_DIRTY_FILES = 60;
const checkoutCache = new Map<string, { value: CheckoutSnapshot; expiresAt: number }>();

/** Runs Git in a project without starting any program that the project brings along. */
export function runGit(cwd: string, args: string[], timeoutMs = 8_000, env?: Record<string, string>, input = ""): Promise<GitResult> {
  return safeGit(cwd, args, { timeoutMs, env, input });
}

/** The current branch, "HEAD" when no branch is checked out, or null outside a Git repository. */
export async function getActiveBranch(projectPath: string): Promise<string | null> {
  const resolved = path.resolve(projectPath);
  if (!fs.existsSync(resolved)) return null;
  // The full name, because the short one becomes `heads/main` when a tag is called `main` too.
  const ref = await runGit(resolved, ["symbolic-ref", "--quiet", "HEAD"]);
  if (ref.ok) return ref.stdout.trim().replace(/^refs\/heads\//, "") || null;
  return (await runGit(resolved, ["rev-parse", "--verify", "HEAD"])).ok ? "HEAD" : null;
}

/** Reads `git status --porcelain=v2 --branch -z`. */
function parseStatus(raw: string): Pick<CheckoutSnapshot, "branch" | "headSha" | "dirtyFiles"> {
  const result: ReturnType<typeof parseStatus> = { branch: "HEAD", headSha: "unborn", dirtyFiles: [] };
  // Fields before the path, for a change, a rename and a conflict.
  const fieldsBefore: Record<string, number> = { "1": 8, "2": 9, u: 10 };
  const records = raw.split("\0");
  for (let i = 0; i < records.length; i++) {
    const record = records[i]!;
    const fields = record.split(" ");
    const kind = fields[0]!;
    if (record.startsWith("# branch.oid ")) {
      if (fields[2] !== "(initial)") result.headSha = fields[2]!.slice(0, 12);
    } else if (record.startsWith("# branch.head ")) {
      if (fields[2] !== "(detached)") result.branch = fields[2]!;
    } else if (kind === "?") {
      result.dirtyFiles.push({ status: "??", path: record.slice(2) });
    } else if (kind in fieldsBefore) {
      result.dirtyFiles.push({ status: fields[1]!.replaceAll(".", ""), path: fields.slice(fieldsBefore[kind]).join(" ") });
      // A rename is followed by the old name.
      if (kind === "2") i++;
    }
  }
  return result;
}

/** What Git says about a folder: branch, commit, changed files and, unless `maxDiffChars` is 0, the start of the diff. */
export async function inspectCheckout(projectPath: string, maxDiffChars = 4_000): Promise<CheckoutSnapshot> {
  const resolved = path.resolve(projectPath);
  const cacheKey = `${resolved}::${maxDiffChars}`;
  const cached = checkoutCache.get(cacheKey);
  if (cached && Date.now() < cached.expiresAt) return cached.value;

  const snapshot: CheckoutSnapshot = { projectPath: resolved, isGitRepo: false, branch: "", headSha: "", dirtyFiles: [], diffStat: "", diffExcerpt: "", truncated: false };
  if (!fs.existsSync(resolved)) return snapshot;

  const nothing = { ok: true, stdout: "" };
  const [status, stat, diff] = await Promise.all([
    runGit(resolved, ["status", "--porcelain=v2", "--branch", "-z", "--untracked-files=normal"]),
    maxDiffChars === 0 ? nothing : runGit(resolved, ["-c", "core.quotePath=false", "diff", "--stat", "--stat-width=1000", "--stat-name-width=1000"]),
    maxDiffChars === 0 ? nothing : runGit(resolved, ["-c", "core.quotePath=false", "diff", "--no-color", "-U2"]),
  ]);
  // Status can time out in a huge repository. The branch still has to be right, since grants are tied to it.
  const branch = status.ok ? undefined : await getActiveBranch(resolved);
  if (status.ok || branch) {
    Object.assign(snapshot, status.ok ? parseStatus(status.stdout) : { branch, headSha: "" }, { isGitRepo: true });
    snapshot.dirtyFiles = snapshot.dirtyFiles.slice(0, MAX_DIRTY_FILES);
    const text = diff.stdout.trim();
    snapshot.truncated = text.length > maxDiffChars;
    snapshot.diffStat = stat.stdout.trim();
    // Whole lines only. Half a key no longer looks like one, and the filter would let it through.
    snapshot.diffExcerpt = snapshot.truncated ? `${text.slice(0, text.lastIndexOf("\n", maxDiffChars) + 1)}… [diff truncated]` : text;
  }
  checkoutCache.set(cacheKey, { value: snapshot, expiresAt: Date.now() + CHECKOUT_CACHE_TTL_MS });
  return snapshot;
}

/** Forgets the short-lived cache after files were changed on purpose. */
export function forgetCheckouts(): void {
  checkoutCache.clear();
}

function unquoteGitDiffPath(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed.startsWith('"') || !trimmed.endsWith('"')) return trimmed;
  const inner = trimmed.slice(1, -1);
  const bytes: number[] = [];
  for (let i = 0; i < inner.length; i++) {
    if (inner[i] === "\\" && i + 1 < inner.length) {
      const oct = /^[0-7]{3}/.exec(inner.slice(i + 1));
      if (oct) {
        bytes.push(Number.parseInt(oct[0], 8));
        i += 3;
        continue;
      }
      const next = inner[++i]!;
      const map: Record<string, number> = { n: 10, r: 13, t: 9, b: 8, f: 12, v: 11, "\\": 92, '"': 34 };
      bytes.push(map[next] ?? next.charCodeAt(0));
      continue;
    }
    for (const b of Buffer.from(inner[i]!, "utf8")) bytes.push(b);
  }
  return Buffer.from(bytes).toString("utf8");
}

function parseDiffChunkPaths(chunk: string): string[] | null {
  const paths: string[] = [];
  const lines = chunk.split(/\r?\n/);
  const first = lines[0] ?? "";
  if (first.startsWith("diff --git ")) {
    const rest = first.slice("diff --git ".length);
    const quoted = /^("(?:[^"\\]|\\.)+") ("(?:[^"\\]|\\.)+")$/.exec(rest);
    if (quoted) {
      paths.push(quoted[1]!, quoted[2]!);
    } else if (rest.startsWith("a/")) {
      // Unquoted paths may contain spaces (core.quotePath=false): find every ` b/` split point and test all candidates.
      const candidates: string[] = [];
      for (let pos = rest.indexOf(" b/", 2); pos !== -1; pos = rest.indexOf(" b/", pos + 1)) {
        const p1 = rest.slice(0, pos);
        const p2 = rest.slice(pos + 1);
        if (p1.slice(2) === p2.slice(2)) {
          candidates.length = 0;
          candidates.push(p1, p2);
          break;
        }
        candidates.push(p1, p2);
      }
      if (candidates.length === 0) return null;
      paths.push(...candidates);
    } else {
      return null;
    }
  }
  for (let i = 1; i < Math.min(lines.length, 12); i++) {
    const line = lines[i]!;
    if (line.startsWith("@@")) break;
    if (line.startsWith("--- ") || line.startsWith("+++ ")) {
      const p = line.slice(4).replace(/\t.*$/, "").trim();
      if (p && p !== "/dev/null") paths.push(p);
    } else if (line.startsWith("rename from ") || line.startsWith("rename to ") || line.startsWith("copy from ") || line.startsWith("copy to ")) {
      paths.push(line.replace(/^(?:rename|copy) (?:from|to) /, "").trim());
    }
  }
  return paths.length > 0 ? paths : null;
}

function expandDiffStatPaths(filePart: string): string[] {
  const clean = filePart.trim();
  if (!clean) return [];
  if (!clean.includes(" => ")) return [clean];
  // Handles both `old => new` and `dir/{old => new}/tail`.
  const brace = /^(.*)\{([^{}]*?) => ([^{}]*?)\}(.*)$/.exec(clean);
  if (brace) {
    const [, pre, oldPart, newPart, suf] = brace;
    return [
      `${pre}${oldPart}${suf}`.replace(/\/+/g, "/"),
      `${pre}${newPart}${suf}`.replace(/\/+/g, "/"),
    ];
  }
  return clean.split(" => ").map((s) => s.trim()).filter(Boolean);
}

/**
 * Strips `.dranzpolicy.json` `denyPaths` and `findSensitivePath()` files from a checkout snapshot's
 * `dirtyFiles`, `diffStat`, and `diffExcerpt` so confidential files never leak into handoffs or MCP ledgers.
 */
export function filterCheckoutSnapshot(projectPath: string, raw: CheckoutSnapshot): CheckoutSnapshot {
  let policy: ReturnType<typeof loadRepoPolicy> = null;
  try { policy = loadRepoPolicy(projectPath); } catch { /* ignore malformed policy */ }
  const isHidden = (rel: string): boolean => {
    const clean = unquoteGitDiffPath(rel).replace(/^[ab]\//, "").replace(/\\/g, "/").replace(/^\/+/, "");
    if (!clean) return false;
    if (findSensitivePath(`/${clean}`)) return true;
    return Boolean(policy && isDeniedPath(policy, projectPath, path.resolve(projectPath, clean)));
  };
  const diffExcerpt = raw.diffExcerpt
    ? raw.diffExcerpt
        .split(/(?=^diff --git )/m)
        .map((chunk) => {
          if (!chunk.startsWith("diff --git ")) return chunk;
          const chunkPaths = parseDiffChunkPaths(chunk);
          // Fail closed when a diff header cannot be parsed cleanly.
          if (!chunkPaths || chunkPaths.some((p) => isHidden(p))) {
            return "[redacted sensitive or denied file diff]\n";
          }
          return chunk;
        })
        .join("")
        .trim()
    : "";
  const diffStat = raw.diffStat
    ? raw.diffStat
        .split("\n")
        .filter((line) => {
          const filePart = line.split("|")[0]?.trim() ?? "";
          if (!filePart) return true;
          return !expandDiffStatPaths(filePart).some((p) => isHidden(p));
        })
        .join("\n")
    : "";
  return {
    ...raw,
    dirtyFiles: raw.dirtyFiles.filter((f) => !isHidden(f.path)),
    diffStat,
    diffExcerpt,
  };
}

/**
 * Resolves repo-relative `core.hooksPath` directories configured on `projectPath` (used by OS sandbox walls and
 * swarm worktree merges so custom hook directories cannot be poisoned from inside a sandbox).
 */
export function configuredRepoHooksPaths(projectPath: string): string[] {
  const rootReal = physicalPath(projectPath);
  if (!fs.existsSync(rootReal)) return [];
  const out = new Set<string>();
  const addVal = (rawVal: string) => {
    const val = rawVal.trim().replace(/^["']|["']$/g, "");
    if (!val) return;
    const expanded = val === "~" || val.startsWith("~/") || val.startsWith("~\\") ? path.join(os.homedir(), val.slice(1)) : val;
    const abs = path.isAbsolute(expanded) ? physicalPath(expanded) : physicalPath(expanded, rootReal);
    if (abs !== rootReal && isInside(abs, rootReal)) {
      const rel = relativePath(rootReal, abs).replace(/^\/+|\/+$/g, "");
      if (rel) out.add(rel);
    }
  };
  for (const args of [
    ["config", "--includes", "--get-all", "core.hooksPath"],
    ["config", "--local", "--includes", "--get-all", "core.hooksPath"],
  ]) {
    const res = safeGitSync(rootReal, args);
    if (res.ok) {
      for (const line of res.stdout.split(/\r?\n/)) addVal(line);
    }
  }
  return [...out];
}
