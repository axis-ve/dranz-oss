import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DranzStore } from "@dranz-oss/handoff";
import { createModelPin, type ProviderAdapter, type ProviderTurnCallbacks, type ProviderTurnRequest } from "@dranz-oss/protocol";
import { ClaudeCodeAdapter, CodexAppServerAdapter, createAcpAdapter, LmStudioAdapter, OllamaAdapter, OpenAiCompatibleAdapter, ProviderRegistry, TeamOrchestrator, VeniceAdapter } from "@dranz-oss/providers";

let dir: string, project: string, store: DranzStore, server: http.Server | undefined;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "dranz-end-"));
  project = path.join(dir, "repo");
  fs.mkdirSync(project);
  store = new DranzStore(":memory:");
});

afterEach(() => {
  store.close();
  server?.closeAllConnections();
  server?.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

/** A program that answers each line it gets with what `reply` makes of it. */
function program(reply: string): string {
  const file = path.join(dir, `agent-${fs.readdirSync(dir).length}.mjs`);
  fs.writeFileSync(file, `#!/usr/bin/env node
import readline from "node:readline";
const say = (m) => console.log(JSON.stringify({ jsonrpc: "2.0", ...m }));
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const msg = JSON.parse(line);
  ${reply}
}).on("close", () => process.exit(0));
`, { mode: 0o755 });
  return file;
}

/** Each agent, doing `turn` once it has the message. `text` and `end` are there for it to call. */
const codex = (turn: string) => new CodexAppServerAdapter({ binaryPath: program(`
  const answers = { initialize: { userAgent: "codex/0.190.0" }, "config/read": { config: {} }, "thread/start": { thread: { id: "th" } }, "turn/start": { turn: { id: "tu" } } };
  const tell = (method, params) => say({ method, params: { threadId: "th", ...params } });
  const text = (delta) => tell("item/agentMessage/delta", { itemId: "a", delta });
  const end = (status) => tell("turn/completed", { turn: { status } });
  if (answers[msg.method]) say({ id: msg.id, result: answers[msg.method] });
  if (msg.method === "turn/start") { ${turn} }`) });

const claude = (turn: string) => new ClaudeCodeAdapter({ binaryPath: program(`
  const out = (m) => console.log(JSON.stringify({ session_id: "s1", ...m }));
  const text = (words) => out({ type: "assistant", message: { id: "m1", content: [{ type: "text", text: words }] } });
  const end = (stop_reason) => out({ type: "result", subtype: "success", is_error: false, result: "", stop_reason, usage: { input_tokens: 5, output_tokens: 2 } });
  if (msg.type === "control_request") out({ type: "control_response", response: { subtype: "success", request_id: msg.request_id, response: { mcp_servers_applied: true } } });
  if (msg.type === "user") { ${turn} }`) });

const acp = (turn: string, opts: Partial<Parameters<typeof createAcpAdapter>[0]> = {}) => createAcpAdapter({ id: "fake", label: "Fake", ...opts, command: program(`
  const update = (update) => say({ method: "session/update", params: { sessionId: "s", update } });
  const text = (words) => update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: words } });
  const end = (stopReason, more) => say({ id: msg.id, result: { stopReason, ...more } });
  if (msg.method === "initialize") say({ id: msg.id, result: { protocolVersion: 1, agentCapabilities: {} } });
  if (msg.method === "session/new") say({ id: msg.id, result: { sessionId: "s" } });
  if (msg.method === "session/prompt") { ${turn} }`) });

async function http200(...chunks: object[]): Promise<ProviderAdapter> {
  server = http.createServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    res.end(`${chunks.map((choice) => `data: ${JSON.stringify({ choices: [{ index: 0, ...choice }] })}\n\n`).join("")}data: [DONE]\n\n`);
  });
  await new Promise<void>((done) => server!.listen(0, "127.0.0.1", done));
  return new OpenAiCompatibleAdapter({ id: "openrouter", baseUrl: `http://127.0.0.1:${(server.address() as { port: number }).port}/v1` });
}

const request = (adapter: ProviderAdapter, over: Partial<ProviderTurnRequest> = {}): ProviderTurnRequest =>
  ({ threadId: "t", projectId: "p", projectPath: project, branch: "main", pin: createModelPin(adapter.id, "m"), prompt: "go", permissionMode: "ask", ...over });

/** The same as a message in a thread: what was shown as it came, what was saved, and how the run was recorded. */
async function inThread(adapter: ProviderAdapter, callbacks: ProviderTurnCallbacks = {}, { signal }: { signal?: AbortSignal } = {}) {
  const registry = new ProviderRegistry();
  registry.register(adapter);
  const team = new TeamOrchestrator({ store, registry });
  const { id: projectId } = store.createProject({ name: "Shop", path: project });
  const thread = store.createThread({ projectId, title: "Work", activeProvider: adapter.id, activeModel: "m" });
  let shown = "", error: unknown;
  await team.sendMessage({ threadId: thread.id, text: "go", signal }, { ...callbacks, onDelta: (text) => { shown += text; callbacks.onDelta?.(text); } }).catch((err: unknown) => { error = err; });
  const saved = store.listEvents(thread.id, 100, ["assistant_message"]).at(-1)?.payload.text;
  const [run] = store.listRuns({ threadId: thread.id });
  return { shown, saved, run, error, usage: store.getUsageSummary() };
}

describe("an answer that was not finished", () => {
  const ends: Array<[string, () => ProviderAdapter | Promise<ProviderAdapter>, string, RegExp, object]> = [
    ["Codex was interrupted", () => codex(`text("The first step is to"); end("interrupted");`), "The first step is to", /was interrupted before it was finished/, { result: "interrupted", reason: "interrupted" }],
    ["Claude ran out of length", () => claude(`text("The first step is to"); end("max_tokens");`), "The first step is to", /cut off here/, { result: "interrupted", reason: "too_long" }],
    ["an ACP agent ran out of length", () => acp(`text("The first step is to"); end("max_tokens");`), "The first step is to", /cut off here/, { result: "interrupted", reason: "too_long" }],
    ["an ACP agent made too many requests", () => acp(`text("The first step is to"); end("max_turn_requests");`), "The first step is to", /most steps for one message/, { result: "interrupted", reason: "most_steps" }],
    ["an ACP agent refused", () => acp(`end("refusal");`), "", /declined to answer/, { result: "failed", reason: "declined" }],
    ["a model over HTTP ran out of length", () => http200({ delta: { content: "The first step is to" } }, { delta: {}, finish_reason: "length" }), "The first step is to", /cut off here/, { result: "interrupted", reason: "too_long" }],
    ["a model over HTTP was filtered", () => http200({ delta: {}, finish_reason: "content_filter" }), "", /declined to answer/, { result: "failed", reason: "declined" }],
  ];

  it.each(ends)("says so and does not count as finished when %s", async (_name, make, began, line, record) => {
    const { shown, saved, run } = await inThread(await make());
    expect(shown).toMatch(line);
    expect(shown.startsWith(began ? `${began}\n\n[` : "[")).toBe(true);
    expect(saved).toBe(shown);
    expect(run).toMatchObject(record);
  });

  it.each([
    ["Codex", () => codex(`text("Done."); end("completed");`)],
    ["Claude", () => claude(`text("Done."); end("end_turn");`)],
    ["an ACP agent", () => acp(`text("Done."); end("end_turn");`)],
    ["a model over HTTP", () => http200({ delta: { content: "Done." }, finish_reason: "stop" })],
  ] as Array<[string, () => ProviderAdapter | Promise<ProviderAdapter>]>)("adds nothing to a finished answer of %s", async (_name, make) => {
    const { shown, run } = await inThread(await make());
    expect(shown).toBe("Done.");
    expect(run?.result).toBe("finished");
  });
});

describe("a tool server that cannot start", () => {
  const notes = { name: "notes", command: process.execPath, args: ["-e", "0"] };
  const agents: Array<[string, () => ProviderAdapter | Promise<ProviderAdapter>]> = [
    ["Codex", () => codex(`text("Done."); end("completed");`)],
    ["Claude", () => claude(`text("Done."); end("end_turn");`)],
    ["an ACP agent", () => acp(`text("Done."); end("end_turn");`)],
    ["a model over HTTP", () => http200({ delta: { content: "Done." }, finish_reason: "stop" })],
  ];

  // With a link like this in the folder there is no sandbox for it. Where there is none at all, nobody is here to say yes.
  it.each(agents)("is named in the reply of %s", async (_name, make) => {
    fs.mkdirSync(path.join(dir, "elsewhere"));
    fs.symlinkSync(path.join(dir, "elsewhere"), path.join(project, ".claude"), "junction");
    const adapter = await make();
    const { text } = await adapter.runTurn(request(adapter, { mcpServers: [notes] }));
    expect(text).toMatch(/^Done\.\n\n\[The tool server "notes" did not start, so its tools were missing: .+\]$/);
  });

  it.each([
    ["Codex", () => codex(`tell("mcpServer/startupStatus/updated", { name: "notes", status: "failed", error: "No such file" }); text("Done."); end("completed");`), "No such file"],
    ["Claude", () => claude(`out({ type: "system", subtype: "init", mcp_servers: [{ name: "notes", status: "failed" }] }); text("Done."); end("end_turn");`), "Claude Code could not start it."],
  ] as Array<[string, () => ProviderAdapter, string]>)("is named when %s is the one that could not start it", async (_name, make, why) => {
    const adapter = make();
    const { text } = await adapter.runTurn(request(adapter, { mcpServers: [notes] }), { onPermissionRequest: async () => ({ approved: true }) });
    expect(text).toBe(`Done.\n\n[The tool server "notes" did not start, so its tools were missing: ${why}]`);
  });
});

describe("the tokens of a turn that did not finish", () => {
  const usage = (input: number, output: number) => `{ input_tokens: ${input}, output_tokens: ${output}, cache_read_input_tokens: 100 }`;
  const claudeCalls = `
  for (const id of ["m1", "m2"]) {
    out({ type: "stream_event", parent_tool_use_id: null, event: { type: "message_start", message: { id, usage: ${usage(1_000, 1)} } } });
    out({ type: "stream_event", parent_tool_use_id: null, event: { type: "content_block_delta", delta: { type: "text_delta", text: "Working." } } });
    out({ type: "stream_event", parent_tool_use_id: null, event: { type: "message_delta", usage: { output_tokens: 50 } } });
  }`;
  const codexCalls = `text("Working."); const last = { inputTokens: 2_200, outputTokens: 100, totalTokens: 2_300 }; tell("thread/tokenUsage/updated", { turnId: "tu", tokenUsage: { last, total: last } });`;
  const acpCalls = `update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Working." }, _meta: { usage: { inputTokens: 2_200, outputTokens: 100 } } });`;

  it.each([
    ["Codex", () => codex(codexCalls), () => codex(`${codexCalls} tell("turn/completed", { turn: { status: "failed", error: { message: "No" } } });`)],
    ["Claude", () => claude(claudeCalls), () => claude(`${claudeCalls} out({ type: "result", subtype: "error_during_execution", is_error: true, errors: ["No"] });`)],
    ["an ACP agent", () => acp(acpCalls), () => acp(`${acpCalls} say({ id: msg.id, error: { code: -32603, message: "No" } });`)],
  ] as Array<[string, () => ProviderAdapter, () => ProviderAdapter]>)("are counted for %s, stopped and failed", async (_name, stops, fails) => {
    const stop = new AbortController();
    const stopped = await inThread(stops(), { onUsage: ({ outputTokens }) => { if (outputTokens === 100) stop.abort(); } }, { signal: stop.signal });
    expect(stopped.error).toMatchObject({ code: "aborted" });
    expect(stopped.usage).toMatchObject({ totalTurns: 1, totalInputTokens: 2_200, totalOutputTokens: 100 });
    const failed = await inThread(fails());
    expect(failed.error).toMatchObject({ message: expect.stringContaining("No") });
    expect(failed.usage).toMatchObject({ totalTurns: 2, totalInputTokens: 4_400, totalOutputTokens: 200 });
  });

  it("are guessed for an agent that says them only at the end, and was stopped before", async () => {
    const stop = new AbortController();
    const { usage } = await inThread(acp(`text("A".repeat(400));`), { onDelta: () => stop.abort() }, { signal: stop.signal });
    expect(usage).toMatchObject({ totalTurns: 1, totalOutputTokens: 100 });
  });
});

describe("nothing left to spend", () => {
  const refusing = async (status: number, body: string): Promise<ProviderAdapter> => {
    server = http.createServer((_req, res) => res.writeHead(status, { "Content-Type": "application/json" }).end(body));
    await new Promise<void>((done) => server!.listen(0, "127.0.0.1", done));
    return new VeniceAdapter({ apiKey: "vk_test_123", baseUrl: `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`, maxRetries: 0 });
  };
  it.each([
    ["HTTP 402", () => refusing(402, '{"error":"Insufficient USD or Diem balance to complete request."}')],
    ["OpenAI's 429 for an empty account", () => refusing(429, '{"error":{"code":"insufficient_quota"}}')],
    ["Claude's billing error", () => claude(`out({ type: "assistant", error: "billing_error", message: { content: [{ type: "text", text: "Credit balance is too low" }] } }); out({ type: "result", subtype: "success", is_error: true, result: "Credit balance is too low" });`)],
    ["Antigravity's quota", () => acp(`say({ id: msg.id, error: { code: -32603, message: "You have exhausted your capacity on this model. Your quota will reset after 2h15m." } });`)],
  ] as Array<[string, () => ProviderAdapter | Promise<ProviderAdapter>]>)("is a limit and no failure of the model: %s", async (_name, make) => {
    const { error, run } = await inThread(await make());
    expect(error).toMatchObject({ code: "rate_limited", retryable: false });
    expect(run).toMatchObject({ result: "blocked", reason: "rate_limited" });
    expect(store.getReportCard().models).toEqual([]);
  });
});

describe("a server that is busy for a moment", () => {
  const makers: Array<[string, (url: string, opts?: { maxRetries: number }) => ProviderAdapter]> = [
    ["Venice", (url, opts) => new VeniceAdapter({ apiKey: "vk_test_123", baseUrl: `${url}/v1`, ...opts })],
    ["an OpenAI-style server", (url, opts) => new OpenAiCompatibleAdapter({ id: "openrouter", baseUrl: `${url}/v1`, ...opts })],
    ["LM Studio", (url, opts) => new LmStudioAdapter({ endpoint: url, ...opts })],
    ["Ollama", (url, opts) => new OllamaAdapter({ endpoint: url, ...opts })],
  ];

  it.each(makers)("is asked again by %s, and not when the app says so", async (_name, make) => {
    let asked = 0;
    server = http.createServer((req, res) => {
      if (!req.url!.endsWith("/chat/completions")) return res.end("{}");
      if (asked++ % 2 === 0) return res.writeHead(429, { "retry-after": "0" }).end("{}");
      res.writeHead(200, { "Content-Type": "text/event-stream" }).end(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: "ok" }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`);
    });
    await new Promise<void>((done) => server!.listen(0, "127.0.0.1", done));
    const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const adapter = make(url);
    await expect(adapter.runTurn(request(adapter))).resolves.toMatchObject({ text: "ok" });
    expect(asked).toBe(2);
    await expect(make(url, { maxRetries: 0 }).runTurn(request(adapter))).rejects.toMatchObject({ code: "rate_limited" });
    expect(asked).toBe(3);
  });

  it("is told about at once when it runs on this computer and is not there", async () => {
    const adapter = new LmStudioAdapter({ endpoint: "http://127.0.0.1:9" });
    const from = Date.now();
    await expect(adapter.runTurn(request(adapter))).rejects.toMatchObject({ code: "network_error", message: expect.stringContaining("Check that it is running") });
    expect(Date.now() - from).toBeLessThan(1_000);
  });
});

describe("a question that nobody answered", () => {
  const asks = (then: string) => `
    const call = { toolCallId: "t", title: "Run npm test", kind: "execute", rawInput: { command: "npm test" } };
    update({ sessionUpdate: "tool_call", status: "in_progress", ...call });
    say({ id: 900, method: "session/request_permission", params: { sessionId: "s", toolCall: call, options: [{ optionId: "y", kind: "allow_once", name: "y" }, { optionId: "n", kind: "reject_once", name: "n" }] } });
    globalThis.prompt = msg.id; } if (msg.id === 900) { msg.id = globalThis.prompt;
    update({ sessionUpdate: "tool_call_update", toolCallId: "t", status: "failed" }); ${then}`;
  const steps = () => store.listEvents(store.listThreads()[0]!.id, 10, ["tool_event"]).map(({ payload }) => [payload.status, payload.refusedBy]);

  it("is no refusal of the user's, whatever the agent makes of it", async () => {
    const { shown, saved, run } = await inThread(acp(asks(`text("The user denied permission."); end("end_turn");`)), { onPermissionRequest: async () => ({ approved: false, unanswered: true }) });
    expect(shown).toBe("The user denied permission.\n\n[Nobody answered a question of the agent's, so what it asked for was not done. Nobody said no to it.]");
    expect(saved).toBe(shown);
    expect(steps()).toEqual([["refused", "nobody"]]);
    expect(run).toMatchObject({ result: "blocked", reason: "refused" });
  });

  it.each([
    ["nobody answered", { approved: false, unanswered: true }, /^\[It ended without writing an answer, because nobody answered its question\. Nobody said no\./],
    ["the person said no", { approved: false }, /^\[It ended without writing an answer, after you said no/],
    ["the app has a rule", { approved: false, refusedBy: "rules" }, /^\[It ended without writing an answer, because something it wanted to do is not allowed here/],
    ["of nothing we know", { approved: true }, /^\[It ended without writing an answer\. Send/],
  ] as const)("says why a turn ended without a word because %s", async (_name, decision, words) => {
    const { shown, saved } = await inThread(acp(asks(`end("end_turn");`)), { onPermissionRequest: async () => decision });
    expect(shown).toMatch(words);
    expect(saved).toBe(shown);
  });

  it("is told to Claude in these words", async () => {
    const adapter = claude(`out({ type: "control_request", request_id: "c", request: { subtype: "can_use_tool", tool_name: "Bash", input: { command: "npm test" }, tool_use_id: "t" } }); }
  if (msg.type === "control_response") { text(msg.response.response.message); end("end_turn");`);
    const { text } = await adapter.runTurn(request(adapter), { onPermissionRequest: async () => ({ approved: false, unanswered: true }) });
    expect(text).toBe("Nobody answered this question. Nobody said no to it either.");
  });
});
