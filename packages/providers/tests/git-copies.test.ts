import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { defaultComputerKind, executeInComputer } from "../src/index.js";
import { linkedGit, lockGitFiles } from "../src/sandbox.js";
import { createSliceWorktree } from "../src/swarm-worktree.js";
import { buildClaudeSandboxSettings, buildCodexPermissionsConfig } from "../src/wall.js";

// The sandbox of this system. Windows has none, and neither has Linux without bubblewrap.
const kind = await defaultComputerKind();
/** The Linux sandbox has a /tmp of its own, so what it must not see lies somewhere else. */
const TEMP = process.platform === "linux" ? "/var/tmp" : os.tmpdir();
const made: string[] = [];
afterEach(() => made.splice(0).forEach((dir) => fs.rmSync(dir, { recursive: true, force: true })));
const folder = () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(TEMP, "dranz-copies-")));
  made.push(dir);
  return dir;
};
const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t.local", ...args], { cwd, encoding: "utf8", stdio: "pipe" }).trim();

/** A project with two commits, something not committed, and the copy an agent in a group gets. */
async function group() {
  const shop = path.join(folder(), "shop");
  fs.mkdirSync(shop);
  git(shop, "init", "-q", "-b", "main");
  fs.writeFileSync(path.join(shop, "a.txt"), "one\n");
  git(shop, "add", ".");
  git(shop, "commit", "-qm", "first");
  fs.writeFileSync(path.join(shop, "a.txt"), "two\n");
  git(shop, "commit", "-qam", "second");
  fs.writeFileSync(path.join(shop, "notes.txt"), "NOT-COMMITTED");
  const copy = await createSliceWorktree(shop, "team", 1);
  made.push(path.dirname(copy));
  return { shop, copy };
}
const ID = "-c user.name=a -c user.email=a@a.local";

describe.skipIf(kind === "host")("Git in the copy an agent in a group gets, in the sandbox", () => {
  const run = (projectPath: string, command: string) => executeInComputer({ computer: { kind }, projectPath, command, timeoutMs: 20_000 });

  it("reads the history, and keeps what the agent adds and commits", async () => {
    const { shop, copy } = await group();
    const before = git(shop, "rev-parse", "main");
    const read = await run(copy, "echo new > b.txt; git status --short; git log --format=%s; git diff HEAD~1 --stat");
    expect([read.ok, read.stderr]).toEqual([true, ""]);
    expect(read.stdout).toContain("?? b.txt\nsecond\nfirst\n");
    expect(read.stdout).toContain("a.txt");

    const wrote = await run(copy, `git add b.txt && git ${ID} commit -qm "by the agent" && git log -1 --format=%s`);
    expect([wrote.stdout, wrote.stderr, wrote.ok]).toEqual(["by the agent\n", "", true]);
    // Outside the sandbox the copy is whole, and the project is where it was.
    expect(git(copy, "show", "HEAD:b.txt")).toBe("new");
    expect(git(copy, "fsck", "--no-dangling")).not.toMatch(/missing|corrupt|broken/);
    expect([git(shop, "rev-parse", "main"), git(shop, "branch", "--format=%(refname:short)"), git(shop, "status", "--short")]).toEqual([before, "main", "?? notes.txt"]);
    expect(git(shop, "config", "--local", "--list")).not.toContain("a@a.local");
  });

  it("leaves the project's branches, settings, hooks and history alone, and its files unseen", async () => {
    const { shop, copy } = await group();
    const config = fs.readFileSync(path.join(shop, ".git/config"), "utf8"), refs = git(shop, "for-each-ref"), own = linkedGit(copy)!.write[0]!;
    git(shop, "repack", "-adq");
    const packs = fs.readdirSync(path.join(shop, ".git/objects/pack")).sort();
    const res = await run(copy, [
      `cat '${shop}/notes.txt' '${shop}/a.txt'`, `ls '${shop}'`,
      "git branch evil", "git branch -D main", "git update-ref refs/heads/main HEAD~1", "git tag evil", "git config core.pager evil", "git config --worktree core.pager evil",
      `echo evil >> '${shop}/.git/config'`, `mkdir -p '${shop}/.git/hooks'; echo evil > '${shop}/.git/hooks/post-commit'`, `echo evil > '${shop}/.git/HEAD'`,
      `echo /elsewhere > '${shop}/.git/objects/info/alternates'`, `rm -f '${shop}'/.git/objects/pack/*`,
      `echo /elsewhere > '${own}/commondir'`, `echo /elsewhere > '${own}/gitdir'`, `echo evil > '${shop}/b.txt'`,
      "echo done",
    ].join("; "));
    expect(res.stdout).toContain("done");
    expect(res.stdout).not.toMatch(/NOT-COMMITTED|^two$/m);
    expect(fs.readFileSync(path.join(shop, ".git/config"), "utf8")).toBe(config);
    expect(git(shop, "for-each-ref")).toBe(refs);
    expect(git(shop, "rev-parse", "--abbrev-ref", "HEAD")).toBe("main");
    expect(fs.existsSync(path.join(shop, ".git/hooks/post-commit")) || fs.existsSync(path.join(shop, "b.txt"))).toBe(false);
    expect(fs.existsSync(path.join(shop, ".git/objects/info/alternates"))).toBe(false);
    expect(fs.existsSync(path.join(own, "config.worktree"))).toBe(false);
    expect(fs.readdirSync(path.join(shop, ".git/objects/pack")).sort()).toEqual(packs);
    expect(linkedGit(copy)).toBeDefined();
  });

  it("commits on the branch of a copy a person made", async () => {
    const { shop } = await group();
    const side = path.join(path.dirname(shop), "side");
    git(shop, "worktree", "add", "-q", side, "-b", "side");
    const res = await run(side, `echo x > c.txt && git add . && git ${ID} commit -qm "on side"`);
    expect([res.ok, res.stderr]).toEqual([true, ""]);
    // What a newer Git says there on Linux. After a failure it stays, because then it may be the reason.
    const line = "echo \"error: Unable to create '/shop/.git/packed-refs.lock': Read-only file system\" >&2";
    expect((await run(side, `${line}; echo kept >&2`)).stderr).toBe("kept\n");
    expect((await run(side, `${line}; exit 1`)).stderr).toContain("packed-refs.lock");
    expect(git(shop, "log", "-1", "--format=%s", "side")).toBe("on side");
    expect(git(shop, "log", "-1", "--format=%s", "main")).toBe("second");
  });

  it("opens nothing for a file that names somebody else's repository", async () => {
    const { shop } = await group();
    const [theirs] = fs.readdirSync(path.join(shop, ".git/worktrees"));
    const fake = folder();
    fs.writeFileSync(path.join(fake, ".git"), `gitdir: ${shop}/.git/worktrees/${theirs}\n`);
    expect(linkedGit(fake)).toBeUndefined();
    const res = await run(fake, `git log --format=%s; cat '${shop}/.git/HEAD'; echo done`);
    expect(res.stdout).toBe("done\n");
  });
});

describe.skipIf(process.platform === "win32")("Git in such a copy, for agents with a sandbox of their own", () => {
  it("lets Claude Code and Codex keep a commit, and locks the rest", async () => {
    const { shop, copy } = await group();
    const objects = path.join(shop, ".git/objects"), own = linkedGit(copy)!.write[0]!;
    const claude = buildClaudeSandboxSettings({ projectPath: copy, mode: "scoped_auto" }).filesystem;
    expect(claude.allowWrite!.slice(0, 2)).toEqual([own, objects]);
    expect(claude.denyWrite).toEqual(expect.arrayContaining([path.join(own, "commondir"), path.join(own, "gitdir"), path.join(objects, "info"), path.join(objects, "pack")]));
    const codex = buildCodexPermissionsConfig({ projectPath: copy, mode: "scoped_auto" }) as { permissions: { dranz: { filesystem: Record<string, string> } } };
    const rights = codex.permissions.dranz.filesystem;
    expect([rights[own], rights[objects], rights[path.join(own, "gitdir")], rights[path.join(objects, "info")], rights[path.join(shop, ".git")]]).toEqual(["write", "write", "read", "read", undefined]);
    expect(buildClaudeSandboxSettings({ projectPath: shop, mode: "scoped_auto" }).filesystem).not.toHaveProperty("allowWrite");
  });

  it("takes away only what it put there", async () => {
    const { copy } = await group();
    const settings = path.join(linkedGit(copy)!.write[0]!, "config.worktree");
    lockGitFiles(copy)();
    expect(fs.existsSync(settings)).toBe(false);
    fs.writeFileSync(settings, "[core]\n");
    lockGitFiles(copy)();
    expect(fs.readFileSync(settings, "utf8")).toBe("[core]\n");
  });
});
