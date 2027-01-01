import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ProviderAdapter, ProviderId, ProviderTurnRequest } from "@dranz-oss/protocol";
import { DranzStore } from "@dranz-oss/handoff";
import { ProviderRegistry, TeamOrchestrator } from "@dranz-oss/providers";
import { composePrompt } from "@dranz-oss/providers/kit";

const cleanup: Array<() => void> = [];
afterEach(() => cleanup.splice(0).forEach((fn) => fn()));

function setupApp() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dranz-job3-"));
  const store = new DranzStore(path.join(dir, "state.db"));
  const requests: Array<{ provider: ProviderId; req: ProviderTurnRequest; composed: string }> = [];
  let sessionCounter = 0;

  const makeAdapter = (id: ProviderId, zeroNetwork = false): ProviderAdapter => {
    const capabilities = {
      streaming: true,
      vision: false,
      tools: true,
      mcp: false,
      sessions: !zeroNetwork,
      maxContextTokens: 200_000,
      billingKind: zeroNetwork ? ("local_free" as const) : ("subscription" as const),
      ...(zeroNetwork ? { zeroNetwork: true } : {}),
    };
    return {
      id,
      label: id,
      capabilities,
      probe: async () => ({ id, label: id, available: true, billingKind: capabilities.billingKind, capabilities, models: [{ id: "m", label: "M" }] }),
      runTurn: async (req, cb = {}) => {
        const sessionId = capabilities.sessions ? (req.sessionId ?? `${id}-sess-${++sessionCounter}`) : undefined;
        if (sessionId) cb.onSessionId?.(sessionId);
        requests.push({ provider: id, req, composed: composePrompt(req) });
        cb.onDelta?.("Acknowledged.");
        return {
          provider: id,
          model: req.pin.model,
          text: "Acknowledged.",
          ...(sessionId ? { sessionId } : {}),
          inputTokens: 10,
          outputTokens: 5,
          cachedInputTokens: 0,
          durationMs: 5,
        };
      },
    };
  };

  const registry = new ProviderRegistry();
  registry.register(makeAdapter("claude", false));
  registry.register(makeAdapter("codex", false));
  registry.register(makeAdapter("ollama", true));

  const team = new TeamOrchestrator({ store, registry });
  const project = store.createProject({ name: "app", path: dir });
  const thread = store.createThread({
    projectId: project.id,
    title: "Handoff Job 3",
    activeProvider: "claude",
    activeModel: "m",
    permissionMode: "ask",
  });
  cleanup.push(() => {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { store, team, thread, requests };
}

describe("Job 3 orchestrator handoff: test runs, set-aside quarantine, preview, and user edits", () => {
  it("captures real recorded test runs, excludes set-aside turns, supports editable preview, and redacts user edits for cloud targets", async () => {
    const { store, team, thread, requests } = setupApp();

    // Turn 1: initial goal + rule
    await team.sendMessage({
      threadId: thread.id,
      text: "Implement retry backoff in src/http.ts.\nRule: Always respect AbortSignal and cap jitter at 2500ms.",
    });
    // Record a wrong dead-end assistant reply and set it aside
    const wrongReply = store.appendEvent({
      threadId: thread.id,
      type: "assistant_message",
      provider: "claude",
      model: "m",
      payload: { text: "BAD_DEAD_END: Let us ignore AbortSignal and sleep synchronously with Atomics.wait." },
    });
    // Record active and superseded decisions
    store.recordDecision({ threadId: thread.id, statement: "Use exponential backoff with 2500ms jitter cap", scope: "http", sourceProvider: "claude" });
    const badDec = store.recordDecision({ threadId: thread.id, statement: "Disable AbortSignal", scope: "http", sourceProvider: "claude" });
    store.supersedeDecision(badDec.id);

    // Record real shell test runs (one failed, one passed)
    store.appendEvent({
      threadId: thread.id,
      type: "tool_event",
      provider: "claude",
      model: "m",
      payload: {
        id: "call_1",
        name: "run_shell",
        status: "failed",
        isError: true,
        input: { command: "vitest run src/http.test.ts" },
        detail: "vitest run src/http.test.ts",
        output: JSON.stringify({ ok: false, exitCode: 1, stdout: "Tests  1 failed | 5 passed (6)", stderr: "" }),
      },
    });
    store.appendEvent({
      threadId: thread.id,
      type: "tool_event",
      provider: "claude",
      model: "m",
      payload: {
        id: "call_2",
        name: "Bash",
        status: "completed",
        input: { command: "tsc --noEmit" },
        detail: "tsc --noEmit",
        output: "",
      },
    });

    // Quarantine the wrong reply — must also reset cached sessions!
    expect(store.getProviderSession(thread.id, "claude")).toBeTruthy();
    team.quarantineTurn(thread.id, wrongReply.id, "Wrong approach — breaks AbortSignal");
    expect(store.getProviderSession(thread.id, "claude")).toBeUndefined();

    // Preview handoff without mutating thread state
    const preview = await team.previewHandoff({
      threadId: thread.id,
      targetProvider: "codex",
      targetModel: "m",
      goal: "Fix the failing retry jitter test.",
    });

    expect(store.getThread(thread.id)?.activeProvider).toBe("claude");
    expect(store.listHandoffs(thread.id)).toHaveLength(0);
    expect(preview.setAsideCount).toBe(1);
    expect(preview.testRuns).toHaveLength(2);
    expect(preview.testRuns[0]).toMatchObject({ command: "vitest run src/http.test.ts", exitCode: 1, status: "failed" });
    expect(preview.testRuns[1]).toMatchObject({ command: "tsc --noEmit", exitCode: 0, status: "passed" });
    expect(preview.brief.goal).toContain("Implement retry backoff in src/http.ts");
    expect(preview.brief.rules.some((r) => r.includes("2500ms"))).toBe(true);
    expect(preview.brief.decisions).toEqual(["Use exponential backoff with 2500ms jitter cap"]);
    expect(preview.brief.openWork.some((w) => w.includes("vitest run src/http.test.ts"))).toBe(true);
    expect(preview.promptPreview).not.toContain("BAD_DEAD_END");
    expect(preview.promptPreview).not.toContain("Atomics.wait");
    expect(preview.promptPreview).not.toContain("Disable AbortSignal");

    // Execute handoff with user edits containing a secret — cloud target must redact!
    const secret = `ghp_${"k".repeat(36)}`;
    const { packet } = await team.handoff({
      threadId: thread.id,
      targetProvider: "codex",
      targetModel: "m",
      goal: "Fix the failing retry jitter test.",
      runOpeningTurn: true,
      userEdits: {
        rules: ["Cap jitter at 2500ms", `Never leak ${secret}`],
        openWork: ["Fix test_jitter_cap in src/http.test.ts"],
        summary: `Checked with token ${secret}`,
      },
    });

    expect(packet.privacy.redactionApplied).toBe(true);
    expect(packet.setAsideCount).toBe(1);
    expect(packet.verificationTrail).toHaveLength(2);

    const outgoing = requests.at(-1)!;
    expect(outgoing.provider).toBe("codex");
    expect(outgoing.composed).not.toContain(secret);
    expect(outgoing.composed).not.toContain("BAD_DEAD_END");
    expect(outgoing.composed).not.toContain("Atomics.wait");
    expect(outgoing.composed).toContain("vitest run src/http.test.ts");
    expect(outgoing.composed).toContain("exit 1");
    expect(outgoing.composed).toContain("tsc --noEmit");
    expect(outgoing.composed).toContain("Fix test_jitter_cap in src/http.test.ts");
    expect(outgoing.composed).toContain("1 earlier turn was set aside");

    // Restoring the quarantined turn clears sessions and re-includes it on next turn
    team.restoreTurn(thread.id, wrongReply.id);
    expect(store.getProviderSession(thread.id, "codex")).toBeUndefined();
    await team.sendMessage({ threadId: thread.id, text: "Check again." });
    expect(requests.at(-1)!.composed).toContain("BAD_DEAD_END");
  });
});
