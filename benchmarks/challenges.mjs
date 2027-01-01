/**
 * 3 self-verifying TypeScript coding challenges for head-to-head testing across
 * Dranz OSS tool-loop, Venice, Claude Code, Codex, and Antigravity.
 *
 *   node benchmarks/challenges.mjs                       # deterministic local tool-loop overhead check
 *   node benchmarks/challenges.mjs --live --provider=agy # live subscription/API run (writes to results.json)
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { defaultModel } from "./live-models.mjs";

const ROOT = path.resolve(import.meta.dirname, "..");
const { createModelPin } = await import(`${ROOT}/packages/protocol/dist/index.js`);
const { AntigravityAcpAdapter, ClaudeCodeAdapter, CodexAppServerAdapter, VeniceAdapter } = await import(
  `${ROOT}/packages/providers/dist/index.js`
);

const CHALLENGES = [
  {
    id: "race-dedupe",
    title: "Async cache stampede & invalidation",
    prompt: "Fix src/cache.ts so concurrent callers share one inflight promise and invalidate() prevents stale writes.",
    files: {
      "src/cache.ts": `export class AsyncCache<T> {
  private values = new Map<string, T>();
  async getOrLoad(key: string, loader: () => Promise<T>): Promise<T> {
    if (this.values.has(key)) return this.values.get(key)!;
    const v = await loader();
    this.values.set(key, v);
    return v;
  }
  invalidate(key: string) {
    this.values.delete(key);
  }
}
`,
      "verify.mjs": `import assert from "node:assert/strict";
import { AsyncCache } from "./src/cache.ts";
const cache = new AsyncCache();
let loads = 0;
let resolveFirst;
const first = cache.getOrLoad("k", () => {
  loads++;
  return new Promise((r) => { resolveFirst = r; });
});
const second = cache.getOrLoad("k", () => { loads++; return Promise.resolve("wrong"); });
assert.equal(loads, 1, "concurrent callers must share inflight load");
cache.invalidate("k");
resolveFirst("stale");
await Promise.all([first, second]);
const fresh = await cache.getOrLoad("k", () => { loads++; return Promise.resolve("fresh"); });
assert.equal(fresh, "fresh", "invalidated key must not retain stale inflight result");
console.log("PASS race-dedupe");
`,
    },
    deterministicPatch: {
      path: "src/cache.ts",
      target: `export class AsyncCache<T> {
  private values = new Map<string, T>();
  async getOrLoad(key: string, loader: () => Promise<T>): Promise<T> {
    if (this.values.has(key)) return this.values.get(key)!;
    const v = await loader();
    this.values.set(key, v);
    return v;
  }
  invalidate(key: string) {
    this.values.delete(key);
  }
}`,
      replacement: `export class AsyncCache<T> {
  private values = new Map<string, T>();
  private inflight = new Map<string, { gen: number; promise: Promise<T> }>();
  private generations = new Map<string, number>();
  async getOrLoad(key: string, loader: () => Promise<T>): Promise<T> {
    if (this.values.has(key)) return this.values.get(key)!;
    const existing = this.inflight.get(key);
    if (existing) return existing.promise;
    const gen = this.generations.get(key) ?? 0;
    const promise = loader().then((v) => {
      if ((this.generations.get(key) ?? 0) === gen) this.values.set(key, v);
      if (this.inflight.get(key)?.gen === gen) this.inflight.delete(key);
      return v;
    }, (err) => {
      if (this.inflight.get(key)?.gen === gen) this.inflight.delete(key);
      throw err;
    });
    this.inflight.set(key, { gen, promise });
    return promise;
  }
  invalidate(key: string) {
    this.generations.set(key, (this.generations.get(key) ?? 0) + 1);
    this.values.delete(key);
    this.inflight.delete(key);
  }
}`,
    },
  },
  {
    id: "shell-policy-edge",
    title: "Shell quote & redirect parser",
    prompt: "Fix src/has-redirect.ts so quoted '>' stays safe while unquoted redirects, &&, ||, and ; are detected.",
    files: {
      "src/has-redirect.ts": `export function hasUnsafeShellOp(cmd: string): boolean {
  return cmd.includes(">");
}
`,
      "verify.mjs": `import assert from "node:assert/strict";
import { hasUnsafeShellOp } from "./src/has-redirect.ts";
assert.equal(hasUnsafeShellOp('echo "a > b"'), false);
assert.equal(hasUnsafeShellOp("echo 'x && y'"), false);
assert.equal(hasUnsafeShellOp("cat a > b"), true);
assert.equal(hasUnsafeShellOp("git status && id"), true);
assert.equal(hasUnsafeShellOp("ls || whoami"), true);
assert.equal(hasUnsafeShellOp("pwd; env"), true);
console.log("PASS shell-policy-edge");
`,
    },
    deterministicPatch: {
      path: "src/has-redirect.ts",
      target: `export function hasUnsafeShellOp(cmd: string): boolean {
  return cmd.includes(">");
}`,
      replacement: `export function hasUnsafeShellOp(cmd: string): boolean {
  let quote: string | null = null;
  for (let i = 0; i < cmd.length; i++) {
    const ch = cmd[i];
    if (quote) {
      if (ch === "\\\\" && quote === '"' && i + 1 < cmd.length) { i++; continue; }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"') { quote = ch; continue; }
    if (ch === ">" || ch === ";") return true;
    if ((ch === "&" && cmd[i + 1] === "&") || (ch === "|" && cmd[i + 1] === "|")) return true;
  }
  return false;
}`,
    },
  },
  {
    id: "context-budget",
    title: "Token-budget pruner keeping pinned decisions",
    prompt: "Fix src/prune.ts so pinned items are always kept first, then newest unpinned items that fit maxChars.",
    files: {
      "src/prune.ts": `export interface Item { id: string; text: string; pinned?: boolean; }
export function pruneToBudget(items: Item[], maxChars: number): Item[] {
  return items.slice(0, 1);
}
`,
      "verify.mjs": `import assert from "node:assert/strict";
import { pruneToBudget } from "./src/prune.ts";
const items = [
  { id: "p1", text: "PINNED", pinned: true },
  { id: "o1", text: "OLD_LONG_TEXT_123456" },
  { id: "n1", text: "NEW1" },
  { id: "n2", text: "NEW2" },
];
const kept = pruneToBudget(items, 16);
assert.deepEqual(kept.map((x) => x.id), ["p1", "n1", "n2"]);
console.log("PASS context-budget");
`,
    },
    deterministicPatch: {
      path: "src/prune.ts",
      target: `export function pruneToBudget(items: Item[], maxChars: number): Item[] {
  return items.slice(0, 1);
}`,
      replacement: `export function pruneToBudget(items: Item[], maxChars: number): Item[] {
  const pinned = items.filter((i) => i.pinned);
  let used = pinned.reduce((sum, i) => sum + i.text.length, 0);
  const tail: Item[] = [];
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i];
    if (item.pinned) continue;
    if (used + item.text.length <= maxChars) {
      used += item.text.length;
      tail.unshift(item);
    }
  }
  return [...pinned, ...tail];
}`,
    },
  },
];

const isLive = process.argv.includes("--live");
const provArg = process.argv.find((a) => a.startsWith("--provider="))?.split("=")[1] ?? "venice";
const modelArg = process.argv.find((a) => a.startsWith("--model="))?.split("=")[1];
const timeoutArg = Number(process.argv.find((a) => a.startsWith("--timeout-ms="))?.split("=")[1] ?? 120_000);

function setupRepo(ch) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `dranz-ch-${ch.id}-`));
  for (const [rel, content] of Object.entries(ch.files)) {
    const full = path.join(dir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, "utf8");
  }
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ type: "module" }));
  return dir;
}

function sendSseToolCall(res, id, name, args) {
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

// Without --model the account's own default runs, and its id can be a name that isn't public yet.
const publicModel = modelArg ?? "account default";

const rows = [];
for (const ch of CHALLENGES) {
  const repo = setupRepo(ch);
  let server = null;
  try {
    let passed = false;
    let durationMs = 0;
    let toolCalls = 0;
    let error = null;
    let lastUsage = null;

    let t0 = performance.now();
    if (isLive) {
      let adapter;
      if (provArg === "claude") {
        adapter = new ClaudeCodeAdapter();
      } else if (provArg === "codex") {
        adapter = new CodexAppServerAdapter();
      } else if (provArg === "agy") {
        adapter = new AntigravityAcpAdapter({ idleTimeoutMs: timeoutArg });
      } else {
        adapter = new VeniceAdapter();
      }
      const model = modelArg ?? (await defaultModel(adapter));
      t0 = performance.now();
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), timeoutArg);
      try {
        const turnRes = await adapter.runTurn(
          {
            threadId: `bench_${ch.id}`,
            projectId: `bench_${ch.id}`,
            projectPath: repo,
            branch: "main",
            pin: createModelPin(provArg, model),
            prompt: `${ch.prompt} Run \`node verify.mjs\` to confirm it passes.`,
            permissionMode: "scoped_auto",
            signal: ac.signal,
          },
          {
            onToolCall: () => { toolCalls++; },
            onPermissionRequest: async () => ({ approved: true }),
          },
        );
        lastUsage = {
          model: turnRes.model,
          inputTokens: turnRes.inputTokens ?? 0,
          outputTokens: turnRes.outputTokens ?? 0,
        };
      } finally {
        clearTimeout(timer);
      }
    } else {
      let step = 0;
      server = http.createServer((req, res) => {
        req.resume();
        req.on("end", () => {
          step++;
          if (step === 1) sendSseToolCall(res, "c1", "read_file", { path: ch.deterministicPatch.path });
          else if (step === 2) sendSseToolCall(res, "c2", "edit_file", ch.deterministicPatch);
          else if (step === 3) sendSseToolCall(res, "c3", "run_shell", { command: "node verify.mjs" });
          else {
            res.writeHead(200, { "Content-Type": "text/event-stream" });
            res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "Done." }, finish_reason: "stop" }] })}\n\n`);
            res.write("data: [DONE]\n\n");
            res.end();
          }
        });
      });
      await new Promise((r) => server.listen(0, "127.0.0.1", r));
      const addr = server.address();
      const adapter = new VeniceAdapter({ apiKey: "vk_bench", baseUrl: `http://127.0.0.1:${addr.port}/v1` });
      await adapter.runTurn(
        {
          threadId: `bench_${ch.id}`,
          projectId: `bench_${ch.id}`,
          projectPath: repo,
          branch: "main",
          pin: createModelPin("venice", "local-harness"),
          prompt: ch.prompt,
          permissionMode: "scoped_auto",
        },
        {
          onToolCall: () => { toolCalls++; },
          onPermissionRequest: async () => ({ approved: true }),
        },
      );
    }
    durationMs = Number((performance.now() - t0).toFixed(1));
    try {
      execFileSync(process.execPath, ["verify.mjs"], { cwd: repo, stdio: "pipe", timeout: 10_000 });
      passed = true;
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    }
    rows.push({
      id: ch.id,
      title: ch.title,
      mode: isLive ? "live" : "tool_loop_harness",
      provider: isLive ? provArg : "local_harness",
      ...(isLive && lastUsage ? lastUsage : {}),
      ...(isLive ? { model: publicModel } : {}),
      passed,
      toolCalls,
      durationMs,
      ...(error ? { error: error.slice(0, 200) } : {}),
    });
  } finally {
    if (server) await new Promise((r) => server.close(() => r()));
    fs.rmSync(repo, { recursive: true, force: true });
  }
}

const resultsPath = path.join(ROOT, "benchmarks/results.json");
if (fs.existsSync(resultsPath)) {
  const existing = JSON.parse(fs.readFileSync(resultsPath, "utf8"));
  if (isLive) {
    const runEntry = {
      provider: provArg,
      model: publicModel,
      ranAt: new Date().toISOString(),
      rows,
    };
    const prevRuns = Array.isArray(existing.liveRuns)
      ? existing.liveRuns
      : existing.liveChallenges
        ? [existing.liveChallenges]
        : [];
    // One run per provider: the newest replaces the last, whatever model it used.
    existing.liveRuns = [...prevRuns.filter((r) => r && r.provider !== runEntry.provider), runEntry];
    if (
      !existing.liveChallenges ||
      existing.liveChallenges.provider === runEntry.provider
    ) {
      existing.liveChallenges = runEntry;
    }
  } else {
    existing.challenges = {
      mode: "tool_loop_harness",
      ranAt: new Date().toISOString(),
      rows,
    };
  }
  fs.writeFileSync(resultsPath, `${JSON.stringify(existing, null, 2)}\n`);
}

console.log(JSON.stringify({ ok: rows.every((r) => r.passed), mode: isLive ? "live" : "tool_loop_harness", rows }, null, 2));
