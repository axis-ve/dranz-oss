import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { executeInComputer } from "../src/computer.js";
import { hasSeatbelt, lockGitFiles } from "../src/sandbox.js";
import { tidyNewRepository, toolCache } from "../src/sandbox-tools.js";

const made: string[] = [];
const folder = () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "dranz-tools-")));
  made.push(dir);
  return dir;
};
afterEach(() => made.splice(0).forEach((dir) => fs.rmSync(dir, { recursive: true, force: true })));
const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t.local", ...args], { cwd, encoding: "utf8" }).trim();
const repository = () => {
  const dir = path.join(folder(), "shop");
  fs.mkdirSync(dir);
  git(dir, "init", "-q", "-b", "main");
  git(dir, "commit", "-q", "--allow-empty", "-m", "start");
  return dir;
};

describe("what a sandbox leaves behind", () => {
  it("keeps a separate copy that another thread made while the command ran", () => {
    const shop = repository();
    const after = lockGitFiles(shop);
    git(shop, "worktree", "add", "-q", "../copy", "-b", "side");
    fs.writeFileSync(path.join(shop, "../copy/new.txt"), "work");
    fs.writeFileSync(path.join(shop, ".dranzpolicy.json"), "{}");
    after();
    expect(git(path.join(shop, "../copy"), "status", "--short")).toBe("?? new.txt");
    expect(fs.existsSync(path.join(shop, ".dranzpolicy.json"))).toBe(true);
  });

  it("leaves a new repository usable, and nothing in it that Git would run", () => {
    const shop = repository();
    git(shop, "remote", "add", "origin", "https://example.invalid/shop.git");
    git(shop, "config", "core.pager", "touch ran");
    git(shop, "config", "include.path", "../other");
    fs.writeFileSync(path.join(shop, ".git/hooks/post-commit"), "#!/bin/sh\ntouch ran\n", { mode: 0o755 });
    tidyNewRepository(path.join(shop, ".git"));
    expect(git(shop, "log", "--format=%s")).toBe("start");
    expect(git(shop, "remote", "get-url", "origin")).toBe("https://example.invalid/shop.git");
    expect(git(shop, "config", "--local", "--name-only", "--list")).not.toMatch(/pager|include/);
    expect(fs.readdirSync(path.join(shop, ".git/hooks")).filter((name) => !name.endsWith(".sample"))).toEqual([]);
  });

  it("gives each project a cache of its own, with only who commits from the person's Git settings", () => {
    const home = folder(), shop = repository();
    git(shop, "config", "user.name", 'Ada "A" L');
    git(shop, "config", "core.pager", "less");
    const cache = toolCache(shop, home);
    expect(toolCache(repository(), home).dir !== cache.dir).toBe(true);
    const settings = fs.readFileSync(cache.env.GIT_CONFIG_GLOBAL!, "utf8");
    expect(settings).toContain('name = "Ada \\"A\\" L"');
    expect(settings).not.toContain("pager");
  });
});

describe("the macOS sandbox", async () => {
  const run = (projectPath: string, command: string, noNetwork = false) => executeInComputer({ projectPath, command, noNetwork, computer: { kind: "seatbelt" }, timeoutMs: 15_000 });
  it.skipIf(!(await hasSeatbelt()))("lets a test call the server it starts, and nothing beyond this computer", async () => {
    const shop = repository();
    const script = 'const h=require("http");const s=h.createServer((q,r)=>r.end()).listen(0,"127.0.0.1",()=>h.get({port:s.address().port,host:"127.0.0.1"},r=>process.exit(r.statusCode===200?0:1)).on("error",()=>process.exit(1)))';
    fs.writeFileSync(path.join(shop, "s.cjs"), script);
    expect((await run(shop, "node s.cjs", false)).ok).toBe(true);
    expect((await run(shop, "curl -s -m 3 http://192.0.2.1/", true)).ok).toBe(false);
  });
  it.skipIf(!(await hasSeatbelt()))("can start a repository in a new project", async () => {
    const shop = folder();
    fs.writeFileSync(path.join(shop, "a.txt"), "a");
    const { ok, stderr } = await run(shop, "git init -q && git add . && git -c user.name=t -c user.email=t@t.local commit -qm one");
    expect([ok, stderr]).toEqual([true, ""]);
    expect(git(shop, "log", "--format=%s")).toBe("one");
  });
  it.skipIf(!(await hasSeatbelt()))("says nothing of the file in which Apple's tools look up where they are", async () => {
    const line = (name: string) => `echo "${name}: error: couldn't create cache file '/var/folders/8l/x/T/xcrun_db-6d4pWyde' (errno=Operation not permitted)" >&2`;
    const { stderr } = await run(folder(), `${line("git")}; ${line("python3")}; echo "git: error: something real" >&2; exit 1`);
    expect(stderr).toBe("git: error: something real\n");
  });
});
