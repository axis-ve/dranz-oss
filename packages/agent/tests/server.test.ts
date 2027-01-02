import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import inspector from "node:inspector";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { z } from "zod";
import * as zod3 from "zod-3";
import * as earlyZod4 from "zod-3/v4";
import { createAgentServer, defineTool, serve, type AgentEvent, type AgentServerOptions, type AgentSnapshot } from "@dranz-oss/agent/server";
import { fakeModel, type FakeModelReply } from "@dranz-oss/agent/testing";
import { defaultComputerKind } from "@dranz-oss/providers";
import { fakeProvider, until } from "./fake-provider.js";

const BASE = "http://localhost:4321/api/agent";
/** Windows has none, and neither has Linux without bubblewrap. */
const noSandbox = (await defaultComputerKind()) === "host";
type Agent = ReturnType<typeof createAgentServer>;
/** What the page sends with every request. */
const auth = (agent: Agent): Record<string, string> => (agent.token ? { Authorization: `Bearer ${agent.token}` } : {});
const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function project(): string {
  const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "agent-server-")));
  cleanups.push(() => fs.rmSync(folder, { recursive: true, force: true }));
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: folder });
  return folder;
}

function start(over: Partial<AgentServerOptions> = {}) {
  const provider = fakeProvider();
  const folder = project();
  const agent = createAgentServer({ providers: [provider.adapter], project: folder, store: ":memory:", ...over });
  cleanups.push(() => agent.close());
  const post = (route: string, body: unknown = {}, headers: Record<string, string> = {}) =>
    agent.handler(
      new Request(`${BASE}${route}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...auth(agent), ...headers },
        body: JSON.stringify(body),
      }),
    );
  const send = async (text: string, threadId?: string) =>
    ((await (await post("/messages", { text, ...(threadId ? { threadId } : {}) })).json()) as { threadId: string }).threadId;
  return { agent, provider, folder, post, send, watch: (thread: string) => watch(agent, thread) };
}

/** Follows a thread the way a page does: one snapshot, then changes to it. */
async function watch(agent: ReturnType<typeof createAgentServer>, thread: string) {
  const leave = new AbortController();
  const res = await agent.handler(new Request(`${BASE}/events?thread=${thread}`, { signal: leave.signal, headers: auth(agent) }));
  const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
  const events: AgentEvent[] = [];
  let state = {} as AgentSnapshot;
  void (async () => {
    let buffer = "";
    for (;;) {
      const { value, done } = await reader.read().catch(() => ({ value: undefined, done: true }));
      if (done) return;
      buffer += value;
      const blocks = buffer.split("\n\n");
      buffer = blocks.pop()!;
      for (const block of blocks) {
        const event = JSON.parse(block.replace(/^data: /, "")) as AgentEvent;
        events.push(event);
        if (event.type === "snapshot") state = event;
        if (event.type === "status") state = { ...state, status: event.status, approvals: event.approvals };
        if (event.type === "message") {
          const at = state.messages.findIndex((m) => m.id === event.message.id);
          state = { ...state, messages: at < 0 ? [...state.messages, event.message] : state.messages.with(at, event.message) };
        }
        if (event.type === "delta") {
          state = { ...state, messages: state.messages.map((m) => (m.id === event.id ? { ...m, text: m.text + event.text } : m)) };
        }
      }
    }
  })();
  await until(() => state.status, "snapshot");
  const close = () => reader.cancel();
  cleanups.push(close);
  return {
    events,
    close,
    get state() {
      return state;
    },
    done: () => until(() => state.status === "ready" && state.messages.length > 1, "turn to end"),
  };
}

describe("a turn", () => {
  it("streams text, keeps it, and names the thread after the first message", async () => {
    const { provider, send, watch } = start();
    let more = () => {};
    provider.does(async ({ say }) => {
      say("One ");
      await new Promise<void>((r) => (more = r));
      say("two ");
      say("three.");
    });
    const page = await watch(await send("Count to three\nplease"));
    await until(() => page.state.messages[1]?.text === "One ");
    more();
    await page.done();
    expect(page.state.messages.map((m) => [m.role, m.text, m.status])).toEqual([
      ["user", "Count to three\nplease", undefined],
      ["assistant", "One two three.", undefined],
    ]);
    expect(page.state.messages[1]).toMatchObject({ provider: "claude", model: "claude-big", modelLabel: "Big" });
    expect(page.events.filter((e) => e.type === "threads").at(-1)).toMatchObject({
      threads: [{ title: "Count to three", lampMode: "off" }],
    });
  });

  it("loses and repeats nothing when a page connects in the middle", async () => {
    const { provider, send, watch } = start();
    const words = Array.from({ length: 120 }, (_, i) => `word${i} `);
    provider.does(async ({ say }) => {
      for (const word of words) {
        say(word);
        await new Promise((r) => setTimeout(r, 1));
      }
    });
    const thread = await send("Go");
    const first = await watch(thread);
    await until(() => (first.state.messages[1]?.text.length ?? 0) > 50);
    await first.close();
    const second = await watch(thread);
    expect(second.state.messages[1]!.text.length).toBeGreaterThan(50);
    await second.done();
    expect(second.state.messages[1]!.text).toBe(words.join(""));
    expect((await watch(thread)).state.messages[1]!.text).toBe(words.join(""));
  });

  it("puts steps and words in the order they happened, and shows what changed", async () => {
    const { provider, folder, send, watch, post } = start({ permissionMode: "scoped_auto" });
    provider.does(async ({ say, act }) => {
      say("Looking.");
      await act({ name: "Read", input: { file_path: path.join(folder, "a.txt") } });
      await act({
        name: "Write",
        input: { file_path: path.join(folder, "a.txt") },
        run: () => fs.writeFileSync(path.join(folder, "a.txt"), "new\n"),
      });
      say("Done.");
    });
    const page = await watch(await send("Write a file"));
    await page.done();
    expect(page.state.messages.slice(1).map((m) => [m.part, (m.steps ?? []).map((s) => `${s.name} ${s.detail}: ${s.status}`), m.text])).toEqual([
      ["first", [], "Looking."],
      ["last", ["Read a.txt: completed", "Write a.txt: completed"], "Done."],
    ]);
    expect(page.state.messages.at(-1)!.changes).toMatchObject([{ path: "a.txt", status: "A", added: 1, removed: 0 }]);
    expect((await post("/threads/nope/permission-mode", { permissionMode: "ask" })).status).toBe(404);
  });

  it("says why it failed and lets the next message through", async () => {
    const { provider, send, watch } = start();
    provider.does(async () => {
      throw new Error("The plan is used up.");
    });
    const thread = await send("Hi");
    const page = await watch(thread);
    await page.done();
    expect(page.state.messages[1]).toMatchObject({ status: "failed", error: "The plan is used up.", text: "" });
    provider.does(async ({ say }) => say("Back."));
    await send("Again", thread);
    await until(() => page.state.messages.at(-1)?.text === "Back.");
  });

  it("names the model properly even before anyone has asked for the list", async () => {
    const { post, watch } = start();
    const res = await post("/messages", { text: "Hi", route: { provider: "claude", model: "claude-small" } });
    const page = await watch(((await res.json()) as { threadId: string }).threadId);
    await page.done();
    expect(page.state.messages[1]).toMatchObject({ model: "claude-small", modelLabel: "Small" });
  });

  it("refuses a second message while the first is being answered", async () => {
    const { provider, send, post } = start();
    provider.does(() => new Promise(() => {}));
    const threadId = await send("Hi");
    expect((await post("/messages", { text: "And?", threadId })).status).toBe(409);
  });
});

describe("permission", () => {
  const edit = (folder: string, file = "a.txt") => ({
    name: "Write",
    input: { file_path: path.join(folder, file) },
    run: () => fs.writeFileSync(path.join(folder, file), "x"),
  });

  it("asks first, and runs the edit only after a yes", async () => {
    const { provider, folder, send, watch, post } = start();
    provider.does(async ({ act }) => void (await act(edit(folder))));
    const thread = await send("Write");
    const page = await watch(thread);
    const [asked] = await until(() => page.state.status === "waiting" && page.state.approvals);
    expect(fs.existsSync(path.join(folder, "a.txt"))).toBe(false);
    expect((await post(`/threads/${thread}/approvals/${asked!.id}`, { choice: "once" })).status).toBe(200);
    await page.done();
    expect(fs.existsSync(path.join(folder, "a.txt"))).toBe(true);
    expect(page.state.approvals).toEqual([]);
    expect((await post(`/threads/${thread}/approvals/${asked!.id}`, { choice: "once" })).status).toBe(409);
  });

  it("gives the provider the extra tools it was set up with", async () => {
    const mcpServers = [{ name: "notes", command: "notes-mcp", args: ["--stdio"] }];
    const { provider, send, watch } = start({ mcpServers });
    await (await watch(await send("Hi"))).done();
    expect(provider.requests[0]).toMatchObject({ mcpServers, permissionMode: "ask" });
  });

  it("does nothing after a no", async () => {
    const { provider, folder, send, watch, post } = start();
    provider.does(async ({ act }) => void (await act(edit(folder))));
    const thread = await send("Write");
    const page = await watch(thread);
    const [asked] = await until(() => page.state.approvals[0] && page.state.approvals);
    await post(`/threads/${thread}/approvals/${asked!.id}`, { choice: "deny" });
    await page.done();
    expect(fs.existsSync(path.join(folder, "a.txt"))).toBe(false);
    expect(page.state.messages.at(-1)!.steps?.[0]).toMatchObject({ status: "refused", refusedBy: "person" });
  });

  it("remembers an answer for the branch until it is taken back", async () => {
    const { agent, provider, folder, send, watch, post } = start();
    provider.does(async ({ act }) => void (await act(edit(folder))));
    const thread = await send("Write");
    const page = await watch(thread);
    const [asked] = await until(() => page.state.approvals[0] && page.state.approvals);
    await post(`/threads/${thread}/approvals/${asked!.id}`, { choice: "branch" });
    await page.done();
    await send("Again", thread);
    await until(() => page.state.status === "ready" && page.state.messages.filter((m) => m.steps?.[0]?.status === "completed").length === 2);

    const { grants } = (await (await agent.handler(new Request(`${BASE}/grants`, { headers: auth(agent) }))).json()) as { grants: Array<{ id: string }> };
    expect(grants).toHaveLength(1);
    await post(`/grants/${grants[0]!.id}/revoke`);
    await send("Once more", thread);
    await until(() => page.state.status === "waiting", "a new question");
  });
});

describe("a team", () => {
  it("splits the job, joins every agent's file, and still shows who did what later", async () => {
    const { provider, folder, post, watch } = start({ maxAgents: 3, permissionMode: "full_auto" });
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t.local", "commit", "-q", "--allow-empty", "-m", "Start"], { cwd: folder });
    provider.does(async ({ req, say, act }) => {
      if (req.prompt.includes("ONLY strict JSON")) return say(JSON.stringify({ tasks: ["one", "two"].map((name) => ({ title: name, brief: `Write ${name}.txt` })) }));
      const name = /Write (one|two)\.txt/.exec(req.prompt)?.[1];
      if (!name || req.projectPath === folder) return say("Both are in.");
      const file = path.join(req.projectPath, `${name}.txt`);
      await act({ name: "Write", input: { file_path: file }, run: () => fs.writeFileSync(file, name) });
      say(`Wrote ${name}.`);
    });
    const { threadId } = (await (await post("/messages", { text: "Write two files", agents: 2 })).json()) as { threadId: string };
    await (await watch(threadId)).done();
    expect(fs.readdirSync(folder).filter((f) => f.endsWith(".txt"))).toEqual(["one.txt", "two.txt"]);
    const later = (await watch(threadId)).state.messages.at(-1)!;
    expect(later.swarm).toMatchObject({ phase: "done", tasks: [{ title: "one", state: "done" }, { title: "two", state: "done" }] });
    expect((await post("/messages", { text: "Too many", agents: 4 })).status).toBe(403);
  });

  it("answers a question once, by itself, when there is nothing to split", async () => {
    const { provider, post, watch } = start({ maxAgents: 3 });
    provider.does(async ({ req, say }) => say(req.prompt.includes("ONLY strict JSON") ? '{"tasks":[]}' : "Forty-two."));
    const { threadId } = (await (await post("/messages", { text: "How many?", agents: 3 })).json()) as { threadId: string };
    await (await watch(threadId)).done();
    const { messages } = (await watch(threadId)).state;
    expect(messages.map(({ text }) => text)).toEqual(["How many?", "Forty-two."]);
    expect(messages.at(-1)!.swarm).toMatchObject({ phase: "done", tasks: [] });
  });
});

describe("stop", () => {
  it("ends the turn, withdraws the question, and keeps what was said", async () => {
    const { agent, provider, folder, send, watch, post } = start();
    provider.does(async ({ say, act }) => {
      say("I will write it.");
      await act({ name: "Write", input: { file_path: path.join(folder, "a.txt") } });
    });
    const thread = await send("Write");
    const page = await watch(thread);
    await until(() => page.state.status === "waiting");
    await post(`/threads/${thread}/stop`);
    await page.done();
    expect(page.state.approvals).toEqual([]);
    expect(page.state.messages.at(-1)).toMatchObject({ status: "stopped", steps: [{ status: "failed" }] });
    const saved = agent.store.listEvents(thread).filter((e) => e.type === "assistant_message");
    expect(saved).toHaveLength(1);
    expect(saved[0]!.payload.text).toContain("I will write it.");
  });
});

describe("providers", () => {
  it("lists models without saying where the provider lives", async () => {
    const { agent } = start();
    const body = await (await agent.handler(new Request(`${BASE}/models`, { headers: auth(agent) }))).text();
    expect(JSON.parse(body)).toMatchObject({ route: { provider: "claude", model: "claude-big" } });
    expect(body).not.toContain("/home/someone");
    expect(body).not.toContain("10.0.0.1");
  });

  it("tells a new provider what happened, once, and shows the switch", async () => {
    const claude = fakeProvider("claude");
    const codex = fakeProvider("codex");
    const { send, watch, post } = start({ providers: [claude.adapter, codex.adapter], instructions: "Be brief." });
    claude.does(async ({ say }) => say("The door is blue."));
    const thread = await send("What colour is the door?");
    const page = await watch(thread);
    await page.done();
    expect(claude.requests[0]!.systemPrompt).toBe("Be brief.");

    await post(`/threads/${thread}/route`, { provider: "codex", model: "codex-small" });
    codex.does(async ({ say }) => say("Blue."));
    await send("Say it again", thread);
    await until(() => page.state.messages.at(-1)?.text === "Blue.");
    expect(page.state.messages.at(-1)!.handoff).toMatchObject({ source: { provider: "claude" }, target: { provider: "codex", model: "codex-small" } });
    expect(codex.requests[0]!.history!.map((t) => t.content)).toEqual(["What colour is the door?", "The door is blue."]);
    expect(codex.requests[0]!.pin.model).toBe("codex-small");

    await until(() => page.state.status === "ready");
    await send("And again", thread);
    await until(() => codex.requests.length === 2);
    expect(codex.requests[1]!.history).toEqual([]);
    // The same on every turn, so the provider can cache it.
    for (const { systemPrompt } of [...claude.requests, ...codex.requests]) expect(systemPrompt).toBe("Be brief.");
  });

  it("sends a long conversation once on a switch, and only what is new on the way back", async () => {
    const claude = fakeProvider("claude");
    const codex = fakeProvider("codex");
    const { send, watch, post } = start({ providers: [claude.adapter, codex.adapter], instructions: "Be brief." });
    let n = 0;
    claude.does(async ({ say }) => say(`answer-${n}. ${"word ".repeat(80)}`));
    codex.does(async ({ say }) => say("Codex was here."));
    let thread: string | undefined;
    let page!: Awaited<ReturnType<typeof watch>>;
    const turn = async (text: string) => {
      const before = claude.requests.length + codex.requests.length;
      thread = await send(text, thread);
      page ??= await watch(thread);
      await until(() => claude.requests.length + codex.requests.length > before && page.state.status === "ready" && page.state.messages.at(-1)?.text);
    };
    const said: string[] = [];
    for (; n < 30; n++) {
      await turn(`ask-${n}. ${n === 0 ? "Build a stock page." : n === 1 ? "Money is whole cents, always." : "Go on."}`);
      said.push(`ask-${n}. `, `answer-${n}. `);
    }
    await post(`/threads/${thread}/route`, { provider: "codex", model: "codex-small" });
    await turn("Now add a test.");
    const everything = JSON.stringify(codex.requests[0]);
    for (const words of [...said, "Now add a test."]) expect([words, everything.split(words).length - 1]).toEqual([words, 1]);
    expect(page.state.messages.at(-1)!.handoff).toMatchObject({ goal: "ask-0. Build a stock page.", request: "Now add a test." });

    await post(`/threads/${thread}/route`, { provider: "claude", model: "claude-small" });
    await turn("Tidy up.");
    const back = claude.requests.at(-1)!;
    expect(back.sessionId).toBe("claude-session");
    expect(back.history!.map((t) => t.content)).toEqual(["Now add a test.", "Codex was here."]);
    expect(JSON.stringify(back)).not.toContain("answer-");
  }, process.platform === "win32" ? 300_000 : 60_000); // It starts Git 1,400 times.

  it("hands an old thread to the provider the app has now", async () => {
    const file = path.join(project(), "agent.db");
    const first = start({ store: file });
    const thread = await first.send("The door is blue.");
    await (await first.watch(thread)).done();
    await first.agent.close();
    const codex = fakeProvider("codex");
    const second = createAgentServer({ providers: [codex.adapter], project: first.folder, store: file });
    cleanups.push(() => second.close());
    const page = await watch(second, "latest");
    expect(page.state.thread).toMatchObject({ id: thread, provider: "codex" });
    await second.handler(
      new Request(`${BASE}/messages`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...auth(second) },
        body: JSON.stringify({ text: "What colour?", threadId: thread }),
      }),
    );
    await until(() => codex.requests[0] && page.state.messages.at(-1)?.handoff);
    expect(codex.requests[0]).toMatchObject({ pin: { model: "codex-big" } });
    expect(JSON.stringify(codex.requests[0]!.history)).toContain("The door is blue.");
  });

  it("does not send the packet to a provider that gets the whole history anyway", async () => {
    const claude = fakeProvider("claude");
    const ollama = fakeProvider("ollama", false);
    const { send, watch, post } = start({ providers: [claude.adapter, ollama.adapter] });
    claude.does(async ({ say }) => say("The door is blue."));
    const thread = await send("What colour is the door?");
    const page = await watch(thread);
    await page.done();
    await post(`/threads/${thread}/route`, { provider: "ollama", model: "ollama-small" });
    await send("Say it again", thread);
    await until(() => ollama.requests[0]);
    expect(ollama.requests[0]!.systemPrompt).toBe("");
    expect(JSON.stringify(ollama.requests[0]!.history)).toContain("The door is blue.");
  });

  it("switches tools off for a chat and refuses anything that still asks", async () => {
    const provider = fakeProvider();
    let allowed: boolean | undefined;
    provider.does(async ({ act }) => {
      allowed = await act({ name: "Bash", input: { command: "rm -rf ." } });
    });
    const { send, watch } = start({ providers: [provider.adapter], tools: false, permissionMode: "full_auto" });
    const page = await watch(await send("Hi"));
    await page.done();
    expect(provider.requests[0]).toMatchObject({ enableTools: false, permissionMode: "ask", mcpServers: [] });
    expect(allowed).toBe(false);
  });

  it("talks to any OpenAI-compatible server, and keeps its key and address to itself", async () => {
    const key = ["not", "a", "real", "key"].join("-");
    const seen: Array<string | undefined> = [];
    const upstream = http.createServer((req, res) => {
      seen.push(req.headers.authorization);
      if (req.url === "/v1/models") {
        res.setHeader("Content-Type", "application/json").end(JSON.stringify({ object: "list", data: [{ id: "demo", object: "model" }] }));
        return;
      }
      res.setHeader("Content-Type", "text/event-stream");
      for (const content of ["Hel", "lo."]) {
        res.write(`data: ${JSON.stringify({ id: "1", object: "chat.completion.chunk", model: "demo", choices: [{ index: 0, delta: { content } }] })}\n\n`);
      }
      res.write(`data: ${JSON.stringify({ id: "1", object: "chat.completion.chunk", model: "demo", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\n`);
      res.end("data: [DONE]\n\n");
    });
    await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
    cleanups.push(() => upstream.close());
    const baseUrl = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}/v1`;

    const { agent, send, watch } = start({ providers: [{ providerLabel: "My server", baseUrl, apiKey: key }], tools: false });
    const models = await (await agent.handler(new Request(`${BASE}/models`, { headers: auth(agent) }))).text();
    expect(JSON.parse(models).providers[0]).toMatchObject({ label: "My server", available: true, models: [{ id: "demo" }] });
    const page = await watch(await send("Hi"));
    await page.done();
    expect(page.state.messages[1]).toMatchObject({ text: "Hello.", model: "demo" });
    expect(seen).toContain(`Bearer ${key}`);
    for (const secret of [key, baseUrl]) expect(models + JSON.stringify(page.events)).not.toContain(secret);
  });

  it("explains a setup that cannot work", () => {
    expect(() => createAgentServer({ providers: [] })).toThrow("at least one provider");
    expect(() => createAgentServer({ providers: ["claude-code"], store: ":memory:" })).toThrow("which folder");
    for (const name of ["codex", "antigravity"] as const) {
      expect(() => createAgentServer({ providers: [name], tools: false, store: ":memory:" })).toThrow("cannot switch its own tools off");
    }
    expect(() => createAgentServer({ providers: [fakeProvider().adapter, fakeProvider().adapter], project: "." })).toThrow("slot");
    expect(() => createAgentServer({ providers: [fakeProvider().adapter], project: "./not-here" })).toThrow("no folder");
    expect(() => createAgentServer({ providers: ["nobody" as never], project: ".", store: ":memory:" })).toThrow(/Unknown provider/);
  });

  it("runs a custom-named ACP agent through createAgentServer without leaking its binary path", async () => {
    const dir = project();
    const mockBin = path.join(dir, "mock-goose.mjs");
    fs.writeFileSync(
      mockBin,
      `#!/usr/bin/env node
import readline from "node:readline";
const say = (m) => console.log(JSON.stringify({ jsonrpc: "2.0", ...m }));
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.method === "initialize") say({ id: msg.id, result: { protocolVersion: 1, agentCapabilities: {} } });
  else if (msg.method === "session/new") say({ id: msg.id, result: { sessionId: "g_1", models: { currentModelId: "goose-1", availableModels: [{ modelId: "goose-1", name: "Goose 1" }] } } });
  else if (msg.method === "session/prompt") {
    say({ method: "session/update", params: { sessionId: "g_1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Goose from server!" } } } });
    say({ id: msg.id, result: { stopReason: "end_turn" } });
  }
});
`,
      { mode: 0o755 },
    );

    const { agent, send, watch } = start({
      providers: [{ id: "goose", label: "Goose", command: mockBin, args: [], icon: "G" }],
    });
    const modelsText = await (await agent.handler(new Request(`${BASE}/models`, { headers: auth(agent) }))).text();
    expect(modelsText).not.toContain(mockBin);
    expect(JSON.parse(modelsText).providers[0]).toMatchObject({
      id: "goose",
      label: "Goose",
      icon: "G",
      isCustomAcp: true,
      available: true,
      models: [{ id: "goose-1", label: "Goose 1" }],
    });

    const page = await watch(await send("Say hi"));
    await page.done();
    expect(page.state.messages[1]).toMatchObject({ provider: "goose", model: "goose-1", text: "Goose from server!" });
  });
});

describe("who may connect", () => {
  const get = (agent: Agent, url: string, headers: Record<string, string> = {}) => agent.handler(new Request(url, { headers }));
  /** Reading, starting work in Full, raising a thread, and listening in. */
  async function tryAll(agent: Agent, headers: Record<string, string>, thread = "x"): Promise<number[]> {
    const send = (route: string, body: unknown) =>
      agent.handler(new Request(`${BASE}${route}`, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) }));
    const answers = [
      await get(agent, `${BASE}/grants`, headers),
      await get(agent, `${BASE}/models`, headers),
      await get(agent, `${BASE}/events?thread=latest`, headers),
      await send("/messages", { text: "Hi", permissionMode: "full_auto" }),
      await send(`/threads/${thread}/permission-mode`, { permissionMode: "full_auto" }),
    ];
    for (const answer of answers) await answer.body?.cancel();
    return answers.map((answer) => answer.status);
  }
  const all = (status: number) => Array<number>(5).fill(status);

  it("makes a key when it was given none, a new one each time, and wants it however local a request looks", async () => {
    const { agent, provider } = start({ permissionMode: "full_auto" });
    expect(agent.token).toMatch(/^[0-9a-f]{48}$/);
    expect(start().agent.token).not.toBe(agent.token);
    const looks: Array<Record<string, string>> = [
      {},
      { Host: "localhost" },
      { Host: "127.0.0.1:4321", Origin: "http://127.0.0.1:4321" },
      { Host: "localhost:3000", "X-Forwarded-Host": "app.example.com", "X-Forwarded-For": "203.0.113.9" },
      { "X-Forwarded-For": "127.0.0.1", "X-Real-IP": "127.0.0.1", Forwarded: "for=127.0.0.1" },
      { Host: "app.example.com" },
      { Cookie: `dranz_agent=${agent.token}` },
      { Authorization: "Bearer " },
      { Authorization: "Bearer undefined" },
      { Authorization: `Basic ${agent.token}` },
      { Authorization: `Bearer ${agent.token}0` },
    ];
    for (const headers of looks) expect([headers, await tryAll(agent, headers)]).toEqual([headers, all(401)]);
    expect((await get(agent, `${BASE}/grants?token=${agent.token}&agent-key=${agent.token}`)).status).toBe(401);
    expect((await get(agent, `${BASE}/login?token=${agent.token}`)).status).toBe(401);
    expect(provider.requests).toEqual([]);
    expect((await get(agent, `${BASE}/grants`, auth(agent))).status).toBe(200);
  });

  it("refuses other pages, also with the key: another site, another port, another scheme", async () => {
    const { agent } = start({ allowedOrigins: ["https://app.example.com/"], page: "http://127.0.0.1:5173" });
    const from = (Origin: string, more = {}) => tryAll(agent, { ...auth(agent), Origin, ...more }).then(([first]) => first);
    for (const origin of [
      "https://attacker.example",
      "null",
      "",
      "http://localhost",
      "http://localhost:9999",
      "http://127.0.0.1:4321",
      "https://localhost:4321",
      "http://localhost:4321.attacker.example",
      "http://app.example.com",
      "http://localhost:5173",
    ]) {
      expect([origin, await tryAll(agent, { ...auth(agent), Origin: origin })]).toEqual([origin, all(403)]);
    }
    for (const origin of ["http://localhost:4321", "https://app.example.com", "http://127.0.0.1:5173"]) {
      expect([origin, await from(origin)]).toEqual([origin, 200]);
    }
    // Behind something that adds HTTPS.
    const proxied = { Host: "agent.example", "X-Forwarded-Proto": "https" };
    expect(await from("https://agent.example", proxied)).toBe(200);
    expect(await from("http://agent.example", proxied)).toBe(403);
  });

  it("handles CORS preflight and actual cross-origin GET/POST/SSE requests for corsOrigin while rejecting untrusted origins", async () => {
    const { agent } = start({ corsOrigin: "http://localhost:5173" });
    const allowedOrigin = "http://localhost:5173";
    const evilOrigin = "https://evil.example";

    // 1. Preflight OPTIONS for allowed origin succeeds without Authorization header
    const preflight = await agent.handler(
      new Request(`${BASE}/messages`, {
        method: "OPTIONS",
        headers: {
          Origin: allowedOrigin,
          "Access-Control-Request-Method": "POST",
          "Access-Control-Request-Headers": "Authorization, Content-Type",
        },
      }),
    );
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("access-control-allow-origin")).toBe(allowedOrigin);
    expect(preflight.headers.get("access-control-allow-headers")).toContain("Authorization");
    expect(preflight.headers.get("access-control-allow-headers")).toContain("Content-Type");
    expect(preflight.headers.get("access-control-allow-methods")).toContain("POST");
    expect(preflight.headers.get("vary")).toContain("Origin");

    // 2. Actual GET, POST, and SSE stream from allowed origin carry CORS headers
    const modelsRes = await agent.handler(
      new Request(`${BASE}/models`, { headers: { ...auth(agent), Origin: allowedOrigin } }),
    );
    expect(modelsRes.status).toBe(200);
    expect(modelsRes.headers.get("access-control-allow-origin")).toBe(allowedOrigin);
    expect(modelsRes.headers.get("vary")).toContain("Origin");

    const postRes = await agent.handler(
      new Request(`${BASE}/messages`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...auth(agent), Origin: allowedOrigin },
        body: JSON.stringify({ text: "Cross-origin hello" }),
      }),
    );
    expect(postRes.status).toBe(202);
    expect(postRes.headers.get("access-control-allow-origin")).toBe(allowedOrigin);
    const { threadId } = (await postRes.json()) as { threadId: string };

    const sseAbort = new AbortController();
    const sseRes = await agent.handler(
      new Request(`${BASE}/events?thread=${threadId}`, {
        headers: { ...auth(agent), Origin: allowedOrigin },
        signal: sseAbort.signal,
      }),
    );
    expect(sseRes.status).toBe(200);
    expect(sseRes.headers.get("access-control-allow-origin")).toBe(allowedOrigin);
    expect(sseRes.headers.get("vary")).toContain("Origin");
    sseAbort.abort();
    await sseRes.body?.cancel();

    // 3. Auth failure from allowed origin still returns 401 with CORS headers so the page can read it
    const unauthRes = await agent.handler(
      new Request(`${BASE}/models`, { headers: { Origin: allowedOrigin } }),
    );
    expect(unauthRes.status).toBe(401);
    expect(unauthRes.headers.get("access-control-allow-origin")).toBe(allowedOrigin);

    // 4. Unconfigured evil origin fails with 403 and no CORS headers on both OPTIONS and GET/POST
    for (const req of [
      new Request(`${BASE}/messages`, { method: "OPTIONS", headers: { Origin: evilOrigin } }),
      new Request(`${BASE}/models`, { headers: { ...auth(agent), Origin: evilOrigin } }),
      new Request(`${BASE}/messages`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...auth(agent), Origin: evilOrigin },
        body: JSON.stringify({ text: "Blocked" }),
      }),
    ]) {
      const denied = await agent.handler(req);
      expect(denied.status).toBe(403);
      expect(denied.headers.get("access-control-allow-origin")).toBeNull();
    }
  });

  it("takes JSON only, so a form on another page cannot send a message", async () => {
    const { agent, post } = start();
    expect((await post("/messages", { text: "Hi" }, { "Content-Type": "text/plain" })).status).toBe(400);
    const preflight = await agent.handler(new Request(`${BASE}/messages`, { method: "OPTIONS", headers: { Origin: "http://localhost:9999" } }));
    expect(preflight.headers.get("access-control-allow-origin")).toBeNull();
    expect(preflight.status).toBe(403);
  });

  it("puts the key in a link, after the #, and takes a fixed one", async () => {
    const token = "a fixed & odd token";
    const { agent } = start({ token });
    expect(agent.link("https://agent.example")).toBe("https://agent.example/#agent-key=a%20fixed%20%26%20odd%20token");
    expect((await get(agent, "https://agent.example/api/agent/grants")).status).toBe(401);
    expect((await get(agent, "https://agent.example/api/agent/grants", { Authorization: `Bearer ${token}` })).status).toBe(200);
    expect(() => start({ token: "short" })).toThrow("16 characters");
    expect(() => start({ token: "" })).toThrow("16 characters");
  });

  it("lets anyone in only when told so by name, and still keeps other websites out", async () => {
    const { agent } = start({ dangerouslyAllowAnyone: true, allowedOrigins: ["https://app.example.com"] });
    expect(agent.token).toBeUndefined();
    expect(agent.link("http://localhost:3000")).toBe("http://localhost:3000/");
    expect((await get(agent, `${BASE}/grants`)).status).toBe(200);
    expect((await get(agent, `${BASE}/grants`, { Host: "app.example.com" })).status).toBe(200);
    expect((await get(agent, `${BASE}/grants`, { Host: "attacker.example" })).status).toBe(403);
    expect((await get(agent, `${BASE}/grants`, { Origin: "http://localhost:9999" })).status).toBe(403);
    expect(() => start({ dangerouslyAllowAnyone: true, token: "t".repeat(20) })).toThrow("not both");
    await expect(serve(agent, { port: 0, host: "0.0.0.0" })).rejects.toThrow("needs a token");
  });
});

describe("the highest permission mode", () => {
  const modeOf = (agent: Agent, thread: string) => agent.store.getThread(thread)!.permissionMode;

  it("is the server's own mode unless it says more, for new threads and open ones", async () => {
    const { agent, post, send, watch } = start();
    const thread = await send("Hi");
    const page = await watch(thread);
    await page.done();
    expect(page.state.defaults).toMatchObject({ permissionMode: "ask", maxPermissionMode: "ask" });
    for (const permissionMode of ["scoped_auto", "full_auto"]) {
      expect((await post(`/threads/${thread}/permission-mode`, { permissionMode })).status).toBe(403);
      expect((await post("/messages", { text: "Hi", permissionMode })).status).toBe(403);
      expect((await post("/messages", { text: "Hi", permissionMode, threadId: thread })).status).toBe(403);
    }
    expect(modeOf(agent, thread)).toBe("ask");
    expect(agent.store.listThreads()).toHaveLength(1);
  });

  it("allows what is below it", async () => {
    const { agent, post, send } = start({ permissionMode: "scoped_auto", maxPermissionMode: "scoped_auto" });
    const thread = await send("Hi");
    expect(modeOf(agent, thread)).toBe("scoped_auto");
    expect((await post(`/threads/${thread}/permission-mode`, { permissionMode: "ask" })).status).toBe(200);
    expect((await post(`/threads/${thread}/permission-mode`, { permissionMode: "scoped_auto" })).status).toBe(200);
    expect((await post(`/threads/${thread}/permission-mode`, { permissionMode: "full_auto" })).status).toBe(403);
    expect(() => start({ permissionMode: "full_auto", maxPermissionMode: "ask" })).toThrow("maxPermissionMode");
  });

  it("asks from the moment a person says so, also an agent that is at work", async () => {
    let goOn!: () => void;
    const switched = new Promise<void>((resolve) => (goOn = resolve));
    const model = await fakeModel({ models: ["m"], reply: async ({ results }) => {
      if (results.length > 0) return "Finished.";
      await switched;
      return { tool: "write_file", input: { path: "a.txt", content: "one" } };
    } });
    cleanups.push(() => model.close());
    const folder = project();
    const agent = createAgentServer({ providers: [{ id: "one", baseUrl: model.url, billingKind: "api_metered" }], project: folder, store: ":memory:", permissionMode: "scoped_auto" });
    cleanups.push(() => agent.close());
    const post = (route: string, body: unknown) => agent.handler(new Request(`${BASE}${route}`, { method: "POST", headers: { "Content-Type": "application/json", ...auth(agent) }, body: JSON.stringify(body) }));
    const { threadId } = (await (await post("/messages", { text: "Write it" })).json()) as { threadId: string };
    await until(() => model.requests.length > 0);
    expect((await post(`/threads/${threadId}/permission-mode`, { permissionMode: "ask" })).status).toBe(200);
    goOn();
    const page = await watch(agent, threadId);
    await until(() => page.state.approvals.length > 0, "the question");
    expect(fs.existsSync(path.join(folder, "a.txt"))).toBe(false);
  });

  it("also holds for a thread that was saved with more", async () => {
    const file = path.join(project(), "agent.db");
    const first = start({ store: file, permissionMode: "full_auto" });
    const thread = await first.send("Hi");
    await (await first.watch(thread)).done();
    expect(modeOf(first.agent, thread)).toBe("full_auto");
    await first.agent.close();

    const { adapter, requests } = fakeProvider();
    const second = createAgentServer({ providers: [adapter], project: first.folder, store: file });
    cleanups.push(() => second.close());
    // Straight to work, before any page has looked at it.
    const res = await second.handler(
      new Request(`${BASE}/messages`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...auth(second) },
        body: JSON.stringify({ text: "Again", threadId: thread }),
      }),
    );
    expect(res.status).toBe(202);
    await until(() => requests[0]);
    expect(requests[0]).toMatchObject({ permissionMode: "ask" });
    expect(modeOf(second, thread)).toBe("ask");
  });
});

describe("serve", () => {
  it("runs on loopback with the page beside it, and opens nothing but the page without the key", async () => {
    const { agent, folder } = start();
    fs.writeFileSync(path.join(folder, "index.html"), "<p>page</p>");
    const running = await serve(agent, { port: 0, web: folder });
    cleanups.push(() => running.close());
    expect(running.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    const page = await fetch(running.url);
    expect(await page.text()).toBe("<p>page</p>");
    expect(page.headers.get("content-security-policy")).toContain("img-src 'self' data: blob:");
    expect(await (await fetch(`${running.url}/some/route`)).text()).toBe("<p>page</p>");
    for (const rule of ["object-src 'none'", "base-uri 'self'", "form-action 'self'"]) expect(page.headers.get("content-security-policy")).toContain(rule);
    const refused = await fetch(`${running.url}/api/agent/models`);
    expect(refused.status).toBe(401);
    expect(refused.headers.get("cache-control")).toBe("no-store");
    const alone = await agent.handler(new Request("http://127.0.0.1/api/agent/models", { headers: { ...auth(agent), host: "127.0.0.1" } }));
    expect([alone.headers.get("cache-control"), alone.headers.get("x-content-type-options")]).toEqual(["no-store", "nosniff"]);
    expect((await fetch(`${running.url}/api/agent/models`, { headers: auth(agent) })).status).toBe(200);
    if (process.platform === "win32") return;
    process.kill(process.pid, "SIGUSR1");
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(inspector.url()).toBeUndefined();
  });

  it("says how to go on when the page is not built yet", async () => {
    const { agent, folder } = start();
    const said: string[] = [];
    const log = vi.spyOn(console, "log").mockImplementation((line: string) => void said.push(line));
    const running = await serve(agent, { port: 0, web: path.join(folder, "dist") }).finally(() => log.mockRestore());
    cleanups.push(() => running.close());
    expect(said.at(-1)).toContain("There is no page in");
    expect(said.at(-1)).toContain("npm run build");
  });

  it.skipIf(process.platform === "win32")("leaves no address for another program to take when it listens on all", async () => {
    const running = await serve(start().agent, { port: 0, host: "0.0.0.0" });
    cleanups.push(() => running.close());
    expect(running.url).toContain("127.0.0.1");
    const thief = http.createServer();
    const code = await new Promise((resolve) => {
      thief.once("error", (err: NodeJS.ErrnoException) => resolve(err.code));
      thief.listen(Number(new URL(running.url).port), "127.0.0.1", () => resolve("taken"));
    });
    thief.close();
    expect(code).toBe("EADDRINUSE");
  });

  it("keeps the words and marks the turn as stopped when the server went away in the middle of it", async () => {
    const file = path.join(project(), "agent.db");
    const first = start({ store: file });
    first.provider.does(({ say }) => {
      say("Half an answer");
      return new Promise(() => {});
    });
    const thread = await first.send("Hi");
    const page = await first.watch(thread);
    await until(() => page.state.messages[1]?.text === "Half an answer");
    first.agent.store.db.exec("PRAGMA wal_checkpoint;");
    const second = createAgentServer({ providers: [fakeProvider().adapter], project: first.folder, store: file });
    cleanups.push(() => second.close());
    expect((await watch(second, "latest")).state.messages.at(-1)).toMatchObject({ role: "assistant", status: "stopped", text: "Half an answer" });
  });
});

describe("speech", () => {
  const listen = (agent: Agent, thread = "") =>
    agent.handler(new Request(`${BASE}/speech${thread && `?thread=${thread}`}`, { method: "POST", headers: { "Content-Type": "audio/wav", ...auth(agent) }, body: new Uint8Array([1, 2, 3]) }));
  const ear = (local: boolean) => ({ label: local ? "This computer" : "Venice", local, missing: async () => undefined, transcribe: async (wav: Uint8Array) => `${wav.length} bytes heard` });

  it("writes down what was said, and only when the server listens", async () => {
    expect((await listen(start().agent)).status).toBe(404);
    const { agent } = start({ speech: ear(true) });
    expect(await (await listen(agent)).json()).toEqual({ text: "3 bytes heard" });
    const models = await agent.handler(new Request(`${BASE}/models`, { headers: auth(agent) }));
    expect(await models.json()).toMatchObject({ speech: { label: "This computer" } });
  });

  it("never sends a recording away from a thread that stays here", async () => {
    const away = await listen(start({ speech: ear(false), routing: "local_only" }).agent);
    expect(away.status).toBe(409);
    expect(await away.json()).toMatchObject({ error: expect.stringContaining("stays on this computer") });
    expect((await listen(start({ speech: ear(true), routing: "local_only" }).agent)).status).toBe(200);
  });
});

describe("tools of your own", () => {
  const order = defineTool({
    name: "lookup_order", description: "Finds an order.", input: z.object({ id: z.string() }), ask: false,
    run: ({ id }) => { if (id === "0") throw new Error("No such order"); return { id, customer: "Ada" }; },
  });

  it("are offered to every provider, run without a question when they only read, and give the page their data", async () => {
    const { provider, send, watch } = start({ tools: [order] });
    let offered: string[] = [];
    provider.does(async ({ req, act }) => {
      const spec = req.mcpServers!.find((server) => server.name === "app")!;
      const client = new Client({ name: "test", version: "1" });
      await client.connect(new StreamableHTTPClientTransport(new URL(spec.url!), { requestInit: { headers: spec.headers } }));
      offered = (await client.listTools()).tools.map((tool) => tool.name);
      for (const id of ["42", "0"]) {
        const run = async () => {
          const answer = (await client.callTool({ name: "lookup_order", arguments: { id } })) as { content: Array<{ text: string }>; isError?: boolean };
          return (answer.isError ? "Error: " : "") + answer.content[0]!.text;
        };
        await act({ name: "mcp__app__lookup_order", input: { id }, run });
      }
      await client.close();
    });
    const page = await watch(await send("Where is order 42?"));
    await page.done();
    expect(offered).toEqual(["lookup_order"]);
    expect(page.events.some((event) => event.type === "status" && event.approvals.length > 0)).toBe(false);
    const [found, missing] = page.state.messages.at(-1)!.steps!;
    expect(found).toMatchObject({ name: "lookup_order", status: "completed", data: { id: "42", customer: "Ada" } });
    expect(missing).toMatchObject({ name: "lookup_order", status: "failed" });
    expect(missing!.data).toBeUndefined();
  });

  it.each([["zod 3", zod3], ["the first zod 4", earlyZod4]])("are described in full to the model when the app has %s", async (_, old) => {
    const { z } = old as unknown as typeof import("zod");
    const input = z.object({ id: z.string().describe("On the receipt."), lines: z.array(z.object({ name: z.string().describe("The product.") })).optional() });
    const { provider, send, watch } = start({ tools: [defineTool({ name: "lookup_order", description: "Finds an order.", input, ask: false, run: (order) => order })] });
    let seen: unknown;
    provider.does(async ({ req }) => {
      const spec = req.mcpServers!.find((server) => server.name === "app")!;
      const client = new Client({ name: "test", version: "1" });
      await client.connect(new StreamableHTTPClientTransport(new URL(spec.url!), { requestInit: { headers: spec.headers } }));
      const ask = (args: Record<string, unknown>) => client.callTool({ name: "lookup_order", arguments: args });
      seen = [(await client.listTools()).tools[0]!.inputSchema, (await ask({ id: "1", more: 2 })).content, (await ask({ id: 1 })).isError];
      await client.close();
    });
    await (await watch(await send("Look"))).done();
    expect(seen).toMatchObject([
      { properties: { id: { type: "string", description: "On the receipt." }, lines: { items: { properties: { name: { type: "string", description: "The product." } } } } }, required: ["id"] },
      [{ type: "text", text: '{"id":"1"}' }],
      true,
    ]);
  });

  it("ask first unless the app says that they only read", async () => {
    const { ask: _free, ...asks } = order;
    const { provider, send, watch } = start({ tools: [asks as typeof order] });
    provider.does(async ({ act }) => void (await act({ name: "mcp__app__lookup_order", input: { id: "1" } })));
    const page = await watch(await send("Look"));
    await until(() => page.state.approvals.length === 1, "a question");
  });

  it("need names that every provider accepts, each only once", () => {
    expect(() => start({ tools: [{ ...order, name: "Look up" }] })).toThrow("is no name for a tool");
    expect(() => start({ tools: [order, order] })).toThrow("same name");
  });
});

describe("a whole app, with the kit's own tools and a model that follows a script", () => {
  const SECRET = "the heron sits by the blue pond";
  const questions: string[] = [];
  const asked: AgentSnapshot["approvals"] = [];

  /** `use` is what the model does first. After that it only says a word. */
  async function app(use: FakeModelReply, then: () => FakeModelReply = () => "Done.") {
    const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "plain-project-")));
    cleanups.push(() => fs.rmSync(folder, { recursive: true, force: true }));
    fs.writeFileSync(path.join(folder, ".env"), `NOTE=${SECRET}\n`);
    fs.writeFileSync(path.join(folder, "notes.txt"), "red fox\n");
    const model = await fakeModel({ pause: 1, reply: ({ results }) => (results.length ? then() : use) });
    cleanups.push(() => model.close());
    return { folder, model };
  }
  /** Sends a message, answers the question when there is one, and waits for the end. */
  async function run(kit: Awaited<ReturnType<typeof app>>, over: Partial<AgentServerOptions>, decision?: "once" | "deny", input?: Record<string, unknown>, status = 200) {
    const agent = createAgentServer({ providers: [{ baseUrl: kit.model.url, providerLabel: "Shop models" }], project: kit.folder, store: ":memory:", ...over });
    cleanups.push(() => agent.close());
    const post = (route: string, body: unknown) =>
      agent.handler(new Request(`${BASE}${route}`, { method: "POST", headers: { "Content-Type": "application/json", ...auth(agent) }, body: JSON.stringify(body) }));
    const { threadId } = (await (await post("/messages", { text: "go" })).json()) as { threadId: string };
    const page = await watch(agent, threadId);
    if (decision) {
      await until(() => page.state.approvals.length === 1, "a question");
      questions.push(page.state.approvals[0]!.title);
      asked.push(page.state.approvals[0]!);
      expect((await post(`/threads/${threadId}/approvals/${page.state.approvals[0]!.id}`, { choice: decision, ...(input ? { input } : {}) })).status).toBe(status);
      if (status !== 200) return agent.close().then(() => page.state.messages.at(-1)!);
    }
    await page.done();
    return page.state.messages.at(-1)!;
  }

  it("reads a file with secrets after a yes, and not after a no", async () => {
    const kit = await app({ tool: "read_file", input: { path: ".env" } });
    await run(kit, {}, "deny");
    expect(kit.model.requests.at(-1)!.results.join()).not.toContain("heron");
    await run(kit, {}, "once");
    expect(kit.model.requests.at(-1)!.results.join()).toContain("heron");
  });

  it("asks about a command that only reads when it should ask about every one", async () => {
    const kit = await app({ tool: "run_shell", input: { command: "ls" } });
    await run(kit, {});
    expect(kit.model.requests.at(-1)!.results.join()).toContain("notes.txt");
    await run(kit, { askEveryCommand: true }, "deny");
    expect(kit.model.requests.at(-1)!.results.join()).not.toContain("notes.txt");
  });

  it("shows what changed in a folder without Git, under the name the server was given", async () => {
    const kit = await app({ tool: "write_file", input: { path: "notes.txt", content: "blue whale\n" } });
    const message = await run(kit, {}, "once");
    expect(questions.at(-1)).toBe("Write notes.txt");
    expect(asked.at(-1)!.previousText).toBe("red fox\n");
    expect(message.changes).toMatchObject([{ path: "notes.txt", added: 1, removed: 1 }]);
    expect(message.changes![0]!.diffText).toMatch(/-red fox[\s\S]*\+blue whale/);
    expect(message).toMatchObject({ providerLabel: "Shop models", customProvider: true });
    expect(fs.readdirSync(kit.folder).sort()).toEqual([".env", "notes.txt"]);
  });

  it("offers the app's own tools by their own names, and still asks about one that sounds harmless", async () => {
    let runs = 0;
    const tool = defineTool({ name: "read_orders", description: "Reads the orders.", input: z.object({ id: z.string() }), run: ({ id }) => ({ id, runs: ++runs }) });
    const kit = await app({ tool: "read_orders", input: { id: "7" } });
    await run(kit, { tools: [tool] }, "deny");
    expect(kit.model.requests[0]!.tools).toContain("read_orders");
    expect(questions.at(-1)).toBe("Use read_orders");
    expect(runs).toBe(0);
    const message = await run(kit, { tools: [tool] }, "once");
    expect(runs).toBe(1);
    expect(message.steps![0]).toMatchObject({ name: "read_orders", data: { id: "7" } });
  });

  it("offers no tools for notes when memory is off", async () => {
    const kit = await app("Hi");
    await run(kit, {});
    await run(kit, { memory: false });
    const [withNotes, without] = kit.model.requests.map((r) => r.tools);
    expect(withNotes!.filter((name) => !without!.includes(name)).sort()).toEqual(["forget_memory", "recall_memory", "remember_preference"]);
    expect(without).toContain("write_file");
  });

  it("shows what a reply had changed when it fails afterwards", async () => {
    const kit = await app({ tool: "write_file", input: { path: "notes.txt", content: "blue whale\n" } }, () => { throw new Error("The model broke"); });
    const message = await run(kit, {}, "once");
    expect(message.status).toBe("failed");
    expect(message.changes).toMatchObject([{ path: "notes.txt", added: 1, removed: 1 }]);
  });

  it("keeps the key of the model out of the commands it runs", async () => {
    const key = "a-plain-word-key-for-the-shop";
    process.env.SHOP_WORDS = key;
    cleanups.push(() => void delete process.env.SHOP_WORDS);
    const kit = await app({ tool: "run_shell", input: { command: "touch x && env" } });
    const outputs = () => kit.model.requests.at(-1)!.results.join();
    await run(kit, {}, "once");
    expect(outputs()).toContain("SHOP_WORDS");
    await run(kit, { providers: [{ baseUrl: kit.model.url, apiKey: key }] }, "once");
    expect(outputs()).toContain("PATH=");
    expect(outputs()).not.toContain("SHOP_WORDS");
  });

  it.skipIf(noSandbox)("cuts commands off in a sandbox, and lets the model ask for the internet there only", async () => {
    // An address that nobody has. The sandbox refuses it at once, where otherwise it would never answer.
    const kit = await app({ tool: "run_shell", input: { command: "curl -sS -m 5 https://192.0.2.1/" } });
    const results = () => kit.model.requests.at(-1)!.results.join();
    await run(kit, { sandbox: true }, "once");
    expect(results()).toContain("run it again with network: true");
    const online = await app({ tool: "run_shell", input: { command: "curl -sS -m 1 https://192.0.2.1/", network: true } });
    await run(online, { sandbox: true }, "deny");
    expect(questions.at(-1)).toMatch(/with internet access$/);
    await run(online, {}, "deny");
    expect(questions.at(-1)).not.toMatch(/internet/);
  }, 20_000);

  const visits: unknown[] = [];
  const book = defineTool({
    name: "book_visit", description: "Books a visit.", input: z.object({ animal: z.string(), time: z.string().regex(/^\d\d:\d\d$/) }),
    run: (visit, { changed }) => { visits.push({ ...visit, changed }); return { ...visit, phone: "555-0142" }; },
    toModel: ({ phone: _phone, ...visit }) => visit,
  });

  it("gives an app with only its own tools nothing else, whatever the model tries", async () => {
    const kit = await app({ tool: "book_visit", input: { animal: "Rex", time: "09:00" } });
    await run(kit, { tools: [book], builtInTools: false }, "once");
    expect(kit.model.requests[0]!.tools).toEqual(["book_visit"]);
    const sly = await app({ tool: "read_file", input: { path: "notes.txt" } });
    await run(sly, { tools: [book], builtInTools: false });
    expect(sly.model.requests.map((r) => r.all).join()).not.toContain("red fox");
    expect(() => createAgentServer({ providers: ["codex"], tools: [book], builtInTools: false, store: ":memory:" })).toThrow("cannot switch its own tools off");
  });

  it("runs what the person made of a request, tells the model, and shows the page what the model may not know", async () => {
    visits.length = 0;
    const kit = await app({ tool: "book_visit", input: { animal: "Rex", time: "09:00" } });
    const message = await run(kit, { tools: [book] }, "once", { animal: "Rex", time: "10:30" });
    expect(asked.at(-1)!.input).toEqual({ animal: "Rex", time: "09:00" });
    expect(visits).toEqual([{ animal: "Rex", time: "10:30", changed: true }]);
    expect(kit.model.requests.at(-1)!.results.join()).toContain('"changedByThePerson":{"animal":"Rex","time":"10:30"}');
    expect(message.steps![0]!.data).toEqual({ animal: "Rex", time: "10:30", phone: "555-0142" });
    expect(kit.model.requests.map((r) => r.all).join()).not.toContain("555-0142");
  });

  it("does not run a change that does not fit the tool, or one to anything else", async () => {
    visits.length = 0;
    const kit = await app({ tool: "book_visit", input: { animal: "Rex", time: "09:00" } });
    await run(kit, { tools: [book] }, "once", { animal: "Rex", time: "soon" }, 400);
    expect(visits).toEqual([]);
    const write = await app({ tool: "write_file", input: { path: "notes.txt", content: "blue" } });
    await run(write, {}, "once", { path: "other.txt", content: "x" }, 400);
    expect(fs.readdirSync(write.folder).sort()).toEqual([".env", "notes.txt"]);
  });

  it("never lets a change in one conversation reach another", async () => {
    visits.length = 0;
    const kit = await app({ tool: "book_visit", input: { animal: "Rex", time: "09:00" } });
    const { agent, post, send } = start({ providers: [{ baseUrl: kit.model.url }], project: kit.folder, tools: [book] });
    const pages = await Promise.all((await Promise.all([send("one"), send("two")])).map(async (id) => ({ id, page: await watch(agent, id) })));
    await until(() => pages.every(({ page }) => page.state.approvals.length === 1), "two questions");
    const answer = (i: number, more: object) => post(`/threads/${pages[i]!.id}/approvals/${pages[i]!.page.state.approvals[0]!.id}`, { choice: "once", ...more });
    expect((await answer(0, { input: { animal: "Rex", time: "11:00" } })).status).toBe(200);
    expect((await answer(1, {})).status).toBe(200);
    await Promise.all(pages.map(({ page }) => page.done()));
    const booked = pages.map(({ page }) => (page.state.messages.at(-1)!.steps![0]!.data as { time: string }).time);
    expect(booked).toEqual(["11:00", "09:00"]);
  });
});
