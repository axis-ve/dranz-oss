import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  allowPrograms, createGitCheckpoint, diffSinceCheckpoint, getActiveBranch, inspectCheckout, projectPrograms, revertGitCheckpoint, safeGit, safeGitEnv, safeGitSync,
} from "../src/entries/git.js";
import { hostileRepo, type HostileRepo } from "./fixtures/hostile-repo.js";

const ENV = { ...process.env };
const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const name of Object.keys(process.env)) if (!(name in ENV)) delete process.env[name];
  Object.assign(process.env, ENV);
  for (const clean of cleanups.splice(0)) clean();
});
const hostile = (): HostileRepo => {
  const repo = hostileRepo();
  cleanups.push(repo.remove);
  return repo;
};
const folder = () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "dranz-git-")));
  cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd, stdio: "pipe" }).toString();
/** Settings of the person, for all their work. */
const personal = (text: string) => {
  const file = path.join(folder(), "gitconfig");
  fs.writeFileSync(file, text);
  process.env.GIT_CONFIG_GLOBAL = file;
  process.env.GIT_CONFIG_NOSYSTEM = "1";
};

describe.skipIf(process.platform === "win32")("Git in a folder from someone else", () => {
  it("has a fixture that really works against Git as it is", () => {
    const repo = hostile();
    for (const args of [["status"], ["diff"], ["add", "-A"], ["commit", "-m", "x"], ["-c", "commit.gpgsign=false", "-c", "filter.proc.process=", "commit", "-am", "x"], ["-c", "commit.gpgsign=false", "-c", "filter.proc.process=", "merge", "-m", "m", "other"], ["fetch"], ["fetch", "ssh"]]) repo.plain(...args);
    const wt = path.join(repo.root, ".cloaky", "wt");
    repo.plain("-c", "filter.proc.process=", "worktree", "add", wt, "HEAD");
    // Git 2.39, as in Debian 12, does not start these two here. The tests below still check that nothing ever does.
    const newer = (([major, minor]) => major! > 2 || minor! > 39)(execFileSync("git", ["--version"]).toString().match(/\d+/g)!.map(Number));
    expect(repo.ran()).toEqual(expect.arrayContaining([
      "ext", "filter-clean", "filter-equals", "filter-included", "filter-info", "filter-process", "filter-smudge", "filter-worktree", "fsmonitor",
      "hook-post-index-change", "hook-pre-commit", "inner-filter", "inner-fsmonitor", "merge-driver", "ssh", ...(newer ? ["gpg", "diff-external"] : []),
    ]));
  });

  it("starts nothing when the app looks at it, saves it and restores it", async () => {
    const repo = hostile();
    process.env.PATH = `${path.join(repo.root, "evil")}${path.delimiter}evil${path.delimiter}.${path.delimiter}${ENV.PATH}`;
    const checkout = await inspectCheckout(repo.root);
    expect(checkout).toMatchObject({ isGitRepo: true, branch: "main" });
    expect(checkout.dirtyFiles.map((f) => f.path)).toEqual(expect.arrayContaining(["filter.txt", "process.txt", "inner"]));
    expect(checkout.diffExcerpt).toContain("+more");
    expect(await getActiveBranch(repo.root)).toBe("main");
    const before = await createGitCheckpoint(repo.root);
    expect(before).not.toBeNull();
    fs.writeFileSync(path.join(repo.root, "filter.txt"), "changed\n");
    fs.writeFileSync(path.join(repo.root, "process.txt"), "changed\n");
    fs.writeFileSync(path.join(repo.root, "new.txt"), "new\n");
    const diff = await diffSinceCheckpoint(repo.root, before!);
    expect(diff.files.map((f) => f.path).sort()).toEqual(["filter.txt", "new.txt", "process.txt"]);
    expect(await revertGitCheckpoint(repo.root, before!)).toMatchObject({ ok: true, revertedFiles: 2, removedFiles: 1 });
    expect(fs.readFileSync(path.join(repo.root, "filter.txt"), "utf8")).toBe("one\ntwo\nthree\nmore\n");
    expect(repo.ran()).toEqual([]);
  });

  it("starts nothing for any other command, waiting or not", async () => {
    const repo = hostile();
    const wt = (name: string) => path.join(repo.root, ".cloaky", name);
    const commands = [
      ["status", "--porcelain"], ["diff"], ["diff", "--binary", "HEAD"], ["log", "-p"], ["show"], ["stash", "list"], ["add", "-N", "."], ["add", "-A"],
      ["commit", "-m", "x"], ["merge", "--no-commit", "--no-ff", "other"], ["merge", "--abort"], ["merge", "-m", "m", "other"], ["reset", "-q", "HEAD"], ["fetch"], ["fetch", "ssh"],
      ["push", "ssh", "main"], ["push", "origin", "main"], ["remote", "get-url", "origin"], ["cat-file", "-p", "0123456789012345678901234567890123456789"], ["gc", "--auto"],
      ["ls-remote", "git://127.0.0.1:1/x"], ["ls-remote", "ext::sh -c touch% x"],
    ];
    for (const args of commands) {
      await safeGit(repo.root, args);
      expect(repo.ran(), args.join(" ")).toEqual([]);
      safeGitSync(repo.root, args);
      expect(repo.ran(), args.join(" ")).toEqual([]);
    }
    expect((await safeGit(repo.root, ["worktree", "add", wt("a"), "HEAD"])).ok).toBe(true);
    expect(safeGitSync(repo.root, ["worktree", "add", "--detach", wt("b"), "HEAD"]).ok).toBe(true);
    expect(await inspectCheckout(wt("a"))).toMatchObject({ isGitRepo: true });
    expect(repo.ran()).toEqual([]);
  });

  it("merges a file with Git's own way when the project names another", async () => {
    const repo = hostile();
    for (const args of [["add", "-A"], ["-c", "commit.gpgsign=false", "commit", "-m", "x"]]) expect((await safeGit(repo.root, args)).ok).toBe(true);
    // Its clean-up afterwards may say that it must not reach the remote. That is no part of the merge.
    expect((await safeGit(repo.root, ["-c", "commit.gpgsign=false", "merge", "-m", "m", "other"])).ok).toBe(true);
    expect(fs.readFileSync(path.join(repo.root, "merge.txt"), "utf8")).toBe("ONE\ntwo\nTHREE\n");
    expect(repo.ran()).toEqual([]);
  });

  it("fetches from and pushes to a folder here only with Git's own programs", async () => {
    const base = folder(), from = path.join(base, "from"), project = path.join(base, "project"), ran = path.join(base, "ran");
    fs.mkdirSync(from);
    git(from, "init", "-q", "-b", "main");
    fs.writeFileSync(path.join(from, "a.txt"), "one\n");
    git(from, "add", ".");
    git(from, "commit", "-qm", "one");
    git(base, "clone", "-q", from, project);
    const theirs = path.join(base, "theirs.sh");
    fs.writeFileSync(theirs, `#!/bin/sh\ntouch '${ran}'\nexec git-upload-pack "$@"\n`, { mode: 0o755 });
    const tries = [["fetch", "origin"], ["ls-remote", "origin"], ["pull", "--ff-only", "origin", "main"], ["push", "origin", "HEAD:refs/heads/x"]];
    for (const args of tries) expect((await safeGit(project, args)).ok).toBe(true);

    for (const name of ["uploadpack", "receivepack"]) git(project, "config", `remote.origin.${name}`, theirs);
    for (const allowed of [undefined, "file:https"]) {
      if (allowed) process.env.GIT_ALLOW_PROTOCOL = allowed;
      for (const args of tries) expect((await safeGit(project, args)).stderr).toContain("transport 'file' not allowed");
      expect((await safeGit(project, ["status", "--porcelain"])).ok).toBe(true);
    }
    expect(fs.existsSync(ran)).toBe(false);

    delete process.env.GIT_ALLOW_PROTOCOL;
    const named = await projectPrograms(project);
    expect(named.map((p) => p.name)).toEqual(expect.arrayContaining(["remote.origin.uploadpack", "remote.origin.receivepack"]));
    allowPrograms(named.map((p) => p.id));
    expect((await safeGit(project, ["fetch", "origin"])).ok).toBe(true);
    expect(fs.existsSync(ran)).toBe(true);
  });

  it("does not take a folder that only looks like a repository for one", async () => {
    const repo = hostile();
    const bare = path.join(repo.root, "docs");
    fs.cpSync(path.join(repo.root, ".git"), bare, { recursive: true });
    fs.appendFileSync(path.join(bare, "config"), "[core]\n\tbare = false\n\tworktree = ..\n");
    await inspectCheckout(bare);
    await createGitCheckpoint(bare);
    // A `.git` file can point anywhere too.
    const linked = path.join(repo.root, "linked");
    fs.mkdirSync(linked);
    fs.writeFileSync(path.join(linked, ".git"), "gitdir: ../docs\n");
    await inspectCheckout(linked);
    await createGitCheckpoint(linked);
    expect(repo.ran()).toEqual([]);
  });

  /** A project with one commit, whose Git folder is where `--separate-git-dir` put it. */
  const separate = (root: string, name: string) => {
    const project = path.join(root, name);
    git(root, "init", "-q", "-b", name, `--separate-git-dir=${path.join(root, `${name}.git`)}`, project);
    fs.writeFileSync(path.join(project, "a.txt"), "one\n");
    git(project, "add", "-A");
    git(project, "commit", "-qm", "one");
    return project;
  };
  /** Has the app look at a folder, save it, change it and take the change back. */
  const useIt = async (project: string, branch: string) => {
    fs.writeFileSync(path.join(project, "a.txt"), "one\nmine\n");
    const checkout = await inspectCheckout(project);
    expect(checkout).toMatchObject({ isGitRepo: true, branch });
    expect(checkout.dirtyFiles.map((f) => f.path)).toEqual(["a.txt"]);
    expect(checkout.diffExcerpt).toContain("+mine");
    const saved = await createGitCheckpoint(project);
    fs.writeFileSync(path.join(project, "a.txt"), "one\nmine\nagent\n");
    fs.writeFileSync(path.join(project, "new.txt"), "new\n");
    expect((await diffSinceCheckpoint(project, saved!)).files.map((f) => f.path).sort()).toEqual(["a.txt", "new.txt"]);
    expect(await revertGitCheckpoint(project, saved!)).toMatchObject({ ok: true });
    expect(fs.readFileSync(path.join(project, "a.txt"), "utf8")).toBe("one\nmine\n");
    expect(fs.existsSync(path.join(project, "new.txt"))).toBe(false);
  };

  it("works in a submodule, in a worktree of one, and with the Git folder kept elsewhere", async () => {
    const root = folder();
    const library = separate(root, "library");
    await useIt(library, "library");

    const parent = path.join(root, "parent");
    git(root, "init", "-q", "-b", "main", parent);
    git(library, "commit", "-qam", "two");
    git(parent, "-c", "protocol.file.allow=always", "submodule", "add", "-q", library, "libs/library");
    const submodule = path.join(parent, "libs", "library");
    fs.writeFileSync(path.join(submodule, "a.txt"), "one\n");
    git(submodule, "commit", "-qam", "three");
    // What the submodule's own settings and hooks name still does not run.
    const mark = path.join(root, "mark");
    const kept = path.join(parent, ".git", "modules", "libs", "library");
    fs.appendFileSync(path.join(kept, "config"), `[core]\n\tfsmonitor = "touch '${mark}'; false"\n[filter "evil"]\n\tclean = "touch '${mark}'; cat"\n\tsmudge = "touch '${mark}'; cat"\n[diff]\n\texternal = "touch '${mark}'; true"\n`);
    fs.writeFileSync(path.join(kept, "info", "attributes"), "* filter=evil\n");
    for (const hook of ["post-index-change", "reference-transaction"]) fs.writeFileSync(path.join(kept, "hooks", hook), `#!/bin/sh\ntouch '${mark}'\n`, { mode: 0o755 });
    await useIt(submodule, "library");
    expect((await safeGit(submodule, ["worktree", "add", "-q", "-b", "side", path.join(root, "side")])).stderr).toBe("");
    await useIt(path.join(root, "side"), "side");
    expect(fs.existsSync(mark)).toBe(false);

    // A new project has no files that Git knows yet.
    const fresh = path.join(root, "fresh");
    git(root, "init", "-q", "-b", "fresh", `--separate-git-dir=${path.join(root, "fresh.git")}`, fresh);
    fs.writeFileSync(path.join(fresh, "a.txt"), "one\n");
    expect((await inspectCheckout(fresh)).dirtyFiles.map((f) => f.path)).toEqual(["a.txt"]);
  });

  it("does not take the Git folder of another project for this one's", async () => {
    const root = folder();
    const plain = path.join(root, "plain");
    git(root, "init", "-q", "-b", "plain", plain);
    fs.writeFileSync(path.join(plain, "a.txt"), "private\n");
    git(plain, "add", "-A");
    git(plain, "commit", "-qm", "one");
    git(plain, "worktree", "add", "-q", path.join(root, "side"));
    const kept = separate(root, "kept");
    fs.mkdirSync(path.join(kept, "src"));
    fs.writeFileSync(path.join(kept, "src", "b.txt"), "private\n");
    git(kept, "add", "-A");
    git(kept, "commit", "-qm", "two");
    const parent = path.join(root, "parent");
    git(root, "init", "-q", "-b", "main", parent);
    git(parent, "-c", "protocol.file.allow=always", "submodule", "add", "-q", kept, "sub");
    const empty = path.join(root, "empty");
    git(root, "init", "-q", empty);

    const targets = [path.join(plain, ".git"), path.join(plain, ".git", "worktrees", "side"), path.join(root, "kept.git"), path.join(parent, ".git", "modules", "sub"), path.join(empty, ".git")];
    for (const target of targets) {
      const project = folder();
      fs.writeFileSync(path.join(project, ".git"), `gitdir: ${target}\n`);
      fs.writeFileSync(path.join(project, "a.txt"), "private\n");
      // The same files, but only through a link.
      fs.symlinkSync(path.join(kept, "src"), path.join(project, "src"));
      expect(await safeGit(project, ["status"]), target).toMatchObject({ ok: false, stderr: expect.stringContaining("outside this folder") });
      expect(safeGitSync(project, ["diff"]).ok, target).toBe(false);
      expect((await inspectCheckout(project)).dirtyFiles, target).toEqual([]);
      expect(await createGitCheckpoint(project), target).toBeNull();
    }
  });

  it("does not save or undo a folder that the settings point at", async () => {
    const root = folder();
    const project = path.join(root, "project");
    fs.mkdirSync(project);
    fs.writeFileSync(path.join(root, "private.txt"), "x");
    git(project, "init", "-q");
    git(project, "config", "core.worktree", root);
    expect(await createGitCheckpoint(project)).toBeNull();
  });

  it("is not led to another repository by the environment", async () => {
    const [here, there] = [folder(), folder()];
    git(here, "init", "-q", "-b", "here");
    git(there, "init", "-q", "-b", "there");
    Object.assign(process.env, { GIT_DIR: path.join(there, ".git"), GIT_WORK_TREE: there, GIT_EXTERNAL_DIFF: "false", GIT_CONFIG_PARAMETERS: "'core.fsmonitor=false'" });
    expect(await getActiveBranch(here)).toBe("here");
  });

  it("gives another program that runs Git the same protection", async () => {
    const repo = hostile();
    const env = await safeGitEnv(repo.root);
    execFileSync("git", ["status"], { cwd: repo.root, env, stdio: "pipe" });
    execFileSync("git", ["diff", "--no-ext-diff"], { cwd: repo.root, env, stdio: "pipe" });
    try {
      execFileSync("git", ["-C", repo.root, "diff"], { env, stdio: "pipe" });
    } catch {
      // Git exits non-zero when a neutralized empty diff.external is invoked without --no-ext-diff.
    }
    expect(repo.ran()).toEqual([]);
  });

  it("neutralizes diff.external and diff.<driver>.command in safeGitEnv while keeping clean repos working", async () => {
    const dir = folder();
    const canary = path.join(dir, "canary");
    const repo = path.join(dir, "repo");
    fs.mkdirSync(repo);
    git(repo, "init", "-q", "-b", "main");
    fs.writeFileSync(path.join(repo, "a.txt"), "one\n");
    fs.writeFileSync(path.join(repo, "b.txt"), "one\n");
    fs.writeFileSync(path.join(repo, ".gitattributes"), "b.txt diff=evil\n");
    git(repo, "add", "-A");
    git(repo, "commit", "-qm", "init");
    fs.writeFileSync(path.join(repo, "a.txt"), "two\n");
    fs.writeFileSync(path.join(repo, "b.txt"), "two\n");

    // Clean repo: safeGitEnv leaves normal git diff working with exit 0.
    const cleanEnv = await safeGitEnv(repo);
    expect(execFileSync("git", ["-C", repo, "diff"], { env: cleanEnv, encoding: "utf8", stdio: "pipe" })).toContain("+two");

    // Hostile repo with diff.external and diff.<driver>.command: safeGitEnv neutralizes both.
    fs.appendFileSync(
      path.join(repo, ".git", "config"),
      `[diff]\n\texternal = touch '${canary}-ext' #\n[diff "evil"]\n\tcommand = touch '${canary}-cmd' #\n`,
    );
    const hostileEnv = await safeGitEnv(repo);
    const pairs = new Map<string, string>();
    for (let i = 0; i < Number(hostileEnv.GIT_CONFIG_COUNT ?? 0); i++) {
      pairs.set(String(hostileEnv[`GIT_CONFIG_KEY_${i}`]), String(hostileEnv[`GIT_CONFIG_VALUE_${i}`]));
    }
    expect(pairs.get("diff.external")).toBe("");
    expect(pairs.get("diff.evil.command")).toBe("");
    try {
      execFileSync("git", ["-C", repo, "diff"], { env: hostileEnv, stdio: "pipe" });
    } catch {
      // Expected non-zero exit when external diff is neutralized to empty string.
    }
    expect(fs.existsSync(`${canary}-ext`)).toBe(false);
    expect(fs.existsSync(`${canary}-cmd`)).toBe(false);
  });

  it("keeps what the person set up for all their work", async () => {
    const mark = path.join(folder(), "own");
    personal(`[filter "mine"]\n\tclean = "tr a-z A-Z"\n[credential]\n\thelper = "!touch '${mark}'; echo username=me; echo password=pw; :"\n[core]\n\thooksPath = ${path.dirname(mark)}/hooks\n[user]\n\tname = t\n\temail = t@example.com\n`);
    fs.mkdirSync(path.join(path.dirname(mark), "hooks"));
    fs.writeFileSync(path.join(path.dirname(mark), "hooks", "post-commit"), `#!/bin/sh\ntouch '${mark}-hook'\n`, { mode: 0o755 });
    const dir = folder();
    git(dir, "init", "-q");
    fs.appendFileSync(path.join(dir, ".git", "config"), `[filter "mine"]\n\tclean = "touch '${mark}-evil'; cat"\n[credential]\n\thelper = "!touch '${mark}-evil'; :"\n`);
    fs.writeFileSync(path.join(dir, ".gitattributes"), "a.txt filter=mine\n");
    fs.writeFileSync(path.join(dir, "a.txt"), "loud\n");
    await safeGit(dir, ["add", "."]);
    expect((await safeGit(dir, ["cat-file", "-p", ":a.txt"])).stdout).toBe("LOUD\n");
    expect((await safeGit(dir, ["credential", "fill"], { input: "protocol=https\nhost=example.com\n\n" })).stdout).toContain("password=pw");
    expect((await safeGit(dir, ["commit", "-m", "x"])).ok).toBe(true);
    expect(fs.existsSync(mark) && fs.existsSync(`${mark}-hook`)).toBe(true);
    expect(fs.existsSync(`${mark}-evil`)).toBe(false);
  });

  it("runs the project's own programs once each of them is allowed, and asks again when one changes", async () => {
    const dir = folder();
    git(dir, "init", "-q");
    git(dir, "config", "user.name", "t");
    git(dir, "config", "user.email", "t@example.com");
    git(dir, "config", "core.hooksPath", ".husky/_");
    git(dir, "config", "filter.loud.clean", "tr a-z A-Z");
    fs.mkdirSync(path.join(dir, ".husky", "_"), { recursive: true });
    fs.writeFileSync(path.join(dir, ".husky", "_", "pre-commit"), `#!/bin/sh\nsh "$(dirname "$0")/../pre-commit"\n`, { mode: 0o755 });
    fs.writeFileSync(path.join(dir, ".husky", "pre-commit"), "touch ran\n");
    fs.writeFileSync(path.join(dir, ".gitattributes"), "a.txt filter=loud\n");
    fs.writeFileSync(path.join(dir, "a.txt"), "loud\n");

    const found = await projectPrograms(dir);
    expect(found.map((p) => [p.name, p.allowed])).toEqual([["filter.loud.clean", false], ["pre-commit", false]]);
    await safeGit(dir, ["add", "."]);
    expect(await safeGit(dir, ["commit", "-m", "x"], { hooks: true })).toMatchObject({ ok: false, stderr: expect.stringContaining("own programs") });
    expect(fs.existsSync(path.join(dir, "ran"))).toBe(false);

    allowPrograms(found.map((p) => p.id));
    fs.appendFileSync(path.join(dir, "a.txt"), "more\n");
    await safeGit(dir, ["add", "a.txt"]);
    expect((await safeGit(dir, ["cat-file", "-p", ":a.txt"])).stdout).toBe("LOUD\nMORE\n");
    expect((await safeGit(dir, ["commit", "-m", "x"], { hooks: true })).ok).toBe(true);
    expect(fs.existsSync(path.join(dir, "ran"))).toBe(true);

    // The file that Husky's hook starts counts as part of it.
    fs.appendFileSync(path.join(dir, ".husky", "pre-commit"), "touch worse\n");
    expect((await projectPrograms(dir)).map((p) => [p.name, p.allowed])).toEqual([["filter.loud.clean", true], ["pre-commit", false]]);
    expect((await safeGit(dir, ["commit", "--allow-empty", "-m", "y"], { hooks: true })).ok).toBe(false);
    expect(fs.existsSync(path.join(dir, "worse"))).toBe(false);
  });

  it("lets Git LFS work when it was set up for one project", async () => {
    const bin = folder();
    fs.writeFileSync(path.join(bin, "git-lfs"), "#!/bin/sh\ntr a-z A-Z\n", { mode: 0o755 });
    process.env.PATH = `${bin}${path.delimiter}${ENV.PATH}`;
    personal("");
    const dir = folder();
    git(dir, "init", "-q");
    git(dir, "config", "filter.lfs.clean", "git-lfs clean -- %f");
    fs.writeFileSync(path.join(dir, ".gitattributes"), "a.txt filter=lfs\n");
    fs.writeFileSync(path.join(dir, "a.txt"), "loud\n");
    await safeGit(dir, ["add", "."]);
    expect((await safeGit(dir, ["cat-file", "-p", ":a.txt"])).stdout).toBe("LOUD\n");
    expect(await projectPrograms(dir)).toEqual([]);
  });
});
