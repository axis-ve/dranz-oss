import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { getActiveBranch, inspectCheckout } from "@dranz-oss/handoff";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

let repo: string;
const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: repo, encoding: "utf8" }).trim();
const write = (name: string, text: string) => fs.writeFileSync(path.join(repo, name), text);

beforeEach(() => {
  repo = fs.mkdtempSync(path.join(os.tmpdir(), "dranz-checkout-"));
  git("init", "-q", "-b", "main");
});
afterEach(() => fs.rmSync(repo, { recursive: true, force: true }));

describe("inspectCheckout", () => {
  it("names files as they are, with spaces, accents and after a rename", async () => {
    for (const name of ["old name.txt", "gelöscht.txt", "changed.txt"]) write(name, `${name}\nline\nline\n`);
    git("add", ".");
    git("commit", "-qm", "init");
    git("mv", "old name.txt", "new name.txt");
    fs.rmSync(path.join(repo, "gelöscht.txt"));
    write("changed.txt", "x");
    // Windows allows no `"` in a name.
    const quotes = process.platform === "win32" ? "with 'quotes'.txt" : 'with "quotes".txt';
    write(quotes, "x");

    const { dirtyFiles } = await inspectCheckout(repo, 0);
    expect(dirtyFiles.toSorted((a, b) => a.path.localeCompare(b.path))).toEqual([
      { status: "M", path: "changed.txt" },
      { status: "D", path: "gelöscht.txt" },
      { status: "R", path: "new name.txt" },
      { status: "??", path: quotes },
    ].toSorted((a, b) => a.path.localeCompare(b.path)));
  });

  it("lists a file with a merge conflict", async () => {
    write("a.txt", "base\n");
    git("add", ".");
    git("commit", "-qm", "base");
    git("checkout", "-qb", "other");
    write("a.txt", "other\n");
    git("commit", "-qam", "other");
    git("checkout", "-q", "main");
    write("a.txt", "main\n");
    git("commit", "-qam", "main");
    expect(() => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "merge", "other"], { cwd: repo, stdio: "ignore" })).toThrow();
    expect((await inspectCheckout(repo, 0)).dirtyFiles).toEqual([{ status: "UU", path: "a.txt" }]);
  });

  it("agrees with getActiveBranch before the first commit, on a branch, and off any branch", async () => {
    const both = async () => {
      // A different diff limit gives each call its own cache entry.
      const { branch, headSha } = await inspectCheckout(repo, both.calls++);
      return { branch, active: await getActiveBranch(repo), headSha };
    };
    both.calls = 0;
    expect(await both()).toEqual({ branch: "main", active: "main", headSha: "unborn" });
    write("a.txt", "a");
    git("add", ".");
    git("commit", "-qm", "init");
    git("tag", "main");
    const sha = git("rev-parse", "HEAD").slice(0, 12);
    expect(await both()).toEqual({ branch: "main", active: "main", headSha: sha });
    git("checkout", "-q", "--detach");
    expect(await both()).toEqual({ branch: "HEAD", active: "HEAD", headSha: sha });
  });

  it("does not start a diff program set in the repository's config", async () => {
    write("a.txt", "a\n");
    write(".gitattributes", "a.txt diff=mine\n");
    git("add", ".");
    git("commit", "-qm", "init");
    const marker = path.join(repo, ".git", "ran");
    git("config", "diff.external", `touch ${marker}; true`);
    git("config", "diff.mine.textconv", `touch ${marker}; cat`);
    write("a.txt", "b\n");
    expect((await inspectCheckout(repo, 4_000)).diffExcerpt).toContain("+b");
    expect(fs.existsSync(marker)).toBe(false);
  });
});
