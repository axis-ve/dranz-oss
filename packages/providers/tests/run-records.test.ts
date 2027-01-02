import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createModelPin, ProviderError, type ProviderAdapter, type ProviderTurnCallbacks, type ProviderTurnRequest, type ProviderTurnResult } from "@dranz-oss/protocol";
import { DranzStore } from "@dranz-oss/handoff";
import { PermissionGate, ProviderRegistry, TeamOrchestrator } from "@dranz-oss/providers";
import { howRunFailed } from "../src/run-outcome.js";

type Turn = (req: ProviderTurnRequest, callbacks: ProviderTurnCallbacks) => Promise<ProviderTurnResult>;
const good: Turn = async (req) => ({ provider: "ollama", model: req.pin.model, text: "ok", inputTokens: 1, outputTokens: 1, cachedInputTokens: 0, durationMs: 5 });

const stores: DranzStore[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});

function setup(sessions = false) {
  const store = new DranzStore(":memory:");
  stores.push(store);
  const project = store.createProject({ name: "Shop", path: os.tmpdir() });
  const thread = store.createThread({ projectId: project.id, title: "Work", activeProvider: "ollama", activeModel: "small" });
  const registry = new ProviderRegistry();
  const adapter = {
    id: "ollama",
    label: "Ollama",
    capabilities: { streaming: true, vision: false, tools: false, mcp: false, sessions, maxContextTokens: 1000, billingKind: "local_free" },
    turn: good,
    runTurn: (req: ProviderTurnRequest, callbacks: ProviderTurnCallbacks = {}) => adapter.turn(req, callbacks),
  };
  registry.register(adapter as unknown as ProviderAdapter);
  const team = new TeamOrchestrator({ store, registry });
  const send = (signal?: AbortSignal) => team.sendMessage({ threadId: thread.id, text: "Hi", signal });
  const runs = () => store.db.prepare("SELECT kind, result, reason FROM runs ORDER BY rowid").all().map((row) => ({ ...row }));
  return { store, project, thread, team, adapter, send, runs };
}

/** A turn that puts these actions to the real gate. */
const asking = (answer: boolean, ...actions: Array<{ toolName: string; command?: string; targetPaths?: string[] }>): Turn => async (req, callbacks) => {
  const gate = new PermissionGate({ ...req, provider: "ollama", callbacks: { ...callbacks, onPermissionRequest: async () => ({ approved: answer }) } });
  for (const action of actions) await gate.authorize(action);
  return good(req, callbacks);
};

describe("run records", () => {
  it("records finished, failed, stopped and blocked runs, and passes errors on", async () => {
    const { store, adapter, send } = setup();
    await send();
    adapter.turn = async () => { throw new Error("The agent crashed"); };
    await expect(send()).rejects.toThrow("The agent crashed");
    adapter.turn = async () => { throw new ProviderError("Sign in first", { code: "auth_failed", provider: "ollama" }); };
    await expect(send()).rejects.toThrow("Sign in first");
    const stop = new AbortController();
    adapter.turn = async (req, callbacks) => { stop.abort(); return good(req, callbacks); };
    await send(stop.signal);
    expect(store.getReportCard().models).toMatchObject([{ provider: "ollama", model: "small", runs: 3, kept: 1, failed: 1, stopped: 1, blocked: 1 }]);
  });

  it("records a message once when its session was gone and it had to be sent again", async () => {
    const { store, thread, adapter, send, runs } = setup(true);
    store.setProviderSession(thread.id, "ollama", "old");
    adapter.turn = async (req, callbacks) => {
      if (req.sessionId) throw new ProviderError("No such session", { code: "session_missing", provider: "ollama" });
      return good(req, callbacks);
    };
    await send();
    expect(runs()).toEqual([{ kind: "message", result: "finished", reason: null }]);
  });

  it("records delegated work, an opening turn, and each task of a swarm once", async () => {
    const { project, thread, team, runs } = setup();
    await team.delegate({ threadId: thread.id, projectId: project.id, sourceProvider: "claude", sourceModel: "x", target: createModelPin("ollama", "small"), goal: "Check it" });
    await team.handoff({ threadId: thread.id, targetProvider: "ollama", targetModel: "small", goal: "Go on" });
    await team.handoff({ threadId: thread.id, targetProvider: "ollama", targetModel: "small", goal: "Go on", runOpeningTurn: true });
    expect(runs().map((run) => run.kind)).toEqual(["delegate", "handoff"]);
    await team.runSwarm({ threadId: thread.id, goal: "Ship", useWorktrees: false, tasks: [{ title: "A", brief: "a" }, { title: "B", brief: "b" }, { title: "C", brief: "c" }] });
    expect(runs().slice(2)).toEqual(Array(3).fill({ kind: "delegate", result: "finished", reason: null }));
  });

  it("does not count a run as kept, or as failed, when all it could do was read", async () => {
    const { store, adapter, send, runs } = setup();
    const read = { toolName: "read_file", targetPaths: ["a.ts"] };
    const edit = { toolName: "edit_file", targetPaths: ["a.ts"] };
    const refused = { kind: "message", result: "blocked", reason: "refused" };
    const kept = { kind: "message", result: "finished", reason: null };

    adapter.turn = asking(false, read, edit);
    await send();
    adapter.turn = async (req, callbacks) => { await asking(false, edit)(req, callbacks); throw new Error("Gave up"); };
    await expect(send()).rejects.toThrow("Gave up");
    adapter.turn = asking(true, edit);
    await send();
    adapter.turn = asking(true, read);
    await send();
    adapter.turn = async (req, callbacks) => { await asking(true, edit)(req, callbacks); return asking(false, { toolName: "shell", command: "git push" })(req, callbacks); };
    await send();
    expect(runs()).toEqual([refused, refused, kept, kept, kept]);
    expect(store.getReportCard().models).toMatchObject([{ runs: 3, kept: 3, failed: 0, blocked: 2 }]);
  });

  it("never shows a refused swarm task as done", async () => {
    const { thread, team, adapter, runs } = setup();
    adapter.turn = async (req, callbacks) => {
      if (req.enableTools === false) throw new Error("No summary today");
      const title = /(\w+)\n\nDo it/.exec(req.prompt)![1]!;
      const gate = new PermissionGate({ ...req, privacyTier: title === "Rules" ? "strict_local" : req.privacyTier, provider: title === "Rules" ? "claude" : "ollama", callbacks });
      await gate.authorize({ toolName: title === "Look" ? "read_file" : "edit_file", targetPaths: [`${title}.ts`] });
      return good(req, callbacks);
    };
    const swarm = (...titles: string[]) =>
      team.runSwarm(
        { threadId: thread.id, goal: "Ship", useWorktrees: false, tasks: titles.map((title) => ({ title, brief: "Do it" })) },
        { onPermissionRequest: async ({ target }) => (target === "Late.ts" ? { approved: false, unanswered: true } : { approved: target === "Yes.ts" }) },
      );

    const mixed = await swarm("Yes", "No", "Late", "Rules", "Look");
    expect(mixed.snapshot).toMatchObject({ phase: "done", tokens: 10 });
    expect(mixed.snapshot.tasks.map((task) => [task.title, task.state, task.error])).toEqual([
      ["Yes", "done", undefined],
      ["No", "failed", "You said no to its work, so nothing was changed."],
      ["Late", "failed", "Nobody answered its question, so nothing was changed."],
      ["Rules", "failed", "The rules do not allow its work, so nothing was changed."],
      ["Look", "done", undefined],
    ]);
    expect(mixed.results.filter((result) => result.ok).map((result) => result.task.title).sort()).toEqual(["Look", "Yes"]);
    expect(mixed.synthesisText).toMatch(/^2 of 5 tasks are done\. 10 tokens\./);
    expect(mixed.synthesisText).toContain("- No: Failed. You said no to its work, so nothing was changed. ok");
    expect(runs().map((run) => run.result).sort()).toEqual(["blocked", "blocked", "blocked", "finished", "finished"]);

    const refused = await swarm("No");
    expect(refused.snapshot.phase).toBe("failed");
    expect(refused.synthesisText).toMatch(/^No task was finished\. 2 tokens\./);
    const allowed = await swarm("Yes");
    expect(allowed.snapshot.phase).toBe("done");
    expect(allowed.synthesisText).toMatch(/^The task is done\. 2 tokens\./);
  });

  it("saves on the thread that a helper was not allowed to work, or was stopped, and tells the next model", async () => {
    const { store, project, thread, team, adapter } = setup();
    const edit = { toolName: "edit_file", targetPaths: ["a.ts"] };
    const delegate = (goal: string, signal?: AbortSignal) =>
      team.delegate({ threadId: thread.id, projectId: project.id, sourceProvider: "claude", sourceModel: "x", target: createModelPin("ollama", "small"), goal, signal });
    const last = () => store.listRecentEvents(thread.id, 1, { types: ["delegate_completed", "delegate_failed"] }).events[0]!;

    expect((await delegate("Look")).refusedBy).toBeUndefined();
    expect(last().payload).not.toHaveProperty("refusedBy");

    adapter.turn = asking(false, edit);
    expect((await delegate("Fix the test")).refusedBy).toBe("person");
    expect(last()).toMatchObject({ type: "delegate_completed", payload: { refusedBy: "person", summary: "ok" } });

    adapter.turn = async (req, callbacks) => { await asking(false, edit)(req, callbacks); throw new Error("Gave up"); };
    await expect(delegate("Try again")).rejects.toThrow("Gave up");
    expect(last()).toMatchObject({ type: "delegate_failed", payload: { refusedBy: "person", error: "Gave up" } });

    const stop = new AbortController();
    adapter.turn = async () => { stop.abort(); throw new Error("The operation was aborted"); };
    await expect(delegate("Find callers", stop.signal)).rejects.toThrow();
    expect(last()).toMatchObject({ type: "delegate_failed", payload: { stopped: true } });
    expect(last().payload).not.toHaveProperty("error");

    let seen = "";
    adapter.turn = async (req, callbacks) => { seen = JSON.stringify([req.history, req.prompt]); return good(req, callbacks); };
    await team.sendMessage({ threadId: thread.id, text: "What happened?" });
    expect(seen).toContain("because the user said no to it");
    expect(seen).toContain("The user stopped it part-way");
  });

  it("saves what the person wrote to a helper, once, before the helper's work", async () => {
    const { store, project, thread, team, adapter } = setup();
    let seen = "";
    adapter.turn = async (req, callbacks) => { seen = req.prompt; return good(req, callbacks); };
    await team.delegate({ threadId: thread.id, projectId: project.id, sourceProvider: "claude", sourceModel: "x", target: createModelPin("ollama", "small"), goal: "check the tests", message: "@ollama check the tests" });
    const events = store.listEvents(thread.id);
    expect(events.map(({ type }) => type)).toEqual(["user_message", "delegate_started", "delegate_completed"]);
    expect(events[0]!.payload).toMatchObject({ text: "@ollama check the tests", artifactIds: [] });
    expect(seen).not.toContain("@ollama");
  });

  it("lets a helper that may only read change nothing, whoever says yes, and counts its work as done", async () => {
    const { project, thread, team, adapter, runs } = setup();
    const allowed: boolean[] = [];
    adapter.turn = async (req, callbacks) => {
      const gate = new PermissionGate({ ...req, provider: "ollama", callbacks });
      allowed.push((await gate.authorize({ toolName: "edit_file", targetPaths: ["a.ts"] })).allowed);
      return good(req, callbacks);
    };
    const look = (readOnly: boolean) => team.delegate(
      { threadId: thread.id, projectId: project.id, sourceProvider: "claude", sourceModel: "x", target: createModelPin("ollama", "small"), goal: "Look", permissionMode: "full_auto", readOnly },
      { onPermissionRequest: async () => ({ approved: true }) },
    );
    await look(false);
    expect(await look(true)).not.toHaveProperty("refusedBy");
    expect(allowed).toEqual([true, false]);
    expect(runs().map(({ result }) => result)).toEqual(["finished", "finished"]);
  });

  it("saves the same on the thread for a swarm task, unless its copy holds changes after all", async () => {
    const { store, project, thread, team, adapter } = setup();
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), "dranz-refused-"));
    try {
      const git = (...args: string[]) => execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { stdio: "ignore" });
      git("init", "-q");
      fs.writeFileSync(path.join(repo, "a.ts"), "1\n");
      git("add", ".");
      git("commit", "-qm", "one");
      store.db.prepare("UPDATE projects SET path = ? WHERE id = ?").run(repo, project.id);
      adapter.turn = async (req, callbacks) => {
        if (req.enableTools === false) throw new Error("No summary today");
        await asking(false, { toolName: "edit_file", targetPaths: ["a.ts"] })(req, callbacks);
        if (req.prompt.includes("Sly\n\n")) fs.writeFileSync(path.join(req.projectPath, "b.ts"), "2\n");
        return good(req, callbacks);
      };
      const { snapshot } = await team.runSwarm({ threadId: thread.id, goal: "Ship", tasks: [{ title: "No", brief: "a" }, { title: "Sly", brief: "b" }] });
      expect(snapshot.tasks.map((task) => [task.title, task.state])).toEqual([["No", "failed"], ["Sly", "done"]]);
      const saved = store.listRecentEvents(thread.id, 10, { types: ["delegate_completed"] }).events;
      expect(saved.map(({ payload }) => [String(payload.goal).split("\n")[0], payload.refusedBy]).sort()).toEqual([["No", "person"], ["Sly", undefined]]);
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
    }
  });

  it("does not take a question the agent withdrew for a refusal", async () => {
    const { adapter, send, runs } = setup();
    adapter.turn = async (req, callbacks) => {
      const withdrawn = new AbortController();
      const gate = new PermissionGate({ ...req, provider: "ollama", callbacks: { ...callbacks, onPermissionRequest: () => { withdrawn.abort(); return new Promise(() => {}); } } });
      await gate.authorize({ toolName: "edit_file", targetPaths: ["a.ts"] }, withdrawn.signal);
      return good(req, callbacks);
    };
    await send();
    expect(runs()).toEqual([{ kind: "message", result: "finished", reason: null }]);
  });

  it("finishes the work when its thread was deleted meanwhile", async () => {
    const { store, project, thread, team, adapter } = setup();
    adapter.turn = async (req, callbacks) => { store.deleteThread(thread.id); return good(req, callbacks); };
    const delegated = team.delegate({ threadId: thread.id, projectId: project.id, sourceProvider: "claude", sourceModel: "x", target: createModelPin("ollama", "small"), goal: "Check it" });
    await delegated.catch(() => undefined);
    expect(store.getReportCard().models).toEqual([]);
  });

  it.each([
    ["You've hit your usage limit", "blocked"],
    ["Please log in to continue", "blocked"],
    ["fetch failed", "blocked"],
    ["Unexpected end of output", "failed"],
    ["Could not parse the login page", "failed"],
  ])("reads %s as %s", (message, result) => {
    expect(howRunFailed(new Error(message)).result).toBe(result);
  });
});
