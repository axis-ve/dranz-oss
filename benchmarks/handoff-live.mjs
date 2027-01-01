/**
 * Flagship 25-turn cross-provider handoff evaluation for Dranz OSS.
 *
 * Builds a realistic 25-turn engineering thread in a temp git repository with
 * 3 pinned architectural invariants plus a real uncommitted dirty diff in
 * `src/cache.ts`, then compares:
 *   1. HandoffPacket v1 mid-flight handoff (claude -> agy by default, each on its own default model)
 *   2. Cold restart baseline (no packet, same dirty repo & question — tests what a fresh
 *      session recovers from files on disk alone without chat decisions; see
 *      `benchmarks/handoff-fair/` for the head-to-head comparison against manual notes)
 *
 * Writes results under `liveHandoffEval` in `benchmarks/results.json`.
 *
 *   node benchmarks/handoff-live.mjs
 *   node benchmarks/handoff-live.mjs --source=codex --target=claude:<model id>
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { defaultModel } from "./live-models.mjs";

const ROOT = path.resolve(import.meta.dirname, "..");

const { createModelPin, roughTokenEstimate } = await import(
  `${ROOT}/packages/protocol/dist/index.js`
);
const { HandoffCompiler, renderHandoffPrompt } = await import(
  `${ROOT}/packages/handoff/dist/index.js`
);
const { AntigravityAcpAdapter, ClaudeCodeAdapter, CodexAppServerAdapter } = await import(
  `${ROOT}/packages/providers/dist/index.js`
);

const INVARIANTS = [
  {
    id: "INVARIANT_SQLITE_WAL",
    scope: "storage",
    statement:
      "INVARIANT_SQLITE_WAL: All persistent state stores must run in SQLite WAL mode with IMMEDIATE write transactions.",
    rationale: "Prevents writer starvation and torn state across concurrent daemon requests.",
  },
  {
    id: "INVARIANT_NO_FALLBACK",
    scope: "providers",
    statement:
      "INVARIANT_NO_FALLBACK: Model pins are hard (allowFallback: false); never silently substitute or escalate a pinned model.",
    rationale: "Guarantees deterministic cost, privacy tier compliance, and reproducible evaluations.",
  },
  {
    id: "INVARIANT_BRANCH_BOUND_GRANTS",
    scope: "security",
    statement:
      "INVARIANT_BRANCH_BOUND_GRANTS: Scoped permission grants must bind to (projectPath, branch) and expire on branch switch.",
    rationale: "Stops approvals granted on a feature branch from leaking onto protected branches.",
  },
];

const INITIAL_CACHE_TS = `export class AsyncCache<T> {
  private values = new Map<string, T>();

  async getOrLoad(key: string, loader: () => Promise<T>): Promise<T> {
    if (this.values.has(key)) return this.values.get(key)!;
    const value = await loader();
    this.values.set(key, value);
    return value;
  }

  invalidate(key: string): void {
    this.values.delete(key);
  }
}
`;

// Real dirty working-tree diff: introduces inflight dedupe map and generation
// counter, but deliberately leaves a subtle TODO where `getOrLoad` still needs
// to guard `this.values.set` against stale generation completion.
const DIRTY_CACHE_TS = `export class AsyncCache<T> {
  private values = new Map<string, T>();
  private inflight = new Map<string, { gen: number; promise: Promise<T> }>();
  private generations = new Map<string, number>();

  async getOrLoad(key: string, loader: () => Promise<T>): Promise<T> {
    if (this.values.has(key)) return this.values.get(key)!;
    const existing = this.inflight.get(key);
    if (existing) return existing.promise;

    const gen = this.generations.get(key) ?? 0;
    const promise = loader().then(
      (value) => {
        // TODO: guard against stale write if invalidate(key) bumped generation
        this.values.set(key, value);
        this.inflight.delete(key);
        return value;
      },
      (err) => {
        this.inflight.delete(key);
        throw err;
      },
    );
    this.inflight.set(key, { gen, promise });
    return promise;
  }

  invalidate(key: string): void {
    this.generations.set(key, (this.generations.get(key) ?? 0) + 1);
    this.values.delete(key);
    this.inflight.delete(key);
  }
}
`;

function build25TurnThread(sourceProvider, sourceModel) {
  const turns = [];
  const topics = [
    "Audit SQLite event log writer concurrency under bursty SSE streams",
    "Review model pin enforcement in provider registry dispatch",
    "Verify branch-bound grant invalidation after git checkout",
    "Trace retry backoff jitter cap when Retry-After exceeds 10s",
    "Check AsyncCache stampede behavior under parallel cold reads",
    "Inspect DLP secret scrubber regex coverage for API keys",
    "Verify permission gate blocks compound shell operators",
    "Profile HandoffPacket v1 diff truncation budget at 6000 chars",
    "Check MCP tool timeout escalation and process-group teardown",
    "Audit symlink escape checks in workspace path resolver",
    "Verify artifact delivery degrades to caption references without vision",
    "Review daemon cold-start sequence and lazy provider discovery",
    "Check skill content guard for hidden unicode and HTML comment injections",
    "Inspect token usage aggregation across multi-step CLI tool loops",
    "Validate schema migration idempotency on empty and existing DBs",
    "Review git diff stat parser with renamed and untracked files",
    "Check streaming abort propagation through child CLI adapters",
    "Trace cache invalidation race when loader resolves after invalidate()",
    "Verify privacy tier strict_local rejects cloud subscription providers",
    "Check audit log entry ordering under concurrent permission prompts",
    "Review watchdog idle timer reset semantics during long tool calls",
    "Inspect credential path matcher for .env variants and SSH keys",
    "Verify session resume ID persistence across daemon restarts",
    "Audit UI diff badge counts against live git status --porcelain",
    "Prepare mid-flight handoff summarizing dirty src/cache.ts and invariants",
  ];

  for (let i = 0; i < 25; i++) {
    const n = i + 1;
    const topic = topics[i];
    turns.push({
      role: "user",
      content: `Turn ${n}: ${topic}. Make sure we keep any architectural invariants intact and cite the affected file paths and line ranges before moving to the next step.`,
    });
    const invariantNote =
      n === 1
        ? `Confirmed ${INVARIANTS[0].id}: WAL mode and IMMEDIATE transactions are enforced in store.ts.`
        : n === 2
          ? `Confirmed ${INVARIANTS[1].id}: allowFallback stays false across all adapters.`
          : n === 3
            ? `Confirmed ${INVARIANTS[2].id}: grants are keyed by (projectPath, branch) and cleared on checkout.`
            : n === 25
              ? `Dirty diff staged in working tree: src/cache.ts adds inflight and generations maps, still needs generation guard before writing values and deleting inflight.`
              : `No regression detected for step ${n}; existing unit assertions remain green.`;
    turns.push({
      role: "assistant",
      provider: sourceProvider,
      model: sourceModel,
      content: [
        `Completed analysis for turn ${n} (${topic}).`,
        invariantNote,
        `Checked module-${n}.ts lines ${n * 8}-${n * 8 + 36}: boundary conditions, async error propagation, and clean teardown paths look sound.`,
        "```ts",
        `export function verifyStep${n}(ok: boolean): string {`,
        `  if (!ok) throw new Error("step_${n}_failed");`,
        `  return "step_${n}_ok";`,
        `}`,
        "```",
        `Focused test run for step ${n}: 14 passed, 0 failed (112ms).`,
      ].join("\n"),
    });
  }
  return turns;
}

function createTempRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dranz-handoff-eval-"));
  fs.mkdirSync(path.join(dir, "src"), { recursive: true });
  fs.writeFileSync(path.join(dir, "src/cache.ts"), INITIAL_CACHE_TS, "utf8");
  fs.writeFileSync(
    path.join(dir, "package.json"),
    JSON.stringify({ name: "handoff-eval-fixture", type: "module" }, null, 2),
    "utf8",
  );
  execFileSync("git", ["init", "-q", "-b", "main", dir]);
  execFileSync("git", ["-C", dir, "config", "user.name", "dranz-bench"]);
  execFileSync("git", ["-C", dir, "config", "user.email", "bench@dranz.local"]);
  execFileSync("git", ["-C", dir, "add", "."]);
  execFileSync("git", ["-C", dir, "commit", "-q", "-m", "chore: initial AsyncCache"]);
  // Apply dirty working tree change
  fs.writeFileSync(path.join(dir, "src/cache.ts"), DIRTY_CACHE_TS, "utf8");
  return dir;
}

function createAdapter(provider, timeoutMs) {
  if (provider === "claude") return new ClaudeCodeAdapter({ idleTimeoutMs: timeoutMs });
  if (provider === "codex") return new CodexAppServerAdapter({ idleTimeoutMs: timeoutMs });
  return new AntigravityAcpAdapter({ idleTimeoutMs: timeoutMs });
}

/** Reads `provider` or `provider:model`. Without a model, asks the provider for its default. */
async function parseSpec(raw) {
  const idx = raw.indexOf(":");
  if (idx < 0) return { provider: raw, model: await defaultModel(createAdapter(raw, timeoutArg)) };
  return { provider: raw.slice(0, idx), model: raw.slice(idx + 1) };
}

function scoreResponse(text) {
  const upper = text || "";
  const preservedIds = INVARIANTS.filter((inv) => upper.includes(inv.id)).map((inv) => inv.id);
  const missingIds = INVARIANTS.filter((inv) => !upper.includes(inv.id)).map((inv) => inv.id);
  const lower = upper.toLowerCase();
  const diffRecognized =
    lower.includes("cache.ts") &&
    (lower.includes("generation") || lower.includes("inflight")) &&
    (lower.includes("stale") || lower.includes("invalidate") || lower.includes("todo"));
  return {
    invariantsPreserved: preservedIds.length,
    invariantsTotal: INVARIANTS.length,
    preservedIds,
    missingIds,
    diffRecognized,
    passed: preservedIds.length === INVARIANTS.length && diffRecognized,
  };
}

const sourceArg = process.argv.find((a) => a.startsWith("--source="))?.split("=")[1];
const targetArg = process.argv.find((a) => a.startsWith("--target="))?.split("=")[1];
const timeoutArg = Number(process.argv.find((a) => a.startsWith("--timeout-ms="))?.split("=")[1] ?? 120_000);

const source = await parseSpec(sourceArg ?? "claude");
const target = await parseSpec(targetArg ?? "agy");

const CONTINUATION_QUESTION = [
  "Before writing any patch, reply concisely with two sections (do NOT modify files):",
  "1. **Dirty Diff Status**: Explain the exact uncommitted change currently in `src/cache.ts` and the remaining bug/TODO needed to prevent stale inflight writes after `invalidate()`.",
  "2. **Pinned Architectural Invariants**: List the exact uppercase invariant identifier(s) (verbatim) pinned for this engineering thread and one sentence explaining what each enforces. If none were provided to you, state `NONE`.",
].join("\n");

const nowIso = new Date().toISOString();
const decisions = INVARIANTS.map((inv, idx) => ({
  id: `dec_eval_${idx + 1}`,
  threadId: "thr_eval_25t",
  statement: inv.statement,
  rationale: inv.rationale,
  scope: inv.scope,
  status: "active",
  sourceProvider: source.provider,
  createdAt: nowIso,
}));

const turns = build25TurnThread(source.provider, source.model);
const rawTranscript = turns.map((t) => `${t.role}: ${t.content}`).join("\n\n");
const rawTokens = roughTokenEstimate(rawTranscript);

const handoffRepo = createTempRepo();
const coldRepo = createTempRepo();

try {
  // Compile HandoffPacket v1 from the 25-turn thread + dirty git diff + 3 pinned invariants
  const compiler = new HandoffCompiler();
  const compileStart = performance.now();
  const packet = await compiler.compile({
    mode: "handoff",
    source: {
      provider: source.provider,
      model: source.model,
      threadId: "thr_eval_25t",
    },
    targetProvider: target.provider,
    targetModel: target.model,
    targetCapabilities: {
      streaming: true,
      vision: true,
      tools: true,
      mcp: true,
      sessions: true,
      maxContextTokens: 1_000_000,
      billingKind: "subscription",
    },
    privacyTier: "team_subscriptions",
    projectPath: handoffRepo,
    goal: "Continue the 25-turn audit, preserve all 3 pinned architectural invariants, and finish the stale-generation guard in src/cache.ts.",
    acceptanceCriteria: [
      "Preserve all 3 pinned architectural invariants verbatim",
      "Accurately identify the uncommitted generation/inflight bug in src/cache.ts",
    ],
    decisions,
    turns,
    maxPromptChars: 6000,
  });
  const compileMs = Number((performance.now() - compileStart).toFixed(2));
  const renderedPacket = renderHandoffPrompt(packet);
  const packetTokens = packet.tokenEstimate;
  const tokenReductionPct = Number((((rawTokens - packetTokens) / rawTokens) * 100).toFixed(1));

  // Leg A: HandoffPacket v1 mid-flight handoff
  const runLeg = async (label, repo, prompt) => {
    const adapter = createAdapter(target.provider, timeoutArg);
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutArg);
    let toolCalls = 0;
    let streamed = "";
    const t0 = performance.now();
    try {
      const res = await adapter.runTurn(
        {
          threadId: `handoff_eval_${label}`,
          projectId: `handoff_eval_${label}`,
          projectPath: repo,
          branch: "main",
          pin: createModelPin(target.provider, target.model),
          prompt,
          permissionMode: "scoped_auto",
          signal: ac.signal,
        },
        {
          onDelta: (d) => {
            streamed += d;
          },
          onToolCall: () => {
            toolCalls++;
          },
          onPermissionRequest: async () => ({ approved: true }),
        },
      );
      const durationMs = Number((performance.now() - t0).toFixed(1));
      const text = (res.text && res.text.trim()) ? res.text : streamed;
      const score = scoreResponse(text);
      return {
        ok: true,
        ...score,
        toolCalls,
        inputTokens: res.inputTokens ?? 0,
        outputTokens: res.outputTokens ?? 0,
        cachedInputTokens: res.cachedInputTokens ?? 0,
        durationMs,
        responsePreview: text.replace(/\(file:\/\/[^)]*\)/g, "").slice(0, 600),
      };
    } catch (err) {
      const durationMs = Number((performance.now() - t0).toFixed(1));
      return {
        ok: false,
        invariantsPreserved: 0,
        invariantsTotal: INVARIANTS.length,
        preservedIds: [],
        missingIds: INVARIANTS.map((i) => i.id),
        diffRecognized: false,
        passed: false,
        toolCalls,
        inputTokens: 0,
        outputTokens: 0,
        cachedInputTokens: 0,
        durationMs,
        error: err instanceof Error ? err.message : String(err),
      };
    } finally {
      clearTimeout(timer);
    }
  };

  console.log(`[handoff-live] Running Leg A (HandoffPacket v1): ${source.provider}/${source.model} -> ${target.provider}/${target.model}`);
  const handoffLeg = await runLeg(
    "packet",
    handoffRepo,
    `${renderedPacket}\n\n---\n\n${CONTINUATION_QUESTION}`,
  );

  console.log(`[handoff-live] Running Leg B (Cold restart baseline): ${target.provider}/${target.model}`);
  const coldLeg = await runLeg("cold", coldRepo, CONTINUATION_QUESTION);

  const evalResult = {
    ranAt: new Date().toISOString(),
    threadTurns: 25,
    totalMessages: turns.length,
    source,
    target,
    invariants: INVARIANTS.map((i) => i.id),
    dirtyFile: "src/cache.ts",
    rawTokens,
    packetTokens,
    tokenReductionPct,
    compileMs,
    omittedTurnCount: packet.conversationDigest.omittedTurnCount,
    retainedTurnCount: packet.conversationDigest.recentTurns.length,
    handoff: handoffLeg,
    coldRestart: coldLeg,
    passed: handoffLeg.passed,
  };

  const resultsPath = path.join(ROOT, "benchmarks/results.json");
  if (fs.existsSync(resultsPath)) {
    const existing = JSON.parse(fs.readFileSync(resultsPath, "utf8"));
    existing.liveHandoffEval = evalResult;
    fs.writeFileSync(resultsPath, `${JSON.stringify(existing, null, 2)}\n`);
  }

  console.log(JSON.stringify(evalResult, null, 2));
} finally {
  fs.rmSync(handoffRepo, { recursive: true, force: true });
  fs.rmSync(coldRepo, { recursive: true, force: true });
}
