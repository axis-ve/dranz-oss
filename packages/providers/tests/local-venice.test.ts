import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DranzStore } from "@dranz-oss/handoff";
import {
  createModelPin,
  isGenuineVenice,
  isOfficialVeniceEndpoint,
  PrivacyViolationError,
  resolveExecutionLocation,
} from "@dranz-oss/protocol";
import {
  assertHybridModeAllows,
  assertLoopbackUrl,
  evaluateEscalation,
  isLocalTarget,
  LmStudioAdapter,
  needsLeaveComputerConfirmation,
  OllamaAdapter,
  OpenAiCompatibleAdapter,
  ProviderRegistry,
  resolveHybridRoute,
  runHybridPair,
  TeamOrchestrator,
  VeniceAdapter,
} from "../src/index.js";
import { runOpenAiCompatibleToolLoop } from "../src/openai-loop.js";

const tmpDirs: string[] = [];
const servers: http.Server[] = [];

function makeDir(prefix: string): string {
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

function writeSseReply(res: http.ServerResponse, text: string, usage = { prompt_tokens: 40, completion_tokens: 12 }) {
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: text }, finish_reason: "stop" }], usage })}\n\n`);
  res.write("data: [DONE]\n\n");
  res.end();
}

function writeSseToolCall(res: http.ServerResponse, id: string, name: string, args: Record<string, unknown>) {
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

async function hasLiveOllamaModel(model: string): Promise<boolean> {
  try {
    const res = await fetch("http://127.0.0.1:11434/api/tags", { signal: AbortSignal.timeout(1_000) });
    if (!res.ok) return false;
    const data = (await res.json()) as { models?: Array<{ name?: string; model?: string }> };
    return Boolean(data.models?.some((m) => m.name === model || m.model === model));
  } catch {
    return false;
  }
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

describe("Local + Venice routing modes & escalation detector", () => {
  it("evaluates escalation triggers accurately (context size, missing capability, repeated failures)", () => {
    const calm = evaluateEscalation({
      contextChars: 2_000,
      diffLines: 20,
      touchedFiles: 1,
      consecutiveFailures: 0,
      localModel: { vision: true, tools: true, reasoning: true, maxContextTokens: 64_000 },
    });
    expect(calm.shouldEscalate).toBe(false);
    expect(calm.reasons).toEqual([]);

    const bigDiff = evaluateEscalation({ diffLines: 310 });
    expect(bigDiff.shouldEscalate).toBe(true);
    expect(bigDiff.reasons).toContain("context_size");

    const noVision = evaluateEscalation({
      hasImageAttachments: true,
      localModel: { vision: false, tools: true },
    });
    expect(noVision.shouldEscalate).toBe(true);
    expect(noVision.reasons).toContain("missing_capability");

    const stuck = evaluateEscalation({ consecutiveFailures: 2 });
    expect(stuck.shouldEscalate).toBe(true);
    expect(stuck.reasons).toContain("repeated_failures");
    expect(stuck.summary).toContain("2 failed attempts");
  });

  it("enforces local_only, local_first, and venice_only (including first-time Venice model selection & leave-computer confirmation)", () => {
    expect(() =>
      resolveHybridRoute({
        mode: "local_only",
        activeProvider: "venice",
        cloudApproved: true,
      }),
    ).toThrow(PrivacyViolationError);

    expect(() => assertHybridModeAllows("local_only", "venice")).toThrow(/Local only/i);
    expect(() => assertLoopbackUrl("https://api.venice.ai/api/v1", "ollama")).toThrow(/Blocked outbound request/i);

    const localFirst = resolveHybridRoute({
      mode: "local_first",
      activeProvider: "ollama",
      activeModel: "local-small",
      cloudApproved: false,
      escalationSignals: { consecutiveFailures: 2 },
    });
    expect(localFirst.targetProvider).toBe("ollama");
    expect(localFirst.needsLeaveComputerConfirmation).toBe(false);
    expect(localFirst.escalation?.shouldEscalate).toBe(true);

    // First-time venice_only MUST NOT silently guess a Venice model
    const firstVenice = resolveHybridRoute({
      mode: "venice_only",
      activeProvider: "ollama",
      cloudApproved: false,
    });
    expect(firstVenice.targetProvider).toBe("venice");
    expect(firstVenice.targetModel).toBeUndefined();
    expect(firstVenice.requiresVeniceModelChoice).toBe(true);
    expect(firstVenice.needsLeaveComputerConfirmation).toBe(true);

    // Once user chooses a Venice model and approves leaving the computer, neither gate blocks again
    const approvedVenice = resolveHybridRoute({
      mode: "venice_only",
      activeProvider: "venice",
      chosenVeniceModel: "chosen-venice-model",
      cloudApproved: true,
    });
    expect(approvedVenice.requiresVeniceModelChoice).toBe(false);
    expect(approvedVenice.needsLeaveComputerConfirmation).toBe(false);

    const leave = needsLeaveComputerConfirmation({ provider: "venice", cloudApproved: false });
    expect(leave.required).toBe(true);
    expect(leave.location.executionLocation).toBe("venice");
  });

  it("blocks non-loopback requests at the transport layer inside runOpenAiCompatibleToolLoop when localOnly is true", async () => {
    const repo = makeDir("dranz-local-only-");
    await expect(
      runOpenAiCompatibleToolLoop({
        provider: "ollama",
        baseURL: "https://example.invalid/v1",
        endpointUrl: "https://example.invalid/v1/chat/completions",
        headers: {},
        localOnly: true,
        req: {
          threadId: "t1",
          projectId: "p1",
          projectPath: repo,
          branch: "main",
          pin: createModelPin("ollama", "local-model"),
          prompt: "hello",
          permissionMode: "ask",
          privacyTier: "strict_local",
        },
      }),
    ).rejects.toMatchObject({ code: "network_error", retryable: false });
  });

  it("refuses loopback HTTP 302 redirects off localhost when localOnly is true (zero off-box leakage)", async () => {
    const repo = makeDir("dranz-local-redirect-");
    const redirectServer = await startServer((_req, res) => {
      res.writeHead(302, { Location: "https://evil.example/v1/chat/completions" });
      res.end();
    });

    await expect(
      runOpenAiCompatibleToolLoop({
        provider: "ollama",
        baseURL: `${redirectServer}/v1`,
        endpointUrl: `${redirectServer}/v1/chat/completions`,
        headers: {},
        localOnly: true,
        req: {
          threadId: "t_redir",
          projectId: "p1",
          projectPath: repo,
          branch: "main",
          pin: createModelPin("ollama", "local-model"),
          prompt: "do not follow redirects",
          permissionMode: "ask",
          privacyTier: "strict_local",
        },
      }),
    ).rejects.toMatchObject({ code: "network_error", retryable: false });
  });

  it("marks OllamaAdapter and LmStudioAdapter zeroNetwork dynamically from endpoint loopback status", () => {
    const localOllama = new OllamaAdapter({ endpoint: "http://127.0.0.1:11434" });
    expect(localOllama.capabilities.zeroNetwork).toBe(true);
    expect(isLocalTarget("ollama", { id: "ollama", label: localOllama.label, capabilities: localOllama.capabilities })).toBe(true);

    const remoteOllama = new OllamaAdapter({ endpoint: "https://ollama.remote.example:11434" });
    expect(remoteOllama.capabilities.zeroNetwork).toBe(false);
    expect(isLocalTarget("ollama", { id: "ollama", label: remoteOllama.label, capabilities: remoteOllama.capabilities })).toBe(false);

    const remoteLmStudio = new LmStudioAdapter({ endpoint: "https://lmstudio.remote.example:1234" });
    expect(remoteLmStudio.capabilities.zeroNetwork).toBe(false);
    expect(isLocalTarget("lmstudio", { id: "lmstudio", label: remoteLmStudio.label, capabilities: remoteLmStudio.capabilities })).toBe(false);
  });
});

describe("Honest server names (PRODUCT-REVIEW #23)", () => {
  it("never labels custom OpenAI-compatible servers as Venice, even in the venice slot", async () => {
    const serverUrl = await startServer((req, res) => {
      if (req.url === "/v1/models") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ data: [{ id: "custom-model" }] }));
        return;
      }
      writeSseReply(res, "Hello from Groq mock");
    });

    const groq = new OpenAiCompatibleAdapter({
      id: "venice",
      providerLabel: "Groq",
      baseUrl: `${serverUrl}/v1`,
      apiKey: "sk-groq-test",
      billingKind: "api_metered",
    });
    const status = await groq.probe();
    expect(status.label).toBe("Groq");
    expect(status.isCustomEndpoint).toBe(true);
    expect(isGenuineVenice(status)).toBe(false);

    // Even if someone mistakenly passes providerLabel: "Venice" or "Venice · private" for a non-venice.ai server, it falls back to hostname
    const spoofed = new OpenAiCompatibleAdapter({
      id: "venice",
      providerLabel: "Venice",
      baseUrl: "https://api.together.xyz/v1",
      apiKey: "sk-together-test",
      billingKind: "api_metered",
    });
    expect(spoofed.label).toBe("api.together.xyz");
    const spoofedPhrase = new OpenAiCompatibleAdapter({
      id: "venice",
      providerLabel: "Venice · private",
      baseUrl: "https://api.venice.ai.evil.example/v1",
      apiKey: "sk-evil-test",
      billingKind: "api_metered",
    });
    expect(spoofedPhrase.label).toBe("api.venice.ai.evil.example");
    expect(isOfficialVeniceEndpoint("https://api.venice.ai.evil.example/v1")).toBe(false);

    // Without an explicit id, remote OpenAI-compatible endpoints never hijack "venice" and can coexist in one registry
    const openrouter = new OpenAiCompatibleAdapter({ baseUrl: "https://openrouter.ai/api/v1", providerLabel: "OpenRouter", apiKey: "k1" });
    const together = new OpenAiCompatibleAdapter({ baseUrl: "https://api.together.xyz/v1", apiKey: "k2" });
    const spoofedNoId = new OpenAiCompatibleAdapter({ baseUrl: "https://api.together.xyz/v1", providerLabel: "Venice", apiKey: "k3" });
    const spoofedHostNoId = new OpenAiCompatibleAdapter({ baseUrl: "https://api.venice.ai.evil.example/v1", providerLabel: "Venice · private", apiKey: "k4" });
    const officialVenice = new OpenAiCompatibleAdapter({ baseUrl: "https://api.venice.ai/api/v1", apiKey: "k5" });
    const localCompat = new OpenAiCompatibleAdapter({ baseUrl: "http://127.0.0.1:8000/v1" });
    expect(openrouter.id).toBe("openrouter");
    expect(together.id).toBe("api.together.xyz");
    expect(spoofedNoId.id).toBe("api.together.xyz");
    expect(spoofedHostNoId.id).toBe("openai-compatible");
    expect(officialVenice.id).toBe("venice");
    expect(localCompat.id).toBe("lmstudio");
    expect(new Set([openrouter.id, together.id, officialVenice.id]).size).toBe(3);
    expect(isOfficialVeniceEndpoint("https://api.together.xyz/v1")).toBe(false);
    expect(isOfficialVeniceEndpoint("https://api.venice.ai/api/v1")).toBe(true);
    expect(
      resolveExecutionLocation("venice", {
        label: "Venice · private",
        endpoint: "https://api.venice.ai.evil.example/v1",
        isCustomEndpoint: true,
      }),
    ).toEqual({
      executionLocation: "cloud",
      providerLabel: "api.venice.ai.evil.example",
      endpointHost: "api.venice.ai.evil.example",
    });
    expect(
      resolveExecutionLocation("venice", {
        label: "Groq",
        endpoint: "https://api.groq.com/openai/v1",
        isCustomEndpoint: true,
      }),
    ).toEqual({
      executionLocation: "cloud",
      providerLabel: "Groq",
      endpointHost: "api.groq.com",
    });

    const venice = new VeniceAdapter({ apiKey: "vk_real", baseUrl: `${serverUrl}/v1` });
    const vStatus = await venice.probe();
    expect(vStatus.label).toBe("Venice");
    expect(vStatus.isCustomEndpoint).toBe(false);
    expect(isGenuineVenice(vStatus)).toBe(true);
  });
});

describe("Local ↔ Venice paired collaboration (runHybridPair)", () => {
  it("runs Local Plan -> Leave-Computer Gate -> Venice Build (with DLP & PermissionGate) -> Local Check", async () => {
    const repo = makeDir("dranz-pair-1-");
    fs.writeFileSync(path.join(repo, "app.ts"), "export const version = 1;\n");
    const secretToken = ["ghp", "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8"].join("_");

    let localCalls = 0;
    const localUrl = await startServer((req, res) => {
      if (req.url === "/api/show") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({}));
        return;
      }
      req.resume();
      req.on("end", () => {
        localCalls++;
        writeSseReply(res, localCalls === 1 ? "Plan: bump version from 1 to 2 in app.ts." : "Check passed: version is now 2.");
      });
    });

    let veniceCalls = 0;
    let veniceSawSecret = false;
    const veniceUrl = await startServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        veniceCalls++;
        const raw = Buffer.concat(chunks).toString("utf8");
        if (raw.includes(secretToken)) veniceSawSecret = true;
        if (veniceCalls === 1) {
          writeSseToolCall(res, "tc_edit", "edit_file", {
            path: "app.ts",
            target: "export const version = 1;",
            replacement: "export const version = 2;",
          });
        } else {
          writeSseReply(res, "Updated app.ts to version 2.");
        }
      });
    });

    const localAdapter = new OllamaAdapter({ endpoint: localUrl });
    const veniceAdapter = new VeniceAdapter({ apiKey: "vk_test", baseUrl: `${veniceUrl}/v1` });

    // 1) Refusing leave-computer confirmation stops cleanly after Local Plan with ZERO calls to Venice
    const refused = await runHybridPair({
      mode: "local_plan_venice_build_local_check",
      threadId: "t_refuse",
      projectId: "p1",
      projectPath: repo,
      branch: "main",
      prompt: `Bump version using ${secretToken}`,
      localAdapter,
      localModel: "local-small",
      veniceAdapter,
      veniceModel: "venice-big",
      permissionMode: "scoped_auto",
      cloudApproved: false,
      onBeforeLeaveComputer: async () => false,
    });
    expect(refused.cancelledBeforeCloud).toBe(true);
    expect(refused.stages).toHaveLength(1);
    expect(refused.stages[0]?.location.executionLocation).toBe("local");
    expect(veniceCalls).toBe(0);

    // 2) Approving leave-computer executes full 3-stage pair with DLP scrubbing + file edit + offline local check
    localCalls = 0;
    let promptPreview = "";
    const done = await runHybridPair({
      mode: "local_plan_venice_build_local_check",
      threadId: "t_ok",
      projectId: "p1",
      projectPath: repo,
      branch: "main",
      prompt: `Bump version using ${secretToken}`,
      localAdapter,
      localModel: "local-small",
      veniceAdapter,
      veniceModel: "venice-big",
      permissionMode: "scoped_auto",
      cloudApproved: false,
      onBeforeLeaveComputer: async (info) => {
        promptPreview = info.scrubbedPromptPreview;
        return true;
      },
      collectDiffForCheck: () => "+export const version = 2;",
    });

    expect(done.cancelledBeforeCloud).toBeUndefined();
    expect(done.stages.map((s) => `${s.stage}:${s.location.executionLocation}`)).toEqual([
      "plan:local",
      "build:venice",
      "check:local",
    ]);
    expect(promptPreview).not.toContain(secretToken);
    expect(promptPreview).toContain("[REDACTED:");
    expect(veniceSawSecret).toBe(false);
    expect(fs.readFileSync(path.join(repo, "app.ts"), "utf8")).toContain("version = 2");
    expect(done.finalText).toContain("Check passed");
  });

  it("runs Venice Plan -> Local Execute offline with PermissionGate", async () => {
    const repo = makeDir("dranz-pair-2-");
    fs.writeFileSync(path.join(repo, "note.txt"), "old\n");

    const veniceUrl = await startServer((req, res) => {
      req.resume();
      req.on("end", () => writeSseReply(res, "Spec: replace 'old' with 'new' in note.txt."));
    });

    let localStep = 0;
    const localUrl = await startServer((req, res) => {
      if (req.url === "/api/show") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({}));
        return;
      }
      req.resume();
      req.on("end", () => {
        localStep++;
        if (localStep === 1) {
          writeSseToolCall(res, "tc_local_edit", "edit_file", {
            path: "note.txt",
            target: "old",
            replacement: "new",
          });
        } else {
          writeSseReply(res, "Applied offline.");
        }
      });
    });

    const out = await runHybridPair({
      mode: "venice_plan_local_execute",
      threadId: "t_vp",
      projectId: "p1",
      projectPath: repo,
      branch: "main",
      prompt: "Update note.txt",
      localAdapter: new OllamaAdapter({ endpoint: localUrl }),
      localModel: "local-small",
      veniceAdapter: new VeniceAdapter({ apiKey: "vk_test", baseUrl: `${veniceUrl}/v1` }),
      veniceModel: "venice-big",
      permissionMode: "scoped_auto",
      cloudApproved: true,
    });

    expect(out.stages.map((s) => `${s.stage}:${s.location.executionLocation}`)).toEqual(["plan:venice", "execute:local"]);
    expect(fs.readFileSync(path.join(repo, "note.txt"), "utf8")).toBe("new\n");
  });

  it("preserves ActiveToolTracker heartbeats and pauses IdleWatchdog during slow commands in the Vercel AI SDK loop", async () => {
    const repo = makeDir("dranz-aisdk-heartbeat-");
    let step = 0;
    const url = await startServer((req, res) => {
      req.resume();
      req.on("end", () => {
        step++;
        if (step === 1) {
          writeSseToolCall(res, "tc_slow", "run_shell", { command: "node -e \"setTimeout(() => console.log('done'), 650)\"" });
        } else {
          writeSseReply(res, "Slow command finished.");
        }
      });
    });

    const heartbeats: string[] = [];
    const res = await runOpenAiCompatibleToolLoop({
      provider: "ollama",
      baseURL: `${url}/v1`,
      endpointUrl: `${url}/v1/chat/completions`,
      headers: {},
      idleTimeoutMs: 350,
      heartbeatIntervalMs: 100,
      req: {
        threadId: "t_hb",
        projectId: "p1",
        projectPath: repo,
        branch: "main",
        pin: createModelPin("ollama", "local-small"),
        prompt: "Run slow command",
        permissionMode: "full_auto",
      },
      callbacks: {
        onPermissionRequest: async () => ({ approved: true }),
        onToolProgress: (info) => heartbeats.push(info.message),
      },
    });
    expect(res.text).toBe("Slow command finished.");
    expect(heartbeats.length).toBeGreaterThanOrEqual(2);
    expect(heartbeats.every((m) => m.startsWith("still running"))).toBe(true);
  });
});

describe("LIVE Ollama qwen3.5:4b verification + zero-external-bytes watch + local_first -> Venice handoff", () => {
  it("streams a REAL live response from local Ollama qwen3.5:4b in local_only mode with ZERO non-loopback network requests/bytes", async (test) => {
    test.skip(!(await hasLiveOllamaModel("qwen3.5:4b")), "needs qwen3.5:4b in Ollama");

    const repo = makeDir("dranz-live-ollama-");
    const nonLoopbackCalls: string[] = [];
    let externalBytes = 0;

    const isLoopbackAddr = (host?: string | null) =>
      !host || host === "127.0.0.1" || host === "localhost" || host === "::1" || host === "[::1]";

    const origFetch = globalThis.fetch;
    const origHttpReq = http.request;
    const origHttpsReq = https.request;
    const origConnect = net.Socket.prototype.connect;

    globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
      const rawUrl = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const parsed = new URL(rawUrl);
      if (!isLoopbackAddr(parsed.hostname)) {
        nonLoopbackCalls.push(`fetch:${rawUrl}`);
        externalBytes += typeof init?.body === "string" ? Buffer.byteLength(init.body) : 1;
      }
      return origFetch(input, init);
    }) as typeof fetch;

    (http as { request: typeof http.request }).request = ((...args: unknown[]) => {
      const first = args[0];
      const host =
        typeof first === "string"
          ? new URL(first).hostname
          : first instanceof URL
            ? first.hostname
            : (first as { hostname?: string; host?: string } | undefined)?.hostname ??
              (first as { host?: string } | undefined)?.host;
      if (!isLoopbackAddr(host)) {
        nonLoopbackCalls.push(`http:${host}`);
        externalBytes += 1;
      }
      return (origHttpReq as (...a: unknown[]) => http.ClientRequest).apply(http, args);
    }) as typeof http.request;

    (https as { request: typeof https.request }).request = ((...args: unknown[]) => {
      const first = args[0];
      const host =
        typeof first === "string"
          ? new URL(first).hostname
          : first instanceof URL
            ? first.hostname
            : (first as { hostname?: string; host?: string } | undefined)?.hostname ??
              (first as { host?: string } | undefined)?.host;
      if (!isLoopbackAddr(host)) {
        nonLoopbackCalls.push(`https:${host}`);
        externalBytes += 1;
      }
      return (origHttpsReq as (...a: unknown[]) => http.ClientRequest).apply(https, args);
    }) as typeof https.request;

    net.Socket.prototype.connect = function patchedConnect(this: net.Socket, ...args: unknown[]) {
      const first = args[0] as { host?: string } | number | string | undefined;
      const host =
        typeof first === "object" && first !== null
          ? first.host
          : typeof args[1] === "string"
            ? args[1]
            : undefined;
      if (host && !isLoopbackAddr(host)) {
        nonLoopbackCalls.push(`net:${host}`);
        externalBytes += 1;
      }
      return (origConnect as (...a: unknown[]) => net.Socket).apply(this, args);
    } as typeof net.Socket.prototype.connect;

    try {
      const ollama = new OllamaAdapter({ endpoint: "http://127.0.0.1:11434" });
      const deltas: string[] = [];
      const res = await ollama.runTurn(
        {
          threadId: "t_live_local",
          projectId: "p_live",
          projectPath: repo,
          branch: "main",
          pin: createModelPin("ollama", "qwen3.5:4b", "off"),
          prompt: "Reply with exactly: LOCAL_QWEN_OK",
          permissionMode: "ask",
          privacyTier: "strict_local",
          enableTools: false,
          maxTokens: 48,
        },
        { onDelta: (d) => deltas.push(d) },
      );

      expect(nonLoopbackCalls).toEqual([]);
      expect(externalBytes).toBe(0);
      expect(res.text.trim().length).toBeGreaterThan(0);
      expect(deltas.join("")).toBe(res.text);
      expect(res.executionLocation).toBe("local");
      expect(res.providerLabel).toBe("Ollama");
      expect(res.endpointHost).toBe("127.0.0.1");
    } finally {
      globalThis.fetch = origFetch;
      (http as { request: typeof http.request }).request = origHttpReq;
      (https as { request: typeof https.request }).request = origHttpsReq;
      net.Socket.prototype.connect = origConnect;
    }
  }, 60_000);

  it("runs end-to-end local_first on live qwen3.5:4b -> escalation -> leave-computer confirmation -> Venice handoff with DLP", async (test) => {
    test.skip(!(await hasLiveOllamaModel("qwen3.5:4b")), "needs qwen3.5:4b in Ollama");

    const dataDir = makeDir("dranz-live-hybrid-data-");
    const repo = makeDir("dranz-live-hybrid-repo-");
    const store = new DranzStore(path.join(dataDir, "store.db"));
    const canarySecret = ["ghp", "Z9y8X7w6V5u4T3s2R1q0P9o8N7m6L5k4J3h2"].join("_");

    const veniceBodies: string[] = [];
    const mockVeniceUrl = await startServer((req, res) => {
      // The check of the key holds nothing of the thread.
      if (req.url === "/v1/api_keys/rate_limits") return void res.writeHead(404).end();
      if (req.url?.startsWith("/v1/models")) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ data: [{ id: "venice-pro-mock", model_spec: { name: "Venice Pro Mock" } }] }));
        return;
      }
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        veniceBodies.push(Buffer.concat(chunks).toString("utf8"));
        writeSseReply(res, "Venice received the full local context and finished the task.");
      });
    });

    try {
      const registry = new ProviderRegistry();
      registry.register(new OllamaAdapter({ endpoint: "http://127.0.0.1:11434" }));
      registry.register(new VeniceAdapter({ apiKey: "vk_mock", baseUrl: `${mockVeniceUrl}/v1` }));
      const orchestrator = new TeamOrchestrator({ store, registry });

      const project = store.createProject({ name: "hybrid-proof", path: repo, privacyTier: "venice_plus_local" });
      const thread = store.createThread({
        projectId: project.id,
        title: "Live Local -> Venice",
        activeProvider: "ollama",
        activeModel: "qwen3.5:4b",
        activeEffort: "off",
        privacyTier: "venice_plus_local",
      });

      // Step 1: Start locally on live Ollama qwen3.5:4b
      const localTurn = await orchestrator.sendMessage({
        threadId: thread.id,
        text: `Remember code word: COMPASS-42. Keep secret ${canarySecret} safe. Reply with: STARTED_LOCAL`,
      });
      expect(localTurn.result.executionLocation).toBe("local");
      expect(localTurn.result.providerLabel).toBe("Ollama");
      expect(localTurn.result.text.trim().length).toBeGreaterThan(0);

      // Step 2: Escalation detector fires (e.g. after 2 consecutive local failures)
      const escalation = evaluateEscalation({ consecutiveFailures: 2 });
      expect(escalation.shouldEscalate).toBe(true);

      // Step 3: Route decision requires first-time Venice model choice + leave-computer confirmation
      const beforeChoice = resolveHybridRoute({
        mode: "local_first",
        activeProvider: "ollama",
        activeModel: "qwen3.5:4b",
        cloudApproved: false,
        escalateApproved: true,
        escalationSignals: { consecutiveFailures: 2 },
      });
      expect(beforeChoice.requiresVeniceModelChoice).toBe(true);
      expect(beforeChoice.needsLeaveComputerConfirmation).toBe(true);

      // Step 4: User picks Venice model and approves leaving this computer -> handoff carries context + DLP scrubs secret
      const handoff = await orchestrator.handoff({
        threadId: thread.id,
        targetProvider: "venice",
        targetModel: "venice-pro-mock",
        goal: `Finish using code word COMPASS-42 and verify token ${canarySecret}`,
        runOpeningTurn: true,
      });

      expect(handoff.result?.executionLocation).toBe("venice");
      expect(handoff.result?.providerLabel).toBe("Venice");
      expect(veniceBodies).toHaveLength(1);
      expect(veniceBodies[0]).toContain("COMPASS-42");
      expect(veniceBodies[0]).not.toContain(canarySecret);
      expect(veniceBodies[0]).toContain("[REDACTED:");

      // Verify persisted events carry honest executionLocation metadata on both turns
      const events = store.listEvents(thread.id);
      const replies = events.filter((e) => e.type === "assistant_message");
      expect(replies.map((r) => r.payload.executionLocation)).toEqual(["local", "venice"]);
      expect(replies.map((r) => r.payload.providerLabel)).toEqual(["Ollama", "Venice"]);
    } finally {
      store.close();
    }
  }, 60_000);
});

describe("a pair's commands", () => {
  it("run where the thread's commands run, for both models", async () => {
    const seen: unknown[] = [];
    const adapter = (id: string) => ({
      id, label: id, capabilities: { zeroNetwork: id === "ollama" },
      runTurn: async (req: { computer?: unknown; pin: { model: string } }) => { seen.push(req.computer); return { provider: id, model: req.pin.model, text: "ok", inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, durationMs: 0 }; },
    }) as never;
    await runHybridPair({
      mode: "venice_plan_local_execute", threadId: "t", projectId: "p", projectPath: os.tmpdir(), branch: "main", prompt: "x",
      localAdapter: adapter("ollama"), localModel: "a", veniceAdapter: adapter("venice"), veniceModel: "b",
      permissionMode: "ask", cloudApproved: true, computer: { kind: "seatbelt" },
    });
    expect(seen).toEqual([{ kind: "seatbelt" }, { kind: "seatbelt" }]);
  });
});
