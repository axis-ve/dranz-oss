import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DranzStore } from "@dranz-oss/handoff";
import { ProviderError, type HandoffPacketV1, type ProviderAdapter, type ProviderId, type ProviderTurnRequest } from "@dranz-oss/protocol";
import { ProviderRegistry, TeamOrchestrator } from "@dranz-oss/providers";
import { chatMessages, composePrompt } from "@dranz-oss/providers/kit";
import { afterEach, describe, expect, it } from "vitest";

/** Saving and starting Git take about ten times as long there. */
const windows = process.platform === "win32";
const cleanup: Array<() => void> = [];
afterEach(() => cleanup.splice(0).forEach((fn) => fn()));

type Ending = "full" | "stopped" | "failed early" | "limit";
const KEEPS_SESSION: Partial<Record<ProviderId, boolean>> = { claude: true, codex: true };
const times = (text: string, part: string) => text.split(part).length - 1;

/** Agents that remember what they are sent as the real ones do, so a test can ask what each can see. */
function app(opts: { contextTokens?: number; systemPrompt?: string } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dranz-once-"));
  const file = path.join(dir, "db.sqlite");
  const sessions = new Map<string, string>();
  const requests: Array<{ id: ProviderId; req: ProviderTurnRequest; view: string }> = [];
  let ending: Ending = "full";
  let reply = "";
  let made = 0;
  const adapter = (id: ProviderId): ProviderAdapter => {
    const keeps = Boolean(KEEPS_SESSION[id]);
    const capabilities = { streaming: true, vision: false, tools: true, mcp: false, sessions: keeps, maxContextTokens: opts.contextTokens ?? 200_000, billingKind: "subscription" as const };
    return {
      id, label: id, capabilities,
      probe: async () => ({ id, label: id, available: true, billingKind: "subscription", capabilities, models: [] }),
      runTurn: async (req, cb = {}) => {
        const text = keeps ? composePrompt(req) : chatMessages(req, (content) => ({ content })).map((m) => m.content).join("\n\n");
        if (req.sessionId && !sessions.has(req.sessionId)) throw new ProviderError("gone", { code: "session_missing", provider: id });
        const session = req.sessionId ?? `${id}-${++made}`;
        if (keeps) cb.onSessionId?.(session);
        if (ending === "failed early") throw new Error("broke");
        if (ending === "limit") throw new ProviderError("limit", { code: "rate_limited", provider: id });
        const view = `${keeps ? (sessions.get(session) ?? "") : ""}\n\n${text}`;
        requests.push({ id, req, view });
        sessions.set(session, view);
        cb.onDelta?.(reply);
        if (ending === "stopped") throw new ProviderError("stopped", { code: "aborted", provider: id });
        sessions.set(session, `${view}\n\n${reply}`);
        return { provider: id, model: req.pin.model, text: reply, ...(keeps ? { sessionId: session } : {}), inputTokens: 1, outputTokens: 1, cachedInputTokens: 0, durationMs: 1 };
      },
    };
  };
  const registry = new ProviderRegistry();
  for (const id of ["claude", "codex", "agy", "ollama"] as const) registry.register(adapter(id));
  const open = () => {
    const store = new DranzStore(file);
    return { store, team: new TeamOrchestrator({ store, registry }) };
  };
  let now = open();
  cleanup.push(() => (now.store.close(), fs.rmSync(dir, { recursive: true, force: true })));
  const project = now.store.createProject({ name: "app", path: dir });
  const thread = now.store.createThread({ projectId: project.id, title: "t", activeProvider: "claude", activeModel: "m", permissionMode: "ask" });
  const ended = async (work: Promise<unknown>) => (ending === "full" ? void (await work) : void (await work.catch(() => {})));
  return {
    requests, sessions, thread,
    get store() {
      return now.store;
    },
    get last() {
      return requests.at(-1)!;
    },
    send: (text: string, answer = "ok", how: Ending = "full") => {
      [reply, ending] = [answer, how];
      return ended(now.team.sendMessage({ threadId: thread.id, text, systemPrompt: opts.systemPrompt }));
    },
    handOff: (to: ProviderId, goal: string, answer = "ok", how: Ending = "full", more: { runOpeningTurn?: boolean; acceptanceCriteria?: string[]; summaryText?: string } = {}) => {
      [reply, ending] = [answer, how];
      return ended(now.team.handoff({ threadId: thread.id, targetProvider: to, targetModel: "m", goal, runOpeningTurn: true, ...more }));
    },
    /** As a model chooser does it: the next message goes to someone else. */
    choose: (to: ProviderId) => void now.store.updateThread(thread.id, { activeProvider: to, activeModel: "m" }),
    restart: () => {
      now.store.close();
      now = open();
    },
  };
}

const GOAL = "Build a stock page for the warehouse app.";
const RULE = "Rule for all of it: money is whole cents, use `Math.trunc`, and say \"no\" to new packages.";
const packets = (t: ReturnType<typeof app>) => t.store.listHandoffs(t.thread.id) as HandoffPacketV1[];

/** Turns with words of many lengths. The goal comes first and the rule soon after it. */
async function talk(t: ReturnType<typeof app>, turns: number, size: number, ruleAt = 1): Promise<string[]> {
  const said: string[] = [];
  for (let i = 0; i < turns; i++) {
    const ask = `ask-${i}. ${i === 0 ? GOAL : i === ruleAt ? RULE : `Then look at part ${i}. ${"please ".repeat((i * 7) % 23)}`}`;
    const answer = `answer-${i}. ${"done ".repeat(Math.ceil((size * (1 + ((i * 5) % 7))) / 20))}`;
    await t.send(ask, answer);
    said.push(`ask-${i}. `, `answer-${i}. `);
  }
  return said;
}

describe("every message reaches the next agent once", () => {
  it.each(["codex", "agy", "ollama"] as const)("on a switch to %s, by a handoff or by choosing it", async (to) => {
    for (const how of ["handoff", "handoff, not started", "choose"]) {
      const t = app();
      const said = await talk(t, 5, 200);
      if (how === "choose") t.choose(to);
      else await t.handOff(to, "Now add a test.", "ok", "full", { runOpeningTurn: how === "handoff" });
      if (how !== "handoff") await t.send(how === "choose" ? "Now add a test." : "Begin.");
      expect(t.last.id).toBe(to);
      for (const words of [...said, "Now add a test."]) expect([how, words, times(t.last.view, words)]).toEqual([how, words, 1]);
    }
  });

  it("whatever happens, in any order", async () => {
    for (let seed = 1; seed <= 40; seed++) {
      let state = seed * 7919;
      const pick = <T,>(from: readonly T[]): T => from[(state = (state * 48271) % 2147483647) % from.length]!;
      const t = app(seed % 2 ? {} : { systemPrompt: "Be brief." });
      const said: string[] = [];
      const steps: string[] = [];
      for (let i = 0; i < 14; i++) {
        const how = pick(["full", "full", "full", "stopped", "failed early", "limit"] as const);
        const step = pick(["send", "send", "send", "hand off", "hand off later", "choose", "lose sessions", "restart"] as const);
        const [ask, answer] = [`ask-${i}.`, `answer-${i}.`];
        steps.push(`${step} (${how})`);
        const before = t.requests.length;
        if (step === "send") await t.send(ask, answer, how);
        else if (step === "hand off") await t.handOff(pick(["claude", "codex", "ollama"] as const), ask, answer, how);
        else if (step === "hand off later") await t.handOff(pick(["claude", "codex", "ollama"] as const), ask, "", "full", { runOpeningTurn: false });
        else if (step === "choose") t.choose(pick(["claude", "codex", "ollama"] as const));
        else if (step === "lose sessions") t.sessions.clear();
        else t.restart();
        if (["choose", "lose sessions", "restart"].includes(step)) continue;
        said.push(ask);
        if (t.requests.length > before) {
          for (const words of said) expect([seed, steps, words, times(t.last.view, words)]).toEqual([seed, steps, words, 1]);
          said.push(answer);
        }
      }
    }
    // Hundreds of whole conversations: about 10 seconds alone, longer on a busy machine.
  }, windows ? 400_000 : 90_000);

  it("and goes back to a good session with only what is new", async () => {
    const t = app();
    await talk(t, 12, 300);
    await t.handOff("codex", "Now add a test.", "Added it.");
    await t.send("Run it.", "It passes.");
    await t.handOff("claude", "Tidy up.");
    expect(t.last.req.sessionId).toBe("claude-1");
    const sent = composePrompt(t.last.req);
    for (const words of ["Now add a test.", "Added it.", "Run it.", "It passes.", "Tidy up."]) expect(times(sent, words)).toBe(1);
    for (const words of ["ask-", "answer-", GOAL, RULE]) expect(sent).not.toContain(words);
  });

  it("starts a new session when the app closed before the agent had begun to answer", async () => {
    const t = app();
    await t.send("One.", "First.");
    t.store.setSessionSeen(t.thread.id, "claude", 0);
    t.restart();
    await t.send("Two.");
    expect(t.last.req.sessionId).toBeUndefined();
    expect(t.last.req.history!.map((h) => h.content)).toEqual(["One.", "First."]);
  });

  it("goes on in a session from before it was noted how far it had read", async () => {
    const t = app();
    await talk(t, 3, 100);
    t.store.db.exec("UPDATE provider_sessions SET seen_seq = NULL");
    t.restart();
    await t.send("Go on.");
    expect(t.last.req).toMatchObject({ sessionId: "claude-1", history: [] });
  });

  it("keeps the standing instructions the same from the first turn after a handoff", async () => {
    for (const to of ["codex", "ollama"] as const) {
      const t = app();
      await talk(t, 3, 100);
      await t.handOff(to, "Go on.");
      await t.send("And then?");
      const [opening, next] = t.requests.slice(-2).map(({ req }) => req);
      expect(opening!.systemPrompt).toBeTruthy();
      expect(next!.systemPrompt).toBe(opening!.systemPrompt);
      // What a model without sessions was sent begins the next request too, so it can be read from the cache.
      if (to === "ollama") expect(next!.history!.slice(0, opening!.history!.length)).toEqual(opening!.history);
    }
  });
});

describe("the goal and the rules last", () => {
  it.each([
    ["a handoff to an agent with sessions", "codex", 200_000, 30],
    ["a handoff far over the budget", "codex", 200_000, 160],
    ["a model with a small window", "ollama", 8_000, 60],
    ["a very small window", "ollama", 2_000, 60],
  ] as const)("through %s", async (_name, to, contextTokens, turns) => {
    for (const ruleAt of [1, 4]) {
      const t = app({ contextTokens });
      const said = await talk(t, turns, 400, ruleAt);
      await t.handOff(to, "Now add a test.");
      const view = t.last.view;
      expect(times(view, GOAL)).toBe(1);
      expect(times(view, RULE)).toBe(1);
      expect(times(view, "Now add a test.")).toBe(1);
      for (const words of said) expect([words, times(view, words) <= 1]).toEqual([words, true]);
      // The latest exchange is there as it was.
      expect(view).toContain(`ask-${turns - 1}. `);
      expect(view).toContain(`answer-${turns - 1}. `);
      expect(packets(t).at(-1)).toMatchObject({ goal: expect.stringContaining(GOAL), request: "Now add a test." });
    }
    // Long conversations: up to 14 seconds on a busy machine, more than 20 with two cores.
  }, windows ? 200_000 : 60_000);

  it("through several switches, a restart, a lost session and thousands of messages", async () => {
    const t = app();
    await t.send(GOAL, "Started.");
    await t.send(RULE, "Understood.");
    for (let i = 0; i < 2_300; i++) t.store.appendEvent({ threadId: t.thread.id, type: i % 2 ? "assistant_message" : "user_message", ...(i % 2 ? { provider: "claude" as const } : {}), payload: { text: `${i} and so on` } });
    for (const to of ["codex", "ollama", "agy", "codex"] as const) {
      await t.handOff(to, `Your turn, ${to}.`);
      t.restart();
      t.sessions.clear();
      await t.send("Go on.");
      expect([to, times(t.last.view, GOAL), times(t.last.view, RULE)]).toEqual([to, 1, 1]);
      expect(packets(t).at(-1)).toMatchObject({ goal: GOAL, request: `Your turn, ${to}.` });
    }
  }, windows ? 200_000 : 60_000);

  it.each(["hi", "Hello there!", "hey claude 👋", "Good morning", "Bonjour", "你好", "are you there?", "test"])("when the thread began with \"%s\"", async (greeting) => {
    const t = app();
    await t.send(greeting, "Hello.");
    await t.send(GOAL, "On it.");
    await t.handOff("codex", "Now add a test.");
    expect(packets(t)[0]!.goal).toBe(GOAL);
  });

  it("when the first message only brought a file, and when nothing but a greeting was said", async () => {
    const t = app();
    t.store.appendEvent({ threadId: t.thread.id, type: "user_message", payload: { text: "see the attached screenshot", artifactIds: ["a1"] } });
    await t.send(GOAL, "On it.");
    await t.handOff("codex", "Go on.");
    expect(packets(t)[0]!.goal).toBe(GOAL);

    const greeted = app();
    await greeted.send("hi", "Hello.");
    await greeted.handOff("codex", "Build it.");
    expect(packets(greeted)[0]).toMatchObject({ goal: "hi", request: "Build it." });
    expect(times(greeted.last.view, "Build it.")).toBe(1);
  });

  it("does not take a short request for a greeting", async () => {
    for (const first of ["fix the test", "hello world page in Go", "help me rename this file", "ok do the import", "test the login"]) {
      const t = app();
      await t.send(first);
      await t.send("something else");
      await t.handOff("codex", "Go on.");
      expect(packets(t)[0]!.goal).toBe(first);
    }
  });

  it("keeps the first goal when the user turns to something else, with what they ask now beside it", async () => {
    const t = app();
    await t.send(GOAL, "Done.");
    await t.send("Forget the page. Write a report instead.", "Writing.");
    await t.handOff("codex", "Finish the report.");
    expect(packets(t)[0]).toMatchObject({ goal: GOAL, request: "Finish the report." });
    expect(t.last.view).toContain("Forget the page.");
  });
});

it("passes on what was agreed at a handoff that did not start right away, and to every agent after that", async () => {
  const t = app();
  await t.send(GOAL, "Started.");
  await t.handOff("codex", "Write the import.", "", "full", { runOpeningTurn: false, acceptanceCriteria: ["Ten thousand rows in a second"], summaryText: "The parser is in csv.ts." });
  await t.send("Begin.", "Working.");
  for (const words of ["Write the import.", "Ten thousand rows in a second", "The parser is in csv.ts."]) expect(times(t.last.view, words)).toBe(1);
  t.choose("ollama");
  await t.send("Is it fast?");
  for (const words of ["Write the import.", "Ten thousand rows in a second", "The parser is in csv.ts."]) expect(times(t.last.view, words)).toBe(1);
});

it("reads handoffs saved before the request was kept apart", async () => {
  const t = app();
  await t.send(GOAL, "Started.");
  await t.handOff("codex", "Write the import.", "Written.");
  const { seq, payload } = t.store.listEvents(t.thread.id).find((e) => e.type === "handoff_created")!;
  const { request, ...old } = payload.packet as HandoffPacketV1;
  t.store.db.prepare("UPDATE events SET payload_json = ? WHERE seq = ?").run(JSON.stringify({ packet: { ...old, goal: request, conversationDigest: { ...old.conversationDigest, summaryText: "What the user asked in them, shortened" } } }), seq);
  t.choose("ollama");
  await t.send("Go on.");
  for (const words of [GOAL, "Write the import.", "Written."]) expect(times(t.last.view, words)).toBe(1);
  expect(t.last.view).not.toContain("What the user asked in them");
});
