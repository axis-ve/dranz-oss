import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createModelPin, ProviderError } from "@dranz-oss/protocol";
import {
  AntigravityAcpAdapter,
  ClaudeCodeAdapter,
  CodexAppServerAdapter,
  discoverEnvironment,
  LmStudioAdapter,
  OllamaAdapter,
  OpenAiCompatibleAdapter,
  VeniceAdapter,
} from "@dranz-oss/providers";

const tmpDirs: string[] = [];
const servers: http.Server[] = [];

function writeMockScript(name: string, jsBody: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dranz-mock-"));
  tmpDirs.push(dir);
  const file = path.join(dir, name);
  fs.writeFileSync(file, `#!/usr/bin/env node\n${jsBody}\n`, { mode: 0o755 });
  return file;
}

async function startServer(
  handler: (req: http.IncomingMessage, res: http.ServerResponse) => void,
): Promise<string> {
  const server = http.createServer(handler);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const addr = server.address() as { port: number };
  return `http://127.0.0.1:${addr.port}`;
}

afterEach(async () => {
  while (servers.length > 0) {
    const s = servers.pop()!;
    await new Promise<void>((r) => s.close(() => r()));
  }
  while (tmpDirs.length > 0) {
    fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
  }
});

describe("@dranz-oss/providers HTTP adapters", () => {
  it("streams Venice SSE and captures cached tokens + vision header cleanliness", async () => {
    let seenAuth = "";
    let seenVeniceParam = false;
    const url = await startServer((req, res) => {
      if (req.url?.startsWith("/v1/models")) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ data: [{ id: "llama-3.3-70b", model_spec: { capabilities: { supportsVision: false } } }] }));
        return;
      }
      seenAuth = String(req.headers.authorization ?? "");
      // The check of the key has no body.
      if (req.url?.endsWith("/api_keys/rate_limits")) return void res.writeHead(404).end();
      let raw = "";
      req.on("data", (c) => (raw += c));
      req.on("end", () => {
        const body = JSON.parse(raw);
        seenVeniceParam = body?.venice_parameters?.include_venice_system_prompt === false;
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "Hello " } }] })}\n\n`);
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "Venice!" }, finish_reason: "stop" }], usage: { prompt_tokens: 120, completion_tokens: 15, prompt_tokens_details: { cached_tokens: 40 } } })}\n\n`);
        res.write("data: [DONE]\n\n");
        res.end();
      });
    });

    const adapter = new VeniceAdapter({ apiKey: "vk_test_123", baseUrl: `${url}/v1` });
    const status = await adapter.probe();
    expect(status.available).toBe(true);
    const deltas: string[] = [];
    const res = await adapter.runTurn(
      {
        threadId: "t1",
        projectId: "p1",
        projectPath: process.cwd(),
        branch: "main",
        pin: createModelPin("venice", "llama-3.3-70b"),
        prompt: "Hi",
        permissionMode: "ask",
      },
      { onDelta: (d) => deltas.push(d) },
    );
    expect(seenAuth).toBe("Bearer vk_test_123");
    expect(seenVeniceParam).toBe(true);
    expect(deltas.join("")).toBe("Hello Venice!");
    expect(res.cachedInputTokens).toBe(40);
  });

  it("streams Ollama and LM Studio SSE via Vercel AI SDK", async () => {
    const ollamaUrl = await startServer((req, res) => {
      if (req.url === "/api/tags") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ models: [{ name: "qwen2.5-coder:7b" }] }));
        return;
      }
      if (req.url === "/api/show") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ capabilities: ["completion", "tools"] }));
        return;
      }
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "Local " } }] })}\n\n`);
      res.write(
        `data: ${JSON.stringify({
          choices: [{ delta: { content: "OK" }, finish_reason: "stop" }],
          usage: { prompt_tokens: 50, completion_tokens: 10 },
        })}\n\n`,
      );
      res.write("data: [DONE]\n\n");
      res.end();
    });
    const ollama = new OllamaAdapter({ endpoint: ollamaUrl });
    expect((await ollama.probe()).available).toBe(true);
    const oRes = await ollama.runTurn({
      threadId: "t1",
      projectId: "p1",
      projectPath: process.cwd(),
      branch: "main",
      pin: createModelPin("ollama", "qwen2.5-coder:7b"),
      prompt: "Ping",
      permissionMode: "ask",
    });
    expect(oRes.text).toBe("Local OK");
    expect(oRes.outputTokens).toBe(10);
    expect(oRes.executionLocation).toBe("local");
    expect(oRes.providerLabel).toBe("Ollama");

    const lmUrl = await startServer((req, res) => {
      if (req.url?.startsWith("/v1/models")) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ data: [{ id: "lm-qwen" }] }));
        return;
      }
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "LM Studio OK" }, finish_reason: "stop" }] })}\n\n`);
      res.write("data: [DONE]\n\n");
      res.end();
    });
    const lm = new LmStudioAdapter({ endpoint: lmUrl });
    expect((await lm.probe()).available).toBe(true);
    const lRes = await lm.runTurn({
      threadId: "t1",
      projectId: "p1",
      projectPath: process.cwd(),
      branch: "main",
      pin: createModelPin("lmstudio", "lm-qwen"),
      prompt: "Ping",
      permissionMode: "ask",
    });
    expect(lRes.text).toBe("LM Studio OK");
  });

  it("discovers /models and streams SSE /chat/completions via OpenAiCompatibleAdapter", async () => {
    let seenAuth = "";
    let seenModel = "";
    const url = await startServer((req, res) => {
      seenAuth = String(req.headers.authorization ?? "");
      if (req.url === "/v1/models") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            data: [
              {
                id: "openai/gpt-4o-mini",
                name: "GPT-4o mini",
                context_length: 128000,
                architecture: { input_modalities: ["text", "image"] },
                supported_parameters: ["tools"],
                pricing: { prompt: "0.00000015", completion: "0.0000006" },
              },
            ],
          }),
        );
        return;
      }
      let raw = "";
      req.on("data", (c) => (raw += c));
      req.on("end", () => {
        const body = JSON.parse(raw);
        seenModel = body.model;
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "Compat " } }] })}\n\n`);
        res.write(
          `data: ${JSON.stringify({
            choices: [{ delta: { content: "OK" }, finish_reason: "stop" }],
            usage: { prompt_tokens: 90, completion_tokens: 12, prompt_tokens_details: { cached_tokens: 30 } },
          })}\n\n`,
        );
        res.write("data: [DONE]\n\n");
        res.end();
      });
    });

    const adapter = new OpenAiCompatibleAdapter({
      id: "venice",
      providerLabel: "OpenRouter",
      baseUrl: `${url}/v1`,
      apiKey: "sk-compat-test",
      billingKind: "api_metered",
      extraHeaders: { "HTTP-Referer": "https://example.test" },
    });
    const status = await adapter.probe();
    expect(status.available).toBe(true);
    expect(status.label).toBe("OpenRouter");
    expect(status.models[0]).toMatchObject({
      id: "openai/gpt-4o-mini",
      label: "GPT-4o mini",
      vision: true,
      tools: true,
      maxContextTokens: 128000,
    });

    const deltas: string[] = [];
    const res = await adapter.runTurn(
      {
        threadId: "t1",
        projectId: "p1",
        projectPath: process.cwd(),
        branch: "main",
        pin: createModelPin("venice", "openai/gpt-4o-mini"),
        prompt: "Ping",
        permissionMode: "ask",
      },
      { onDelta: (d) => deltas.push(d) },
    );
    expect(seenAuth).toBe("Bearer sk-compat-test");
    expect(seenModel).toBe("openai/gpt-4o-mini");
    expect(deltas.join("")).toBe("Compat OK");
    expect(res.text).toBe("Compat OK");
    expect(res.inputTokens).toBe(90);
    expect(res.outputTokens).toBe(12);
    expect(res.cachedInputTokens).toBe(30);
  });

  it("falls back when a server rejects stream_options, omits Authorization when keyless, and accumulates chunked tool calls", async () => {
    let seenAuth: string | undefined;
    let sawStreamOptionsRejected = false;
    let callCount = 0;
    const url = await startServer((req, res) => {
      seenAuth = req.headers.authorization;
      let raw = "";
      req.on("data", (c) => (raw += c));
      req.on("end", () => {
        callCount++;
        const body = JSON.parse(raw);
        if (callCount === 1 && body.stream_options) {
          sawStreamOptionsRejected = true;
          res.writeHead(400, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: { message: "Unknown parameter: stream_options" } }));
          return;
        }
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        if (callCount === 2) {
          res.write(
            `data: ${JSON.stringify({
              choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: "tc_split", function: { name: "list_", arguments: "{\"di" } }] } }],
            })}\n\n`,
          );
          res.write(
            `data: ${JSON.stringify({
              choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { name: "files", arguments: "r\":\".\"}" } }] }, finish_reason: "tool_calls" }],
            })}\n\n`,
          );
        } else {
          res.write(
            `data: ${JSON.stringify({
              choices: [{ index: 0, delta: { content: "Chunked OK" }, finish_reason: "stop" }],
              usage: { prompt_tokens: 40, completion_tokens: 6 },
            })}\n\n`,
          );
        }
        res.write("data: [DONE]\n\n");
        res.end();
      });
    });

    const adapter = new OpenAiCompatibleAdapter({
      id: "lmstudio",
      providerLabel: "Local Dranz",
      baseUrl: `${url}/v1`,
      billingKind: "local_free",
    });
    const out = await adapter.runTurn({
      threadId: "t1",
      projectId: "p1",
      projectPath: process.cwd(),
      branch: "main",
      pin: createModelPin("lmstudio", "dranz-fast"),
      prompt: "List files",
      permissionMode: "scoped_auto",
    });
    expect(seenAuth).toBeUndefined();
    expect(sawStreamOptionsRejected).toBe(true);
    expect(callCount).toBe(3);
    expect(out.text).toBe("Chunked OK");
    expect(out.inputTokens).toBe(40);
    expect(out.outputTokens).toBe(6);
  });
});

describe("@dranz-oss/providers stdio protocol conformance", () => {
  it("speaks Claude Code structured stream-json NDJSON cleanly", async () => {
    const mockClaude = writeMockScript(
      "mock-claude.mjs",
      `
import readline from "node:readline";
// Like the real CLI: answers the user line while stdin stays open, exits when it closes.
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.type !== "user") return;
  if (!msg.message || !Array.isArray(msg.message.content)) process.exit(2);
  console.log(JSON.stringify({ type: "system", session_id: "claude_sess_9" }));
  console.log(JSON.stringify({ type: "stream_event", session_id: "claude_sess_9", event: { type: "content_block_delta", delta: { type: "text_delta", text: "Opus " } } }));
  console.log(JSON.stringify({ type: "stream_event", session_id: "claude_sess_9", event: { type: "content_block_delta", delta: { type: "text_delta", text: "replied." } } }));
  console.log(JSON.stringify({ type: "result", session_id: "claude_sess_9", stop_reason: "end_turn", usage: { input_tokens: 90, output_tokens: 12, cache_read_input_tokens: 30 } }));
});
      `,
    );
    const claude = new ClaudeCodeAdapter({ binaryPath: mockClaude });
    const deltas: string[] = [];
    let sid = "";
    const res = await claude.runTurn(
      {
        threadId: "t1",
        projectId: "p1",
        projectPath: process.cwd(),
        branch: "main",
        pin: createModelPin("claude", "claude-opus-4-6"),
        prompt: "Review diff",
        permissionMode: "scoped_auto",
      },
      { onDelta: (d) => deltas.push(d), onSessionId: (s) => (sid = s) },
    );
    expect(res.text).toBe("Opus replied.");
    expect(sid).toBe("claude_sess_9");
    expect(res.inputTokens).toBe(120);
    expect(res.cachedInputTokens).toBe(30);
  });

  it("accounts Claude Code uncached + cache_read + cache_creation input tokens across stream and result events", async () => {
    const mockClaude = writeMockScript(
      "mock-claude-cache-usage.mjs",
      `
import readline from "node:readline";
// Like the real CLI: answers the user line while stdin stays open, exits when it closes.
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.type !== "user") return;
  console.log(JSON.stringify({
    type: "stream_event",
    session_id: "claude_sess_cache",
    event: {
      type: "message_start",
      message: { usage: { input_tokens: 10, cache_read_input_tokens: 12000, cache_creation_input_tokens: 3000, output_tokens: 2 } },
    },
  }));
  console.log(JSON.stringify({
    type: "stream_event",
    session_id: "claude_sess_cache",
    event: { type: "content_block_delta", delta: { type: "text_delta", text: "Cached!" } },
  }));
  console.log(JSON.stringify({
    type: "stream_event",
    session_id: "claude_sess_cache",
    event: { type: "message_delta", usage: { output_tokens: 45 } },
  }));
  console.log(JSON.stringify({
    type: "result",
    session_id: "claude_sess_cache",
    stop_reason: "end_turn",
    usage: { input_tokens: 10, output_tokens: 45, cache_read_input_tokens: 12000, cache_creation_input_tokens: 3000 },
  }));
});
      `,
    );
    const claude = new ClaudeCodeAdapter({ binaryPath: mockClaude });
    const res = await claude.runTurn({
      threadId: "t1",
      projectId: "p1",
      projectPath: process.cwd(),
      branch: "main",
      pin: createModelPin("claude", "sonnet"),
      prompt: "Summarize",
      permissionMode: "ask",
    });
    expect(res.text).toBe("Cached!");
    expect(res.inputTokens).toBe(15010);
    expect(res.cachedInputTokens).toBe(12000);
    expect(res.outputTokens).toBe(45);
  });

  it("speaks Codex app-server JSON-RPC 2.0 and retries -32001 overload cleanly", async () => {
    const mockCodex = writeMockScript(
      "mock-codex.mjs",
      `
import readline from "node:readline";
let overloadedOnce = false;
const rl = readline.createInterface({ input: process.stdin });
rl.on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { serverInfo: { name: "mock-codex", version: "0.180.0" }, capabilities: {} } }));
  } else if (msg.method === "config/read") {
    console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { config: {} } }));
  } else if (msg.method === "thread/start") {
    if (!overloadedOnce) {
      overloadedOnce = true;
      console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, error: { code: -32001, message: "Server overloaded; retry later" } }));
      return;
    }
    console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { thread: { id: "thr_codex_42" } } }));
  } else if (msg.method === "turn/start") {
    console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { turn: { id: "turn_1" } } }));
    console.log(JSON.stringify({ jsonrpc: "2.0", method: "turn/started", params: { turn: { id: "turn_1" } } }));
    console.log(JSON.stringify({ jsonrpc: "2.0", method: "item/agentMessage/delta", params: { delta: "Codex fixed it." } }));
    console.log(JSON.stringify({ jsonrpc: "2.0", method: "thread/tokenUsage/updated", params: { tokenUsage: { last: { inputTokens: 80, outputTokens: 14, cachedInputTokens: 20 } } } }));
    console.log(JSON.stringify({ jsonrpc: "2.0", method: "turn/completed", params: { threadId: "thr_codex_42", turn: { id: "turn_1", status: "completed" } } }));
  }
});
      `,
    );
    const codex = new CodexAppServerAdapter({
      binaryPath: mockCodex,
      args: [],
      baseBackoffMs: 10,
      maxOverloadRetries: 2,
    });
    const res = await codex.runTurn({
      threadId: "t1",
      projectId: "p1",
      projectPath: process.cwd(),
      branch: "main",
      pin: createModelPin("codex", "gpt-5.4"),
      prompt: "Patch bug",
      permissionMode: "ask",
    });
    expect(res.text).toBe("Codex fixed it.");
    expect(res.sessionId).toBe("thr_codex_42");
    expect(res.cachedInputTokens).toBe(20);
  });

  it("resolves Codex default model from live model/list instead of hardcoding preview IDs", async () => {
    const mockCodex = writeMockScript(
      "mock-codex-models.mjs",
      `
import readline from "node:readline";
const rl = readline.createInterface({ input: process.stdin });
let seenThreadModel;
let seenTurnModel;
rl.on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { serverInfo: { name: "mock-codex", version: "0.180.0" }, capabilities: {} } }));
  } else if (msg.method === "config/read") {
    console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { config: {} } }));
  } else if (msg.method === "model/list") {
    console.log(JSON.stringify({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        data: [
          { id: "hidden-exp", displayName: "Hidden", hidden: true },
          { id: "codex-secondary", displayName: "Secondary", hidden: false, isDefault: false },
          { id: "live-account-default", displayName: "Account Default", hidden: false, isDefault: true },
        ],
      },
    }));
  } else if (msg.method === "thread/start") {
    seenThreadModel = msg.params?.model;
    console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { thread: { id: "thr_def" } } }));
  } else if (msg.method === "turn/start") {
    seenTurnModel = msg.params?.model;
    console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { turn: { id: "t_def" } } }));
    console.log(JSON.stringify({ jsonrpc: "2.0", method: "item/agentMessage/delta", params: { delta: seenThreadModel + ":" + seenTurnModel } }));
    console.log(JSON.stringify({ jsonrpc: "2.0", method: "turn/completed", params: { threadId: "thr_def", turn: { id: "t_def", status: "completed" } } }));
  }
});
      `,
    );
    const codex = new CodexAppServerAdapter({ binaryPath: mockCodex, args: [] });
    const offlineProbe = await new CodexAppServerAdapter({ binaryPath: "/nonexistent/codex-bin" }).probe();
    expect(offlineProbe).toMatchObject({ models: [], modelsError: "Codex could not be started." });

    const { models } = await codex.probe();
    expect(models.map((m) => [m.id, m.isDefault])).toEqual([["codex-secondary", undefined], ["live-account-default", true]]);

    const res = await codex.runTurn({
      threadId: "t1",
      projectId: "p1",
      projectPath: process.cwd(),
      branch: "main",
      pin: createModelPin("codex", "codex"),
      prompt: "Check default model",
      permissionMode: "ask",
    });
    expect(res.model).toBe("live-account-default");
    expect(res.text).toBe("live-account-default:live-account-default");
  });

  it("speaks official ACP v1 over @agentclientprotocol/sdk ndJsonStream", async () => {
    const mockAcp = writeMockScript(
      "mock-acp.mjs",
      `
import readline from "node:readline";
let sawHttpMcp = false;
const rl = readline.createInterface({ input: process.stdin });
rl.on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1, agentInfo: { name: "mock-agy", version: "1.6.4" }, agentCapabilities: {} } }));
  } else if (msg.method === "session/new") {
    const servers = msg.params?.mcpServers ?? [];
    sawHttpMcp = servers.some((s) => s.type === "http" && s.name === "dranz-oss" && s.url === "http://127.0.0.1:9999/mcp" && s.headers?.some((h) => h.name === "Authorization" && h.value === "Bearer tok_1"));
    console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "acp_sess_7" } }));
  } else if (msg.method === "session/prompt") {
    console.log(JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "acp_sess_7", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: sawHttpMcp ? "AGY ACP OK (http-mcp)" : "AGY ACP missing http-mcp" } } } }));
    console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } }));
  }
});
      `,
    );
    const agy = new AntigravityAcpAdapter({ binaryPath: mockAcp, args: [] });
    const res = await agy.runTurn({
      threadId: "t1",
      projectId: "p1",
      projectPath: process.cwd(),
      branch: "main",
      pin: createModelPin("agy", "gemini-2.5-pro"),
      prompt: "Verify layout",
      permissionMode: "ask",
      mcpServers: [
        {
          name: "dranz-oss",
          url: "http://127.0.0.1:9999/mcp",
          headers: { Authorization: "Bearer tok_1" },
        },
      ],
    });
    expect(res.text).toBe("AGY ACP OK (http-mcp)");
    expect(res.sessionId).toBe("acp_sess_7");
  });
});

describe("looking for what is installed", () => {
  it("answers for every program and server without throwing", async () => {
    const env = await discoverEnvironment();
    for (const found of [env.agy, env.claude, env.codex]) expect(found === null || typeof found.path === "string").toBe(true);
    expect(typeof env.ollama.reachable).toBe("boolean");
  });
});

describe("@dranz-oss/providers hardening (retries, typed errors, scoped_auto policy)", () => {
  it("ignores SSE keepalive comments, retries 429, wraps malformed SSE JSON, and throws ProviderError on 401", async () => {
    let attempts = 0;
    const url = await startServer((req, res) => {
      if (req.url === "/v1/chat/completions") {
        attempts++;
        if (attempts === 1) {
          res.writeHead(429, { "Content-Type": "application/json", "Retry-After": "0" });
          res.end(JSON.stringify({ error: "rate_limit" }));
          return;
        }
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        res.write(": keep-alive\n\n");
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "Recovered" }, finish_reason: "stop" }] })}\n\n`);
        res.write("data: [DONE]\n\n");
        res.end();
      }
    });

    const adapter = new VeniceAdapter({ apiKey: "vk_ok", baseUrl: `${url}/v1` });
    const res = await adapter.runTurn({
      threadId: "t1",
      projectId: "p1",
      projectPath: process.cwd(),
      branch: "main",
      pin: createModelPin("venice", "llama-3.3-70b"),
      prompt: "Hi",
      permissionMode: "ask",
    });
    expect(attempts).toBe(2);
    expect(res.text).toBe("Recovered");

    const malformedUrl = await startServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.write("data: {malformed-json\n\n");
      res.end();
    });
    const malformedAdapter = new VeniceAdapter({ apiKey: "vk_ok", baseUrl: `${malformedUrl}/v1`, maxRetries: 0 });
    await expect(
      malformedAdapter.runTurn({
        threadId: "t1",
        projectId: "p1",
        projectPath: process.cwd(),
        branch: "main",
        pin: createModelPin("venice", "llama-3.3-70b"),
        prompt: "Hi",
        permissionMode: "ask",
      }),
    ).rejects.toMatchObject({ name: "ProviderError", code: "provider_error", retryable: true });

    const authUrl = await startServer((_req, res) => {
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "invalid_api_key" }));
    });
    const badAdapter = new VeniceAdapter({ apiKey: "vk_bad", baseUrl: `${authUrl}/v1`, maxRetries: 0 });
    await expect(
      badAdapter.runTurn({
        threadId: "t1",
        projectId: "p1",
        projectPath: process.cwd(),
        branch: "main",
        pin: createModelPin("venice", "llama-3.3-70b"),
        prompt: "Hi",
        permissionMode: "ask",
      }),
    ).rejects.toMatchObject({ name: "ProviderError", code: "auth_failed", status: 401, retryable: false });
  });

  it("enforces PermissionPolicyEngine on Codex scoped_auto approvals", async () => {
    const mockCodex = writeMockScript(
      "mock-codex-perm.mjs",
      `
import readline from "node:readline";
const rl = readline.createInterface({ input: process.stdin });
const decisions = [];
rl.on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { serverInfo: { name: "mock-codex", version: "0.180.0" }, capabilities: {} } }));
  } else if (msg.method === "config/read") {
    console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { config: {} } }));
  } else if (msg.method === "thread/start") {
    console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { thread: { id: "thr_perm" } } }));
  } else if (msg.method === "turn/start") {
    console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { turn: { id: "t1" } } }));
    console.log(JSON.stringify({ jsonrpc: "2.0", id: 100, method: "item/commandExecution/requestApproval", params: { command: "git status" } }));
    console.log(JSON.stringify({ jsonrpc: "2.0", id: 101, method: "item/commandExecution/requestApproval", params: { command: "rm -rf /tmp/danger" } }));
  } else if ((msg.id === 100 || msg.id === 101) && msg.result) {
    decisions.push(msg.id + ":" + msg.result.decision);
    if (decisions.length === 2) {
      console.log(JSON.stringify({ jsonrpc: "2.0", method: "item/agentMessage/delta", params: { delta: decisions.sort().join(",") } }));
      console.log(JSON.stringify({ jsonrpc: "2.0", method: "turn/completed", params: { threadId: "thr_perm", turn: { id: "t1", status: "completed" } } }));
    }
  }
});
      `,
    );
    const asked: string[] = [];
    const codex = new CodexAppServerAdapter({ binaryPath: mockCodex, args: [] });
    const res = await codex.runTurn(
      {
        threadId: "t1",
        projectId: "p1",
        projectPath: process.cwd(),
        branch: "main",
        pin: createModelPin("codex", "gpt-5.4"),
        prompt: "Test",
        permissionMode: "scoped_auto",
      },
      {
        onPermissionRequest: async (req) => {
          asked.push(req.title);
          return { requestId: req.id, approved: false };
        },
      },
    );
    expect(asked).toEqual(["Run rm -rf /tmp/danger"]);
    expect(res.text).toBe("100:accept,101:decline");
  });

  it("words Antigravity's look at a tool's description as that, and a file with a similar name as a file", async () => {
    const mockAcp = writeMockScript(
      "mock-acp-tool-file.mjs",
      `
import readline from "node:readline";
const say = (message) => console.log(JSON.stringify({ jsonrpc: "2.0", ...message }));
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.method === "initialize") say({ id: msg.id, result: { protocolVersion: 1, agentInfo: { name: "mock-agy", version: "1.6.4" }, agentCapabilities: {} } });
  else if (msg.method === "session/new") say({ id: msg.id, result: { sessionId: "s_tool" } });
  else if (msg.method === "session/prompt") {
    for (const [toolCallId, Path] of [["a", "/tmp/dranz-agy-x/antigravity-cli/mcp/dranz/dranz_read_ledger.json"], ["b", "mcp/dranz/dranz_read_ledger.json"]])
      say({ method: "session/update", params: { sessionId: "s_tool", update: { sessionUpdate: "tool_call", toolCallId, title: "Read", kind: "read", status: "completed", rawInput: { Path } } } });
    say({ id: msg.id, result: { stopReason: "end_turn" } });
  }
});
      `,
    );
    const steps: unknown[] = [];
    const agy = new AntigravityAcpAdapter({ binaryPath: mockAcp, args: [] });
    await agy.runTurn(
      { threadId: "t1", projectId: "p1", projectPath: process.cwd(), branch: "main", pin: createModelPin("agy", "test"), prompt: "Test", permissionMode: "ask" },
      { onToolCall: ({ name, input }) => void steps.push([name, input]) },
    );
    expect(steps).toEqual([
      ["tool_search", { query: "dranz read ledger" }],
      ["read_file", { path: "mcp/dranz/dranz_read_ledger.json" }],
    ]);
  });

  it("enforces PermissionPolicyEngine on AGY ACP scoped_auto approvals", async () => {
    const mockAcp = writeMockScript(
      "mock-acp-perm.mjs",
      `
import readline from "node:readline";
const rl = readline.createInterface({ input: process.stdin });
const results = [];
let finishPrompt;
rl.on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1, agentInfo: { name: "mock-agy", version: "1.6.4" }, agentCapabilities: {} } }));
  } else if (msg.method === "session/new") {
    console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "s_perm" } }));
  } else if (msg.method === "session/prompt") {
    finishPrompt = () => {
      console.log(JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "s_perm", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: results.sort().join(",") } } } }));
      console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } }));
    };
    console.log(JSON.stringify({ jsonrpc: "2.0", id: 200, method: "session/request_permission", params: { sessionId: "s_perm", toolCall: { toolCallId: "tc1", title: "read_file", kind: "read", rawInput: { path: "README.md" } }, options: [{ optionId: "allow1", name: "Allow", kind: "allow_once" }, { optionId: "deny1", name: "Deny", kind: "reject_once" }] } }));
    console.log(JSON.stringify({ jsonrpc: "2.0", id: 201, method: "session/request_permission", params: { sessionId: "s_perm", toolCall: { toolCallId: "tc2", title: "run_shell", kind: "execute", rawInput: { command: "rm -rf /" } }, options: [{ optionId: "allow2", name: "Allow", kind: "allow_once" }, { optionId: "deny2", name: "Deny", kind: "reject_once" }] } }));
  } else if ((msg.id === 200 || msg.id === 201) && msg.result) {
    results.push(msg.id + ":" + msg.result.outcome.optionId);
    if (results.length === 2 && finishPrompt) finishPrompt();
  }
});
      `,
    );
    const asked: string[] = [];
    const agy = new AntigravityAcpAdapter({ binaryPath: mockAcp, args: [] });
    const res = await agy.runTurn(
      {
        threadId: "t1",
        projectId: "p1",
        projectPath: process.cwd(),
        branch: "main",
        pin: createModelPin("agy", "gemini-2.5-pro"),
        prompt: "Test",
        permissionMode: "scoped_auto",
      },
      {
        onPermissionRequest: async (req) => {
          asked.push(req.toolName);
          return { requestId: req.id, approved: false };
        },
      },
    );
    expect(asked).toEqual(["execute"]);
    expect(res.text).toBe("200:allow1,201:deny2");
  });

  it("forwards Claude Code thinking_delta and throws typed ProviderError on failure", async () => {
    const mockClaude = writeMockScript(
      "mock-claude-think.mjs",
      `
import readline from "node:readline";
// Like the real CLI: answers the user line while stdin stays open, exits when it closes.
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.type !== "user") return;
  console.log(JSON.stringify({ type: "stream_event", session_id: "c1", event: { type: "content_block_delta", delta: { type: "thinking_delta", thinking: "Step 1..." } } }));
  console.log(JSON.stringify({ type: "stream_event", session_id: "c1", event: { type: "content_block_delta", delta: { type: "text_delta", text: "Done." } } }));
  console.log(JSON.stringify({ type: "result", session_id: "c1", stop_reason: "end_turn", usage: { input_tokens: 10, output_tokens: 5 } }));
});
      `,
    );
    const thoughts: string[] = [];
    const claude = new ClaudeCodeAdapter({ binaryPath: mockClaude });
    const res = await claude.runTurn(
      {
        threadId: "t1",
        projectId: "p1",
        projectPath: process.cwd(),
        branch: "main",
        pin: createModelPin("claude", "claude-opus-4-6"),
        prompt: "Think",
        permissionMode: "ask",
      },
      { onThinking: (t) => thoughts.push(t) },
    );
    expect(thoughts).toEqual(["Step 1..."]);
    expect(res.text).toBe("Done.");

    const missing = new ClaudeCodeAdapter({ binaryPath: "/nonexistent/claude-missing" });
    await expect(
      missing.runTurn({
        threadId: "t1",
        projectId: "p1",
        projectPath: process.cwd(),
        branch: "main",
        pin: createModelPin("claude", "claude-opus-4-6"),
        prompt: "Fail",
        permissionMode: "ask",
      }),
    ).rejects.toThrow(ProviderError);
  });
});
