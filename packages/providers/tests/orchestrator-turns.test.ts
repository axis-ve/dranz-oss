import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DranzStore, goalFromEvents, TAKE_OVER } from "@dranz-oss/handoff";
import {
  createModelPin,
  ProviderError,
  type ProviderAdapter,
  type ProviderCapabilities,
  type ProviderTurnCallbacks,
  type ProviderTurnRequest,
  type ProviderTurnResult,
} from "@dranz-oss/protocol";
import { PermissionGate, ProviderRegistry, TeamOrchestrator } from "@dranz-oss/providers";

const cleanup: Array<() => void> = [];
afterEach(() => {
  while (cleanup.length > 0) cleanup.pop()!();
});

const capabilities: ProviderCapabilities = {
  streaming: true,
  vision: false,
  tools: true,
  mcp: false,
  sessions: false,
  maxContextTokens: 64_000,
  billingKind: "local",
};

type Turn = (req: ProviderTurnRequest, cb: ProviderTurnCallbacks) => Promise<Partial<ProviderTurnResult>> | Partial<ProviderTurnResult>;

function setup(
  turn: Turn,
  opts: {
    worktree?: boolean;
    sessions?: boolean;
    extraStaticPrefix?: string | ((context: { projectPath: string; folder: string; threadId: string }) => string | undefined);
  } = {},
) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "dranz-turns-")));
  const repo = path.join(dir, "repo");
  const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, stdio: "ignore" });
  fs.mkdirSync(repo);
  fs.writeFileSync(path.join(repo, "app.ts"), "export const a = 1;\n");
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "test@example.com");
  git(repo, "config", "user.name", "Test");
  git(repo, "add", ".");
  git(repo, "commit", "-q", "-m", "first");
  const worktree = path.join(dir, "side");
  git(repo, "worktree", "add", "-q", "-b", "side", worktree);

  const store = new DranzStore(path.join(dir, "store.sqlite"));
  const project = store.createProject({ name: "demo", path: repo });
  const thread = store.createThread({
    projectId: project.id,
    title: "t",
    activeProvider: "ollama",
    activeModel: "local-model",
    permissionMode: "full_auto",
  });
  const requests: ProviderTurnRequest[] = [];
  const adapter: ProviderAdapter = {
    id: "ollama",
    label: "Local",
    capabilities: { ...capabilities, sessions: opts.sessions ?? false },
    probe: async () => ({ id: "ollama", label: "Local", available: true, billingKind: "local", capabilities, models: [] }),
    runTurn: async (req, cb = {}) => {
      requests.push(req);
      return {
        provider: "ollama",
        model: req.pin.model,
        text: "done",
        inputTokens: 1,
        outputTokens: 1,
        cachedInputTokens: 0,
        durationMs: 1,
        ...(await turn(req, cb)),
      };
    },
  };
  const registry = new ProviderRegistry();
  registry.register(adapter);
  const orchestrator = new TeamOrchestrator({
    store,
    registry,
    ...(opts.worktree ? { workingFolderFor: (t) => (t.id === thread.id ? worktree : undefined) } : {}),
    ...(opts.extraStaticPrefix !== undefined ? { extraStaticPrefix: opts.extraStaticPrefix } : {}),
  });
  cleanup.push(() => {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { dir, repo, worktree, store, project, thread, requests, orchestrator };
}

describe("a thread with its own working folder", () => {
  it("runs a message there, on that folder's branch and with that branch's grants", async () => {
    const t = setup(() => ({}), { worktree: true });
    for (const branch of ["main", "side"]) {
      t.store.createGrant({
        projectId: t.project.id,
        branch,
        toolKind: "shell",
        scopePattern: `on-${branch}`,
        duration: "for_project",
      });
    }
    await t.orchestrator.sendMessage({ threadId: t.thread.id, text: "hi" });
    const [req] = t.requests;
    expect(req!.projectPath).toBe(t.worktree);
    expect(req!.branch).toBe("side");
    expect(req!.grants!.map((g) => g.scopePattern)).toEqual(["on-side"]);
    expect(req!.systemPrompt).toContain(t.worktree);
    expect(req!.turnContext).toContain("`side`");
  });

  it("delegates and hands off there, even when the caller names the project's own folder", async () => {
    const t = setup(() => ({}), { worktree: true });
    const { packet } = await t.orchestrator.delegate({
      threadId: t.thread.id,
      projectId: t.project.id,
      projectPath: t.repo,
      sourceProvider: "ollama",
      sourceModel: "local-model",
      target: createModelPin("ollama", "local-model"),
      goal: "look",
    });
    expect(packet.checkout.branch).toBe("side");
    const handed = await t.orchestrator.handoff({
      threadId: t.thread.id,
      targetProvider: "ollama",
      targetModel: "local-model",
      goal: "go on",
      runOpeningTurn: true,
    });
    expect(handed.packet.checkout.branch).toBe("side");
    expect(t.requests.map((r) => [r.projectPath, r.branch])).toEqual([
      [t.worktree, "side"],
      [t.worktree, "side"],
    ]);
  });

  it("hands over what is open now when the person says nothing, and not what the thread began with", async () => {
    const t = setup(() => ({ text: "ok" }));
    const say = (text: string) => t.store.appendEvent({ threadId: t.thread.id, type: "user_message", payload: { text, artifactIds: [] } });
    say("Which investor would fund this?");
    say("Different topic: fix the opening hours.");
    const { packet } = await t.orchestrator.handoff({ threadId: t.thread.id, targetProvider: "ollama", targetModel: "local-model", goal: "", runOpeningTurn: true });
    expect(packet.request).toBe(TAKE_OVER);
    const sent = JSON.stringify(t.requests.at(-1));
    expect(sent).toContain("Take over from here");
    expect(sent).not.toContain("### Goal");
    // The next handoff still knows what the thread is about.
    expect(goalFromEvents(t.store.listEvents(t.thread.id))).toBe("Which investor would fund this?");
  });

  it("refines a prompt there", async () => {
    const t = setup(() => ({ text: '{"refinedPrompt":"x"}' }), { worktree: true });
    await t.orchestrator.refinePrompt({ threadId: t.thread.id, draft: "x" });
    expect(t.requests[0]!.projectPath).toBe(t.worktree);
    expect(t.requests[0]!.branch).toBe("side");
  });

  it("lets no agent act while it only refines, also in a thread with full access", async () => {
    let answer: unknown;
    const t = setup(async (_, cb) => {
      answer = await cb.onPermissionRequest?.({ toolName: "execute", command: "npm run build" } as never);
      return { text: '{"refinedPrompt":"x"}' };
    });
    await t.orchestrator.refinePrompt({ threadId: t.thread.id, draft: "run the build" });
    expect(answer).toMatchObject({ approved: false });
    expect(t.requests[0]).toMatchObject({ enableTools: false, permissionMode: "ask", mcpServers: [] });
  });

  it("starts swarm slices from it and merges their work back into it", async () => {
    const t = setup(
      (req) => {
        if (req.enableTools !== false) fs.writeFileSync(path.join(req.projectPath, "new.ts"), "export {};\n");
        return {};
      },
      { worktree: true },
    );
    fs.writeFileSync(path.join(t.worktree, "only-side.ts"), "export {};\n");
    execFileSync("git", ["add", "."], { cwd: t.worktree });
    execFileSync("git", ["commit", "-q", "-m", "side work"], { cwd: t.worktree });
    let sawSideWork = false;
    const inner = t.orchestrator.delegate.bind(t.orchestrator);
    t.orchestrator.delegate = async (req, cb) => {
      sawSideWork = fs.existsSync(path.join(req.projectPath!, "only-side.ts"));
      return inner(req, cb);
    };
    const run = await t.orchestrator.runSwarm({
      threadId: t.thread.id,
      goal: "add a file",
      tasks: [{ title: "one", brief: "write new.ts" }],
    });
    expect(run.results[0]!.mergeStatus).toBe("applied");
    expect(sawSideWork).toBe(true);
    expect(fs.existsSync(path.join(t.worktree, "new.ts"))).toBe(true);
    expect(fs.existsSync(path.join(t.repo, "new.ts"))).toBe(false);
  });

  it("asks in Auto before touching the main checkout, and obeys the project's own policy file in Full access too", async () => {
    const t = setup(() => ({}), { worktree: true });
    // Never committed, so the worktree has no copy of it.
    fs.writeFileSync(
      path.join(t.repo, ".dranzpolicy.json"),
      JSON.stringify({ denyPatterns: ["make deploy*"] }),
    );
    await t.orchestrator.sendMessage({ threadId: t.thread.id, text: "hi" });
    for (const permissionMode of ["scoped_auto", "full_auto"] as const) {
      const gate = new PermissionGate({ ...t.requests[0]!, permissionMode, provider: "ollama" });
      const edit = (file: string) => gate.evaluate({ toolName: "write_file", targetPaths: [file] }).decision;
      expect(edit(path.join(t.worktree, "app.ts"))).toBe("allow");
      expect(edit(path.join(t.repo, "app.ts"))).toBe(permissionMode === "full_auto" ? "allow" : "ask");
      expect(gate.evaluate({ toolName: "shell", command: "make deploy" }).decision).toBe("deny");
    }
  });

  it("says so when the folder is gone instead of quietly using the main checkout", async () => {
    const t = setup(() => ({}), { worktree: true });
    fs.rmSync(t.worktree, { recursive: true });
    await expect(t.orchestrator.sendMessage({ threadId: t.thread.id, text: "hi" })).rejects.toThrow(/working folder/i);
    expect(t.requests).toHaveLength(0);
  });
});

describe("a turn that does not finish", () => {
  const lastReply = (t: ReturnType<typeof setup>) =>
    t.store.listEvents(t.thread.id).filter((e) => e.type === "assistant_message").at(-1)?.payload;

  it("keeps the text that arrived before the person stopped it", async () => {
    const stop = new AbortController();
    const t = setup((_req, cb) => {
      cb.onDelta?.("Half an ");
      cb.onDelta?.("answer");
      stop.abort();
      throw new ProviderError("aborted", { code: "aborted", provider: "ollama", retryable: false });
    });
    await expect(
      t.orchestrator.sendMessage({ threadId: t.thread.id, text: "hi", signal: stop.signal }),
    ).rejects.toThrow("aborted");
    expect(lastReply(t)).toMatchObject({ text: "Half an answer", stopReason: "cancelled" });
  });

  it("keeps it when the provider fails, in a message and in a handoff's opening turn", async () => {
    const t = setup((_req, cb) => {
      cb.onDelta?.("Partial");
      throw new Error("connection lost");
    });
    await expect(t.orchestrator.sendMessage({ threadId: t.thread.id, text: "hi" })).rejects.toThrow("connection lost");
    expect(lastReply(t)).toMatchObject({ text: "Partial", stopReason: "error" });
    await expect(
      t.orchestrator.handoff({
        threadId: t.thread.id,
        targetProvider: "ollama",
        targetModel: "other",
        goal: "go",
        runOpeningTurn: true,
      }),
    ).rejects.toThrow("connection lost");
    expect(t.store.listEvents(t.thread.id).at(-1)).toMatchObject({
      type: "assistant_message",
      model: "other",
      payload: { text: "Partial", stopReason: "error" },
    });
  });

  it("stores nothing when no text arrived", async () => {
    const t = setup(() => {
      throw new Error("refused");
    });
    await expect(t.orchestrator.sendMessage({ threadId: t.thread.id, text: "hi" })).rejects.toThrow("refused");
    expect(lastReply(t)).toBeUndefined();
  });
});

describe("handoff", () => {
  it("says when the thread has moved, before the opening turn, and keeps the new session", async () => {
    const order: string[] = [];
    const t = setup(() => (order.push("turn"), { sessionId: "new-session" }), { sessions: true });
    const handOff = (runOpeningTurn: boolean) =>
      t.orchestrator.handoff(
        { threadId: t.thread.id, targetProvider: "ollama", targetModel: "other", goal: "go", runOpeningTurn },
        {
          onHandoffApplied: (packet) => {
            expect(t.store.listEvents(t.thread.id).at(-1)).toMatchObject({ type: "handoff_applied", payload: { packetId: packet.packetId } });
            expect(t.store.getThread(t.thread.id)!.activeModel).toBe("other");
            order.push("applied");
          },
        },
      );
    await handOff(true);
    expect(order).toEqual(["applied", "turn"]);
    expect(t.store.getProviderSession(t.thread.id, "ollama")).toBe("new-session");
    await handOff(false);
    expect(order).toEqual(["applied", "turn", "applied"]);
  });
});

it("tells an agent that keeps its own session when undone changes are back", async () => {
  const t = setup(() => ({ sessionId: "s" }), { sessions: true });
  const now = () => new Date().toISOString();
  const pause = () => new Promise((resolve) => setTimeout(resolve, 5));
  const goBack = (createdAt: string) => t.store.appendEvent({ threadId: t.thread.id, type: "checkpoint_reverted", payload: { checkpoint: { createdAt }, revertedFiles: 1, removedFiles: 0 } });
  const start = now();
  await pause();
  await t.orchestrator.sendMessage({ threadId: t.thread.id, text: "Change it" });
  await pause();
  const beforeGoingBack = now();
  goBack(start);
  await pause();
  goBack(beforeGoingBack);
  const { telemetry } = await t.orchestrator.sendMessage({ threadId: t.thread.id, text: "Go on" });
  const { sessionId, history } = t.requests.at(-1)!;
  expect(sessionId).toBe("s");
  expect(history!.map((h) => h.role)).toEqual(["user"]);
  expect(history![0]!.content).toMatch(/undid file changes[^]*brought back file changes they had undone/);
  expect(history![0]!.content).not.toContain("Change it");
  expect(telemetry.quarantinedTurns).toBe(0);
});

it("tells an agent that keeps its own session what a swarm did since", async () => {
  const t = setup((req) => ({ sessionId: "s", text: req.prompt.startsWith("Agents have worked") ? "Both parts are in." : "Done." }), { sessions: true });
  await t.orchestrator.sendMessage({ threadId: t.thread.id, text: "Start" });
  const long = `Do the first part. ${"Mind this. ".repeat(120)}And end with this.`;
  await t.orchestrator.runSwarm({ threadId: t.thread.id, goal: "Add search and sort", useWorktrees: false, tasks: [{ title: "One", brief: long }, { title: "Two", brief: "Do the second." }] });
  expect(t.requests.some((req) => req.prompt.includes("And end with this."))).toBe(true);
  expect(t.store.listEvents(t.thread.id).filter((e) => e.type === "user_message").map((e) => e.payload.text)).toEqual(["Start", "Add search and sort"]);

  await t.orchestrator.sendMessage({ threadId: t.thread.id, text: "Go on" });
  const { sessionId, history } = t.requests.at(-1)!;
  expect(sessionId).toBe("s");
  const told = history!.map((h) => h.content).join("\n");
  expect(told).toContain("Add search and sort");
  expect(told).toContain("Both parts are in.");
  expect(told).not.toContain("Start");
});

describe("where a thread's commands run", () => {
  it("is the default the app gives, until the thread has chosen", () => {
    const store = new DranzStore(":memory:");
    cleanup.push(() => store.close());
    const project = store.createProject({ name: "p", path: os.tmpdir() });
    const thread = store.createThread({ projectId: project.id, title: "t", activeProvider: "ollama", activeModel: "m" });
    const registry = new ProviderRegistry();
    expect(new TeamOrchestrator({ store, registry }).computerFor(thread)).toEqual({});
    const app = new TeamOrchestrator({ store, registry, defaultComputer: "seatbelt" });
    expect(app.computerFor(thread)).toEqual({ computer: { kind: "seatbelt" } });
    expect(app.computerFor({ ...thread, computerKind: "host" })).toEqual({ computer: { kind: "host" } });
    expect(app.computerFor({ ...thread, computerKind: "codespace", computerId: "c1" })).toEqual({ computer: { kind: "codespace", id: "c1" } });
  });
});

describe("dynamic extraStaticPrefix", () => {
  it("resolves per-project standing instructions with both projectPath and worktree folder", async () => {
    let activeSkill = "Follow project skill v1.";
    const seen: Array<{ projectPath: string; folder: string; threadId: string }> = [];
    const t = setup(() => ({}), {
      worktree: true,
      extraStaticPrefix: (ctx) => {
        seen.push(ctx);
        return activeSkill;
      },
    });
    await t.orchestrator.sendMessage({ threadId: t.thread.id, text: "first" });
    expect(seen[0]).toEqual({ projectPath: t.repo, folder: t.worktree, threadId: t.thread.id });
    expect(t.requests[0]!.systemPrompt).toContain("Follow project skill v1.");

    activeSkill = "Follow project skill v2.";
    await t.orchestrator.sendMessage({ threadId: t.thread.id, text: "second" });
    expect(t.requests[1]!.systemPrompt).toContain("Follow project skill v2.");
    expect(t.requests[1]!.systemPrompt).not.toContain("Follow project skill v1.");
  });
});
