import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createModelPin, pickDefaultModel, remoteHostOf, type ProviderAdapter, type ProviderTurnRequest } from "@dranz-oss/protocol";
import {
  AntigravityAcpAdapter,
  ClaudeCodeAdapter,
  CodexAppServerAdapter,
  LmStudioAdapter,
  OllamaAdapter,
  OpenAiCompatibleAdapter,
  readOpenAiModels,
  VeniceAdapter,
} from "@dranz-oss/providers";
import { parseClaudeModels } from "../src/adapters/claude-code.js";
import { parseOpenAiModels } from "../src/adapters/openai-compat.js";

/** What each provider answered on 2026-12-28, trimmed. */
const FIXTURES = path.join(import.meta.dirname, "fixtures");
const recorded = (name: string) => JSON.parse(fs.readFileSync(path.join(FIXTURES, name), "utf8"));

let dir: string;
let servers: http.Server[];
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "dranz-models-"));
  servers = [];
});
afterEach(async () => {
  for (const s of servers) await new Promise((r) => (s.closeAllConnections(), s.close(r)));
  fs.rmSync(dir, { recursive: true, force: true });
});

function cli(body: string): string {
  const file = path.join(dir, `cli-${fs.readdirSync(dir).length}.mjs`);
  fs.writeFileSync(
    file,
    `#!/usr/bin/env node
import fs from "node:fs";
import readline from "node:readline";
const recorded = (name) => JSON.parse(fs.readFileSync(${JSON.stringify(FIXTURES)} + "/" + name, "utf8"));
const out = (o) => console.log(JSON.stringify(o));
readline.createInterface({ input: process.stdin }).on("line", (line) => { const msg = JSON.parse(line); ${body} });
`,
    { mode: 0o755 },
  );
  return file;
}

async function serve(handler: (req: http.IncomingMessage, body: string) => { status?: number; json?: unknown; headers?: Record<string, string>; text?: string }) {
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const a = handler(req, body);
      res.writeHead(a.status ?? 200, { "Content-Type": "application/json", ...a.headers });
      res.end(a.text ?? JSON.stringify(a.json ?? {}));
    });
  });
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return `http://127.0.0.1:${(server.address() as { port: number }).port}`;
}

const turn = (provider: ProviderAdapter["id"], model: string, effort?: string): ProviderTurnRequest => ({
  threadId: "t",
  projectId: "p",
  projectPath: dir,
  branch: "main",
  pin: createModelPin(provider, model, effort),
  prompt: "hi",
  permissionMode: "ask",
  enableTools: false,
});

describe("Claude Code models", () => {
  it("lists what the CLI reports, marks the account default, and drops the account details", async () => {
    const bin = cli(`
      if (msg.request?.subtype === "initialize") out({ type: "control_response", response: { subtype: "success", request_id: msg.request_id,
        response: { account: { email: "secret@example.com" }, models: recorded("claude-models.json") } } });`);
    const status = await new ClaudeCodeAdapter({ binaryPath: bin }).probe();
    expect(status.models).toHaveLength(14);
    expect(status.models.map((m) => m.id)).not.toContain("default");
    expect(status.models.find((m) => m.id === "opus")).toMatchObject({
      label: "Opus 4.6",
      description: "For complex work and everyday tasks",
      resolvesTo: "claude-opus-4-6",
    });
    expect(status.models.filter((m) => m.older)).toHaveLength(10);
    // Nothing the CLI did not say is filled in.
    expect(status.models[0]).not.toHaveProperty("vision");
    expect(status.models[0]).not.toHaveProperty("maxContextTokens");
    expect(status.models.find((m) => m.id.startsWith("claude-haiku-4-5"))).not.toHaveProperty("efforts");
    expect(JSON.stringify(status)).not.toContain("secret@example.com");
  });

  it("puts the person's own Claude Code setting before the account default", () => {
    const rows = recorded("claude-models.json");
    expect(pickDefaultModel(parseClaudeModels(rows))?.id).toBe("opus");
    expect(pickDefaultModel(parseClaudeModels(rows, "haiku"))?.id).toBe("haiku");
    expect(pickDefaultModel(parseClaudeModels(rows, "claude-sonnet-4-6"))?.id).toBe("sonnet");
    expect(pickDefaultModel(parseClaudeModels(rows, "sonnet[1m]"))?.id).toBe("sonnet");
    expect(pickDefaultModel(parseClaudeModels(rows, "retired-model"))?.id).toBe("opus");
  });

  it("passes the effort, and leaves it out when unset", async () => {
    const bin = cli(`
      if (msg.type === "control_request" && msg.request?.subtype === "initialize") {
        out({ type: "control_response", response: { subtype: "success", request_id: msg.request_id, response: {} } });
      }
      if (msg.type === "user") {
        const eq = process.argv.find((a) => a.startsWith("--effort="));
        const i = process.argv.indexOf("--effort");
        const val = eq ? eq.slice("--effort=".length) : i >= 0 ? process.argv[i + 1] : "none";
        out({ type: "result", subtype: "success", result: val });
      }`);
    const adapter = new ClaudeCodeAdapter({ binaryPath: bin });
    expect((await adapter.runTurn(turn("claude", "opus", "xhigh"))).text).toBe("xhigh");
    expect((await adapter.runTurn(turn("claude", "opus"))).text).toBe("none");
  });
});

describe("Codex models", () => {
  const FAKE = `
    if (msg.method === "initialize") out({ id: msg.id, result: {} });
    if (msg.method === "model/list") {
      const all = recorded("codex-models.json");
      out({ id: msg.id, result: msg.params.cursor ? { data: all.slice(5), nextCursor: null } : { data: [...all.slice(0, 5), { id: "secret", hidden: true }], nextCursor: "p2" } });
    }
    if (msg.method === "config/read") out({ id: msg.id, result: { config: {} } });
    if (msg.method === "thread/start") out({ id: msg.id, result: { thread: { id: "thr" } } });
    if (msg.method === "turn/start") {
      out({ id: msg.id, result: { turn: { id: "x" } } });
      out({ method: "item/agentMessage/delta", params: { delta: String(msg.params.effort) } });
      out({ method: "turn/completed", params: { turn: { id: "x", status: "completed" } } });
    }`;

  it("reads every page with efforts, defaults and vision, and invents no context size", async () => {
    const { models } = await new CodexAppServerAdapter({ binaryPath: cli(FAKE), args: [] }).probe();
    expect(models).toHaveLength(9);
    expect(models[0]).toMatchObject({
      id: "codex-pro",
      label: "Codex Pro",
      description: "Our most capable and intuitive model.",
      isDefault: true,
      vision: true,
      defaultEffort: "medium",
    });
    expect(models[0]?.efforts?.map((e) => e.id)).toEqual(["low", "medium", "high", "xhigh", "max", "ultra", "persistent"]);
    expect(models[0]?.efforts?.[0]?.description).toBe("Fast responses with lighter reasoning");
    expect(models.some((m) => m.maxContextTokens !== undefined)).toBe(false);
  });

  it("passes the effort on the turn", async () => {
    const adapter = new CodexAppServerAdapter({ binaryPath: cli(FAKE), args: [] });
    expect((await adapter.runTurn(turn("codex", "m", "ultra"))).text).toBe("ultra");
    expect((await adapter.runTurn(turn("codex", "m"))).text).toBe("undefined");
  });
});

describe("Antigravity models", () => {
  const FAKE = `
    const { session, selected } = recorded("agy-session.json");
    const ok = (result) => out({ jsonrpc: "2.0", id: msg.id, result });
    globalThis.model ??= session.configOptions[0].currentValue; globalThis.effort ??= "default";
    if (msg.method === "initialize") ok({ protocolVersion: 1, agentCapabilities: {} });
    if (msg.method === "session/new") ok({ sessionId: "s", ...session });
    if (msg.method === "session/set_config_option") {
      if (msg.params.configId === "model") globalThis.model = msg.params.value; else globalThis.effort = msg.params.value;
      ok({ configOptions: [{ ...session.configOptions[0], currentValue: globalThis.model }, ...selected[globalThis.model]] });
    }
    if (msg.method === "session/set_model") { globalThis.model = msg.params.modelId; ok({}); }
    if (msg.method === "session/prompt") {
      out({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "s", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: globalThis.model + "/" + globalThis.effort } } } });
      ok({ stopReason: "end_turn" });
    }`;
  const adapter = () => new AntigravityAcpAdapter({ binaryPath: cli(FAKE), args: [] });

  it("gives one row per model with that model's own efforts", async () => {
    const { models } = await adapter().probe();
    expect(models).toHaveLength(8);
    expect(models[0]).toEqual({
      id: "gemini-pro",
      label: "Gemini Pro",
      isDefault: true,
      reasoning: true,
      efforts: [
        { id: "low", label: "Low" },
        { id: "medium", label: "Medium" },
        { id: "high", label: "High" },
        { id: "xhigh", label: "Extra" },
      ],
      defaultEffort: "high",
    });
    const efforts = Object.fromEntries(models.map((m) => [m.id, m.efforts?.length ?? 0]));
    expect(efforts).toMatchObject({ "gemini-flash": 3, "gemini-pro-orchestrator": 0, "claude-opus-4-6": 3 });
    expect(models.filter((m) => m.defaultEffort)).toHaveLength(1);
  });

  it("switches model and effort for the turn, and refuses instead of running on another one", async () => {
    expect((await adapter().runTurn(turn("agy", "gemini-flash", "low"))).text).toBe("gemini-flash/low");
    expect((await adapter().runTurn(turn("agy", "gemini-pro"))).text).toBe("gemini-pro/default");
    // Threads saved by earlier versions hold a model-and-effort id.
    expect((await adapter().runTurn(turn("agy", "gemini-pro-medium"))).text).toBe("gemini-pro-medium/default");
    await expect(adapter().runTurn(turn("agy", "gone"))).rejects.toMatchObject({ code: "model_unavailable" });
    await expect(adapter().runTurn(turn("agy", "gemini-pro-orchestrator", "low"))).rejects.toMatchObject({ code: "model_unavailable" });
  });
});

describe("Venice models", () => {
  it("maps names, prices, efforts and dates, newest first, without offline models", async () => {
    const body = recorded("venice-models.json");
    body.data.push({ id: "off", type: "text", created: 1_900_000_000, model_spec: { offline: true } });
    const url = await serve(() => ({ json: body }));
    const status = await new VeniceAdapter({ apiKey: "vk", baseUrl: url }).probe();
    expect(status.available).toBe(true);
    expect(status.models.map((m) => m.id)).toEqual([
      "kimi-flash",
      "deepseek-chat-uncensored",
      "qwen-plus",
      "claude-opus-4-5",
      "llama-3.3-70b",
    ]);
    expect(status.models[0]).toMatchObject({
      label: "Kimi Flash",
      releasedAt: "2026-12-25",
      vision: true,
      tools: true,
      reasoning: true,
      maxContextTokens: 1_000_000,
      inputPricePerMillionUsd: 0.3,
      cachedInputPricePerMillionUsd: 0.006,
      outputPricePerMillionUsd: 1.2,
      defaultEffort: "max",
    });
    expect(status.models[0]?.efforts?.map((e) => e.id)).toEqual(["low", "medium", "high", "max"]);
    expect(status.models[2]?.priceAppliesUpToTokens).toBe(256_000);
    expect(status.models[3]).toMatchObject({ older: true, note: "Leaves Venice on 2027-01-22" });
    expect(status.models[4]).toMatchObject({ vision: false, reasoning: false });
    expect(status.models[4]).not.toHaveProperty("cachedInputPricePerMillionUsd");
    expect(pickDefaultModel(status.models)?.id).toBe("deepseek-chat-uncensored");
  });

  it("shows the public list when the key is rejected, and notices a new key at once", async () => {
    let key = "bad";
    const url = await serve((req) =>
      req.headers.authorization === "Bearer bad" ? { status: 401 } : { json: recorded("venice-models.json") },
    );
    const venice = new VeniceAdapter({ apiKey: () => key, baseUrl: url });
    expect(await venice.probe()).toMatchObject({ available: false, reason: "Venice API key was rejected", catalogCount: 5 });
    key = "good";
    expect(await venice.probe()).toMatchObject({ available: true, catalogCount: 5 });
  });
});

describe("local and OpenAI-compatible models", () => {
  it("reads Ollama's own capabilities, thinking levels and context, and skips embedding models", async () => {
    const details: Record<string, unknown> = {
      seer: { capabilities: ["completion", "vision", "thinking"], thinking: { values: [false, "low", "high"], default: "low" }, model_info: { "general.architecture": "x", "x.context_length": 131072 } },
      cloud: { capabilities: ["completion", "tools"] },
      embed: { capabilities: ["embedding"] },
    };
    let think: unknown;
    const url = await serve((req, body) => {
      if (req.url === "/api/tags") return { json: { models: [{ name: "seer" }, { name: "cloud", remote_host: "ollama.com" }, { name: "embed" }, { name: "old" }] } };
      if (req.url === "/api/show") {
        const found = details[JSON.parse(body).model];
        return found ? { json: found } : { status: 404 };
      }
      think = JSON.parse(body).reasoning_effort;
      return {
        headers: { "Content-Type": "text/event-stream" },
        text: `data: ${JSON.stringify({ choices: [{ delta: { content: "ok" }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`,
      };
    });
    const ollama = new OllamaAdapter({ endpoint: url });
    const { models } = await ollama.probe();
    expect(models).toEqual([
      expect.objectContaining({ id: "seer", vision: true, tools: false, reasoning: true, maxContextTokens: 131072, defaultEffort: "low" }),
      expect.objectContaining({ id: "cloud", vision: false, tools: true, note: "Runs on ollama.com, not on this machine" }),
      { id: "old", label: "old" },
    ]);
    expect(models[0]?.efforts?.map((e) => e.id)).toEqual(["off", "low", "high"]);
    await ollama.runTurn(turn("ollama", "seer", "off"));
    expect(think).toBe("none");
    await ollama.runTurn(turn("ollama", "seer", "high"));
    expect(think).toBe("high");
    await ollama.runTurn(turn("ollama", "seer"));
    expect(think).toBeUndefined();
  });

  it("knows a model of Ollama's own servers under any name, and refuses one that nobody could be asked about", async () => {
    const models = [{ id: "small:latest", label: "s" }, { id: "big:latest", label: "b", remoteHost: "https://ollama.com" }];
    for (const name of ["big", "big:latest", "Big", "library/big", "registry.ollama.ai/library/big:latest", "other:120b-cloud"]) expect(remoteHostOf("ollama", models, name), name).toBeDefined();
    for (const name of ["small", "small:latest", "library/small", "gone", ""]) expect(remoteHostOf("ollama", models, name), name).toBeUndefined();
    expect(remoteHostOf("lmstudio", [{ id: "a", label: "a" }], "a:120b-cloud")).toBeUndefined();

    let asked = 0;
    const url = await serve((req) => {
      if (req.url === "/api/tags") return { json: { models: [{ name: "small:latest" }] } };
      if (req.url === "/api/show") return { json: { remote_host: "https://ollama.com" } };
      asked++;
      return { status: 500 };
    });
    await expect(new OllamaAdapter({ endpoint: url }).runTurn(turn("ollama", "under-another-name"))).rejects.toThrow("runs on https://ollama.com, not on this computer");
    expect(asked).toBe(0);
  });

  it("does not repeat its key when a server puts it in an error", async () => {
    const apiKey = ["made", "up", "for", "this", "test", "0123456789"].join("-");
    const url = await serve((req) => ({ status: 401, json: { error: { message: `Incorrect API key provided: ${req.headers.authorization?.slice(7)}.` } } }));
    const compat = new OpenAiCompatibleAdapter({ baseUrl: `${url}/v1`, apiKey, billingKind: "api_metered" });
    const error = await compat.runTurn(turn(compat.id, "m")).catch((err: Error) => err);
    expect((error as Error).message).toContain("Incorrect API key provided: [REDACTED:model-key]");
  });

  it("reads LM Studio's own list, and names only from older versions", async () => {
    const url = await serve((req) =>
      req.url === "/api/v1/models"
        ? { json: { models: [
            { type: "llm", key: "a/b", display_name: "B", max_context_length: 4096, capabilities: { vision: true, trained_for_tool_use: false } },
            { type: "embedding", key: "e" },
          ] } }
        : { status: 404 },
    );
    expect((await new LmStudioAdapter({ endpoint: url }).probe()).models).toEqual([
      { id: "a/b", label: "B", vision: true, tools: false, maxContextTokens: 4096 },
    ]);
    const old = await serve((req) => (req.url === "/v1/models" ? { json: { data: [{ id: "vision-llava" }] } } : { json: { error: "Unexpected endpoint" } }));
    expect((await new LmStudioAdapter({ endpoint: old }).probe()).models).toEqual([{ id: "vision-llava", label: "vision-llava" }]);
  });

  it("maps a gateway's prices and efforts, and has no price for a model charged another way", () => {
    const [reasoner, perRequest, varies] = parseOpenAiModels(recorded("openrouter-models.json"));
    expect(reasoner).toMatchObject({ vision: true, tools: true, inputPricePerMillionUsd: 0.3, cachedInputPricePerMillionUsd: 0.006, defaultEffort: "max" });
    expect(reasoner?.efforts?.map((e) => e.id)).toEqual(["low", "medium", "high", "xhigh", "max"]);
    for (const m of [perRequest, varies]) expect(m).not.toHaveProperty("inputPricePerMillionUsd");
  });

  it("marks the chosen model only when the server lists it, and sends the effort", async () => {
    let sent: Record<string, unknown> = {};
    const url = await serve((req, body) => {
      if (req.url === "/v1/models") return { json: { data: [{ id: "llava-style-name", created: 1 }, { id: "mine" }] } };
      sent = JSON.parse(body);
      return { headers: { "Content-Type": "text/event-stream" }, text: `data: ${JSON.stringify({ choices: [{ delta: { content: "ok" } }] })}\n\ndata: [DONE]\n\n` };
    });
    const make = (defaultModel: string) => new OpenAiCompatibleAdapter({ baseUrl: `${url}/v1`, defaultModel });
    expect((await make("mine").probe()).models).toEqual([
      { id: "llava-style-name", label: "llava-style-name" },
      { id: "mine", label: "mine", isDefault: true },
    ]);
    expect((await make("absent").probe()).models.map((m) => m.id)).toEqual(["llava-style-name", "mine"]);
    await make("mine").runTurn(turn("lmstudio", "mine", "low"));
    expect(sent.reasoning_effort).toBe("low");
    await make("mine").runTurn(turn("lmstudio", "mine"));
    expect(sent).not.toHaveProperty("reasoning_effort");
  });
});

describe("a list that cannot be read", () => {
  it("is empty with a plain reason for every provider, never a stand-in", async () => {
    const down = "http://127.0.0.1:9";
    const dead = cli("process.exit(1);");
    const cases: Array<[ProviderAdapter, RegExp]> = [
      [new ClaudeCodeAdapter({ binaryPath: dead }), /^Claude Code stopped before listing its models\.$/],
      [new CodexAppServerAdapter({ binaryPath: dead, args: [] }), /^Codex stopped before listing its models\.$/],
      [new AntigravityAcpAdapter({ binaryPath: dead, args: [] }), /^Antigravity (stopped before listing|could not list) its models\./],
      [new VeniceAdapter({ apiKey: "vk", baseUrl: down }), /^Could not reach Venice\.$/],
      [new OllamaAdapter({ endpoint: down }), /^Could not reach Ollama\.$/],
      [new LmStudioAdapter({ endpoint: down }), /^Could not reach LM Studio\.$/],
      [new OpenAiCompatibleAdapter({ baseUrl: down, providerLabel: "Gateway", defaultModel: "typed" }), /^Could not reach Gateway\.$/],
    ];
    for (const [adapter, reason] of cases) {
      const status = await adapter.probe();
      expect(status.models, adapter.label).toEqual([]);
      expect(status.modelsError, adapter.label).toMatch(reason);
    }
  });

  it("drops the old list when a refresh fails, and recovers on the next try", async () => {
    let up = true;
    const url = await serve(() => (up ? { json: recorded("venice-models.json") } : { status: 503 }));
    const venice = new VeniceAdapter({ apiKey: "vk", baseUrl: url });
    expect((await venice.probe()).models).toHaveLength(5);
    up = false;
    expect(await venice.probe({ forceRefresh: true })).toMatchObject({ models: [], modelsError: "Venice answered with HTTP 503." });
    up = true;
    expect((await venice.probe()).models).toHaveLength(5);
  });

  it("does not follow a redirect, does not read without end, and never repeats the key", async () => {
    const seen: Array<string | undefined> = [];
    const target = await serve((req) => (seen.push(req.headers.authorization), { json: { data: [{ id: "x" }] } }));
    const from = await serve(() => ({ status: 302, headers: { Location: `${target}/models` } }));
    const read = (base: string, key: string, maxBytes?: number) =>
      readOpenAiModels(base, { label: "Gateway", headers: { Authorization: `Bearer ${key}` }, maxBytes }).catch((e: Error) => e.message);
    expect(await read(from, "sk-secret")).toBe("Gateway redirects to another address. Enter that address instead.");
    expect(seen).toEqual([]);
    expect(await read(target, "sk-secret", 5)).toBe("Gateway sent a list that is too large to read.");
    expect(await read(target, "sk-secret\n\u0000")).toBe("Could not reach Gateway.");
  });
});
