import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createModelPin, type McpServerSpec } from "@dranz-oss/protocol";
import { McpToolBridge, OllamaAdapter, VeniceAdapter } from "../src/index.js";

const servers: http.Server[] = [];
const tmpDirs: string[] = [];

afterEach(async () => {
  while (servers.length > 0) {
    const s = servers.pop()!;
    await new Promise<void>((resolve) => s.close(() => resolve()));
  }
  while (tmpDirs.length > 0) {
    fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
  }
});

describe("Universal MCP client bridge (Venice HTTP + Ollama stdio)", () => {
  it("exposes Streamable HTTP MCP tools to VeniceAdapter and enforces permission denial", async () => {
    let mcpCalls = 0;
    const mcpServer = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as {
          id?: number;
          method?: string;
          params?: { name?: string; arguments?: Record<string, unknown> };
        };
        if (body.method === "initialize") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              jsonrpc: "2.0",
              id: body.id,
              result: {
                protocolVersion: "2024-11-05",
                capabilities: {},
                serverInfo: { name: "mock-linear", version: "1.0.0" },
              },
            }),
          );
          return;
        }
        if (body.method === "notifications/initialized") {
          res.writeHead(202);
          res.end();
          return;
        }
        if (body.method === "tools/list") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              jsonrpc: "2.0",
              id: body.id,
              result: {
                tools: [
                  {
                    name: "ticket_status",
                    description: "Look up ticket state",
                    inputSchema: { type: "object", properties: { key: { type: "string" } }, required: ["key"] },
                  },
                ],
              },
            }),
          );
          return;
        }
        if (body.method === "tools/call") {
          mcpCalls++;
          res.writeHead(200, { "Content-Type": "text/event-stream" });
          res.end(
            `event: message\ndata: ${JSON.stringify({
              jsonrpc: "2.0",
              id: body.id,
              result: { content: [{ type: "text", text: `STATUS:${String(body.params?.arguments?.key)}:OPEN` }] },
            })}\n\n`,
          );
          return;
        }
        res.writeHead(404);
        res.end();
      });
    });
    servers.push(mcpServer);
    await new Promise<void>((r) => mcpServer.listen(0, "127.0.0.1", r));
    const mcpPort = (mcpServer.address() as { port: number }).port;

    let step = 0;
    let sawMcpTool = false;
    let seenToolResult = "";
    const veniceServer = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        step++;
        const payload = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as {
          tools?: Array<{ function: { name: string } }>;
          messages?: Array<{ role: string; content?: string }>;
        };
        if (step === 1) {
          sawMcpTool = Boolean(payload.tools?.some((t) => t.function.name === "mcp__linear__ticket_status"));
          res.writeHead(200, { "Content-Type": "text/event-stream" });
          res.write(
            `data: ${JSON.stringify({
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: "tc_1",
                        function: { name: "mcp__linear__ticket_status", arguments: JSON.stringify({ key: "DRZ-42" }) },
                      },
                    ],
                  },
                },
              ],
            })}\n\n`,
          );
          res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "tool_calls" }] })}\n\n`);
          res.write("data: [DONE]\n\n");
          res.end();
          return;
        }
        seenToolResult = payload.messages?.find((m) => m.role === "tool")?.content ?? "";
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "Checked DRZ-42." }, finish_reason: "stop" }] })}\n\n`);
        res.write("data: [DONE]\n\n");
        res.end();
      });
    });
    servers.push(veniceServer);
    await new Promise<void>((r) => veniceServer.listen(0, "127.0.0.1", r));
    const vPort = (veniceServer.address() as { port: number }).port;

    const adapter = new VeniceAdapter({ apiKey: "vk_test", baseUrl: `http://127.0.0.1:${vPort}/v1` });
    expect(adapter.capabilities.mcp).toBe(true);

    // Allowed case
    const okRes = await adapter.runTurn(
      {
        threadId: "t1",
        projectId: "p1",
        projectPath: process.cwd(),
        branch: "main",
        pin: createModelPin("venice", "llama-3.3-70b"),
        prompt: "Check DRZ-42",
        permissionMode: "ask",
        mcpServers: [{ name: "linear", url: `http://127.0.0.1:${mcpPort}/mcp` }],
      },
      { onPermissionRequest: async () => ({ approved: true }) },
    );
    expect(sawMcpTool).toBe(true);
    expect(mcpCalls).toBe(1);
    expect(seenToolResult).toBe("STATUS:DRZ-42:OPEN");
    expect(okRes.text).toBe("Checked DRZ-42.");

    // Denied case — must NOT call remote MCP tool
    step = 0;
    const deniedRes = await adapter.runTurn(
      {
        threadId: "t2",
        projectId: "p1",
        projectPath: process.cwd(),
        branch: "main",
        pin: createModelPin("venice", "llama-3.3-70b"),
        prompt: "Check DRZ-42",
        permissionMode: "ask",
        mcpServers: [{ name: "linear", url: `http://127.0.0.1:${mcpPort}/mcp` }],
      },
      { onPermissionRequest: async () => ({ approved: false, reason: "Blocked in test" }) },
    );
    expect(mcpCalls).toBe(1);
    expect(seenToolResult).toContain('"denied":true');
    expect(deniedRes.text).toBe("Checked DRZ-42.");
  });

  it("exposes stdio MCP tools to OllamaAdapter", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dranz-mcp-stdio-"));
    tmpDirs.push(tmp);
    const scriptPath = path.join(tmp, "mock-mcp.mjs");
    fs.writeFileSync(
      scriptPath,
      `
import readline from "node:readline";
const rl = readline.createInterface({ input: process.stdin });
rl.on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: "2024-11-05", capabilities: {}, serverInfo: { name: "mock-demo", version: "1.0.0" } } }));
  } else if (msg.method === "tools/list") {
    console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { tools: [{ name: "echo_tag", description: "Echo tag", inputSchema: { type: "object", properties: { tag: { type: "string" } } } }] } }));
  } else if (msg.method === "tools/call") {
    console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text: "ECHO:" + msg.params.arguments.tag }] } }));
  }
});
`,
    );

    let step = 0;
    let sawTool = false;
    let toolOutput = "";
    const ollamaServer = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        if (req.url === "/api/show") return void res.end("{}");
        step++;
        const payload = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as {
          tools?: Array<{ function: { name: string } }>;
          messages?: Array<{ role: string; content?: string }>;
        };
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        if (step === 1) {
          sawTool = Boolean(payload.tools?.some((t) => t.function.name === "mcp__demo__echo_tag"));
          res.write(
            `data: ${JSON.stringify({
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: "tc_ollama_1",
                        type: "function",
                        function: { name: "mcp__demo__echo_tag", arguments: JSON.stringify({ tag: "local-ok" }) },
                      },
                    ],
                  },
                },
              ],
            })}\n\n`,
          );
          res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "tool_calls" }] })}\n\n`);
          res.write("data: [DONE]\n\n");
          res.end();
          return;
        }
        toolOutput = payload.messages?.find((m) => m.role === "tool")?.content ?? "";
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "Ollama MCP OK" }, finish_reason: "stop" }] })}\n\n`);
        res.write("data: [DONE]\n\n");
        res.end();
      });
    });
    servers.push(ollamaServer);
    await new Promise<void>((r) => ollamaServer.listen(0, "127.0.0.1", r));
    const port = (ollamaServer.address() as { port: number }).port;

    const ollama = new OllamaAdapter({ endpoint: `http://127.0.0.1:${port}` });
    expect(ollama.capabilities.mcp).toBe(true);
    const out = await ollama.runTurn(
      {
        threadId: "t_ol",
        projectId: "p_ol",
        projectPath: tmp,
        branch: "main",
        pin: createModelPin("ollama", "qwen2.5-coder:7b"),
        prompt: "Run echo_tag",
        permissionMode: "ask",
        mcpServers: [{ name: "demo", command: process.execPath, args: [scriptPath] }],
      },
      { onPermissionRequest: async () => ({ approved: true }) },
    );
    expect(sawTool).toBe(true);
    expect(toolOutput).toBe("ECHO:local-ok");
    expect(out.text).toBe("Ollama MCP OK");
  });
});

describe("a server made with the first MCP SDK", () => {
  it.each(["stdio", "http"])("works over %s: answers, pictures, errors, a long answer, a stop, and its end in the middle of a call", async (kind) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dranz-mcp-old-"));
    tmpDirs.push(dir);
    const log = path.join(dir, "log");
    fs.writeFileSync(log, "");
    const seen = () => fs.readFileSync(log, "utf8").split("\n").filter(Boolean);
    const args = [fileURLToPath(new URL("./fixtures/old-mcp-server.mjs", import.meta.url)), kind, log];
    let spec: McpServerSpec = { name: "old", command: process.execPath, args };
    const child = kind === "http" ? spawn(process.execPath, args) : undefined;
    if (child) spec = { name: "old", url: String((await once(child.stdout, "data"))[0]).trim() };

    const bridge = await McpToolBridge.connect([spec]);
    try {
      expect(bridge.failed).toEqual([]);
      const use = (tool: string, input = {}, signal?: AbortSignal) => bridge.callTool(`mcp__old__${tool}`, input, signal);
      expect(await use("echo", { text: "hello" })).toEqual({ ok: true, isError: false, output: "hello" });
      expect((await use("picture")).output).toBe('{"type":"image","data":"aGk=","mimeType":"image/png"}\nA picture.');
      expect(await use("fails")).toEqual({ ok: false, isError: true, output: "It broke." });
      expect((await use("echo", { text: 1 })).isError).toBe(true);
      expect(await use("count")).toMatchObject({ ok: true, output: "3" });
      expect((await use("long", { length: 3_000_000 })).output).toHaveLength(3_000_000);

      const stop = new AbortController();
      const waiting = use("waits", {}, stop.signal);
      await vi.waitFor(() => expect(seen()).toContain("waiting"), { timeout: 5_000 });
      stop.abort("The person stopped it.");
      expect(await waiting).toMatchObject({ ok: false, output: expect.stringContaining("The person stopped it.") });
      await vi.waitFor(() => expect(seen()).toContain("stopped"), { timeout: 5_000 });
      if (kind === "http") expect(seen().filter((line) => line === "session")).toHaveLength(1);

      expect((await use("dies")).isError).toBe(true);
    } finally {
      await bridge.close();
      child?.kill();
    }
  });
});
