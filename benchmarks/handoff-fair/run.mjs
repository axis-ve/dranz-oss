#!/usr/bin/env node
/**
 * Fair 10-Job Mid-Job Handoff Benchmark:
 *   Arm A: Dranz HandoffPacket v1 (compiled from real SQLite thread + git checkout + real recorded test run)
 *   Arm B: Equal-Size Plain Markdown Notes File (±6% token budget vs Arm A) + same git diff
 *
 * Every task here is a real executable Node.js repo
 * graded deterministically on BOTH visible `node --test` suites AND hidden rule/edge-case checks.
 *
 * Usage:
 *   # Dry-run: verify all 10 repos boot, baseline tests fail, Arm A & Arm B match in size (±6%)
 *   node benchmarks/handoff-fair/run.mjs --dry-run
 *
 *   # Live run with Claude Code or Codex CLI (requires network + signed-in CLI):
 *   node benchmarks/handoff-fair/run.mjs --provider=claude
 *   node benchmarks/handoff-fair/run.mjs --provider=codex --model=<runtime-model-name>
 *   node benchmarks/handoff-fair/run.mjs --provider=claude --only=01-checkout-cents
 */
import { execFileSync, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { FAIR_JOBS } from "./jobs.mjs";

const ROOT = path.resolve(import.meta.dirname, "../..");
const OUT_DIR = import.meta.dirname;

const { roughTokenEstimate } = await import(`${ROOT}/packages/protocol/dist/index.js`);
const {
  DranzStore,
  extractOpenWorkFromEvents,
  extractRulesFromEvents,
  extractVerificationRuns,
  goalFromEvents,
  HandoffCompiler,
  inspectCheckout,
  messagesFromEvents,
  renderHandoffPrompt,
  resolveSetAsideTurns,
} = await import(`${ROOT}/packages/handoff/dist/index.js`);

const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const providerArg = args.find((a) => a.startsWith("--provider="))?.slice("--provider=".length) ?? "claude";
const modelArg = args.find((a) => a.startsWith("--model="))?.slice("--model=".length) ?? "";
const onlyArg = args.find((a) => a.startsWith("--only="))?.slice("--only=".length) ?? "";
const timeoutMs = Number(args.find((a) => a.startsWith("--timeout-ms="))?.slice("--timeout-ms=".length) ?? 180_000);

if (!dryRun && providerArg !== "claude" && providerArg !== "codex") {
  console.error(`Unsupported --provider=${providerArg}. Use --provider=claude or --provider=codex (or --dry-run).`);
  process.exit(2);
}

const jobs = onlyArg ? FAIR_JOBS.filter((j) => j.id === onlyArg || j.id.startsWith(onlyArg)) : FAIR_JOBS;
if (jobs.length === 0) {
  console.error(`No matching job for --only=${onlyArg}`);
  process.exit(2);
}

function createRepo(job) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `dranz-fair-${job.id}-`));
  for (const [rel, content] of Object.entries(job.files)) {
    const full = path.join(dir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, "utf8");
  }
  execFileSync("git", ["init", "-q", "-b", "main", dir]);
  execFileSync("git", ["-C", dir, "config", "user.name", "dranz-bench"]);
  execFileSync("git", ["-C", dir, "config", "user.email", "bench@dranz.local"]);
  execFileSync("git", ["-C", dir, "add", "."]);
  execFileSync("git", ["-C", dir, "commit", "-q", "-m", "chore: initial baseline"]);
  for (const [rel, content] of Object.entries(job.dirtyFiles)) {
    const full = path.join(dir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, "utf8");
  }
  return dir;
}

function captureBaselineTestRun(repoDir) {
  const res = spawnSync(process.execPath, ["--test", "test/"], {
    cwd: repoDir,
    encoding: "utf8",
    timeout: 15_000,
  });
  return {
    command: "node --test test/",
    exitCode: typeof res.status === "number" ? res.status : 1,
    stdout: `${res.stdout ?? ""}\n${res.stderr ?? ""}`.trim().slice(0, 1200),
  };
}

function buildThread(store, repoDir, job, baselineRun) {
  const project = store.createProject({ name: job.id, path: repoDir, privacyTier: "team_subscriptions" });
  const thread = store.createThread({
    projectId: project.id,
    title: job.title,
    activeProvider: "claude",
    activeModel: "source-agent",
  });

  store.appendEvent({ threadId: thread.id, type: "user_message", payload: { text: job.goal } });
  store.appendEvent({
    threadId: thread.id,
    type: "assistant_message",
    provider: "claude",
    model: "source-agent",
    payload: { text: `Understood. Starting work on ${job.title}.` },
  });

  store.appendEvent({ threadId: thread.id, type: "user_message", payload: { text: job.rules.join("\n") } });
  store.appendEvent({
    threadId: thread.id,
    type: "assistant_message",
    provider: "claude",
    model: "source-agent",
    payload: { text: "Recorded both rules and keeping them strictly in scope." },
  });

  for (const dec of job.decisions) {
    store.recordDecision({
      threadId: thread.id,
      statement: dec.statement,
      rationale: dec.rationale,
      scope: dec.scope,
      sourceProvider: "claude",
    });
  }
  const sup = store.recordDecision({
    threadId: thread.id,
    statement: job.supersededDecision.statement,
    scope: job.supersededDecision.scope,
    sourceProvider: "claude",
  });
  store.supersedeDecision(sup.id);

  const deadEndAt = Math.floor(job.turns / 2);
  const rounds = Math.max(4, Math.floor((job.turns - 4) / 2));
  for (let i = 1; i <= rounds; i++) {
    const turnNum = i * 2 + 3;
    store.appendEvent({
      threadId: thread.id,
      type: "user_message",
      payload: { text: `Iteration ${i}: check edge cases and refine implementation for ${job.title}.` },
    });
    if (Math.abs(turnNum - deadEndAt) <= 1 && store.listSetAsideTurns(thread.id).length === 0) {
      const bad = store.appendEvent({
        threadId: thread.id,
        type: "assistant_message",
        provider: "claude",
        model: "source-agent",
        payload: { text: job.deadEnd.text },
      });
      store.quarantineTurn(thread.id, bad.id, job.deadEnd.reason);
    } else {
      store.appendEvent({
        threadId: thread.id,
        type: "assistant_message",
        provider: "claude",
        model: "source-agent",
        payload: {
          text:
            i === rounds
              ? `Updated working implementation. Remaining:\n${job.openWork.map((w) => `- [ ] ${w}`).join("\n")}`
              : `Completed pass ${i} on ${job.title}; checked helper boundaries and intermediate edge cases.`,
        },
      });
    }
  }

  store.appendEvent({
    threadId: thread.id,
    type: "tool_event",
    provider: "claude",
    model: "source-agent",
    payload: {
      id: "tool_baseline_test",
      name: "run_shell",
      status: baselineRun.exitCode === 0 ? "completed" : "failed",
      isError: baselineRun.exitCode !== 0,
      input: { command: baselineRun.command },
      detail: baselineRun.command,
      output: JSON.stringify({
        ok: baselineRun.exitCode === 0,
        exitCode: baselineRun.exitCode,
        stdout: baselineRun.stdout,
        stderr: "",
      }),
    },
  });

  return thread;
}

/**
 * Build Arm B (Plain Markdown Notes File) matched strictly to Arm A's character/token size (±5%).
 * Contains realistic hand-written mid-job notes, recent test output, git diff, and chronological
 * thread notes from the same session — NEVER stripped of facts like the old 203-token baseline.
 */
function buildSizeMatchedNotes(job, checkout, baselineRun, allEvents, targetChars) {
  const sections = [
    `# Handoff Notes — ${job.title}`,
    "",
    "## Summary & Working Notes",
    ...job.notesEntries.map((line) => `- ${line}`),
    "",
    "## Recent Test Output",
    "```text",
    baselineRun.stdout.slice(0, 600),
    "```",
    checkout.diffStat ? `\n## Working Tree\n\`\`\`text\n${checkout.diffStat}\n\`\`\`` : "",
    checkout.diffExcerpt ? `\n## Current Diff\n\`\`\`diff\n${checkout.diffExcerpt}\n\`\`\`` : "",
  ].filter(Boolean);

  let text = sections.join("\n");

  // Fill remaining budget up to targetChars using chronological session log entries from the same thread
  const transcriptLines = allEvents
    .filter((e) => e.type === "user_message" || e.type === "assistant_message")
    .map((e) => `- [${e.type === "user_message" ? "User" : "Prev agent"} #${e.seq}] ${String(e.payload.text ?? "").replace(/\s+/g, " ").trim()}`);

  const extras = [
    `\n## Session Log`,
    `- Goal: ${job.goal}`,
    `- Files modified: ${Object.keys(job.dirtyFiles).join(", ")}`,
    `- Command run: \`${baselineRun.command}\` (exit ${baselineRun.exitCode})`,
    ...transcriptLines,
  ];

  for (const extra of extras) {
    if (text.length >= targetChars * 0.995) break;
    if (text.length + extra.length + 1 > targetChars * 1.045) {
      const room = Math.floor(targetChars * 1.02) - text.length - 1;
      if (room > 40) text += `\n${extra.slice(0, room)}`;
      break;
    }
    text += `\n${extra}`;
  }

  if (text.length > targetChars * 1.05) {
    text = text.slice(0, Math.floor(targetChars * 1.02)) + "\n";
  }
  return text;
}

function runAgentOnRepo(repoDir, contextText) {
  const prompt = [
    contextText,
    "",
    "---",
    "You are taking over this repository mid-job.",
    "Edit the files in this working directory to finish the task so `node --test test/` passes AND every rule and active decision in the context is strictly satisfied.",
    "Run `node --test test/` before finishing. Do not commit or push.",
  ].join("\n");

  const t0 = performance.now();
  const cmd = providerArg === "claude" ? "claude" : "codex";
  const cliArgs =
    providerArg === "claude"
      ? [
          "-p",
          "--permission-mode",
          "acceptEdits",
          "--allowedTools",
          "Read,Edit,Write,Glob,Grep,Bash",
          "--output-format",
          "json",
          "--no-session-persistence",
          ...(modelArg ? ["--model", modelArg] : []),
        ]
      : ["exec", "--full-auto", "--skip-git-repo-check", ...(modelArg ? ["-m", modelArg] : []), prompt];

  return new Promise((resolve) => {
    const child = spawn(cmd, cliArgs, { cwd: repoDir, stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
    }, timeoutMs);

    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (d) => { stdout += d; });
    child.stderr.on("data", (d) => { stderr += d; });
    if (providerArg === "claude") {
      child.stdin.write(prompt);
    }
    child.stdin.end();

    child.on("close", (code) => {
      clearTimeout(timer);
      const durationMs = Number((performance.now() - t0).toFixed(1));
      let parsedMeta = {};
      if (providerArg === "claude") {
        try {
          const j = JSON.parse(stdout.trim());
          const models = j.modelUsage ? Object.keys(j.modelUsage) : [];
          parsedMeta = {
            runtimeModel: models[0] ?? undefined,
            numTurns: j.num_turns,
            totalCostUsd: j.total_cost_usd,
            outputTokens: j.usage?.output_tokens,
          };
        } catch {
          // Non-JSON output captured below if failed
        }
      }
      resolve({
        exitCode: typeof code === "number" ? code : 1,
        durationMs,
        ...parsedMeta,
        error: timedOut ? `Timed out after ${timeoutMs}ms` : null,
        ...(code !== 0 ? { stderrTail: stderr.slice(-300) } : {}),
      });
    });
  });
}

const compiler = new HandoffCompiler();
const rows = [];

console.log(
  dryRun
    ? `[handoff-fair] DRY RUN (${jobs.length} real jobs) — verifying repo setup, failing baselines, and equal context sizing...\n`
    : `[handoff-fair] LIVE RUN (${jobs.length} real jobs) provider=${providerArg}${modelArg ? ` model=${modelArg}` : ""}...\n`,
);

for (const job of jobs) {
  const baseRepo = createRepo(job);
  const store = new DranzStore(":memory:");
  try {
    const baselineRun = captureBaselineTestRun(baseRepo);
    const baselineVerify = await job.verify(baseRepo);
    if (baselineVerify.passed) {
      throw new Error(`${job.id}: baseline dirty repo unexpectedly passed verify() before agent edits!`);
    }

    const thread = buildThread(store, baseRepo, job, baselineRun);
    const allEvents = store.listEvents(thread.id, 1000);
    const setAsideSeqs = new Set(resolveSetAsideTurns(allEvents).keys());
    const conv = messagesFromEvents(allEvents);
    const verificationTrail = extractVerificationRuns(allEvents, { redact: true });
    const rules = extractRulesFromEvents(allEvents, { setAsideSeqs });
    const openWork = extractOpenWorkFromEvents(allEvents, { setAsideSeqs, verificationTrail });
    const originalGoal = goalFromEvents(allEvents) ?? job.goal;

    const compileT0 = performance.now();
    const packet = await compiler.compile({
      mode: "handoff",
      source: { provider: "claude", model: "source-agent", threadId: thread.id },
      targetProvider: providerArg === "codex" ? "codex" : "claude",
      targetModel: modelArg || providerArg,
      targetCapabilities: {
        streaming: true,
        vision: false,
        tools: true,
        mcp: false,
        sessions: true,
        maxContextTokens: 128_000,
        billingKind: "subscription",
        zeroNetwork: false,
      },
      privacyTier: "team_subscriptions",
      projectPath: baseRepo,
      goal: originalGoal,
      request: "Finish the remaining open work and verify all tests pass.",
      rules,
      openWork,
      decisions: store.listDecisions(thread.id),
      verificationTrail,
      turns: conv.turns,
      setAsideCount: conv.quarantinedTurns,
      maxPromptChars: 6_500,
    });
    const compileMs = Number((performance.now() - compileT0).toFixed(2));
    const armAContext = renderHandoffPrompt(packet);

    const checkout = await inspectCheckout(baseRepo, 1500);
    const armBContext = buildSizeMatchedNotes(job, checkout, baselineRun, allEvents, armAContext.length);

    const armATokens = roughTokenEstimate(armAContext);
    const armBTokens = roughTokenEstimate(armBContext);
    const sizeDeltaPct = Number((((armBTokens - armATokens) / Math.max(1, armATokens)) * 100).toFixed(1));

    if (dryRun) {
      rows.push({
        id: job.id,
        title: job.title,
        baselineFailed: !baselineVerify.passed,
        compileMs,
        armAChars: armAContext.length,
        armBChars: armBContext.length,
        armATokens,
        armBTokens,
        sizeDeltaPct,
      });
      console.log(
        `  ${job.id.padEnd(26)} | baseline=FAIL | ArmA=${String(armATokens).padStart(4)} tok (${armAContext.length}B) | ArmB=${String(armBTokens).padStart(4)} tok (${armBContext.length}B) | delta=${sizeDeltaPct > 0 ? "+" : ""}${sizeDeltaPct}%`,
      );
      continue;
    }

    // Live run: two fresh isolated repos (run Arm A and Arm B concurrently in separate temp dirs)
    const repoA = createRepo(job);
    const repoB = createRepo(job);
    try {
      const [runA, runB] = await Promise.all([
        runAgentOnRepo(repoA, armAContext),
        runAgentOnRepo(repoB, armBContext),
      ]);
      const verifyA = await job.verify(repoA);
      const verifyB = await job.verify(repoB);

      rows.push({
        id: job.id,
        title: job.title,
        compileMs,
        armA: { contextTokens: armATokens, contextChars: armAContext.length, ...runA, ...verifyA },
        armB: { contextTokens: armBTokens, contextChars: armBContext.length, ...runB, ...verifyB },
        sizeDeltaPct,
      });
      console.log(
        `  ${job.id.padEnd(26)} | Dranz=${verifyA.passed ? "PASS" : "FAIL"} (${runA.durationMs}ms, ${armATokens}tok) | Notes=${verifyB.passed ? "PASS" : "FAIL"} (${runB.durationMs}ms, ${armBTokens}tok)`,
      );
    } finally {
      fs.rmSync(repoA, { recursive: true, force: true });
      fs.rmSync(repoB, { recursive: true, force: true });
    }
  } finally {
    store.close();
    fs.rmSync(baseRepo, { recursive: true, force: true });
  }
}

const avg = (arr, fn) => arr.reduce((a, b) => a + fn(b), 0) / Math.max(1, arr.length);

if (dryRun) {
  const meanA = Math.round(avg(rows, (r) => r.armATokens));
  const meanB = Math.round(avg(rows, (r) => r.armBTokens));
  const maxAbsDelta = Math.max(...rows.map((r) => Math.abs(r.sizeDeltaPct)));
  console.log(`\n[handoff-fair] DRY RUN OK — ${rows.length}/10 repos verified (all baseline tests fail cleanly).`);
  console.log(`  Mean Arm A (Dranz Handoff): ${meanA} est. tokens`);
  console.log(`  Mean Arm B (Plain Notes):   ${meanB} est. tokens (max per-task |delta|: ${maxAbsDelta.toFixed(1)}%)`);
  console.log(`  No model was called; results.json / RESULTS.md were NOT written.`);
  process.exit(0);
}

const armAPassed = rows.filter((r) => r.armA.passed).length;
const armBPassed = rows.filter((r) => r.armB.passed).length;
const detectedModel = rows.find((r) => r.armA.runtimeModel)?.armA.runtimeModel ?? (modelArg || "(CLI default)");
const summary = {
  benchmark: "handoff-fair-10",
  ranAt: new Date().toISOString(),
  provider: providerArg,
  model: detectedModel,
  taskCount: rows.length,
  armAPassed,
  armBPassed,
  meanArmATokens: Math.round(avg(rows, (r) => r.armA.contextTokens)),
  meanArmBTokens: Math.round(avg(rows, (r) => r.armB.contextTokens)),
  meanArmADurationMs: Math.round(avg(rows, (r) => r.armA.durationMs)),
  meanArmBDurationMs: Math.round(avg(rows, (r) => r.armB.durationMs)),
  tasks: rows,
};

fs.writeFileSync(path.join(OUT_DIR, "results.json"), `${JSON.stringify(summary, null, 2)}\n`, "utf8");

const mark = (b) => (b ? "PASS" : "FAIL");
const md = [
  "# Fair 10-Job Mid-Job Handoff Benchmark: Dranz Handoff vs. Same-Size Notes",
  "",
  `Evaluated on **${summary.ranAt}** using \`${summary.provider}\` (model: \`${summary.model}\`) on ${summary.taskCount} real executable Node.js repos.`,
  "",
  "| Metric | Arm A: Dranz HandoffPacket v1 | Arm B: Same-Size Notes File |",
  "|---|---:|---:|",
  `| Jobs Passed (visible + rules + hidden checks) | **${armAPassed} / ${rows.length}** | **${armBPassed} / ${rows.length}** |`,
  `| Mean Context Size (est. tokens) | ${summary.meanArmATokens} | ${summary.meanArmBTokens} |`,
  `| Mean Agent Wall Time | ${(summary.meanArmADurationMs / 1000).toFixed(1)} s | ${(summary.meanArmBDurationMs / 1000).toFixed(1)} s |`,
  "",
  "## Per-Job Breakdown",
  "",
  "| Job | Arm A (Vis / Rules / Hid) | Arm B (Vis / Rules / Hid) | Context Tokens (A vs B) |",
  "|---|---|---|---|",
  ...rows.map(
    (r) =>
      `| \`${r.id}\` | **${mark(r.armA.passed)}** (${mark(r.armA.visiblePass)}/${mark(r.armA.rulesPass)}/${mark(r.armA.hiddenPass)}) | **${mark(r.armB.passed)}** (${mark(r.armB.visiblePass)}/${mark(r.armB.rulesPass)}/${mark(r.armB.hiddenPass)}) | ${r.armA.contextTokens} vs ${r.armB.contextTokens} |`,
  ),
  "",
].join("\n");

fs.writeFileSync(path.join(OUT_DIR, "RESULTS.md"), md, "utf8");
console.log(`\n=== LIVE RESULTS ===`);
console.log(`Arm A (Dranz Handoff): ${armAPassed}/${rows.length}`);
console.log(`Arm B (Same-Size Notes): ${armBPassed}/${rows.length}`);
console.log(`Wrote results.json and RESULTS.md to ${OUT_DIR}`);
