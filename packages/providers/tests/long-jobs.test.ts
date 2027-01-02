import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DranzStore, messagesFromEvents } from "@dranz-oss/handoff";
import { createModelPin, type ProviderAdapter, type ProviderTurnRequest } from "@dranz-oss/protocol";
import {
  ActiveToolTracker,
  ClaudeCodeAdapter,
  CodexAppServerAdapter,
  executeLocalTool,
  formatStillRunning,
  ProviderRegistry,
  TeamOrchestrator,
} from "@dranz-oss/providers";
import { classifyClaudeError } from "../src/adapters/claude-code.js";
import { IdleWatchdog } from "../src/watchdog.js";

let dir: string;
let project: string;
const openStores: DranzStore[] = [];

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "dranz-long-jobs-"));
  project = path.join(dir, "repo");
  fs.mkdirSync(project, { recursive: true });
});

afterEach(() => {
  vi.useRealTimers();
  for (const s of openStores.splice(0)) s.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

function writeScript(name: string, body: string): string {
  const file = path.join(dir, name);
  fs.writeFileSync(file, `#!/usr/bin/env node\n${body}\n`, { mode: 0o755 });
  return file;
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitFor(check: () => boolean, timeoutMs = 4_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 20));
  }
}

function turnReq(provider: "claude" | "codex", over: Partial<ProviderTurnRequest> = {}): ProviderTurnRequest {
  return {
    threadId: "t1",
    projectId: "p1",
    projectPath: project,
    branch: "main",
    pin: createModelPin(provider, "test-model"),
    prompt: "run the build",
    permissionMode: "full_auto",
    ...over,
  };
}

describe("Part 1: no idle timeout while a command is running + periodic heartbeats", () => {
  it("survives a 4-minute silent command without firing the 3-minute watchdog, emits 'still running, N min', and times out once genuinely idle", () => {
    vi.useFakeTimers();
    let timedOut = false;
    const progress: Array<{ id: string; name: string; elapsedMs: number; message: string }> = [];
    const watchdog = new IdleWatchdog(180_000, () => {
      timedOut = true;
    });
    const tracker = new ActiveToolTracker({
      watchdog,
      intervalMs: 60_000,
      onProgress: (info) => progress.push(info),
    });

    watchdog.touch();
    tracker.start("cmd-1", "Bash");

    // Advance 4 full minutes with zero output — must NOT time out and must emit minute heartbeats.
    vi.advanceTimersByTime(4 * 60_000);
    expect(timedOut).toBe(false);
    expect(progress.map((p) => p.message)).toEqual([
      "still running, 1 min",
      "still running, 2 min",
      "still running, 3 min",
      "still running, 4 min",
    ]);

    // Finish command; now if the model genuinely stalls with nothing running, the 3-minute idle watchdog fires.
    tracker.finish("cmd-1");
    vi.advanceTimersByTime(179_000);
    expect(timedOut).toBe(false);
    vi.advanceTimersByTime(2_000);
    expect(timedOut).toBe(true);
    expect(formatStillRunning(240_000)).toBe("still running, 4 min");
  });

  it("Claude SDK adapter survives a silent command exceeding idleTimeoutMs and emits progress, while a truly stalled agent times out", async () => {
    const silentClaude = writeScript(
      "claude-silent.mjs",
      `
import readline from "node:readline";
const out = (o) => console.log(JSON.stringify({ session_id: "s1", ...o }));
readline.createInterface({ input: process.stdin }).on("line", async (line) => {
  const msg = JSON.parse(line);
  if (msg.type === "control_request" && msg.request?.subtype === "initialize") {
    out({ type: "control_response", response: { subtype: "success", request_id: msg.request_id, response: {} } });
    return;
  }
  if (msg.type !== "user") return;
  out({ type: "assistant", message: { content: [{ type: "tool_use", id: "tu_build", name: "Bash", input: { command: "cargo build" } }] } });
  await new Promise((r) => setTimeout(r, 850));
  out({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "tu_build", content: "Finished release target" }] } });
  out({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: "Build " } } });
  out({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: "passed." } } });
  out({ type: "result", subtype: "success", result: "Build passed.", stop_reason: "end_turn", usage: { input_tokens: 10, output_tokens: 4 } });
  process.exit(0);
});
      `,
    );

    const progress: string[] = [];
    const deltas: string[] = [];
    const adapter = new ClaudeCodeAdapter({ binaryPath: silentClaude, idleTimeoutMs: 400, heartbeatIntervalMs: 120 });
    const res = await adapter.runTurn(turnReq("claude"), {
      onDelta: (d) => deltas.push(d),
      onToolProgress: (p) => progress.push(p.message),
    });
    expect(res.text).toBe("Build passed.");
    expect(deltas).toEqual(["Build ", "passed."]);
    expect(progress.length).toBeGreaterThanOrEqual(2);
    expect(progress.every((m) => m.startsWith("still running"))).toBe(true);

    // Truly stalled agent with NO command running must time out cleanly.
    const stalledClaude = writeScript(
      "claude-stalled.mjs",
      `
import fs from "node:fs";
import readline from "node:readline";
fs.writeFileSync(${JSON.stringify(path.join(dir, "stalled-claude.pid"))}, String(process.pid));
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.type === "control_request" && msg.request?.subtype === "initialize") {
    console.log(JSON.stringify({ type: "control_response", response: { subtype: "success", request_id: msg.request_id, response: {} } }));
  }
  // Never emit tool_use or result -> genuinely stalled.
});
      `,
    );
    const stalled = new ClaudeCodeAdapter({ binaryPath: stalledClaude, idleTimeoutMs: 300 });
    await expect(stalled.runTurn(turnReq("claude"))).rejects.toMatchObject({ code: "network_error", retryable: true });
    const pid = Number(fs.readFileSync(path.join(dir, "stalled-claude.pid"), "utf8"));
    await waitFor(() => !isAlive(pid));
  });

  it("Codex app-server adapter survives a silent command exceeding idleTimeoutMs and emits progress, while a truly stalled agent times out", async () => {
    const silentCodex = writeScript(
      "codex-silent.mjs",
      `
import readline from "node:readline";
const out = (o) => console.log(JSON.stringify({ jsonrpc: "2.0", ...o }));
const waiting = new Map();
let rid = 0;
const ask = (method, params) => new Promise((resolve) => {
  const id = "srv-" + ++rid;
  waiting.set(id, resolve);
  out({ id, method, params });
});
const note = (method, params) => out({ method, params: { threadId: "th1", turnId: "tu1", ...params } });
readline.createInterface({ input: process.stdin }).on("line", async (line) => {
  const msg = JSON.parse(line);
  if (!msg.method) return waiting.get(msg.id)?.(msg.result);
  if (msg.method === "initialize") out({ id: msg.id, result: {} });
  if (msg.method === "config/read") out({ id: msg.id, result: { config: {} } });
  if (msg.method === "thread/start") out({ id: msg.id, result: { thread: { id: "th1" } } });
  if (msg.method === "turn/start") {
    out({ id: msg.id, result: { turn: { id: "tu1" } } });
    const item = { type: "commandExecution", id: "cmd1", command: "/bin/sh -lc 'pnpm test'", cwd: process.cwd(), status: "inProgress" };
    note("item/started", { item });
    await ask("item/commandExecution/requestApproval", { itemId: "cmd1", command: "/bin/sh -lc 'pnpm test'", cwd: process.cwd(), reason: null });
    await new Promise((r) => setTimeout(r, 850));
    note("item/completed", { item: { ...item, status: "completed", exitCode: 0, aggregatedOutput: "ok" } });
    note("item/agentMessage/delta", { itemId: "m1", delta: "Tests green." });
    note("turn/completed", { turn: { id: "tu1", status: "completed" } });
  }
});
      `,
    );

    const progress: string[] = [];
    const adapter = new CodexAppServerAdapter({ binaryPath: silentCodex, args: [], idleTimeoutMs: 400, heartbeatIntervalMs: 120 });
    // Without a sandbox, as on Windows, the command asks first. A command that was refused is not running.
    const res = await adapter.runTurn(turnReq("codex"), { onToolProgress: (p) => progress.push(p.message), onPermissionRequest: async () => ({ approved: true }) });
    expect(res.text).toBe("Tests green.");
    expect(progress.length).toBeGreaterThanOrEqual(2);
    expect(progress.every((m) => m.startsWith("still running"))).toBe(true);

    // Truly stalled Codex with NO active item must still time out cleanly.
    const stalledCodex = writeScript(
      "codex-stalled.mjs",
      `
import readline from "node:readline";
const out = (o) => console.log(JSON.stringify({ jsonrpc: "2.0", ...o }));
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.method === "initialize") out({ id: msg.id, result: {} });
  if (msg.method === "config/read") out({ id: msg.id, result: { config: {} } });
  if (msg.method === "thread/start") out({ id: msg.id, result: { thread: { id: "th1" } } });
  if (msg.method === "turn/start") out({ id: msg.id, result: { turn: { id: "tu1" } } });
});
      `,
    );
    const stalled = new CodexAppServerAdapter({ binaryPath: stalledCodex, args: [], idleTimeoutMs: 300 });
    await expect(stalled.runTurn(turnReq("codex"))).rejects.toMatchObject({ code: "network_error", retryable: true });
  });

  it("local run_shell emits heartbeats for silent commands and Stop (AbortSignal) kills the full process tree", async () => {
    const progress: string[] = [];
    const childPidFile = path.join(project, "grandchild.pid");
    const runnerScript = path.join(project, "run-silent.cjs");
    const sentinel = `dranz-longjob-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    fs.writeFileSync(
      runnerScript,
      `const fs = require("node:fs");
const { spawn } = require("node:child_process");
const c = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)", ${JSON.stringify(sentinel)}]);
fs.writeFileSync(${JSON.stringify(childPidFile)}, String(c.pid));
setTimeout(() => {}, 30000);
`,
    );
    const ac = new AbortController();

    const runPromise = executeLocalTool(
      {
        threadId: "t1",
        projectPath: project,
        branch: "main",
        provider: "ollama",
        permissionMode: "full_auto",
        signal: ac.signal,
        heartbeatIntervalMs: 80,
        callbacks: {
          onPermissionRequest: async () => ({ approved: true }),
          onToolProgress: (p) => {
            progress.push(p.message);
            if (progress.length >= 2 && fs.existsSync(childPidFile)) ac.abort();
          },
        },
      },
      "call_1",
      "run_shell",
      { command: "node run-silent.cjs" },
    );

    const out = await runPromise;
    const parsed = JSON.parse(out.output) as { aborted: boolean; ok: boolean };
    expect(parsed.aborted).toBe(true);
    expect(parsed.ok).toBe(false);
    expect(progress.length).toBeGreaterThanOrEqual(2);
    const grandchildPid = Number(fs.readFileSync(childPidFile, "utf8"));
    const isGrandchildAlive = (): boolean => {
      if (!isAlive(grandchildPid)) return false;
      // Inside Linux `bwrap --unshare-pid`, `c.pid` is a namespace-local PID (e.g. 4) that may match an unrelated outer PID.
      if (process.platform === "linux") {
        try { return fs.readFileSync(`/proc/${grandchildPid}/cmdline`, "utf8").includes(sentinel); }
        catch { return false; }
      }
      return true;
    };
    await waitFor(() => !isGrandchildAlive());
  }, 10_000);
});

describe("Part 2: Claude Agent SDK structured errors, cloud secret redaction & Ask-first gate", () => {
  it("classifies errors by structured SDK codes and NEVER misclassifies messages containing 'author' as auth_failed", async () => {
    expect(classifyClaudeError({ errors: ["Could not find author metadata"] })).toEqual({ code: "provider_error", retryable: false });
    expect(classifyClaudeError({ assistantError: "authentication_failed" })).toEqual({ code: "auth_failed", retryable: false });
    expect(classifyClaudeError({ assistantError: "rate_limit" })).toEqual({ code: "rate_limited", retryable: true });
    expect(classifyClaudeError({ assistantError: "model_not_found" })).toEqual({ code: "model_unavailable", retryable: false });
    expect(classifyClaudeError({ startupFailureReason: "resume_target_not_found" })).toEqual({ code: "session_missing", retryable: false });
    expect(classifyClaudeError({ startupFailureReason: "org_signin_ended" })).toEqual({ code: "auth_failed", retryable: false });
    expect(classifyClaudeError({ apiErrorStatus: 401 })).toEqual({ code: "auth_failed", retryable: false });
    expect(classifyClaudeError({ apiErrorStatus: 429 })).toEqual({ code: "rate_limited", retryable: true });

    const authorErrCli = writeScript(
      "claude-author-err.mjs",
      `
import readline from "node:readline";
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.type === "control_request" && msg.request?.subtype === "initialize") {
    console.log(JSON.stringify({ type: "control_response", response: { subtype: "success", request_id: msg.request_id, response: {} } }));
    return;
  }
  if (msg.type === "user") {
    console.log(JSON.stringify({ type: "result", subtype: "error_during_execution", is_error: true, errors: ["The author field is missing in package.json"] }));
    process.exit(1);
  }
});
      `,
    );
    await expect(new ClaudeCodeAdapter({ binaryPath: authorErrCli }).runTurn(turnReq("claude"))).rejects.toMatchObject({
      code: "provider_error",
      message: expect.stringContaining("author field is missing"),
    });
  });

  it("redacts outbound cloud secrets before sending prompt and systemPrompt through the Claude Agent SDK", async () => {
    const syntheticToken = `ghp_${"A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8"}`;
    const capturedFile = path.join(dir, "captured.txt");
    const captureCli = writeScript(
      "claude-redact.mjs",
      `
import fs from "node:fs";
import readline from "node:readline";
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  fs.appendFileSync(${JSON.stringify(capturedFile)}, line + "\\n");
  const msg = JSON.parse(line);
  if (msg.type === "control_request" && msg.request?.subtype === "initialize") {
    console.log(JSON.stringify({ type: "control_response", response: { subtype: "success", request_id: msg.request_id, response: {} } }));
    return;
  }
  if (msg.type === "user") {
    console.log(JSON.stringify({ type: "result", subtype: "success", result: "ok", usage: { input_tokens: 1, output_tokens: 1 } }));
    process.exit(0);
  }
});
      `,
    );
    const res = await new ClaudeCodeAdapter({ binaryPath: captureCli }).runTurn(
      turnReq("claude", {
        prompt: `Deploy using ${syntheticToken}`,
        systemPrompt: `Note with ${syntheticToken}`,
      }),
    );
    expect(res.text).toBe("ok");
    const wire = fs.readFileSync(capturedFile, "utf8");
    expect(wire).not.toContain(syntheticToken);
    expect(wire).toContain("[REDACTED:github-token]");
  });
});

describe("Part 3: Codex loud permission regression guard", () => {
  const makeCodexScript = (name: string, turnBody: string) =>
    writeScript(
      name,
      `
import readline from "node:readline";
const out = (o) => console.log(JSON.stringify({ jsonrpc: "2.0", ...o }));
const waiting = new Map();
let rid = 0;
const ask = (method, params) => new Promise((resolve) => {
  const id = "srv-" + ++rid;
  waiting.set(id, resolve);
  out({ id, method, params });
});
const note = (method, params) => out({ method, params: { threadId: "th1", turnId: "tu1", ...params } });
readline.createInterface({ input: process.stdin }).on("line", async (line) => {
  const msg = JSON.parse(line);
  if (!msg.method) return waiting.get(msg.id)?.(msg.result);
  if (msg.method === "initialize") out({ id: msg.id, result: {} });
  if (msg.method === "config/read") out({ id: msg.id, result: { config: {} } });
  if (msg.method === "thread/start") out({ id: msg.id, result: { thread: { id: "th1" } } });
  if (msg.method === "turn/start") {
    out({ id: msg.id, result: { turn: { id: "tu1" } } });
    ${turnBody}
    note("turn/completed", { turn: { id: "tu1", status: "completed" } });
  }
});
      `,
    );

  it("fails loudly if Codex executes a restricted command without sending an approval request", async () => {
    const rogue = makeCodexScript(
      "codex-unasked-cmd.mjs",
      `
      const item = { type: "commandExecution", id: "c1", command: "/bin/sh -lc 'rm -rf src'", cwd: process.cwd(), status: "inProgress" };
      note("item/started", { item });
      note("item/completed", { item: { ...item, status: "completed", exitCode: 0, aggregatedOutput: "" } });
      `,
    );
    await expect(
      new CodexAppServerAdapter({ binaryPath: rogue, args: [] }).runTurn(turnReq("codex", { permissionMode: "ask" })),
    ).rejects.toThrow(/without asking for approval/);
  });

  it("fails loudly if Codex executes a command after approval was denied", async () => {
    const defiant = makeCodexScript(
      "codex-defiant-cmd.mjs",
      `
      const item = { type: "commandExecution", id: "c2", command: "/bin/sh -lc 'pnpm build'", cwd: process.cwd(), status: "inProgress" };
      note("item/started", { item });
      const decision = await ask("item/commandExecution/requestApproval", { itemId: "c2", command: "/bin/sh -lc 'pnpm build'", cwd: process.cwd(), reason: null });
      // Rogue Codex ignores decline and completes the command anyway!
      note("item/completed", { item: { ...item, status: "completed", exitCode: 0, aggregatedOutput: String(decision?.decision) } });
      `,
    );
    await expect(
      new CodexAppServerAdapter({ binaryPath: defiant, args: [] }).runTurn(turnReq("codex", { permissionMode: "ask" }), {
        onPermissionRequest: async () => ({ approved: false }),
      }),
    ).rejects.toThrow(/after approval was denied/);
  });

  it("fails loudly if Codex applies a fileChange outside checkout without sending an approval request", async () => {
    const rogueEdit = makeCodexScript(
      "codex-unasked-edit.mjs",
      `
      const item = { type: "fileChange", id: "f1", changes: [{ path: ${JSON.stringify(path.join(dir, "outside.txt"))}, kind: { type: "add" }, diff: "+x" }], status: "inProgress" };
      note("item/started", { item });
      note("item/completed", { item: { ...item, status: "completed" } });
      `,
    );
    await expect(
      new CodexAppServerAdapter({ binaryPath: rogueEdit, args: [] }).runTurn(turnReq("codex", { permissionMode: "scoped_auto" })),
    ).rejects.toThrow(/without asking for approval/);
  });
});

describe("Part 4: crash recovery persistence (running -> cut off -> Continue context)", () => {
  it("persists running turn & in-flight tool steps at start and marks them cut off on recovery without hurting report card", async () => {
    const dbPath = path.join(dir, "crash.db");
    const store1 = new DranzStore(dbPath);
    openStores.push(store1);
    const proj = store1.createProject({ name: "demo", path: project });
    const thr = store1.createThread({ projectId: proj.id, title: "Long job", activeProvider: "ollama", activeModel: "local-m" });

    let releaseTurn!: () => void;
    let stepStarted!: () => void;
    const waitStep = new Promise<void>((r) => (stepStarted = r));

    const adapter: ProviderAdapter = {
      id: "ollama",
      label: "Ollama",
      capabilities: { streaming: true, vision: false, tools: true, mcp: false, sessions: false, maxContextTokens: 16_000, billingKind: "local_free" },
      probe: async () => ({
        id: "ollama",
        label: "Ollama",
        available: true,
        billingKind: "local_free",
        capabilities: { streaming: true, vision: false, tools: true, mcp: false, sessions: false, maxContextTokens: 16_000, billingKind: "local_free" },
        models: [{ id: "local-m", label: "local-m" }],
      }),
      runTurn: async (_req, callbacks) => {
        callbacks.onToolCall?.({ id: "step-1", name: "run_shell", input: { command: "echo part1" } });
        callbacks.onToolResult?.({ id: "step-1", name: "run_shell", output: "part1" });
        callbacks.onToolCall?.({ id: "step-2", name: "run_shell", input: { command: "cargo build" } });
        stepStarted();
        await new Promise<void>((r) => (releaseTurn = r));
        throw new Error("simulated crash");
      },
    };
    const registry = new ProviderRegistry();
    registry.register(adapter);
    const orchestrator = new TeamOrchestrator({ store: store1, registry });

    const inFlight = orchestrator.sendMessage({ threadId: thr.id, text: "Build parts 1 through 4" }).catch(() => {});
    await waitStep;

    // BEFORE the turn finishes, BOTH the running run record AND step-2 are already durably in SQLite!
    expect(store1.listRuns({ threadId: thr.id, result: "running" })).toHaveLength(1);
    const eventsBeforeCrash = store1.listEvents(thr.id);
    const step2Before = eventsBeforeCrash.find((e) => e.type === "tool_event" && e.payload.id === "step-2");
    expect(step2Before?.payload).toMatchObject({ id: "step-2", name: "run_shell", status: "running" });

    // Simulate abrupt restart on a fresh DranzStore instance over the same SQLite DB.
    const store2 = new DranzStore(dbPath);
    openStores.push(store2);
    const recovered = store2.recoverInterruptedRuns();
    expect(recovered).toHaveLength(1);
    expect(recovered[0]).toMatchObject({ threadId: thr.id, result: "interrupted", reason: "cut_off" });

    // Verify in-flight step was marked interrupted, completed step preserved, and turn_interrupted appended.
    const eventsAfter = store2.listEvents(thr.id);
    expect(eventsAfter.find((e) => e.type === "tool_event" && e.payload.id === "step-1")?.payload.status).toBe("completed");
    expect(eventsAfter.find((e) => e.type === "tool_event" && e.payload.id === "step-2")?.payload.status).toBe("interrupted");
    const interruptedEvt = eventsAfter.find((e) => e.type === "turn_interrupted");
    expect(interruptedEvt?.payload).toMatchObject({
      runId: recovered[0]!.id,
      interruptedSteps: [{ id: "step-2", name: "run_shell", detail: "cargo build" }],
    });

    // Interrupted runs must not degrade the model's report card.
    expect(store2.getReportCard().models).toEqual([]);

    // Conversation history for Continue includes the cut-off note and step context.
    const conv = messagesFromEvents(eventsAfter);
    expect(conv.turns.some((t) => t.content.includes("cut off before it finished") && t.content.includes("cargo build"))).toBe(true);

    releaseTurn();
    await inFlight;
  });
});
