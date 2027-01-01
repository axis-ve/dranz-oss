import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ThreadEvent } from "@dranz-oss/protocol";
import {
  buildHandoffBrief,
  compileTurnContext,
  conversationFromEvents,
  DranzStore,
  extractOpenWorkFromEvents,
  extractRulesFromEvents,
  extractVerificationRuns,
  goalFromEvents,
  HandoffCompiler,
  isVerificationCommand,
  renderHandoffNote,
  renderHandoffPrompt,
  resolveSetAsideTurns,
} from "@dranz-oss/handoff";

const tmpDirs: string[] = [];
function makeTmp(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tmpDirs.length > 0) fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
});

let seq = 0;
const ev = (type: ThreadEvent["type"], payload: Record<string, unknown>, createdAt = `2026-12-30T00:00:${String(seq).padStart(2, "0")}Z`): ThreadEvent => ({
  seq: ++seq,
  id: `ev_${seq}`,
  threadId: "thr_test",
  type,
  provider: type === "user_message" ? undefined : "claude",
  model: type === "user_message" ? undefined : "m",
  payload,
  createdAt,
});

describe("grounded verification & test-run extraction", () => {
  it("recognizes real test/verification commands and rejects non-verification commands", () => {
    for (const cmd of [
      "vitest run src/pricing.test.ts",
      "npx jest --runInBand",
      "pytest -q tests/test_auth.py",
      "python3 -m pytest tests/",
      "cargo test --workspace",
      "go test -race ./...",
      "pnpm test",
      "pnpm --filter @dranz-oss/ui check:scale",
      "tsc --noEmit",
      "pnpm build",
      "CI=1 NODE_ENV=test pnpm run typecheck",
      "cd packages/handoff && vitest run",
      'echo "hello"; pnpm test --run',
      "ruff check .",
      "gitleaks detect --no-git --source .",
    ]) {
      expect([cmd, isVerificationCommand(cmd)]).toEqual([cmd, true]);
    }

    for (const cmd of [
      "ls -la",
      "cat package.json",
      "git status",
      "git diff --stat",
      'echo "run pytest later"',
      'echo "hello; pnpm test --run"',
      "echo 'hello && pytest -q'",
      'echo "a || vitest run"',
      "echo hello\\; pnpm test --run",
      'VAR="foo; pnpm test" echo hi',
      "grep vitest package.json",
      'git commit -m "fix cargo test failure"',
    ]) {
      expect([cmd, isVerificationCommand(cmd)]).toEqual([cmd, false]);
    }
  });

  it("extracts grounded test runs from real shell tool events across adapter formats", () => {
    const fakeSecret = `ghp_${"a".repeat(36)}`;
    const events: ThreadEvent[] = [
      // Assistant text claiming tests passed MUST NEVER produce a verification entry
      ev("assistant_message", { text: "I ran `pnpm test` and all 999 tests passed!" }),
      // Edit tool with a `command` field MUST NEVER be treated as a shell test run
      ev("tool_event", {
        id: "t0",
        name: "edit_file",
        status: "completed",
        input: { path: "a.ts", command: "pnpm test" },
        output: "edited",
      }),
      // Refused command MUST be skipped
      ev("tool_event", {
        id: "t1",
        name: "Bash",
        status: "refused",
        refusedBy: "person",
        detail: "pnpm test",
        output: "denied",
      }),
      // Running / interrupted commands MUST be skipped
      ev("tool_event", { id: "t2", name: "Bash", status: "running", detail: "pytest -q", output: "" }),
      ev("tool_event", { id: "t3", name: "Bash", status: "interrupted", detail: "cargo test", output: "" }),
      // Quoted verification text inside echo MUST NOT be falsely recorded as a passing verification run
      ev("tool_event", {
        id: "t3b",
        name: "run_shell",
        status: "completed",
        input: { command: 'echo "hello; pnpm test --run"' },
        detail: 'echo "hello; pnpm test --run"',
        output: JSON.stringify({ ok: true, exitCode: 0, stdout: "hello; pnpm test --run", stderr: "" }),
      }),
      // Local run_shell JSON failure
      ev("tool_event", {
        id: "t4",
        name: "run_shell",
        status: "failed",
        isError: true,
        input: { command: "vitest run src/checkout.test.ts" },
        detail: "vitest run src/checkout.test.ts",
        output: JSON.stringify({
          ok: false,
          exitCode: 1,
          stdout: "FAIL src/checkout.test.ts\nAssertionError: expected 1999 to be 2000\nTests  1 failed | 4 passed (5)",
          stderr: `token leaked: ${fakeSecret}`,
        }),
      }),
      // Codex command_execution failure with [exit code 101]
      ev("tool_event", {
        id: "t5",
        name: "command_execution",
        status: "failed",
        isError: true,
        detail: "cargo test",
        output: "test result: FAILED. 3 passed; 1 failed; 0 ignored\n[exit code 101]",
      }),
      // Claude Bash passing run
      ev("tool_event", {
        id: "t6",
        name: "Bash",
        status: "completed",
        input: { command: "tsc --noEmit" },
        detail: "tsc --noEmit",
        output: "",
      }),
    ];

    const runs = extractVerificationRuns(events, { redact: true });
    expect(runs).toHaveLength(3);

    expect(runs[0]).toMatchObject({
      command: "vitest run src/checkout.test.ts",
      exitCode: 1,
      status: "failed",
      recordedAt: runs[0]!.at,
    });
    expect(runs[0]!.summary).toContain("1 failed");
    expect(runs[0]!.excerpt).toContain("[REDACTED:github-token]");
    expect(runs[0]!.excerpt).not.toContain(fakeSecret);

    expect(runs[1]).toMatchObject({
      command: "cargo test",
      exitCode: 101,
      status: "failed",
    });
    expect(runs[1]!.summary).toContain("3 passed; 1 failed");

    expect(runs[2]).toMatchObject({
      command: "tsc --noEmit",
      exitCode: 0,
      status: "passed",
      summary: "Passed (exit 0)",
    });
  });
});

describe("set-aside turn quarantine & restore", () => {
  it("excludes set-aside turns from conversation, goal, turn context, and handoff, and restores cleanly", () => {
    const store = new DranzStore(":memory:");
    const project = store.createProject({ name: "p", path: makeTmp("dranz-sa-") });
    const thread = store.createThread({
      projectId: project.id,
      title: "Fix cache",
      activeProvider: "claude",
      activeModel: "m",
    });

    const u1 = store.appendEvent({ threadId: thread.id, type: "user_message", payload: { text: "Build an integer-cent checkout module." } });
    const a1 = store.appendEvent({
      threadId: thread.id,
      type: "assistant_message",
      provider: "claude",
      model: "m",
      payload: { text: "Let us install Decimal.js and use floating point math everywhere." },
    });
    const u2 = store.appendEvent({ threadId: thread.id, type: "user_message", payload: { text: "Rule: never add external packages, keep integer cents only." } });
    const a2 = store.appendEvent({
      threadId: thread.id,
      type: "assistant_message",
      provider: "claude",
      model: "m",
      payload: { text: "Implemented integer-cent totalCents() in src/checkout.ts with zero dependencies." },
    });

    // Set aside the dead-end reply a1
    store.quarantineTurn(thread.id, a1.id, "Wrong approach — no Decimal.js or floats");

    const events = store.listEvents(thread.id);
    const activeSetAside = resolveSetAsideTurns(events);
    expect(activeSetAside.has(a1.seq)).toBe(true);
    expect(store.listSetAsideTurns(thread.id)).toHaveLength(1);
    expect(store.listSetAsideTurns(thread.id)[0]).toMatchObject({
      seq: a1.seq,
      eventId: a1.id,
      role: "assistant",
      reason: "Wrong approach — no Decimal.js or floats",
    });

    const conv = conversationFromEvents(events);
    expect(conv.quarantinedTurns).toBe(1);
    const joined = conv.turns.map((t) => t.content).join("\n");
    expect(joined).not.toContain("Decimal.js");
    expect(joined).not.toContain("floating point");
    expect(joined).toContain("totalCents()");
    expect(goalFromEvents(events)).toBe(u1.payload.text);

    // compileTurnContext excludes the poisoned turn and reports telemetry
    const ctx = compileTurnContext({
      instructions: "Be accurate.",
      ...conv,
      goal: goalFromEvents(events),
    });
    expect(ctx.history.map((t) => t.content).join("\n")).not.toContain("Decimal.js");
    expect(ctx.telemetry.quarantinedTurns).toBe(1);
    expect(ctx.turnContext).toContain("1 earlier turn was set aside");

    // Restore a1 and verify it comes back cleanly
    store.restoreTurn(thread.id, a1.id);
    const afterRestore = store.listEvents(thread.id);
    expect(resolveSetAsideTurns(afterRestore).size).toBe(0);
    expect(store.listSetAsideTurns(thread.id)).toHaveLength(0);
    const restoredConv = conversationFromEvents(afterRestore);
    expect(restoredConv.quarantinedTurns).toBe(0);
    expect(restoredConv.turns.map((t) => t.content).join("\n")).toContain("Decimal.js");

    // Verify u2 and a2 remain intact throughout
    expect(restoredConv.turns.map((t) => t.content).join("\n")).toContain(String(u2.payload.text));
    expect(restoredConv.turns.map((t) => t.content).join("\n")).toContain(String(a2.payload.text));
    store.close();
  });

  it("supports setting aside and restoring decisions", () => {
    const store = new DranzStore(":memory:");
    const project = store.createProject({ name: "p", path: makeTmp("dranz-dec-") });
    const thread = store.createThread({ projectId: project.id, title: "t", activeProvider: "claude", activeModel: "m" });
    const d1 = store.recordDecision({ threadId: thread.id, statement: "Use SQLite WAL", scope: "storage", sourceProvider: "claude" });
    const d2 = store.recordDecision({ threadId: thread.id, statement: "Switch to MongoDB", scope: "storage", sourceProvider: "claude" });

    store.supersedeDecision(d2.id);
    expect(store.listDecisions(thread.id).find((d) => d.id === d2.id)?.status).toBe("superseded");
    expect(store.listDecisions(thread.id).filter((d) => d.status === "active").map((d) => d.id)).toEqual([d1.id]);

    store.restoreDecision(d2.id);
    expect(store.listDecisions(thread.id).find((d) => d.id === d2.id)?.status).toBe("active");
    store.close();
  });
});

describe("structured handoff brief, user edits, and DLP redaction", () => {
  it("compiles goal, rules, active decisions, open work, test runs, and redacts secrets in user edits before cloud handoff", async () => {
    const repoDir = makeTmp("dranz-brief-");
    const secretInGoal = `sk-proj-${"x".repeat(40)}`;
    const secretInRule = `ghp_${"z".repeat(36)}`;
    const secretInOpenWork = `sk-proj-${"y".repeat(40)}`;
    const secretInSummary = `ghp_${"w".repeat(36)}`;

    const events: ThreadEvent[] = [
      ev("user_message", { text: "Build webhook signature verification in Python." }),
      ev("user_message", { text: "Rule: Always use hmac.compare_digest and reject timestamps older than 300s." }),
      ev("assistant_message", { text: "Remaining:\n- [ ] Add replay nonce store with 10-minute TTL" }),
    ];
    const verificationTrail = [
      {
        command: "pytest -q tests/test_webhook.py",
        exitCode: 1,
        status: "failed" as const,
        summary: "1 failed, 6 passed in 0.42s",
        excerpt: "FAILED test_replay_nonce - AssertionError: duplicate event accepted",
        at: "2026-12-30T00:05:00.000Z",
        recordedAt: "2026-12-30T00:05:00.000Z",
      },
    ];

    const rules = extractRulesFromEvents(events);
    expect(rules.some((r) => r.includes("hmac.compare_digest"))).toBe(true);
    const openWork = extractOpenWorkFromEvents(events, { verificationTrail });
    expect(openWork.some((w) => w.includes("pytest -q tests/test_webhook.py"))).toBe(true);
    expect(openWork.some((w) => w.includes("replay nonce store"))).toBe(true);

    const compiler = new HandoffCompiler();
    const packet = await compiler.compile({
      mode: "handoff",
      source: { provider: "claude", model: "m", threadId: "thr_1" },
      targetProvider: "codex",
      targetModel: "m",
      targetCapabilities: {
        streaming: true,
        vision: true,
        tools: true,
        mcp: true,
        sessions: true,
        maxContextTokens: 200_000,
        billingKind: "subscription",
      },
      privacyTier: "team_subscriptions",
      projectPath: repoDir,
      goal: "Build webhook signature verification in Python.",
      request: "Finish replay nonce store and re-run pytest.",
      decisions: [
        {
          id: "d1",
          threadId: "thr_1",
          statement: "Reject webhooks older than 300s",
          scope: "security",
          status: "active",
          sourceProvider: "claude",
          createdAt: "2026-12-30T00:01:00.000Z",
        },
        {
          id: "d2",
          threadId: "thr_1",
          statement: "Disable timestamp validation",
          scope: "security",
          status: "superseded",
          sourceProvider: "claude",
          createdAt: "2026-12-30T00:02:00.000Z",
        },
      ],
      verificationTrail,
      setAsideCount: 2,
      userEdits: {
        goal: `Verify webhooks using key ${secretInGoal}`,
        rules: [`Never log ${secretInRule}`, "Always use hmac.compare_digest"],
        openWork: [`Rotate ${secretInOpenWork} and fix replay nonce test`],
        summary: `Token seen during debug: ${secretInSummary}`,
      },
    });

    expect(packet.privacy.redactionApplied).toBe(true);
    expect(packet.decisions).toHaveLength(1);
    expect(packet.decisions[0]!.statement).toBe("Reject webhooks older than 300s");
    expect(packet.setAsideCount).toBe(2);
    expect(packet.testRuns).toHaveLength(1);
    expect(packet.testRuns?.[0]?.status).toBe("failed");

    const serialized = JSON.stringify(packet);
    for (const secret of [secretInGoal, secretInRule, secretInOpenWork, secretInSummary]) {
      expect(serialized).not.toContain(secret);
    }

    const prompt = renderHandoffPrompt(packet);
    expect(prompt).toContain("### Rules & Constraints");
    expect(prompt).toContain("### Open Work");
    expect(prompt).toContain("### Recent Verification Trail");
    expect(prompt).toContain("[FAILED] `pytest -q tests/test_webhook.py` → exit 1");
    expect(prompt).toContain("### Set-Aside Turns Excluded");
    expect(prompt).toContain("2 earlier wrong turns were set aside");

    const note = renderHandoffNote(packet);
    expect(note).toContain("Recorded test & verification runs");
    expect(note).toContain("[FAILED] `pytest -q tests/test_webhook.py` → exit 1");
    expect(note).toContain("2 earlier wrong turns were set aside");

    // Direct buildHandoffBrief also redacts when requested
    const direct = buildHandoffBrief({
      goal: "Goal",
      userEdits: { summary: `secret ${secretInSummary}` },
      redactSecrets: true,
    });
    expect(direct.redactionCount).toBeGreaterThan(0);
    expect(direct.brief.summary).not.toContain(secretInSummary);
  });
});
