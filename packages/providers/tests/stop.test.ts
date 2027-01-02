import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createModelPin, type ProviderAdapter, type ProviderTurnRequest } from "@dranz-oss/protocol";
import { ClaudeCodeAdapter, CodexAppServerAdapter, createAcpAdapter, LmStudioAdapter, OllamaAdapter, OpenAiCompatibleAdapter, VeniceAdapter } from "@dranz-oss/providers";

let dir: string, project: string, server: http.Server, url: string;
let answer: (req: http.IncomingMessage, res: http.ServerResponse) => void = () => {};
/** Called with every line an agent gets and every request a server gets. */
let heard: string[];

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "dranz-stop-"));
  project = path.join(dir, "repo");
  fs.mkdirSync(project);
  heard = [];
  server = http.createServer((req, res) => { heard.push(req.url!); answer(req, res); });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});

afterEach(() => {
  server.closeAllConnections();
  server.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

/** An agent that does not listen to being told to end, and says what `reply` makes of each message. */
function agent(reply: string): string {
  const file = path.join(dir, "agent.mjs");
  fs.writeFileSync(file, `#!/usr/bin/env node
import fs from "node:fs";
import readline from "node:readline";
process.on("SIGTERM", () => {});
setInterval(() => {}, 1000);
const say = (m) => console.log(JSON.stringify({ jsonrpc: "2.0", ...m }));
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const msg = JSON.parse(line);
  const what = msg.method ?? msg.type ?? "answer";
  ${reply}
  fs.appendFileSync(${JSON.stringify(path.join(dir, "heard.txt"))}, what + "\\n");
});
`, { mode: 0o755 });
  return file;
}

const SILENT = { name: "silent", command: process.execPath, args: ["-e", "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)"] };

/** Runs a turn, presses Stop a moment after the other side has heard `until`, and gives back how long the turn went on. */
async function stopAfter(adapter: ProviderAdapter, until: string, over: Partial<ProviderTurnRequest> = {}): Promise<number> {
  const stop = new AbortController();
  const ended = adapter.runTurn({
    threadId: "t", projectId: "p", projectPath: project, branch: "main", pin: createModelPin(adapter.id, "m"), prompt: "go", permissionMode: "ask", signal: stop.signal, ...over,
  }).then(() => "answered", (err: { code?: string }) => err.code);
  const log = path.join(dir, "heard.txt");
  for (let i = 0; i < 400 && until && !heard.includes(until) && !(fs.existsSync(log) && fs.readFileSync(log, "utf8").split("\n").includes(until)); i++) await new Promise((r) => setTimeout(r, 20));
  await new Promise((r) => setTimeout(r, 300));
  const pressed = Date.now();
  stop.abort();
  await expect(ended).resolves.toBe("aborted");
  return Date.now() - pressed;
}

// Windows has no signal that a program can ignore.
describe.skipIf(process.platform === "win32")("Stop ends a turn within a second", () => {
  const codexUpTo = (method: string, then = "") => `
  const answers = { initialize: { userAgent: "codex/0.190.0" }, "config/read": { config: {} }, "thread/start": { thread: { id: "th" } }, "turn/start": { turn: { id: "tu" } } };
  if (what === ${JSON.stringify(method)}) { ${then} }
  else if (answers[what]) say({ id: msg.id, result: answers[what] });`;

  it.each(["initialize", "config/read", "thread/start", "turn/start"])("Codex, silent at %s", async (method) => {
    expect(await stopAfter(new CodexAppServerAdapter({ binaryPath: agent(codexUpTo(method)) }), method)).toBeLessThan(1_000);
  });

  it("Codex, while it waits to ask a busy server again", async () => {
    const binaryPath = agent(codexUpTo("thread/start", `say({ id: msg.id, error: { code: -32001, message: "busy" } });`));
    expect(await stopAfter(new CodexAppServerAdapter({ binaryPath, baseBackoffMs: 1_500, idleTimeoutMs: 5_000 }), "thread/start")).toBeLessThan(1_000);
  });

  it.each(["control_request", "user"])("Claude Code, silent at %s", async (type) => {
    const binaryPath = agent(type === "user" ? `if (what === "control_request") say({ type: "control_response", response: { subtype: "success", request_id: msg.request_id, response: {} } });` : "");
    expect(await stopAfter(new ClaudeCodeAdapter({ binaryPath }), type)).toBeLessThan(1_000);
  });

  it.each(["initialize", "session/new", "session/prompt"])("an ACP agent, silent at %s", async (method) => {
    const command = agent(`
  const answers = { initialize: { protocolVersion: 1, agentCapabilities: {} }, "session/new": { sessionId: "s" } };
  if (what !== ${JSON.stringify(method)} && answers[what]) say({ id: msg.id, result: answers[what] });`);
    expect(await stopAfter(createAcpAdapter({ id: "fake", label: "Fake", command }), method)).toBeLessThan(1_000);
  });

  const servers: Array<[string, () => ProviderAdapter, string]> = [
    ["Venice", () => new VeniceAdapter({ apiKey: "vk_test", baseUrl: `${url}/v1` }), "/v1/chat/completions"],
    ["an OpenAI-style server", () => new OpenAiCompatibleAdapter({ id: "openrouter", baseUrl: `${url}/v1` }), "/v1/chat/completions"],
    ["LM Studio", () => new LmStudioAdapter({ endpoint: url }), "/v1/chat/completions"],
    ["Ollama", () => new OllamaAdapter({ endpoint: url }), "/v1/chat/completions"],
  ];

  it.each(servers)("%s, before its first word", async (_name, make, chat) => {
    answer = (req, res) => { if (req.url === "/api/show") res.end("{}"); };
    expect(await stopAfter(make(), chat)).toBeLessThan(1_000);
  });

  it.each(servers)("%s, while it waits to ask a busy server again", async (_name, make, chat) => {
    answer = (req, res) => { if (req.url === "/api/show") res.end("{}"); else res.writeHead(429, { "retry-after": "20" }).end("{}"); };
    expect(await stopAfter(make(), chat)).toBeLessThan(1_000);
  });

  it("Ollama, while it is asked where the model runs", async () => {
    answer = () => {};
    expect(await stopAfter(new OllamaAdapter({ endpoint: url }), "/api/show")).toBeLessThan(1_000);
  });

  it.each(servers)("%s, while a tool server starts that never answers", async (_name, make) => {
    answer = (_req, res) => res.end("{}");
    expect(await stopAfter(make(), "", { mcpServers: [SILENT] })).toBeLessThan(1_000);
  });

  it("an OpenAI-style server, with a tool server that does not end when it is told to", async () => {
    const script = path.join(dir, "tools.mjs");
    fs.writeFileSync(script, `
import readline from "node:readline";
process.on("SIGTERM", () => {});
setInterval(() => {}, 1000);
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method } = JSON.parse(line);
  const result = method === "initialize" ? { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "t", version: "1" } } : { tools: [] };
  if (id !== undefined) console.log(JSON.stringify({ jsonrpc: "2.0", id, result }));
});`);
    answer = () => {};
    const adapter = new OpenAiCompatibleAdapter({ baseUrl: `${url}/v1` });
    expect(await stopAfter(adapter, "/v1/chat/completions", { mcpServers: [{ name: "stubborn", command: process.execPath, args: [script] }] })).toBeLessThan(1_000);
  });
});
