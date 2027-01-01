import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DranzStore } from "@dranz-oss/handoff";
import type {
  ProviderAdapter,
  ProviderCapabilities,
  ProviderStatus,
  ProviderTurnCallbacks,
  ProviderTurnRequest,
  ProviderTurnResult,
  SwarmSnapshot,
} from "@dranz-oss/protocol";
import { z } from "zod";
import { ProviderRegistry, TeamOrchestrator } from "@dranz-oss/providers";
import { extractFirstJsonObject, parseJsonWithSchema } from "../src/json-reply.js";

const tmpDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
  }
});

function createMockAdapter(
  handler: (req: ProviderTurnRequest, cb: ProviderTurnCallbacks) => Promise<ProviderTurnResult>,
  overrides?: { id?: ProviderAdapter["id"]; billingKind?: ProviderCapabilities["billingKind"] },
): ProviderAdapter {
  const id = overrides?.id ?? "venice";
  const billingKind = overrides?.billingKind ?? "api_metered";
  const capabilities: ProviderCapabilities = {
    streaming: true,
    vision: false,
    tools: true,
    mcp: false,
    sessions: false,
    maxContextTokens: 64_000,
    billingKind,
  };
  return {
    id,
    label: `Mock ${id}`,
    capabilities,
    async probe(): Promise<ProviderStatus> {
      return {
        id,
        label: `Mock ${id}`,
        available: true,
        billingKind,
        capabilities,
        models: [{ id: "mock-model", label: "Mock Model" }],
      };
    },
    runTurn: (req, cb = {}) => handler(req, cb),
  };
}

function setupWorkspace() {
  const dir = makeTempDir("dranz-commander-");
  const store = new DranzStore(path.join(dir, "dranz.sqlite"));
  const projA = store.createProject({ name: "alpha", path: path.join(dir, "alpha") });
  const projB = store.createProject({ name: "beta", path: path.join(dir, "beta") });
  fs.mkdirSync(projA.path, { recursive: true });
  fs.mkdirSync(projB.path, { recursive: true });
  const thread = store.createThread({
    projectId: projA.id,
    title: "Main thread",
    activeProvider: "venice",
    activeModel: "llama-3.3-70b",
    permissionMode: "ask",
    privacyTier: "team_subscriptions",
  });
  return { dir, store, projA, projB, thread };
}

describe("rewriting a prompt and running a swarm", () => {
  it("refines prompts from fenced JSON and falls back cleanly on plain prose", async () => {
    const { store, thread } = setupWorkspace();
    let mode: "json" | "prose" = "json";
    const registry = new ProviderRegistry();
    registry.register(
      createMockAdapter(async (req) => ({
        provider: "venice",
        model: req.pin.model,
        text:
          mode === "json"
            ? 'Here you go:\n```json\n{"refined":"Ship OAuth login with PKCE and tests.","summary":"Added PKCE & test scope","suggestedWorkers":3,"suggestedTasks":[{"title":"Auth flow","brief":"Implement PKCE"},{"title":"Tests","brief":"Add unit tests"}]}\n```'
            : "Refine by clarifying scope, target branch, and acceptance criteria.",
        inputTokens: 60,
        outputTokens: 40,
        cachedInputTokens: 0,
        durationMs: 10,
      })),
    );

    try {
      const orchestrator = new TeamOrchestrator({ store, registry });
      const refined = await orchestrator.refinePrompt({
        threadId: thread.id,
        draft: "add oauth login",
        intent: "ship safely",
      });
      expect(refined.refined).toBe("Ship OAuth login with PKCE and tests.");
      expect(refined.summary).toBe("Added PKCE & test scope");
      expect(refined.suggestedWorkers).toBe(3);
      expect(refined.suggestedTasks).toHaveLength(2);

      mode = "prose";
      const fallback = await orchestrator.refinePrompt({
        threadId: thread.id,
        draft: "tidy repo",
      });
      expect(fallback.refined).toContain("Refine by clarifying scope");
      expect(fallback.suggestedWorkers).toBe(2);
      expect(fallback.suggestedTasks).toEqual([]);
    } finally {
      store.close();
    }
  });

  it("runs bounded parallel swarm slices, emits lifecycle snapshots, and records synthesis", async () => {
    const { store, thread } = setupWorkspace();
    let inFlight = 0;
    let maxObserved = 0;
    const registry = new ProviderRegistry();
    registry.register(
      createMockAdapter(async (req, cb) => {
        inFlight++;
        maxObserved = Math.max(maxObserved, inFlight);
        cb.onDelta?.("working on slice...");
        await new Promise((r) => setTimeout(r, 300));
        inFlight--;
        return {
          provider: "venice",
          model: req.pin.model,
          text: `Done: ${req.prompt.slice(0, 60)}`,
          inputTokens: 80,
          outputTokens: 40,
          cachedInputTokens: 0,
          durationMs: 35,
        };
      }),
    );

    try {
      const orchestrator = new TeamOrchestrator({ store, registry });
      const snapshots: SwarmSnapshot[] = [];
      const res = await orchestrator.runSwarm(
        {
          threadId: thread.id,
          goal: "Build metrics dashboard",
          maxWorkers: 2,
          tasks: [
            { title: "Schema", brief: "Define metrics schema" },
            { title: "API", brief: "Expose metrics route" },
            { title: "UI", brief: "Render metrics cards" },
            { title: "Verify", brief: "Add smoke tests" },
          ],
        },
        { onSwarmUpdate: (snap) => snapshots.push(snap) },
      );

      expect(maxObserved).toBeLessThanOrEqual(2);
      expect(maxObserved).toBe(2);
      expect(res.results.every((r) => r.ok)).toBe(true);
      // Four tasks and the report at the end, 120 each.
      expect(res.totalTokens).toBe(600);
      expect(res.snapshot).toMatchObject({ phase: "done", tokens: 600, goal: "Build metrics dashboard" });
      expect(res.snapshot.tasks.map((task) => [task.title, task.state])).toEqual([["Schema", "done"], ["API", "done"], ["UI", "done"], ["Verify", "done"]]);
      expect(res.snapshot.tasks[0]).toMatchObject({ provider: "venice", tokens: 120, sharedFolder: true });
      expect(res.snapshot.tasks[0]!.activity.reduce((sum, n) => sum + n, 0)).toBe(5);
      expect(snapshots.map((s) => s.phase).filter((phase, i, all) => phase !== all[i - 1])).toEqual(["planning", "working", "joining", "done"]);
      expect(snapshots.every((s) => s.tasks.filter((task) => task.state === "working").length <= 2)).toBe(true);
      expect(snapshots.some((s) => s.tasks.filter((task) => task.state === "waiting").length === 2)).toBe(true);

      const events = store.listEvents(thread.id);
      expect(events.some((e) => e.type === "swarm_started")).toBe(true);
      expect(events.some((e) => e.type === "swarm_completed")).toBe(true);
      expect(events.some((e) => e.type === "assistant_message" && String(e.payload.text).includes("All 4 tasks are done. 600 tokens."))).toBe(true);
      expect(store.search("tasks are done", { threadId: thread.id }).length).toBeGreaterThan(0);
    } finally {
      store.close();
    }
  });

  it("says which tool each task uses and when one waits for a person", async () => {
    const { store, thread } = setupWorkspace();
    const registry = new ProviderRegistry();
    registry.register(
      createMockAdapter(async (req, cb) => {
        cb.onToolCall?.({ id: "1", name: "Read", input: { file_path: "src/a.ts" } });
        cb.onToolResult?.({ id: "1", name: "Read", output: "" });
        const answer = await cb.onPermissionRequest?.({ id: "p", threadId: thread.id, projectPath: "", branch: "", provider: "venice", toolName: "bash", title: "Run", detail: "pnpm test", options: [] });
        return { provider: "venice", model: req.pin.model, text: String(answer?.approved), inputTokens: 1, outputTokens: 1, cachedInputTokens: 0, durationMs: 1 };
      }),
    );
    try {
      const orchestrator = new TeamOrchestrator({ store, registry });
      const seen: SwarmSnapshot[] = [];
      const ask = vi.fn(async () => ({ approved: true }));
      const res = await orchestrator.runSwarm(
        { threadId: thread.id, goal: "Check it", tasks: [{ title: "Check", brief: "Run the tests" }] },
        { onSwarmUpdate: (snap) => seen.push(snap), onPermissionRequest: ask },
      );
      expect(ask).toHaveBeenCalledWith(expect.objectContaining({ detail: "pnpm test", task: "Check" }), undefined);
      const asking = seen.findIndex((s) => s.tasks[0]?.state === "asking");
      expect(seen[asking]!.tasks[0]!.step).toEqual({ tool: "bash", target: "pnpm test" });
      expect(seen[asking + 1]!.tasks[0]).toMatchObject({ state: "working", step: { tool: "Read", target: "src/a.ts", finished: true } });
      expect(res.snapshot.tasks[0]).toMatchObject({ state: "done", summary: "true" });
    } finally {
      store.close();
    }
  });

  it.each([
    [{ detail: JSON.stringify({ file_path: "src/a.ts", content: "x" }, null, 2) }, "src/a.ts"],
    [{ detail: JSON.stringify({ url: "https://example.com" }) }, "https://example.com"],
    [{ detail: "Read the plan", target: "plan.md" }, "plan.md"],
  ])("names what a waiting task asks about, not the tool's raw input: %j", async (request, target) => {
    const { store, thread } = setupWorkspace();
    const registry = new ProviderRegistry();
    registry.register(
      createMockAdapter(async (req, cb) => {
        await cb.onPermissionRequest?.({ id: "p", threadId: thread.id, projectPath: "", branch: "", provider: "venice", toolName: "Write", title: "Write", options: [], ...request });
        return { provider: "venice", model: req.pin.model, text: "ok", inputTokens: 1, outputTokens: 1, cachedInputTokens: 0, durationMs: 1 };
      }),
    );
    const seen: unknown[] = [];
    await new TeamOrchestrator({ store, registry }).runSwarm(
      { threadId: thread.id, goal: "Write it", tasks: [{ title: "Write", brief: "Write it" }] },
      { onSwarmUpdate: ({ tasks }) => tasks[0]?.state === "asking" && seen.push(tasks[0].step), onPermissionRequest: async () => ({ approved: true }) },
    );
    expect(seen).toEqual([{ tool: "Write", target }]);
    store.close();
  });

  it.each([[0.000002, "Cost: under $0.01."], [0.21, "Cost: $0.42."], [620.25, "Cost: $1,240.50."]])("writes the cost of two tasks at %d dollars each in words", async (each, sentence) => {
    const { store, thread } = setupWorkspace();
    const registry = new ProviderRegistry();
    registry.register(createMockAdapter(async (req) => ({ provider: "venice", model: req.pin.model, text: "", inputTokens: 1, outputTokens: 1, cachedInputTokens: 0, durationMs: 1 })));
    const team = new TeamOrchestrator({ store, registry });
    const delegate = team.delegate.bind(team), runToolless = team.runToolless.bind(team);
    team.delegate = (task, { onSpent, ...callbacks } = {}) => delegate(task, { ...callbacks, onSpent: (usage) => onSpent?.({ ...usage, estimatedCostUsd: each }) });
    team.runToolless = (adapter, turn, { onSpent, ...callbacks } = {}) => runToolless(adapter, turn, { ...callbacks, onSpent: (usage) => onSpent?.({ ...usage, estimatedCostUsd: 0 }) });
    const { synthesisText } = await team.runSwarm({ threadId: thread.id, goal: "Two", tasks: [{ title: "A", brief: "a" }, { title: "B", brief: "b" }] });
    expect(synthesisText).toContain(`Both tasks are done. 6 tokens. ${sentence}`);
    store.close();
  });

  it("cancels swarm cleanly via AbortSignal without launching queued slices", async () => {
    const { store, thread } = setupWorkspace();
    let startedCount = 0;
    const controller = new AbortController();
    const registry = new ProviderRegistry();
    registry.register(
      createMockAdapter(async (req) => {
        startedCount++;
        if (startedCount === 2) setTimeout(() => controller.abort(), 5);
        await new Promise((_, reject) => req.signal?.addEventListener("abort", () => reject(new Error("Turn aborted")), { once: true }));
        return {
          provider: "venice",
          model: req.pin.model,
          text: "Should not finish",
          inputTokens: 10,
          outputTokens: 10,
          cachedInputTokens: 0,
          durationMs: 200,
        };
      }),
    );

    try {
      const orchestrator = new TeamOrchestrator({ store, registry });
      const res = await orchestrator.runSwarm({
        threadId: thread.id,
        goal: "Long swarm run",
        maxWorkers: 2,
        tasks: [
          { title: "Slice 1", brief: "Work 1" },
          { title: "Slice 2", brief: "Work 2" },
          { title: "Slice 3", brief: "Work 3" },
          { title: "Slice 4", brief: "Work 4" },
        ],
        signal: controller.signal,
      });

      expect(startedCount).toBe(2);
      expect(res.snapshot.phase).toBe("stopped");
      expect(res.snapshot.tasks.map((task) => [task.state, task.startedAt !== undefined])).toEqual([["stopped", true], ["stopped", true], ["stopped", false], ["stopped", false]]);
      expect(res.synthesisText).toBe("The swarm was stopped. No task was finished. 0 tokens. Cost: $0.00.\n\n- Slice 1: Stopped.\n- Slice 2: Stopped.\n- Slice 3: Not started.\n- Slice 4: Not started.");
      const events = store.listEvents(thread.id);
      expect(events.some((e) => e.type === "swarm_failed")).toBe(true);
    } finally {
      store.close();
    }
  });

  it("extracts and validates JSON objects from a reply", () => {
    const schema = z.object({
      refined: z.string(),
      suggestedWorkers: z.number().int().min(1).max(8),
    });

    expect(extractFirstJsonObject('{"a":1}')).toBe('{"a":1}');
    expect(extractFirstJsonObject('```json\n{"a": 2}\n```')).toBe('{"a": 2}');
    expect(extractFirstJsonObject('Intro {"a": 3} trailing')).toBe('{"a": 3}');
    expect(extractFirstJsonObject("[1,2,3]")).toBeUndefined();
    expect(extractFirstJsonObject("no json here")).toBeUndefined();
    expect(extractFirstJsonObject("{bad json")).toBeUndefined();

    expect(
      parseJsonWithSchema('Here:\n```json\n{"refined":"Ship it","suggestedWorkers":3}\n```', schema),
    ).toEqual({ refined: "Ship it", suggestedWorkers: 3 });
    expect(parseJsonWithSchema('{"refined":123,"suggestedWorkers":3}', schema)).toBeUndefined();
    expect(parseJsonWithSchema('{"refined":"Bad","suggestedWorkers":99}', schema)).toBeUndefined();
  });
});
