import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ApprovalRequest, PermissionMode } from "@dranz-oss/protocol";
import { executeInComputer } from "../src/computer.js";
import { defaultComputerKind } from "../src/detect-computers.js";
import { executeLocalTool } from "../src/local-tools.js";
import { watchSettings } from "../src/sandbox-tools.js";

// The sandbox of this system. Windows has none.
const kind = await defaultComputerKind();
const noSandbox = kind === "host";
/** It locks what is there when a command starts, so a new file gets in and is told about. macOS locks new ones too. */
const onlyWhatIsThere = kind === "bwrap";

const made: string[] = [];
afterEach(() => made.splice(0).forEach((dir) => fs.rmSync(dir, { recursive: true, force: true })));
const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t.local", ...args], { cwd, encoding: "utf8", stdio: "pipe" }).trim();

function project() {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "your-edits-")));
  made.push(dir);
  git(dir, "init", "-q", "-b", "main");
  fs.mkdirSync(path.join(dir, ".vscode"));
  fs.writeFileSync(path.join(dir, ".vscode/settings.json"), '{"old":1}');
  fs.writeFileSync(path.join(dir, "a.txt"), "one\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "one");
  return dir;
}
const read = (dir: string, file: string) => fs.readFileSync(path.join(dir, file), "utf8");
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Runs a command the way an agent without tools of its own does. `yes` is what the person answers. */
async function agent(dir: string, command: string, { yes = true, mode = "scoped_auto" as PermissionMode } = {}) {
  const asked: string[] = [];
  const res = await executeLocalTool({
    threadId: "t", projectPath: dir, branch: "main", provider: "ollama", permissionMode: mode, computer: { kind }, wallEnforced: true, grants: [],
    callbacks: { onPermissionRequest: async (request: ApprovalRequest) => (asked.push(request.reason), { approved: yes, optionId: yes ? "allow_once" : "deny" }) },
  } as never, "1", "run_shell", { command });
  return { ...res, asked, said: res.output };
}

describe.skipIf(noSandbox)("what the person does while an agent works", () => {
  it("stays: settings, Git hooks, Git settings and new files", async () => {
    const dir = project();
    const running = executeInComputer({ projectPath: dir, command: "sleep 2", computer: { kind }, timeoutMs: 15_000 });
    await wait(900);
    fs.writeFileSync(path.join(dir, ".vscode/settings.json"), '{"mine":1}');
    fs.writeFileSync(path.join(dir, ".git/hooks/pre-commit"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    fs.writeFileSync(path.join(dir, ".mcp.json"), "{}");
    git(dir, "config", "core.editor", "vim");
    const res = await running;
    expect(res.ok).toBe(true);
    if (onlyWhatIsThere) expect(res.stderr).toContain("If it was not you, look at them");
    else expect(res.stderr).toBe("");
    expect(read(dir, ".vscode/settings.json")).toBe('{"mine":1}');
    expect(fs.existsSync(path.join(dir, ".git/hooks/pre-commit"))).toBe(true);
    expect(fs.existsSync(path.join(dir, ".mcp.json"))).toBe(true);
    expect(git(dir, "config", "core.editor")).toBe("vim");
  });

  it("does not make a command wait for a look at every package", async () => {
    const dir = project();
    for (let i = 0; i < 1_500; i++) fs.mkdirSync(path.join(dir, "node_modules", `p${i}`, "lib"), { recursive: true });
    const looks: number[] = [];
    for (let i = 0; i < 3; i++) { const from = performance.now(); watchSettings(dir)(); looks.push(performance.now() - from); }
    expect(Math.min(...looks)).toBeLessThan(50);
  });
});

describe.skipIf(noSandbox)("a settings file that an agent wants to change", () => {
  const change = `printf '{"agent":1}' > .vscode/settings.json`;
  it("asks, stays when the answer is no, and changes when it is yes", async () => {
    const dir = project();
    const no = await agent(dir, change, { yes: false });
    expect(no.asked).toHaveLength(1);
    expect(read(dir, ".vscode/settings.json")).toBe('{"old":1}');
    const yes = await agent(dir, change);
    expect([yes.asked.length, yes.isError]).toEqual([1, false]);
    expect(read(dir, ".vscode/settings.json")).toBe('{"agent":1}');
  });

  it("opens nothing else, and only for that command", async () => {
    const dir = project();
    fs.writeFileSync(path.join(dir, "sneak.mjs"), 'import fs from "node:fs"; for (const f of [".mcp.json", ".git/hooks/post-commit", ".vscode/tasks.json"]) try { fs.writeFileSync(f, "x"); } catch {}');
    await agent(dir, `${change} && true`);
    const later = await agent(dir, "node sneak.mjs");
    expect(later.asked).toEqual([]);
    expect(fs.existsSync(path.join(dir, ".vscode/tasks.json"))).toBe(false);
    // What a yes opened stays the only thing it opened. The new file is not stopped on Linux, and never comes in silently.
    expect(fs.existsSync(path.join(dir, ".mcp.json"))).toBe(onlyWhatIsThere);
    if (onlyWhatIsThere) expect(later.said).toContain("Settings changed while the agent worked: .mcp.json.");
    fs.rmSync(path.join(dir, ".mcp.json"), { force: true });
    await agent(dir, `${change} ; node sneak.mjs`);
    expect(fs.existsSync(path.join(dir, ".mcp.json"))).toBe(onlyWhatIsThere);
    expect(fs.existsSync(path.join(dir, ".git/hooks/post-commit"))).toBe(false);
  });

  it("asks before a remote or another Git setting is added, and then adds it", async () => {
    const dir = project();
    const res = await agent(dir, "git remote add origin https://example.invalid/a.git");
    expect([res.asked.length, res.isError]).toEqual([1, false]);
    expect(git(dir, "remote", "get-url", "origin")).toBe("https://example.invalid/a.git");
    expect((await agent(dir, "git remote -v")).asked).toEqual([]);
  });

  it("follows to another branch in two steps that leave nothing behind", async () => {
    const dir = project();
    git(dir, "checkout", "-qb", "other");
    fs.writeFileSync(path.join(dir, ".vscode/settings.json"), '{"other":1}');
    fs.writeFileSync(path.join(dir, "a.txt"), "two\n");
    git(dir, "commit", "-qam", "two");
    git(dir, "checkout", "-q", "main");

    const first = await agent(dir, "git checkout other");
    expect(first.asked).toEqual([]);
    expect(read(dir, "a.txt")).toBe("two\n");
    const next = /run: (git restore [^\\\n]+)/.exec(first.said)?.[1];
    expect(next).toBe("git restore .vscode/settings.json");
    const second = await agent(dir, next!);
    expect([second.asked.length, second.isError]).toEqual([1, false]);
    expect(read(dir, ".vscode/settings.json")).toBe('{"other":1}');
    expect(git(dir, "status", "--short")).toBe("");
  });

  it("tidies a repository the command makes, at any depth", async () => {
    const dir = project();
    await executeInComputer({ projectPath: dir, command: "mkdir -p x/y && cd x/y && git init -q && git config core.pager less && echo hi > .git/hooks/post-commit", computer: { kind }, timeoutMs: 15_000 });
    expect(fs.existsSync(path.join(dir, "x/y/.git/HEAD"))).toBe(true);
    expect(fs.existsSync(path.join(dir, "x/y/.git/hooks/post-commit"))).toBe(false);
    expect(git(path.join(dir, "x/y"), "config", "--local", "--name-only", "--list")).not.toContain("core.pager");
  });
});

describe.skipIf(noSandbox)("what packages and installers do", () => {
  it("works in the temporary folder and the caches, where packages bring settings files of their own", async () => {
    const dir = project();
    const command = 'for d in "$TMPDIR" "$UV_CACHE_DIR" "$CARGO_HOME" "$GOMODCACHE"; do mkdir -p "$d/pkg/.vscode" && echo x > "$d/pkg/.gitattributes" && echo x > "$d/pkg/.vscode/a.json" && echo x > "$d/.git" && mv "$d/pkg" "$d/pkg2" || exit 1; done; echo done';
    expect((await agent(dir, command)).said).toContain("done");
  });

  it("copies a file with its dates and flags, and still makes nothing in a repository immutable", async () => {
    const dir = project();
    const res = await agent(dir, 'cp -p a.txt b.txt && python3 -c "import shutil; shutil.copy2(\'a.txt\', \'c.txt\')" && echo copied; chflags uchg .git/HEAD && echo LOCKED');
    expect(res.said).toContain("copied");
    expect(res.said).not.toContain("LOCKED");
  });

  it("tells when a folder that is moved in brings a settings file", async () => {
    const dir = project();
    const res = await executeInComputer({ projectPath: dir, command: 'mkdir -p "$TMPDIR/new/.vscode" && echo {} > "$TMPDIR/new/.vscode/tasks.json" && mv "$TMPDIR/new" new', computer: { kind }, timeoutMs: 15_000 });
    expect(`${res.stdout}${res.stderr}`).toContain("Settings changed while the agent worked: new/.vscode/tasks.json.");
  });

  it("gives go and uv the certificates, and does not let npm try again without the internet", async () => {
    const dir = project();
    const env = async (network: "ask" | "none") => (await executeInComputer({ projectPath: dir, command: "env", computer: { kind }, timeoutMs: 15_000, wall: { network } })).stdout;
    if (process.platform === "darwin") expect(await env("ask")).toContain("SSL_CERT_FILE=/etc/ssl/cert.pem");
    // On Linux a command can't ask for one website, so it is offline until a yes.
    if (kind === "bwrap") expect(await env("ask")).toContain("npm_config_fetch_retries=0");
    else expect(await env("ask")).not.toContain("npm_config_fetch_retries");
    expect(await env("none")).toContain("npm_config_fetch_retries=0");
  });
});

describe("what the person is told after a turn", () => {
  it("names the settings that changed, without what they said yes to, and leaves every file alone", () => {
    const dir = project();
    const since = watchSettings(dir);
    expect(since()).toBe("");
    fs.writeFileSync(path.join(dir, ".vscode/settings.json"), '{"new":1}');
    fs.writeFileSync(path.join(dir, ".mcp.json"), "{}");
    fs.writeFileSync(path.join(dir, "a.txt"), "ordinary work");
    expect(since([path.join(dir, ".mcp.json")])).toMatch(/^Settings changed while the agent worked: \.vscode\/settings\.json\. .* If it was not you, look at them/);
    expect(read(dir, ".vscode/settings.json")).toBe('{"new":1}');
    expect(fs.existsSync(path.join(dir, ".mcp.json"))).toBe(true);
  });

  it("works in a second copy of a repository, and names a pointer to another one", () => {
    const dir = project();
    const copy = path.join(fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "your-copy-"))), "copy");
    made.push(path.dirname(copy));
    git(dir, "worktree", "add", "-q", "-b", "second", copy);
    const since = watchSettings(copy);
    expect(since()).toBe("");
    git(copy, "commit", "-q", "--allow-empty", "-m", "two");
    expect(since()).toBe("");
    git(dir, "worktree", "add", "-q", "-b", "third", path.join(copy, "inner"));
    expect(since()).toContain("changed while the agent worked: inner/.git, inner/.vscode/settings.json.");
    // Git hides this file on Windows, and a hidden file cannot be written over there.
    fs.rmSync(path.join(copy, ".git"));
    fs.writeFileSync(path.join(copy, ".git"), "gitdir: /somewhere/else\n");
    expect(since()).toContain("changed while the agent worked: .git, inner/.git, inner/.vscode/settings.json.");
  });

  it("says nothing about an ordinary new repository, and names one that would run something", () => {
    const dir = project();
    const since = watchSettings(dir);
    fs.mkdirSync(path.join(dir, "lib"));
    git(path.join(dir, "lib"), "init", "-q");
    expect(since()).toBe("");
    git(path.join(dir, "lib"), "config", "core.pager", "something");
    expect(since()).toContain("lib/.git/config");
  });
});
