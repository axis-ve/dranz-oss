import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createModelPin,
  type ProviderAdapter,
  type ProviderCapabilities,
  type ProviderStatus,
  type ProviderTurnRequest,
  type ProviderTurnResult,
} from "@dranz-oss/protocol";
import { executeInComputer, McpToolBridge, ProviderRegistry } from "@dranz-oss/providers";
import { runOpenAiCompatibleToolLoop } from "../src/openai-loop.js";

const tmpDirs: string[] = [];
const servers: http.Server[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

async function startServer(
  handler: (req: http.IncomingMessage, res: http.ServerResponse) => void,
): Promise<string> {
  const server = http.createServer(handler);
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const addr = server.address() as { port: number };
  return `http://127.0.0.1:${addr.port}`;
}

afterEach(async () => {
  while (servers.length > 0) {
    const s = servers.pop()!;
    s.closeAllConnections?.();
    await new Promise<void>((r) => s.close(() => r()));
  }
  while (tmpDirs.length > 0) {
    fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
  }
});

describe("providers reliability guards", () => {
  it("settles executeInComputer cleanly on timeout even when a grandchild holds stdout open", async () => {
    const dir = makeTempDir("dranz-zombie-");
    const t0 = Date.now();
    const res = await executeInComputer({
      computer: { kind: "host" },
      projectPath: dir,
      // Parent exits immediately after spawning a background grandchild inheriting stdout/stderr.
      command: "node -e \"const { spawn } = require('node:child_process'); spawn('sleep', ['30'], { stdio: 'inherit' });\"",
      timeoutMs: 150,
    });
    const elapsed = Date.now() - t0;

    expect(res.timedOut).toBe(true);
    expect(res.ok).toBe(false);
    expect(elapsed).toBeLessThan(6_000);
  }, 10_000);

  it("connects MCP servers in parallel so a hanging server does not stall healthy servers", async () => {
    const hangingUrl = await startServer((_req, _res) => {
      // Intentionally never respond
    });
    const healthyUrl = await startServer((req, res) => {
      let body = "";
      req.on("data", (chunk) => {
        body += chunk.toString("utf8");
      });
      req.on("end", () => {
        const msg = JSON.parse(body || "{}") as { id?: number; method?: string };
        if (msg.method === "initialize") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              jsonrpc: "2.0",
              id: msg.id,
              result: {
                protocolVersion: "2024-11-05",
                capabilities: {},
                serverInfo: { name: "mock-healthy", version: "1.0.0" },
              },
            }),
          );
        } else if (msg.method === "notifications/initialized") {
          res.writeHead(202);
          res.end();
        } else if (msg.method === "tools/list") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              jsonrpc: "2.0",
              id: msg.id,
              result: {
                tools: [{ name: "ping", description: "Ping tool", inputSchema: { type: "object", properties: {} } }],
              },
            }),
          );
        } else {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id ?? null, result: {} }));
        }
      });
    });

    const t0 = Date.now();
    const bridge = await McpToolBridge.connect([
      { name: "hung", url: `${hangingUrl}/mcp` },
      { name: "healthy", url: `${healthyUrl}/mcp` },
    ], { startTimeoutMs: 1_000 });
    const elapsed = Date.now() - t0;

    expect(bridge.hasTool("mcp__healthy__ping")).toBe(true);
    // Side by side: only the one that hangs is waited for, and only this long.
    expect(elapsed).toBeLessThan(3_000);
    expect(bridge.failed.map((server) => server.name)).toEqual(["hung"]);
    await bridge.close();
  }, 10_000);

  it("notices a provider that was started after it was missing, and does not ask the others again", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      let running = false;
      const asked: string[] = [];
      const adapter = (id: "claude" | "ollama") =>
        ({ id, label: id, probe: async () => (asked.push(id), { id, available: id === "claude" || running, models: [] }) }) as unknown as Parameters<ProviderRegistry["register"]>[0];
      const registry = new ProviderRegistry();
      registry.register(adapter("claude"));
      registry.register(adapter("ollama"));
      await registry.probeAll();
      running = true;
      vi.setSystemTime(Date.now() + 5_000);
      expect((await registry.probeAll()).map((s) => s.available)).toEqual([true, true]);
      expect(asked).toEqual(["claude", "ollama", "ollama"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("deduplicates concurrent ProviderRegistry.probeAll calls into one probe per adapter", async () => {
    let probeCalls = 0;
    const caps: ProviderCapabilities = {
      streaming: true,
      vision: false,
      tools: false,
      mcp: false,
      sessions: false,
      maxContextTokens: 8_192,
      billingKind: "local_free",
    };
    const fakeAdapter: ProviderAdapter = {
      id: "ollama",
      label: "Fake Ollama",
      capabilities: caps,
      async probe(): Promise<ProviderStatus> {
        probeCalls++;
        await new Promise((r) => setTimeout(r, 80));
        return {
          id: "ollama",
          label: "Fake Ollama",
          available: true,
          billingKind: "local_free",
          capabilities: caps,
          models: [],
        };
      },
      async runTurn(_req: ProviderTurnRequest): Promise<ProviderTurnResult> {
        throw new Error("not implemented");
      },
    };

    const registry = new ProviderRegistry();
    registry.register(fakeAdapter);

    const [a, b, c] = await Promise.all([
      registry.probeAll(),
      registry.probeAll(),
      registry.probeAll({ forceRefresh: true }),
    ]);

    expect(probeCalls).toBe(1);
    expect(a).toEqual(b);
    expect(b).toEqual(c);
  });

  it("aborts a stalled SSE stream via the idle watchdog with a retryable network_error", async () => {
    const dir = makeTempDir("dranz-sse-stall-");
    const url = await startServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "partial" } }] })}\n\n`);
      // Intentionally leave response open with no more chunks.
    });

    await expect(
      runOpenAiCompatibleToolLoop({
        provider: "venice",
        endpointUrl: `${url}/v1/chat/completions`,
        headers: { "Content-Type": "application/json" },
        idleTimeoutMs: 120,
        req: {
          threadId: "t1",
          projectId: "p1",
          projectPath: dir,
          branch: "main",
          pin: createModelPin("venice", "llama-3.3-70b"),
          prompt: "hello",
          permissionMode: "ask",
          enableTools: false,
        },
      }),
    ).rejects.toMatchObject({
      code: "network_error",
      retryable: true,
    });
  }, 5_000);

  /** A model that uses a tool on every request until `steps` are done. `file` names what it reads. */
  async function longJob(steps: number, file: (step: number) => string) {
    const dir = makeTempDir("dranz-long-job-");
    for (let i = 0; i < steps; i++) fs.writeFileSync(path.join(dir, `${i}.txt`), `part ${i}`);
    let asked = 0;
    const url = await startServer((_req, res) => {
      const step = asked++;
      const delta = step < steps
        ? { tool_calls: [{ index: 0, id: `c${step}`, type: "function", function: { name: "read_file", arguments: JSON.stringify({ path: file(step) }) } }] }
        : { content: "All parts read." };
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.end(`data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: step < steps ? "tool_calls" : "stop" }] })}\n\ndata: [DONE]\n\n`);
    });
    const result = await runOpenAiCompatibleToolLoop({
      provider: "venice", endpointUrl: `${url}/v1/chat/completions`, headers: { "Content-Type": "application/json" },
      req: { threadId: "t1", projectId: "p1", projectPath: dir, branch: "main", pin: createModelPin("venice", "m"), prompt: "read all of it", permissionMode: "ask" },
    });
    return { result, asked };
  }

  it("finishes a job of many different steps", async () => {
    const { result, asked } = await longJob(60, (step) => `${step}.txt`);
    expect(asked).toBe(61);
    expect(result.text).toBe("All parts read.");
  });

  it("stops a model that repeats one step without getting further, and says so", async () => {
    const { result, asked } = await longJob(60, () => "0.txt");
    expect(asked).toBe(10);
    expect(result.stopReason).toBe("repeated_step");
    expect(result.text).toContain("repeated the same step");
  });
});
