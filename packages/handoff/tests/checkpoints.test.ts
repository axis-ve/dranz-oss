import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  createGitCheckpoint,
  diffSinceCheckpoint,
  getActiveBranch,
  revertGitCheckpoint,
} from "../src/index.js";

const tmpDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

function initRepo(withCommit = true): string {
  const dir = makeTempDir("dranz-ckpt-");
  git(dir, "init", "-b", "main");
  git(dir, "config", "user.email", "test@example.com");
  git(dir, "config", "user.name", "Test User");
  git(dir, "config", "core.autocrlf", "false");
  if (withCommit) {
    fs.writeFileSync(path.join(dir, ".gitignore"), "ignored.txt\nnode_modules/\n");
    fs.writeFileSync(path.join(dir, "tracked-mod.txt"), "line1\nline2\n");
    fs.writeFileSync(path.join(dir, "tracked-del.txt"), "keep me\n");
    git(dir, "add", ".gitignore", "tracked-mod.txt", "tracked-del.txt");
    git(dir, "commit", "-m", "initial commit");
  }
  return dir;
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
  }
});

describe("Git shadow-tree checkpoints", () => {
  it("undoes only what changed, and keeps LF files LF when Git is set to check out CRLF", async () => {
    const repo = initRepo(true);
    git(repo, "config", "core.autocrlf", "true");
    const edited = path.join(repo, "tracked-mod.txt");
    const untouched = path.join(repo, "tracked-del.txt");
    const checkpoint = await createGitCheckpoint(repo, "before");
    const before = fs.statSync(untouched).mtimeMs;
    fs.writeFileSync(edited, "line1\nchanged\n");
    expect(await revertGitCheckpoint(repo, checkpoint!)).toMatchObject({ ok: true, revertedFiles: 1 });
    expect(fs.readFileSync(edited, "utf8")).toBe("line1\nline2\n");
    expect(fs.readFileSync(untouched, "utf8")).toBe("keep me\n");
    expect(fs.statSync(untouched).mtimeMs).toBe(before);
  });

  it("returns null for non-git directories", async () => {
    const dir = makeTempDir("dranz-nongit-");
    expect(await getActiveBranch(dir)).toBeNull();
    expect(await createGitCheckpoint(dir, "nope")).toBeNull();
  });

  it("reports the active branch name", async () => {
    const repo = initRepo(true);
    expect(await getActiveBranch(repo)).toBe("main");
    git(repo, "checkout", "-b", "feature/checkpoints");
    expect(await getActiveBranch(repo)).toBe("feature/checkpoints");
  });

  it("diffs and reverts modified, deleted, and untracked files without touching HEAD, index, stash, or ignored files", async () => {
    const repo = initRepo(true);
    const ignoredPath = path.join(repo, "ignored.txt");
    fs.writeFileSync(ignoredPath, "do not touch\n");

    const headBefore = git(repo, "rev-parse", "HEAD");
    const statusBefore = git(repo, "status", "--porcelain=v1");
    const stashBefore = git(repo, "stash", "list");
    const indexPath = path.join(repo, ".git", "index");
    const indexBefore = fs.readFileSync(indexPath);

    const checkpoint = await createGitCheckpoint(repo, "before-agent-turn");
    expect(checkpoint).not.toBeNull();
    expect(checkpoint!.branch).toBe("main");
    expect(checkpoint!.headSha).toBe(headBefore);
    expect(checkpoint!.label).toBe("before-agent-turn");
    expect(checkpoint!.treeSha).toMatch(/^[0-9a-f]{40}$/);

    // Checkpoint creation itself must never mutate HEAD, index, or stash.
    expect(fs.readFileSync(indexPath).equals(indexBefore)).toBe(true);
    expect(git(repo, "rev-parse", "HEAD")).toBe(headBefore);
    expect(git(repo, "status", "--porcelain=v1")).toBe(statusBefore);
    expect(git(repo, "stash", "list")).toBe(stashBefore);

    // Mutate working tree: modify, delete, add untracked, and update ignored file.
    fs.writeFileSync(path.join(repo, "tracked-mod.txt"), "line1\nline2-edited\nline3\n");
    fs.unlinkSync(path.join(repo, "tracked-del.txt"));
    fs.writeFileSync(path.join(repo, "new-untracked.txt"), "brand new\nfile\n");
    fs.writeFileSync(ignoredPath, "still do not touch\n");

    const diff = await diffSinceCheckpoint(repo, checkpoint!);
    expect(diff.truncated).toBe(false);
    expect(diff.files).toHaveLength(3);

    const modFile = diff.files.find((f) => f.path === "tracked-mod.txt");
    const delFile = diff.files.find((f) => f.path === "tracked-del.txt");
    const addFile = diff.files.find((f) => f.path === "new-untracked.txt");

    expect(modFile).toMatchObject({ status: "modified", insertions: 2, deletions: 1 });
    expect(modFile!.patch).toContain("+line2-edited");
    expect(delFile).toMatchObject({ status: "deleted", insertions: 0, deletions: 1 });
    expect(delFile!.patch).toContain("-keep me");
    expect(addFile).toMatchObject({ status: "added", insertions: 2, deletions: 0 });
    expect(addFile!.patch).toContain("+brand new");

    expect(diff.totalInsertions).toBe(4);
    expect(diff.totalDeletions).toBe(2);

    const revert = await revertGitCheckpoint(repo, checkpoint!);
    expect(revert).toEqual({ ok: true, revertedFiles: 2, removedFiles: 1 });

    expect(fs.readFileSync(path.join(repo, "tracked-mod.txt"), "utf8")).toBe("line1\nline2\n");
    expect(fs.readFileSync(path.join(repo, "tracked-del.txt"), "utf8")).toBe("keep me\n");
    expect(fs.existsSync(path.join(repo, "new-untracked.txt"))).toBe(false);
    expect(fs.readFileSync(ignoredPath, "utf8")).toBe("still do not touch\n");

    expect(fs.readFileSync(indexPath).equals(indexBefore)).toBe(true);
    expect(git(repo, "rev-parse", "HEAD")).toBe(headBefore);
    expect(git(repo, "status", "--porcelain=v1")).toBe(statusBefore);
    expect(git(repo, "stash", "list")).toBe(stashBefore);
  });

  it("works cleanly on a freshly initialized repo with zero commits", async () => {
    const repo = initRepo(false);
    expect(await getActiveBranch(repo)).toBe("main");

    fs.writeFileSync(path.join(repo, ".gitignore"), "ignored.txt\n");
    fs.writeFileSync(path.join(repo, "ignored.txt"), "ignore me\n");
    fs.writeFileSync(path.join(repo, "alpha.txt"), "original\n");

    const checkpoint = await createGitCheckpoint(repo, "unborn-initial");
    expect(checkpoint).not.toBeNull();
    expect(checkpoint!.headSha).toBe("unborn");
    expect(checkpoint!.branch).toBe("main");

    fs.writeFileSync(path.join(repo, "alpha.txt"), "changed\n");
    fs.writeFileSync(path.join(repo, "beta.txt"), "added\n");

    const diff = await diffSinceCheckpoint(repo, checkpoint!);
    expect(diff.files.map((f) => `${f.status}:${f.path}`).sort()).toEqual([
      "added:beta.txt",
      "modified:alpha.txt",
    ]);

    const revert = await revertGitCheckpoint(repo, checkpoint!);
    expect(revert).toEqual({ ok: true, revertedFiles: 1, removedFiles: 1 });
    expect(fs.readFileSync(path.join(repo, "alpha.txt"), "utf8")).toBe("original\n");
    expect(fs.existsSync(path.join(repo, "beta.txt"))).toBe(false);
    expect(fs.readFileSync(path.join(repo, "ignored.txt"), "utf8")).toBe("ignore me\n");
  });

  it("handles a completely empty repo with no commits and no files", async () => {
    const repo = initRepo(false);
    const checkpoint = await createGitCheckpoint(repo, "empty");
    expect(checkpoint).not.toBeNull();
    expect(checkpoint!.headSha).toBe("unborn");

    fs.writeFileSync(path.join(repo, "created.txt"), "hello\n");
    const diff = await diffSinceCheckpoint(repo, checkpoint!);
    expect(diff.files).toHaveLength(1);
    expect(diff.files[0]).toMatchObject({ path: "created.txt", status: "added", insertions: 1, deletions: 0 });

    const revert = await revertGitCheckpoint(repo, checkpoint!);
    expect(revert).toEqual({ ok: true, revertedFiles: 0, removedFiles: 1 });
    expect(fs.existsSync(path.join(repo, "created.txt"))).toBe(false);
  });
});
