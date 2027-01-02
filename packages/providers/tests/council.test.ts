import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DranzStore } from "@dranz-oss/handoff";
import { ProviderError, type PermissionMode, type ProviderAdapter, type ProviderId, type ProviderTurnCallbacks, type ProviderTurnRequest, type SwarmSnapshot } from "@dranz-oss/protocol";
import { PermissionGate, ProviderRegistry, TeamOrchestrator, type CouncilMember } from "@dranz-oss/providers";

const stores: DranzStore[] = [];
const dirs: string[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

const LABELS: Record<string, string> = { claude: "Claude", codex: "Codex", agy: "Antigravity", grok: "Grok" };
const member = (provider: ProviderId): CouncilMember => ({ provider, model: `${provider}-big`, label: LABELS[provider] });
const VERDICT = JSON.stringify({
  agree: ["The loop runs one too far."],
  disagree: [{ point: "How bad it is", sides: [{ who: ["A"], says: "It loses data." }, { who: ["B", "C"], says: "Nobody will notice." }] }],
  // Models write several letters as one word too.
  only: [{ who: "C", says: "Answer A forgot the tests." }, { who: "A, C", says: "It has no name." }, { who: ["Answers B and C"], says: "It is slow." }],
});

type Round = "answer" | "reply" | "result";
type Turn = (req: ProviderTurnRequest, callbacks: ProviderTurnCallbacks) => Promise<string>;
type Turns = Partial<Record<Round, Turn>>;

/** Four agents and a thread of Claude's. Each says who it is, unless told otherwise. */
function setUp(turns: Partial<Record<string, Turns>> = {}, permissionMode: PermissionMode = "ask") {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "dranz-council-"));
  dirs.push(folder);
  const store = new DranzStore(":memory:");
  stores.push(store);
  const project = store.createProject({ name: "Shop", path: folder });
  const thread = store.createThread({ projectId: project.id, title: "Work", activeProvider: "claude", activeModel: "claude-big", permissionMode });
  const registry = new ProviderRegistry();
  const log: Array<{ by: string; round: Round; req: ProviderTurnRequest }> = [];
  for (const id of Object.keys(LABELS)) {
    registry.register({
      id, label: LABELS[id], capabilities: { streaming: true, vision: false, tools: true, mcp: true, sessions: false, maxContextTokens: 64_000, billingKind: "subscription" },
      runTurn: async (req: ProviderTurnRequest, callbacks: ProviderTurnCallbacks = {}) => {
        const round: Round = req.enableTools !== false ? "answer" : req.prompt.includes("Respond with ONLY strict JSON") ? "result" : "reply";
        log.push({ by: id, round, req });
        const said = await (turns[id]?.[round] ?? (async () => (round === "result" ? VERDICT : `${round} of ${id}`)))(req, callbacks);
        return { provider: id, model: req.pin.model, text: said, inputTokens: 10, outputTokens: 1, cachedInputTokens: 0, durationMs: 1 };
      },
    } as unknown as ProviderAdapter);
  }
  const team = new TeamOrchestrator({ store, registry, mcpServersProvider: () => [{ name: "notes", command: "notes", args: [] }] });
  const events = () => store.listEvents(thread.id);
  return { store, project, thread, team, folder, log, events };
}
/** Who did what, one round after the other. Inside a round they work at the same time, so in any order. */
const order = (log: Array<{ by: string; round: Round }>) => (["answer", "reply", "result"] as const).flatMap((round) => log.filter((one) => one.round === round).map(({ by }) => `${by} ${round}`).sort());
const until = async (ready: () => boolean) => { while (!ready()) await new Promise((done) => setTimeout(done, 2)); };

describe("a council", () => {
  it("has all answer at once in the real folder, then read each other without names, and writes the three parts", async () => {
    let open = 0;
    const together: Turn = async () => { open++; await until(() => open === 3); return "My own view"; };
    const turns = Object.fromEntries(["claude", "codex", "grok"].map((id) => [id, { answer: together }]));
    const { thread, team, folder, log, events } = setUp(turns);
    const seen: SwarmSnapshot[] = [];
    const { snapshot, synthesisText } = await team.runCouncil(
      { threadId: thread.id, question: "what is wrong?", message: "@claude @codex @grok what is wrong?", members: ["claude", "codex", "grok"].map((id) => member(id as ProviderId)) },
      { onSwarmUpdate: (now) => seen.push(now) },
    );
    // Three members take seven turns.
    expect(log.map(({ round }) => round)).toEqual(["answer", "answer", "answer", "reply", "reply", "reply", "result"]);
    expect(log.at(-1)!.by).toBe("claude");
    for (const { req } of log) expect(req.projectPath).toBe(folder);
    for (const { req } of log.slice(0, 3)) {
      expect(req.prompt).toContain("what is wrong?");
      expect(req.prompt).not.toContain("@codex");
    }
    const reply = log.find(({ by, round }) => by === "codex" && round === "reply")!.req.prompt;
    expect(reply).toContain("## Answer A\n");
    expect(reply).toContain("## Answer B (yours)");
    expect(reply).not.toMatch(/Claude|Codex|Grok/);

    expect(snapshot).toMatchObject({ kind: "council", phase: "done", tasks: [{ title: "Claude", state: "done", summary: "My own view", reply: "reply of claude" }, { title: "Codex", state: "done" }, { title: "Grok", state: "done" }] });
    expect(synthesisText).toBe([
      "**All agree**", "- The loop runs one too far.",
      "**They disagree**", "- How bad it is\n  - **Claude:** It loses data.\n  - **Codex and Grok:** Nobody will notice.",
      "**Only some said**", "- **Grok:** Claude forgot the tests.\n- **Claude and Grok:** It has no name.\n- **Codex and Grok:** It is slow.",
    ].join("\n\n"));
    expect(seen[0]).toMatchObject({ phase: "working", tasks: [{ state: "waiting" }, {}, {}] });
    expect(seen.map(({ phase }) => phase)).toContain("joining");

    const types = events().map(({ type }) => type);
    expect(types.slice(0, 2)).toEqual(["user_message", "swarm_started"]);
    expect(events()[0]!.payload.text).toBe("@claude @codex @grok what is wrong?");
    expect(types.slice(-2)).toEqual(["swarm_completed", "assistant_message"]);
    // The whole of every answer is saved with it.
    expect(events().at(-2)!.payload.snapshot).toMatchObject({ tasks: [{ reply: "reply of claude" }, {}, {}] });
  });

  it("only reads, whatever the thread allows, and being refused does not spoil a review", async () => {
    const said: boolean[] = [];
    const tries: Turn = async (req, callbacks) => {
      const gate = new PermissionGate({ ...req, provider: "codex", callbacks });
      for (const action of [{ toolName: "read_file", targetPaths: ["a.ts"] }, { toolName: "edit_file", targetPaths: ["a.ts"] }, { toolName: "shell", command: "npm test" }]) said.push((await gate.authorize(action)).allowed);
      return "Found one";
    };
    const { thread, project, team, store, log, events } = setUp({ codex: { answer: tries, reply: tries } }, "full_auto");
    store.createGrant({ projectId: project.id, branch: "workspace", toolKind: "shell", scopePattern: "npm test", duration: "for_project" });
    const asked: string[] = [];
    const { snapshot } = await team.runCouncil({ threadId: thread.id, question: "Review", members: [member("claude"), member("codex")], resultEffort: "medium" }, { onPermissionRequest: async ({ title }) => { asked.push(title); return { approved: true }; } });
    expect(said).toEqual([true, false, false, true, false, false]);
    expect(asked).toEqual([]);
    for (const { req } of log) expect(req).toMatchObject({ permissionMode: "ask", mcpServers: [] });
    expect(log.map(({ round, req }) => [round, req.pin.effort]).filter(([, effort]) => effort === "medium")).toEqual([["result", "medium"]]);
    expect(snapshot.tasks[1]).toMatchObject({ state: "done", summary: "Found one" });
    expect(snapshot.tasks[1]).not.toHaveProperty("error");
    expect(events().filter(({ payload }) => payload.refusedBy)).toEqual([]);
    expect(store.db.prepare("SELECT provider, result FROM runs ORDER BY provider").all().map((row) => ({ ...row }))).toEqual([{ provider: "claude", result: "finished" }, { provider: "codex", result: "finished" }]);
  });

  it("goes on without one that fails or can't start, keeps its row, and names it in the result", async () => {
    const { thread, team, log } = setUp({ codex: { answer: async () => { throw new ProviderError("You are at your limit.", { code: "rate_limited", provider: "codex" }); } } });
    const { snapshot, synthesisText } = await team.runCouncil({
      threadId: thread.id, question: "Review", members: [member("claude"), member("codex"), member("agy"), { provider: "grok", model: "", label: "Grok", unavailable: "Not signed in" }],
    });
    expect(snapshot).toMatchObject({ phase: "done", tasks: [{ state: "done" }, { state: "failed", error: "You are at your limit.", model: "codex-big" }, { state: "done" }, { state: "failed", error: "Not signed in" }] });
    expect(order(log)).toEqual(["agy answer", "claude answer", "codex answer", "agy reply", "claude reply", "claude result"]);
    expect(synthesisText).toContain("Codex is missing: you are at your limit.\n\nGrok is missing: not signed in.");
    // The second answer is Antigravity's now.
    expect(synthesisText).toContain("**Antigravity:** Nobody will notice.");
  });

  it("asks once more when a refusal ended the turn, and takes what was said before it for no answer", async () => {
    let turns = 0;
    const gives = (upTo: number): Turn => async (_req, { onDelta, onToolCall, onToolResult }) => {
      onDelta?.("I will look at the diff.");
      if (turns++ >= upTo) return "Found one";
      onToolCall?.({ id: `${turns}`, name: "shell", input: { command: "npm test" } });
      onToolResult?.({ id: `${turns}`, name: "shell", output: "No", isError: true, refusedBy: "person" });
      return "I will look at the diff.";
    };
    const council = async (upTo: number) => {
      turns = 0;
      const { thread, team, log } = setUp({ codex: { answer: gives(upTo) } });
      const { snapshot } = await team.runCouncil({ threadId: thread.id, question: "Review", members: [member("claude"), member("codex"), member("grok")] });
      return { codex: snapshot.tasks[1], prompts: log.filter(({ by, round }) => by === "codex" && round === "answer").map(({ req }) => req.prompt) };
    };
    const second = await council(1);
    expect(second.codex).toMatchObject({ state: "done", summary: "Found one" });
    expect(second.prompts.map((prompt) => prompt.includes("Run no commands now"))).toEqual([false, true]);
    const never = await council(9);
    expect(never.codex).toMatchObject({ state: "failed", error: "It gave no answer." });
    expect(never.prompts).toHaveLength(2);
  });

  it("does not start below two, and compares nothing when only one answers", async () => {
    const fails: Turns = { answer: async () => { throw new Error("It broke"); } };
    const { thread, team, log, events } = setUp({ codex: fails });
    await expect(team.runCouncil({ threadId: thread.id, question: "Review", members: [member("claude"), { ...member("grok"), unavailable: "Not signed in" }] })).rejects.toThrow("at least two");
    expect(events()).toEqual([]);
    const { snapshot, synthesisText } = await team.runCouncil({ threadId: thread.id, question: "Review", members: [member("claude"), member("codex")] });
    expect(snapshot).toMatchObject({ phase: "failed", note: "Only Claude answered, so there is nothing to compare.", tasks: [{ state: "done", summary: "answer of claude" }, { state: "failed" }] });
    expect(synthesisText).toBe("");
    expect(log).toHaveLength(2);
  });

  it("ends everyone at once when it is stopped, keeps what was finished, and goes on with the rest", async () => {
    const stop = new AbortController();
    const hangs: Turn = (req) => req.signal ? new Promise((_done, fail) => {
      if (req.signal!.aborted) fail(new Error("aborted"));
      req.signal!.addEventListener("abort", () => fail(new Error("aborted")));
    }) : Promise.resolve("Late answer");
    const { thread, team, log, events } = setUp({ codex: { answer: hangs }, grok: { answer: hangs } });
    const members = ["claude", "codex", "grok"].map((id) => member(id as ProviderId));
    const first = await team.runCouncil({ threadId: thread.id, question: "Review", members, signal: stop.signal }, { onSwarmUpdate: ({ tasks }) => { if (tasks[0]!.state === "done") stop.abort(); } });
    expect(first.snapshot).toMatchObject({ phase: "stopped", tasks: [{ state: "done", summary: "answer of claude" }, { state: "stopped" }, { state: "stopped" }] });
    expect(log).toHaveLength(3);
    expect(events().some(({ type }) => type === "assistant_message")).toBe(false);

    log.length = 0;
    const second = await team.runCouncil({ threadId: thread.id, question: "", members: [], resume: first.snapshot.swarmId });
    expect(order(log)).toEqual(["codex answer", "grok answer", "claude reply", "codex reply", "grok reply", "claude result"]);
    // They still answer on their own.
    expect(log[0]!.req.prompt).not.toContain("answer of claude");
    expect(JSON.stringify(log[0]!.req)).not.toContain("answer of claude");
    expect(second.snapshot).toMatchObject({ swarmId: first.snapshot.swarmId, goal: "Review", phase: "done", tasks: [{ summary: "answer of claude" }, { summary: "Late answer" }, { summary: "Late answer" }] });
    expect(events().filter(({ type }) => type === "user_message")).toHaveLength(1);
  });

  it("keeps the answers when the result can't be written, and then only writes that", async () => {
    let broken = true;
    const { thread, team, log } = setUp({ claude: { result: async () => { if (broken) throw new Error("It broke"); return VERDICT; } } });
    const members = [member("claude"), member("codex"), member("grok")];
    const first = await team.runCouncil({ threadId: thread.id, question: "Review", members });
    expect(first.snapshot).toMatchObject({ phase: "failed", note: "The answers are here, but the result could not be written: It broke", tasks: [{ state: "done" }, { state: "done" }, { state: "done" }] });
    broken = false;
    log.length = 0;
    const second = await team.runCouncil({ threadId: thread.id, question: "", members: [], resume: first.snapshot.swarmId });
    expect(log.map(({ round }) => round)).toEqual(["result"]);
    expect(second.synthesisText).toContain("**All agree**");
  });
});
