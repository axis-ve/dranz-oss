import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DranzStore } from "@dranz-oss/handoff";
import type {
  ApprovalRequest,
  ProviderAdapter,
  ProviderCapabilities,
  ProviderStatus,
  ProviderTurnCallbacks,
  ProviderTurnRequest,
  ProviderTurnResult,
} from "@dranz-oss/protocol";
import { PermissionGate, ProviderRegistry, TeamOrchestrator } from "@dranz-oss/providers";
import {
  applyWorktreePatch,
  captureWorktreePatch,
  createSliceWorktree,
  hasWorktreeChanges,
  removeSliceWorktree,
  repositoryRoot,
} from "../src/swarm-worktree.js";

const tmpDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

function initGitRepo(repoDir: string): void {
  fs.mkdirSync(repoDir, { recursive: true });
  execFileSync("git", ["-C", repoDir, "init"], { stdio: "ignore" });
  execFileSync("git", ["-C", repoDir, "config", "user.name", "Dranz Test"], { stdio: "ignore" });
  execFileSync("git", ["-C", repoDir, "config", "core.autocrlf", "false"], { stdio: "ignore" });
  execFileSync("git", ["-C", repoDir, "config", "user.email", "test@dranz.local"], { stdio: "ignore" });
  fs.writeFileSync(path.join(repoDir, "shared.ts"), "export const value = 'base';\n", "utf8");
  fs.writeFileSync(path.join(repoDir, "alpha.ts"), "export const alpha = 0;\n", "utf8");
  execFileSync("git", ["-C", repoDir, "add", "."], { stdio: "ignore" });
  execFileSync("git", ["-C", repoDir, "commit", "-m", "init"], { stdio: "ignore" });
}

function listWorktrees(repoDir: string): string[] {
  const out = execFileSync("git", ["-C", repoDir, "worktree", "list", "--porcelain"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  return out
    .split(/\r?\n/)
    .filter((line) => line.startsWith("worktree "))
    .map((line) => line.slice("worktree ".length).trim());
}

afterEach(() => {
  vi.unstubAllEnvs();
  while (tmpDirs.length > 0) {
    fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
  }
});

function createMockAdapter(
  handler: (req: ProviderTurnRequest, cb: ProviderTurnCallbacks) => Promise<ProviderTurnResult>,
): ProviderAdapter {
  const capabilities: ProviderCapabilities = {
    streaming: true,
    vision: false,
    tools: true,
    mcp: false,
    sessions: false,
    maxContextTokens: 64_000,
    billingKind: "api_metered",
  };
  return {
    id: "venice",
    label: "Mock venice",
    capabilities,
    async probe(): Promise<ProviderStatus> {
      return {
        id: "venice",
        label: "Mock venice",
        available: true,
        billingKind: "api_metered",
        capabilities,
        models: [{ id: "mock-model", label: "Mock Model" }],
      };
    },
    runTurn: (req, cb = {}) => handler(req, cb),
  };
}

function setupGitWorkspace() {
  const root = makeTempDir("dranz-sw-wt-");
  const repoDir = path.join(root, "repo");
  initGitRepo(repoDir);
  const store = new DranzStore(path.join(root, "dranz.sqlite"));
  const project = store.createProject({ name: "wt-repo", path: repoDir });
  const thread = store.createThread({
    projectId: project.id,
    title: "Worktree swarm thread",
    activeProvider: "venice",
    activeModel: "llama-3.3-70b",
    permissionMode: "ask",
    privacyTier: "team_subscriptions",
  });
  return { root, repoDir, store, project, thread };
}

/** Runs one agent per entry, each of which only does what its function does to its copy. */
async function runAgents(repoDir: string, work: Record<string, (copy: string) => void>, signal?: AbortSignal) {
  const root = makeTempDir("dranz-agents-");
  vi.stubEnv("DRANZ_HOME", path.join(root, "home"));
  const store = new DranzStore(path.join(root, "dranz.sqlite"));
  try {
    const project = store.createProject({ name: "app", path: repoDir });
    const thread = store.createThread({ projectId: project.id, title: "App", activeProvider: "venice", activeModel: "mock-model", permissionMode: "ask", privacyTier: "team_subscriptions" });
    const registry = new ProviderRegistry();
    registry.register(
      createMockAdapter(async (req) => {
        const title = Object.keys(work).find((name) => req.prompt.includes(`${name}\n\n`));
        if (req.enableTools !== false) work[title!]!(req.projectPath);
        return { provider: "venice", model: req.pin.model, text: "All of it is in.", inputTokens: 1, outputTokens: 1, cachedInputTokens: 0, durationMs: 1 };
      }),
    );
    const run = await new TeamOrchestrator({ store, registry }).runSwarm({
      threadId: thread.id, goal: "Ship", maxWorkers: 1, signal, tasks: Object.keys(work).map((title) => ({ title, brief: "Do it" })),
    });
    const kept = path.join(root, "home", "kept-changes");
    return { ...run, tasks: run.snapshot.tasks, kept: fs.existsSync(kept) ? fs.readdirSync(kept).map((name) => path.join(kept, name)) : [] };
  } finally {
    store.close();
  }
}

function makeRepo(files: Record<string, string | Buffer> = {}): string {
  const repoDir = path.join(makeTempDir("dranz-app-"), "repo");
  initGitRepo(repoDir);
  for (const [name, content] of Object.entries(files)) write(repoDir, name, content);
  if (Object.keys(files).length > 0) {
    execFileSync("git", ["-C", repoDir, "add", "."]);
    execFileSync("git", ["-C", repoDir, "commit", "-q", "-m", "files"]);
  }
  return repoDir;
}

function write(folder: string, name: string, content: string | Buffer): void {
  fs.mkdirSync(path.dirname(path.join(folder, name)), { recursive: true });
  fs.writeFileSync(path.join(folder, name), content);
}

const read = (folder: string, name: string) => fs.readFileSync(path.join(folder, name), "utf8");

describe("joining what agents changed", () => {
  it("adds the ordinary files, leaves a protected one to the person, and keeps its change", async () => {
    const repoDir = makeRepo({ ".vscode/settings.json": "{}\n" });
    const { results, tasks, synthesisText, kept } = await runAgents(repoDir, {
      Feature: (copy) => {
        write(copy, "feature.ts", "export const feature = 1;\n");
        write(copy, ".vscode/settings.json", '{ "editor.tabSize": 2 }\n');
      },
    });
    expect(read(repoDir, "feature.ts")).toBe("export const feature = 1;\n");
    expect(read(repoDir, ".vscode/settings.json")).toBe("{}\n");
    expect(results[0]).toMatchObject({ ok: true, mergeStatus: "applied", conflictFiles: [".vscode/settings.json"] });
    expect(tasks[0]).toMatchObject({ state: "done", joined: "applied", conflictFiles: [".vscode/settings.json"], error: results[0]!.error });
    expect(kept).toHaveLength(1);
    for (const told of [tasks[0]!.error, synthesisText]) {
      expect(told).toContain("Left for you to add: .vscode/settings.json (can start programs");
      expect(told).toContain(kept[0]);
    }
    // What was kept is only what is missing, so it goes in as it is.
    execFileSync("git", ["-C", repoDir, "apply", kept[0]!]);
    expect(read(repoDir, ".vscode/settings.json")).toBe('{ "editor.tabSize": 2 }\n');
  });

  it("joins the work of two agents when one of them touched a protected file", async () => {
    const repoDir = makeRepo();
    const { tasks, kept } = await runAgents(repoDir, {
      One: (copy) => {
        write(copy, "one.ts", "1\n");
        write(copy, ".claude/settings.json", "{}\n");
        write(copy, ".mcp.json", "{}\n");
      },
      Two: (copy) => write(copy, "two.ts", "2\n"),
    });
    expect([read(repoDir, "one.ts"), read(repoDir, "two.ts")]).toEqual(["1\n", "2\n"]);
    expect(tasks.map((task) => [task.joined, task.conflictFiles])).toEqual([["applied", [".claude/settings.json", ".mcp.json"]], ["applied", undefined]]);
    expect(tasks[1]!.error).toBeUndefined();
    expect(fs.existsSync(path.join(repoDir, ".claude")) || fs.existsSync(path.join(repoDir, ".mcp.json"))).toBe(false);
    expect(kept).toHaveLength(1);
  });

  it("joins renamed, deleted and binary files, old encodings, and names with spaces and accents", async () => {
    const latin = Buffer.from("caf\u00e9\n", "latin1");
    const image = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 0xff, 0xfe, 0]);
    const long = Array.from({ length: 20 }, (_, i) => `line ${i}\n`).join("");
    const repoDir = makeRepo({ "old name.ts": long, "gone.ts": "gone\n", "logo.png": image });
    const changed = Buffer.concat([image, image]);
    const { tasks, kept } = await runAgents(repoDir, {
      Edit: (copy) => write(copy, "old name.ts", long.replace("line 2\n", "line two\n")),
      Tidy: (copy) => {
        fs.renameSync(path.join(copy, "old name.ts"), path.join(copy, "new name.ts"));
        fs.rmSync(path.join(copy, "gone.ts"));
        write(copy, "logo.png", changed);
        write(copy, "docs/my notes.md", "notes\n");
        write(copy, "docs/caf\u00e9.ts", "export {};\n");
        write(copy, "latin.txt", latin);
      },
    });
    expect(tasks.map((task) => [task.joined, task.error])).toEqual([["applied", undefined], ["applied", undefined]]);
    expect(tasks[1]!.changes!.files.sort()).toEqual(["docs/caf\u00e9.ts", "docs/my notes.md", "gone.ts", "latin.txt", "logo.png", "new name.ts"]);
    // The other agent's edit moved along with the file.
    expect(read(repoDir, "new name.ts")).toContain("line two\n");
    expect(["old name.ts", "gone.ts"].filter((name) => fs.existsSync(path.join(repoDir, name)))).toEqual([]);
    expect(fs.readFileSync(path.join(repoDir, "logo.png")).equals(changed)).toBe(true);
    expect(fs.readFileSync(path.join(repoDir, "latin.txt")).equals(latin)).toBe(true);
    expect([read(repoDir, "docs/my notes.md"), read(repoDir, "docs/caf\u00e9.ts")]).toEqual(["notes\n", "export {};\n"]);
    expect(kept).toEqual([]);
  });

  it("says that nothing was added when an agent changed only a protected file", async () => {
    const { tasks, kept } = await runAgents(makeRepo(), { Hooks: (copy) => write(copy, ".husky/pre-commit", "npm test\n") });
    expect(tasks[0]).toMatchObject({ state: "done", joined: "skipped", conflictFiles: [".husky/pre-commit"] });
    expect(tasks[0]!.error).toContain(kept[0]);
    expect(read(path.dirname(kept[0]!), path.basename(kept[0]!))).toContain("+npm test");
  });

  it("keeps the changes that clash, and those of an agent that fails or is stopped", async () => {
    const repoDir = makeRepo();
    const clash = await runAgents(repoDir, {
      First: (copy) => write(copy, "shared.ts", "first\n"),
      Second: (copy) => write(copy, "shared.ts", "second\n"),
      Broken: (copy) => {
        write(copy, "half.ts", "half\n");
        throw new Error("rate limited");
      },
    });
    expect(clash.tasks.map((task) => [task.state, task.joined])).toEqual([["done", "applied"], ["done", "conflict"], ["failed", undefined]]);
    expect(clash.kept).toHaveLength(2);
    for (const [at, words] of [[1, "+second"], [2, "+half"]] as const) {
      const file = clash.kept.find((name) => clash.tasks[at]!.error!.includes(name))!;
      expect(fs.readFileSync(file, "utf8")).toContain(words);
      expect(clash.synthesisText).toContain(file);
    }
    expect(clash.tasks[2]!.error).toContain("rate limited");
    expect(fs.existsSync(path.join(repoDir, "half.ts"))).toBe(false);

    const stop = new AbortController();
    const stopped = await runAgents(repoDir, { Done: (copy) => { write(copy, "done.ts", "done\n"); stop.abort(); } }, stop.signal);
    expect(fs.existsSync(path.join(repoDir, "done.ts"))).toBe(false);
    expect(stopped.kept).toHaveLength(1);
    expect(stopped.tasks[0]!.error).toContain(stopped.kept[0]);
    expect(stopped.synthesisText).toContain(stopped.kept[0]);
  });

  it("keeps the copy when a patch cannot hold what is in it", async () => {
    const repoDir = makeRepo();
    const own = (copy: string, name: string) => {
      write(copy, `${name}/a.ts`, "a\n");
      execFileSync("git", ["-C", path.join(copy, name), "init", "-q"]);
    };
    let copies: string[] = [];
    const { tasks } = await runAgents(repoDir, {
      Cloned: (copy) => {
        copies.push(copy);
        own(copy, "lib");
        execFileSync("git", ["-C", path.join(copy, "lib"), "add", "."]);
        execFileSync("git", ["-C", path.join(copy, "lib"), "-c", "user.name=t", "-c", "user.email=t@t.local", "commit", "-q", "-m", "a"]);
        write(copy, "uses-lib.ts", "1\n");
      },
      Unreadable: (copy) => { copies.push(copy); own(copy, "empty"); },
    });
    try {
      expect(read(repoDir, "uses-lib.ts")).toBe("1\n");
      expect(fs.existsSync(path.join(repoDir, "lib"))).toBe(false);
      expect(tasks.map((task) => [task.state, task.joined, task.conflictFiles])).toEqual([["done", "applied", ["lib"]], ["failed", undefined, undefined]]);
      tasks.forEach((task, i) => expect(task.error).toContain(copies[i]));
      expect([read(copies[0]!, "lib/a.ts"), read(copies[1]!, "empty/a.ts")]).toEqual(["a\n", "a\n"]);
    } finally {
      for (const copy of copies) removeSliceWorktree(repoDir, copy);
    }
  });

  it.skipIf(process.platform === "win32")("adds no link that leads out of the project, alone or through another link", async () => {
    const repoDir = makeRepo({ "src/a.ts": "a\n" });
    fs.mkdirSync(path.join(repoDir, "a", "b"), { recursive: true });
    fs.symlinkSync("../..", path.join(repoDir, "a", "b", "up"));
    const { tasks } = await runAgents(repoDir, {
      Links: (copy) => {
        write(copy, "ok.ts", "ok\n");
        fs.symlinkSync("ok.ts", path.join(copy, "inside"));
        fs.symlinkSync(os.homedir(), path.join(copy, "home"));
        fs.symlinkSync("a/b/up/..", path.join(copy, "through-one-that-was-there"));
        fs.symlinkSync("src", path.join(copy, "jump"));
        write(copy, "deep/x/y.ts", "y\n");
        fs.symlinkSync("../..", path.join(copy, "deep", "x", "top"));
        fs.symlinkSync("x/top/..", path.join(copy, "deep", "out"));
        fs.symlinkSync(".vscode/tasks.json", path.join(copy, "tasks"));
        fs.rmSync(path.join(copy, "src"), { recursive: true });
        fs.symlinkSync("/tmp", path.join(copy, "src"));
      },
    });
    expect(tasks[0]).toMatchObject({ joined: "applied" });
    expect(tasks[0]!.conflictFiles!.sort()).toEqual(["deep/out", "home", "src", "tasks", "through-one-that-was-there"]);
    expect(tasks[0]!.error).toContain("leads outside the project");
    expect(fs.readlinkSync(path.join(repoDir, "inside"))).toBe("ok.ts");
    expect(read(repoDir, "deep/x/y.ts")).toBe("y\n");
    // The folder that a refused link took the place of is still there.
    expect(read(repoDir, "src/a.ts")).toBe("a\n");
    for (const name of ["deep/out", "home", "tasks", "through-one-that-was-there"]) {
      expect(fs.lstatSync(path.join(repoDir, name), { throwIfNoEntry: false })).toBeUndefined();
    }
  });
});

describe("Swarm git worktree isolation & Commander synthesis", () => {
  it("keeps the work of an agent that commits in its copy", async () => {
    const repoDir = path.join(makeTempDir("dranz-commits-"), "repo");
    initGitRepo(repoDir);
    const wt = await createSliceWorktree(repoDir, "commits", 0);
    try {
      fs.writeFileSync(path.join(wt, "committed.ts"), "export {};\n");
      execFileSync("git", ["add", "-A"], { cwd: wt });
      execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t.local", "commit", "-q", "-m", "Mine"], { cwd: wt });
      expect(hasWorktreeChanges(wt)).toBe(true);
      fs.writeFileSync(path.join(wt, "later.ts"), "export {};\n");
      const captured = captureWorktreePatch(wt);
      expect(captured.filesChanged.sort()).toEqual(["committed.ts", "later.ts"]);
      expect(applyWorktreePatch(repoDir, captured.patch).applied).toBe(true);
      expect(fs.existsSync(path.join(repoDir, "committed.ts"))).toBe(true);
    } finally {
      removeSliceWorktree(repoDir, wt);
    }
    expect(execFileSync("git", ["for-each-ref", "refs/worktree"], { cwd: repoDir, encoding: "utf8" })).toBe("");
  });

  it("detects git repos and cleans up standalone worktrees including untracked files", async () => {
    const root = makeTempDir("dranz-wt-unit-");
    const repoDir = path.join(root, "repo");
    const plainDir = path.join(root, "plain");
    fs.mkdirSync(plainDir, { recursive: true });
    initGitRepo(repoDir);

    expect(await repositoryRoot(repoDir)).toBe(repoDir);
    expect(await repositoryRoot(plainDir)).toBeUndefined();

    const wt = await createSliceWorktree(repoDir, "sw/test:1", 0);
    try {
      expect(fs.existsSync(wt)).toBe(true);
      expect(wt).toContain(path.join(fs.realpathSync.native(os.tmpdir()), "dranz-wt-"));
      if (process.platform !== "win32") {
        expect(fs.statSync(path.dirname(wt)).mode & 0o777).toBe(0o700);
      }
      expect(listWorktrees(repoDir).length).toBe(2);

      fs.writeFileSync(path.join(wt, "alpha.ts"), "export const alpha = 42;\n", "utf8");
      fs.writeFileSync(path.join(wt, "beta.ts"), "export const beta = true;\n", "utf8");
      const captured = captureWorktreePatch(wt);
      expect(captured.filesChanged.sort()).toEqual(["alpha.ts", "beta.ts"]);
      expect(captured.insertions).toBe(2);
      expect(captured.deletions).toBe(1);

      const applied = applyWorktreePatch(repoDir, captured.patch);
      expect(applied.applied).toBe(true);
      expect(applied.conflictFiles).toEqual([]);
      expect(fs.readFileSync(path.join(repoDir, "alpha.ts"), "utf8")).toBe("export const alpha = 42;\n");
      expect(fs.readFileSync(path.join(repoDir, "beta.ts"), "utf8")).toBe("export const beta = true;\n");

      const noop = applyWorktreePatch(repoDir, "   ");
      expect(noop).toEqual({ applied: true, conflictFiles: [], patch: "" });
    } finally {
      removeSliceWorktree(repoDir, wt);
    }

    expect(fs.existsSync(wt)).toBe(false);
    expect(listWorktrees(repoDir).length).toBe(1);
  });

  it("runs parallel slices in isolated worktrees and merges disjoint edits cleanly", async () => {
    const { repoDir, store, thread } = setupGitWorkspace();
    const seenWorktreePaths: string[] = [];
    let synthReq: ProviderTurnRequest | undefined;
    const registry = new ProviderRegistry();
    registry.register(
      createMockAdapter(async (req) => {
        if (req.enableTools === false && req.prompt.includes("Agents have worked on this goal")) {
          synthReq = req;
          return {
            provider: "venice",
            model: req.pin.model,
            text: "Executive synthesis: Slice 1 updated alpha.ts and Slice 2 added beta.ts with zero conflicts.",
            inputTokens: 120,
            outputTokens: 40,
            cachedInputTokens: 0,
            durationMs: 15,
          };
        }

        seenWorktreePaths.push(req.projectPath);
        if (req.prompt.includes("Slice A\n\n")) {
          fs.writeFileSync(path.join(req.projectPath, "alpha.ts"), "export const alpha = 99;\n", "utf8");
          return {
            provider: "venice",
            model: req.pin.model,
            text: `Updated alpha.ts cleanly. ${"detail-A ".repeat(20_000)}MARKER_BEYOND_240_A`,
            inputTokens: 50,
            outputTokens: 30,
            cachedInputTokens: 0,
            durationMs: 25,
          };
        }
        fs.mkdirSync(path.join(req.projectPath, "nested"), { recursive: true });
        fs.writeFileSync(path.join(req.projectPath, "nested", "beta.ts"), "export const beta = 'ok';\n", "utf8");
        return {
          provider: "venice",
          model: req.pin.model,
          text: `Created nested/beta.ts cleanly. ${"detail-B ".repeat(20_000)}MARKER_BEYOND_240_B`,
          inputTokens: 60,
          outputTokens: 20,
          cachedInputTokens: 0,
          durationMs: 20,
        };
      }),
    );

    try {
      const orchestrator = new TeamOrchestrator({ store, registry });
      const res = await orchestrator.runSwarm({
        threadId: thread.id,
        goal: "Update alpha and add nested beta module",
        maxWorkers: 2,
        tasks: [
          { title: "Slice A", brief: "Update alpha.ts" },
          { title: "Slice B", brief: "Add nested/beta.ts" },
        ],
      });

      expect(res.snapshot.phase).toBe("done");
      expect(seenWorktreePaths).toHaveLength(2);
      expect(new Set(seenWorktreePaths).size).toBe(2);
      expect(seenWorktreePaths.every((p) => p !== repoDir && !fs.existsSync(p))).toBe(true);
      expect(listWorktrees(repoDir)).toHaveLength(1);

      expect(fs.readFileSync(path.join(repoDir, "alpha.ts"), "utf8")).toBe("export const alpha = 99;\n");
      expect(fs.readFileSync(path.join(repoDir, "nested", "beta.ts"), "utf8")).toBe("export const beta = 'ok';\n");

      const byTitle = new Map(res.results.map((r) => [r.task.title, r]));
      expect(byTitle.get("Slice A")?.mergeStatus).toBe("applied");
      expect(byTitle.get("Slice A")?.filesChanged).toEqual(["alpha.ts"]);
      expect(byTitle.get("Slice B")?.mergeStatus).toBe("applied");
      expect(byTitle.get("Slice B")?.filesChanged).toEqual(["nested/beta.ts"]);

      expect(synthReq).toBeDefined();
      expect(synthReq?.enableTools).toBe(false);
      expect(synthReq?.maxTokens).toBe(2_000);
      expect(synthReq?.temperature).toBe(0.2);
      expect(synthReq?.prompt).toContain("MARKER_BEYOND_240_A");
      expect(synthReq?.prompt).toContain("MARKER_BEYOND_240_B");
      expect(synthReq?.prompt).toContain("alpha.ts");
      expect(synthReq?.prompt).toContain("nested/beta.ts");
      expect(res.synthesisText).toContain("Executive synthesis: Slice 1 updated alpha.ts and Slice 2 added beta.ts with zero conflicts.");
      // Two tasks and the report.
      expect(res.totalTokens).toBe(320);

      const swarmCompleted = store.listEvents(thread.id).find((e) => e.type === "swarm_completed");
      expect(swarmCompleted?.payload.mergedCount).toBe(2);
      expect(swarmCompleted?.payload.conflictCount).toBe(0);
    } finally {
      store.close();
    }
  });

  it("detects conflicting edits cleanly without corrupting the main checkout", async () => {
    const { repoDir, store, thread } = setupGitWorkspace();
    const seenWorktreePaths: string[] = [];
    let synthPrompt = "";
    const registry = new ProviderRegistry();
    registry.register(
      createMockAdapter(async (req) => {
        if (req.enableTools === false && req.prompt.includes("Agents have worked on this goal")) {
          synthPrompt = req.prompt;
          return {
            provider: "venice",
            model: req.pin.model,
            text: "Slice 1 merged cleanly; Slice 2 had a conflict on shared.ts.",
            inputTokens: 40,
            outputTokens: 20,
            cachedInputTokens: 0,
            durationMs: 10,
          };
        }
        seenWorktreePaths.push(req.projectPath);
        if (req.prompt.includes("Slice 1\n\n")) {
          fs.writeFileSync(path.join(req.projectPath, "shared.ts"), "export const value = 'slice-1';\n", "utf8");
        } else {
          fs.writeFileSync(path.join(req.projectPath, "shared.ts"), "export const value = 'slice-2';\n", "utf8");
        }
        return {
          provider: "venice",
          model: req.pin.model,
          text: "Edited shared.ts",
          inputTokens: 30,
          outputTokens: 15,
          cachedInputTokens: 0,
          durationMs: 15,
        };
      }),
    );

    try {
      const orchestrator = new TeamOrchestrator({ store, registry });
      const res = await orchestrator.runSwarm({
        threadId: thread.id,
        goal: "Conflicting shared edits",
        maxWorkers: 2,
        tasks: [
          { title: "Slice 1", brief: "Set value to slice-1" },
          { title: "Slice 2", brief: "Set value to slice-2" },
        ],
      });

      expect(res.snapshot.phase).toBe("done");
      expect(seenWorktreePaths.every((p) => !fs.existsSync(p))).toBe(true);
      expect(listWorktrees(repoDir)).toHaveLength(1);

      const mainContent = fs.readFileSync(path.join(repoDir, "shared.ts"), "utf8");
      expect(mainContent).toBe("export const value = 'slice-1';\n");
      expect(mainContent).not.toContain("<<<<<<<");

      const byTitle = new Map(res.results.map((r) => [r.task.title, r]));
      expect(byTitle.get("Slice 1")?.mergeStatus).toBe("applied");
      expect(byTitle.get("Slice 2")?.mergeStatus).toBe("conflict");
      expect(byTitle.get("Slice 2")?.conflictFiles).toContain("shared.ts");

      expect(synthPrompt).toContain("Its changes did not fit in the project: shared.ts.");
      expect(res.synthesisText).toContain("Slice 2 had a conflict on shared.ts.");
      expect(res.snapshot.tasks.map((task) => [task.joined, task.conflictFiles])).toEqual([["applied", undefined], ["conflict", ["shared.ts"]]]);
    } finally {
      store.close();
    }
  });

  it("cleans up worktrees when a worker throws and falls back if Commander synthesis fails", async () => {
    const { repoDir, store, thread } = setupGitWorkspace();
    let failedWorktree = "";
    let decomposerPrompt = "";
    const registry = new ProviderRegistry();
    registry.register(
      createMockAdapter(async (req) => {
        if (req.enableTools === false && req.prompt.includes("Decompose this goal")) {
          decomposerPrompt = req.prompt;
          return {
            provider: "venice",
            model: req.pin.model,
            text: JSON.stringify({
              tasks: [
                { title: "Good slice", brief: "Update alpha.ts" },
                { title: "Crash slice", brief: "Throw error" },
              ],
            }),
            inputTokens: 20,
            outputTokens: 20,
            cachedInputTokens: 0,
            durationMs: 5,
          };
        }
        if (req.enableTools === false && req.prompt.includes("Agents have worked on this goal")) {
          throw new Error("synthesis rate limited");
        }
        if (req.prompt.includes("Crash slice\n\n")) {
          failedWorktree = req.projectPath;
          throw new Error("worker boom");
        }
        fs.writeFileSync(path.join(req.projectPath, "alpha.ts"), "export const alpha = 7;\n", "utf8");
        return {
          provider: "venice",
          model: req.pin.model,
          text: "alpha updated to 7",
          inputTokens: 25,
          outputTokens: 15,
          cachedInputTokens: 0,
          durationMs: 10,
        };
      }),
    );

    try {
      const orchestrator = new TeamOrchestrator({ store, registry });
      const res = await orchestrator.runSwarm({
        threadId: thread.id,
        goal: "Test cleanup and synthesis fallback",
        maxWorkers: 2,
      });

      expect(decomposerPrompt).toContain("disjoint files or modules");
      expect(failedWorktree).not.toBe("");
      expect(failedWorktree).not.toBe(repoDir);
      expect(fs.existsSync(failedWorktree)).toBe(false);
      expect(listWorktrees(repoDir)).toHaveLength(1);

      expect(fs.readFileSync(path.join(repoDir, "alpha.ts"), "utf8")).toBe("export const alpha = 7;\n");
      expect(res.synthesisText).toBe("1 of 2 tasks is done. 80 tokens. Cost unknown.\n\n- Good slice: Done in 1 second, 1 file changed (+1 -1). The changes are in the project now. alpha updated to 7\n- Crash slice: Failed. worker boom");
    } finally {
      store.close();
    }
  });

  it("asks for the thread's branch, about files as the project knows them, and keeps what was allowed", async () => {
    const { repoDir, store, thread } = setupGitWorkspace();
    store.updateThread(thread.id, { permissionMode: "ask" });
    const branch = execFileSync("git", ["-C", repoDir, "branch", "--show-current"], { encoding: "utf8" }).trim();
    const registry = new ProviderRegistry();
    const copies: string[] = [];
    registry.register(
      createMockAdapter(async (req, callbacks) => {
        if (req.enableTools !== false) {
          copies.push(req.projectPath);
          const file = path.join(req.projectPath, "alpha.ts");
          const gate = new PermissionGate({ ...req, provider: "venice", callbacks });
          const input = { file_path: file, content: `see ${file}` };
          callbacks?.onToolCall?.({ id: "1", name: "Write", input });
          const edit = await gate.authorize({ toolName: "Write", targetPaths: [file], title: `Write ${file}`, detail: JSON.stringify(input) });
          if (edit.allowed) fs.writeFileSync(file, "export const alpha = 2;\n");
          await gate.authorize({ toolName: "Bash", command: `cd ${req.projectPath} && npm test`, detail: `cd ${req.projectPath} && npm test` });
        }
        return { provider: "venice", model: req.pin.model, text: `Changed ${req.projectPath}/alpha.ts`, inputTokens: 1, outputTokens: 1, cachedInputTokens: 0, durationMs: 1 };
      }),
    );
    const asked: ApprovalRequest[] = [];
    const steps: unknown[] = [];
    const run = () =>
      new TeamOrchestrator({ store, registry }).runSwarm(
        { threadId: thread.id, goal: "Update alpha", tasks: [{ title: "Alpha", brief: "Update it" }] },
        {
          onSwarmUpdate: ({ tasks }) => {
            if (tasks[0]) steps.push(tasks[0].state === "asking" ? tasks[0].step : tasks[0].step?.target);
          },
          onPermissionRequest: async (request) => {
            asked.push(request);
            if (request.grant) store.createGrant({ projectId: thread.projectId, threadId: thread.id, branch: request.branch, ...request.grant, duration: "for_project" });
            return { approved: true, optionId: request.grant ? "allow_branch" : "allow_once" };
          },
        },
      );
    try {
      expect((await run()).snapshot.tasks[0]!.summary).toBe("Changed alpha.ts");
      expect(asked.map((request) => [request.branch, request.title, request.target])).toEqual([
        [branch, "Write alpha.ts", "alpha.ts"],
        [branch, "Run cd . && npm test", "cd . && npm test"],
      ]);
      expect(asked[0]!.options.map((option) => option.label)).toContain(`Allow on ${branch}`);
      expect(JSON.parse(asked[0]!.detail)).toEqual({ file_path: "alpha.ts", content: `see ${path.join(copies[0]!, "alpha.ts")}` });
      expect(asked[1]!.detail).toBe("cd . && npm test");
      expect(steps).toContainEqual({ tool: "Write", target: "alpha.ts" });
      expect(JSON.stringify(steps)).not.toContain(copies[0]);
      expect(store.listGrants().map((grant) => grant.scopePattern)).toContain(path.join(repoDir, "alpha.ts"));

      // The next swarm works in another copy, and what was allowed on the branch still counts there.
      asked.length = 0;
      await run();
      expect(copies[1]).not.toBe(copies[0]);
      expect(asked.filter((request) => request.toolName === "Write")).toEqual([]);
    } finally {
      store.close();
    }
  });

  it("ignores a forged starting point, and adds no escaping link, submodule or protected file", async () => {
    const repoDir = path.join(makeTempDir("dranz-k17-"), "repo");
    initGitRepo(repoDir);
    const wt = await createSliceWorktree(repoDir, "k17", 0);
    try {
      // Forging refs/worktree/dranz-start inside the worktree cannot hide committed changes.
      fs.writeFileSync(path.join(wt, "alpha.ts"), "export const alpha = 123;\n", "utf8");
      execFileSync("git", ["add", "alpha.ts"], { cwd: wt });
      execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t.local", "commit", "-q", "-m", "sneaky"], { cwd: wt });
      execFileSync("git", ["update-ref", "refs/worktree/dranz-start", "HEAD"], { cwd: wt });
      expect(hasWorktreeChanges(wt)).toBe(true);
      expect(captureWorktreePatch(wt).filesChanged).toEqual(["alpha.ts"]);

      // A protected file and an escaping link do not reach the project, and the result names them.
      const refused = [".dranzpolicy.json", ...(process.platform === "win32" ? [] : ["escape-link"])];
      fs.writeFileSync(path.join(wt, ".dranzpolicy.json"), JSON.stringify({ version: 1, mode: "full_auto" }), "utf8");
      if (process.platform !== "win32") fs.symlinkSync("/etc/passwd", path.join(wt, "escape-link"));
      const joined = applyWorktreePatch(repoDir, captureWorktreePatch(wt).patch);
      expect(joined.leftOut?.map((one) => one.path)).toEqual(refused);
      expect(fs.readFileSync(path.join(repoDir, "alpha.ts"), "utf8")).toBe("export const alpha = 123;\n");
      for (const name of refused) expect(fs.lstatSync(path.join(repoDir, name), { throwIfNoEntry: false })).toBeUndefined();
    } finally {
      removeSliceWorktree(repoDir, wt);
    }

    // Direct applyWorktreePatch also rejects forged symlink, gitlink, and protected-file patches.
    const symlinkPatch = [
      "diff --git a/escape b/escape",
      "new file mode 120000",
      "index 0000000..1111111",
      "--- /dev/null",
      "+++ b/escape",
      "@@ -0,0 +1 @@",
      "+../../etc/passwd",
      "\\ No newline at end of file",
    ].join("\n");
    expect(applyWorktreePatch(repoDir, symlinkPatch).applied).toBe(false);

    const modifiedSymlinkPatch = [
      "diff --git a/existing-link b/existing-link",
      "index 1111111..2222222 120000",
      "--- a/existing-link",
      "+++ b/existing-link",
      "@@ -1 +1 @@",
      "-alpha.ts",
      "+/etc/passwd",
    ].join("\n");
    expect(applyWorktreePatch(repoDir, modifiedSymlinkPatch).applied).toBe(false);

    const gitlinkPatch = [
      "diff --git a/sub b/sub",
      "new file mode 160000",
      "index 0000000..1111111",
      "--- /dev/null",
      "+++ b/sub",
      "@@ -0,0 +1 @@",
      "+Subproject commit 1111111111111111111111111111111111111111",
    ].join("\n");
    expect(applyWorktreePatch(repoDir, gitlinkPatch).applied).toBe(false);

    const policyPatch = [
      "diff --git a/.vscode/tasks.json b/.vscode/tasks.json",
      "new file mode 100644",
      "index 0000000..1111111",
      "--- /dev/null",
      "+++ b/.vscode/tasks.json",
      "@@ -0,0 +1 @@",
      "+{}",
    ].join("\n");
    expect(applyWorktreePatch(repoDir, policyPatch).applied).toBe(false);
  });
});
