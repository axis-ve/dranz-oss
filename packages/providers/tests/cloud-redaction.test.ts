import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DranzStore } from "@dranz-oss/handoff";
import {
  createModelPin,
  type ProviderAdapter,
  type ProviderTurnRequest,
} from "@dranz-oss/protocol";
import {
  executeLocalTool,
  OpenAiCompatibleAdapter,
  ProviderRegistry,
  redactToolOutputForCloud,
  TeamOrchestrator,
  VeniceAdapter,
} from "../src/index.js";

// Deterministic synthetic strings (never real credentials).
let seed = 77;
function synthetic(len: number, chars = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz0123456789"): string {
  return Array.from({ length: len }, () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return chars[((t ^ (t >>> 14)) >>> 0) % chars.length];
  }).join("");
}

const tmpDirs: string[] = [];
const servers: http.Server[] = [];

function makeDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

async function startCaptureServer(
  onRequest: (url: string, body: Record<string, unknown>, step: number, res: http.ServerResponse) => void,
): Promise<string> {
  let step = 0;
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      step++;
      const parsed = chunks.length ? (JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>) : {};
      onRequest(req.url ?? "/", parsed, step, res);
    });
  });
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const addr = server.address() as { port: number };
  return `http://127.0.0.1:${addr.port}`;
}

function sendToolCall(res: http.ServerResponse, id: string, name: string, args: Record<string, unknown>) {
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  res.write(
    `data: ${JSON.stringify({
      choices: [{ delta: { tool_calls: [{ index: 0, id, function: { name, arguments: JSON.stringify(args) } }] } }],
    })}\n\n`,
  );
  res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "tool_calls" }] })}\n\n`);
  res.write("data: [DONE]\n\n");
  res.end();
}

function sendDone(res: http.ServerResponse, text: string) {
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: text }, finish_reason: "stop" }] })}\n\n`);
  res.write("data: [DONE]\n\n");
  res.end();
}

afterEach(async () => {
  while (servers.length > 0) {
    const s = servers.pop()!;
    await new Promise<void>((r) => s.close(() => r()));
  }
  while (tmpDirs.length > 0) fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
});

describe("outgoing cloud secret redaction", () => {
  it("redacts secrets in user prompts and tool outputs (read_file & run_shell) before sending to Venice", async () => {
    const repo = makeDir("dranz-cloud-redaction-");
    const ghTok = `ghp_${synthetic(36)}`;
    const stripeVal = synthetic(24);
    const cliPw = `S3cr3t-${synthetic(8)}`;
    const netrcPw = synthetic(16);
    const awsId = `AKIA${synthetic(16, "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567")}`;

    fs.writeFileSync(
      path.join(repo, "notes.txt"),
      `STRIPE_KEY_PROD=${stripeVal}\nmachine api.example.dev login bot password ${netrcPw}\n`,
    );
    fs.writeFileSync(path.join(repo, "emit.txt"), `key=${awsId}\n`);

    const payloads: Array<Record<string, unknown>> = [];
    const baseUrl = await startCaptureServer((_url, body, step, res) => {
      payloads.push(body);
      if (step === 1) {
        sendToolCall(res, "tc1", "read_file", { path: "notes.txt" });
      } else if (step === 2) {
        sendToolCall(res, "tc2", "run_shell", { command: "cat emit.txt" });
      } else {
        sendDone(res, "Done.");
      }
    });

    const adapter = new VeniceAdapter({ apiKey: "test-key", baseUrl: `${baseUrl}/v1` });
    const out = await adapter.runTurn(
      {
        threadId: "t-cloud",
        projectId: "p-cloud",
        projectPath: repo,
        branch: "main",
        pin: createModelPin("venice", "llama-3.3-70b"),
        prompt: `Please deploy --password ${cliPw} with token ${ghTok}`,
        permissionMode: "scoped_auto",
      },
      {
        onPermissionRequest: async () => ({ approved: true }),
      },
    );

    expect(out.text).toBe("Done.");
    expect(payloads).toHaveLength(3);

    const wire = JSON.stringify(payloads);
    for (const secret of [ghTok, stripeVal, cliPw, netrcPw, awsId]) {
      expect(wire).not.toContain(secret);
    }
    expect(wire).toContain("[REDACTED:");

    // Verify tool messages sent over the wire remained valid JSON strings.
    const finalMessages = payloads[2]!.messages as Array<{ role: string; content?: string }>;
    const toolMessages = finalMessages.filter((m) => m.role === "tool");
    expect(toolMessages).toHaveLength(2);
    for (const msg of toolMessages) {
      const parsed = JSON.parse(msg.content!) as Record<string, unknown>;
      expect(parsed.ok).toBe(true);
    }
  });

  it("redacts secrets in Venice image generation prompts", async () => {
    const ghTok = `ghp_${synthetic(36)}`;
    let seenPrompt = "";
    const baseUrl = await startCaptureServer((_url, body, _step, res) => {
      seenPrompt = String(body.prompt ?? "");
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ images: [Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]).toString("base64")] }));
    });

    const adapter = new VeniceAdapter({ apiKey: "test-key", baseUrl: `${baseUrl}/v1` });
    await adapter.generateImage({ prompt: `poster featuring ${ghTok}`, model: "img-model" });
    expect(seenPrompt).not.toContain(ghTok);
    expect(seenPrompt).toContain("[REDACTED:github-token]");
  });

  it("redacts cloud OpenAiCompatibleAdapter turns while keeping local loopback runs unredacted", async () => {
    const repo = makeDir("dranz-compat-redaction-");
    const ghTok = `ghp_${synthetic(36)}`;
    const fileSecret = synthetic(24);
    fs.writeFileSync(path.join(repo, "app.txt"), `API_KEY=${fileSecret}\n`);

    const makeServerAndRun = async (billingKind: "api_metered" | "local_free") => {
      const payloads: Array<Record<string, unknown>> = [];
      const baseUrl = await startCaptureServer((_url, body, step, res) => {
        payloads.push(body);
        if (step === 1) sendToolCall(res, "tc1", "read_file", { path: "app.txt" });
        else sendDone(res, "ok");
      });
      const adapter = new OpenAiCompatibleAdapter({
        baseUrl: `${baseUrl}/v1`,
        billingKind,
        apiKey: billingKind === "api_metered" ? "test-key" : undefined,
      });
      await adapter.runTurn({
        threadId: "t1",
        projectId: "p1",
        projectPath: repo,
        branch: "main",
        pin: createModelPin(adapter.id, "test-model"),
        prompt: `Check token ${ghTok}`,
        permissionMode: "scoped_auto",
      });
      return JSON.stringify(payloads);
    };

    const cloudWire = await makeServerAndRun("api_metered");
    expect(cloudWire).not.toContain(ghTok);
    expect(cloudWire).not.toContain(fileSecret);
    expect(cloudWire).toContain("[REDACTED:");

    const localWire = await makeServerAndRun("local_free");
    expect(localWire).toContain(ghTok);
    expect(localWire).toContain(fileSecret);
  });

  it("redacts outgoing requests in TeamOrchestrator for cloud adapters and leaves zeroNetwork adapters untouched", async () => {
    const dataDir = makeDir("dranz-orch-redaction-");
    const projectDir = makeDir("dranz-orch-proj-");
    const store = new DranzStore(path.join(dataDir, "store.db"));
    const ghTok = `ghp_${synthetic(36)}`;
    const customSysSecret = `sk-ant-api03-${synthetic(40)}`;

    const seenCloud: ProviderTurnRequest[] = [];
    const seenLocal: ProviderTurnRequest[] = [];
    const makeMockAdapter = (id: "venice" | "ollama", zeroNetwork: boolean, bucket: ProviderTurnRequest[]): ProviderAdapter => ({
      id,
      label: id,
      capabilities: {
        streaming: true,
        vision: false,
        tools: true,
        mcp: false,
        sessions: false,
        maxContextTokens: 64_000,
        billingKind: zeroNetwork ? "local_free" : "api_metered",
        ...(zeroNetwork ? { zeroNetwork: true } : {}),
      },
      probe: async () => ({
        id,
        label: id,
        available: true,
        billingKind: zeroNetwork ? "local_free" : "api_metered",
        capabilities: {
          streaming: true,
          vision: false,
          tools: true,
          mcp: false,
          sessions: false,
          maxContextTokens: 64_000,
          billingKind: zeroNetwork ? "local_free" : "api_metered",
          ...(zeroNetwork ? { zeroNetwork: true } : {}),
        },
        models: [{ id: "m1", label: "m1" }],
      }),
      runTurn: async (req) => {
        bucket.push(req);
        return {
          provider: id,
          model: req.pin.model,
          text: '{"refined":"ok","summary":"ok","suggestedWorkers":1,"suggestedTasks":[]}',
          inputTokens: 10,
          outputTokens: 5,
          cachedInputTokens: 0,
          durationMs: 1,
        };
      },
    });

    const registry = new ProviderRegistry();
    registry.register(makeMockAdapter("venice", false, seenCloud));
    registry.register(makeMockAdapter("ollama", true, seenLocal));
    const orchestrator = new TeamOrchestrator({ store, registry });

    const project = store.createProject({ name: "proj", path: projectDir });
    const cloudThread = store.createThread({
      projectId: project.id,
      title: "Cloud",
      activeProvider: "venice",
      activeModel: "m1",
    });
    const localThread = store.createThread({
      projectId: project.id,
      title: "Local",
      activeProvider: "ollama",
      activeModel: "m1",
    });

    await orchestrator.sendMessage({
      threadId: cloudThread.id,
      text: `Use token ${ghTok}`,
      systemPrompt: `Standing note with ${customSysSecret}`,
    });
    await orchestrator.refinePrompt({ threadId: cloudThread.id, draft: `Ship with ${ghTok}` });

    expect(seenCloud).toHaveLength(2);
    expect(seenCloud[0]!.prompt).not.toContain(ghTok);
    expect(seenCloud[0]!.prompt).toContain("[REDACTED:github-token]");
    expect(seenCloud[0]!.systemPrompt).not.toContain(customSysSecret);
    expect(seenCloud[1]!.prompt).not.toContain(ghTok);

    await orchestrator.sendMessage({
      threadId: localThread.id,
      text: `Use token ${ghTok}`,
      systemPrompt: `Standing note with ${customSysSecret}`,
    });
    expect(seenLocal).toHaveLength(1);
    expect(seenLocal[0]!.prompt).toContain(ghTok);
    expect(seenLocal[0]!.systemPrompt).toContain(customSysSecret);

    store.close();
  });

  it("keeps the lines and spacing of a JSON file and takes out only the secrets", async () => {
    const repo = makeDir("dranz-json-lines-");
    const [token, password] = [`ghp_${synthetic(36)}`, synthetic(20)];
    const file = (one: string, two: string, port: string) =>
      `{\n  "name": "shop",\n  "files": [ "dist", "src" ],\n\n  "path": "a\\/b \\u00e9 \\"q\\"",\n  "repository": { "url": "https://${one}@github.com/a/b" },\n\t"config": {"password":   "${two}", "auth": {"token": ${port}, "note": null}},\n  "n": 1.50\n}\n`;
    fs.writeFileSync(path.join(repo, "package.json"), file(token, password, "12345678"));
    const res = await executeLocalTool(
      { threadId: "t", projectPath: repo, branch: "main", provider: "venice", permissionMode: "scoped_auto", redactToolOutput: true },
      "c", "read_file", { path: "package.json" },
    );
    const { content } = JSON.parse(res.output) as { content: string };
    const hidden = '"[REDACTED:secret-field]"';
    expect(content).toBe(file("[REDACTED:github-token]", "[REDACTED:secret-field]", hidden));
    // The same when a tool answers with JSON of its own.
    expect(redactToolOutputForCloud(file(token, password, "12345678"))).toBe(file("[REDACTED:github-token]", "[REDACTED:secret-field]", hidden));
    // What follows a secret is not one because of it.
    expect(redactToolOutputForCloud('[{"password": "Blue42!Fish"}, "next", 7]')).toBe(`[{"password": ${hidden}}, "next", 7]`);
    const clean = '{\n    "a": [1, 2],\n    "b": {}\n}';
    expect(redactToolOutputForCloud(clean)).toBe(clean);
    expect(redactToolOutputForCloud('{"env":[{"name":"DB_PASSWORD","value":"Winter-Lake-93"}]}')).toBe(`{"env":[{"name":"DB_PASSWORD","value":${hidden}}]}`);
    const page = '[{"id":"token","content":"How tokens work"},{"name":"Password","content":"# A page about passwords"}]';
    expect(redactToolOutputForCloud(page)).toBe(page);
  });

  it("scrubs JSON secret fields and plain-text diffs while preserving JSON validity and placeholders", () => {
    const apiSecret = synthetic(24);
    const jsonOut = redactToolOutputForCloud(
      JSON.stringify({ ok: true, apiKey: apiSecret, password: "string", nested: [{ content: `DB_PASSWORD=Blue42!Fish` }] }),
    );
    const parsed = JSON.parse(jsonOut) as { ok: boolean; apiKey: string; password: string; nested: Array<{ content: string }> };
    expect(parsed.ok).toBe(true);
    expect(parsed.apiKey).not.toContain(apiSecret);
    expect(parsed.apiKey).toContain("[REDACTED:");
    expect(parsed.password).toBe("string");
    expect(parsed.nested[0]!.content).toBe("DB_PASSWORD=[REDACTED:env-secret-assign]");

    const diffOut = redactToolOutputForCloud(`--- a/cfg.ts\n+++ b/cfg.ts\n+const token = "ntn_${synthetic(46)}";`);
    expect(diffOut).toContain("[REDACTED:service-token]");
  });
});
