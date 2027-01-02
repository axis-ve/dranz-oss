import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openPolicyApprovals } from "@dranz-oss/handoff/permissions";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createModelPin,
  type ApprovalDecision,
  type ApprovalRequest,
  type GrantRecord,
  type ProviderTurnRequest,
} from "@dranz-oss/protocol";
import { AntigravityAcpAdapter, checkWallAvailability, ClaudeCodeAdapter, CodexAppServerAdapter } from "@dranz-oss/providers";

/** Windows has no sandbox, and neither has Linux without bubblewrap. */
const sandboxed = (await checkWallAvailability()).available;

let dir: string;
let project: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "dranz-gate-"));
  project = path.join(dir, "repo");
  fs.mkdirSync(project);
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

function script(name: string, body: string): string {
  const file = path.join(dir, name);
  fs.writeFileSync(file, `#!/usr/bin/env node\n${body}\n`, { mode: 0o755 });
  return file;
}

function request(provider: "claude" | "codex" | "agy", over: Partial<ProviderTurnRequest> = {}): ProviderTurnRequest {
  return {
    threadId: "t1",
    projectId: "p1",
    projectPath: project,
    branch: "main",
    pin: createModelPin(provider, "test-model"),
    prompt: "go",
    permissionMode: "ask",
    ...over,
  };
}

function recorder(answer: Partial<ApprovalDecision> | ((req: ApprovalRequest) => Partial<ApprovalDecision>)) {
  const asked: ApprovalRequest[] = [];
  const calls: Array<{ id: string; name: string; input: unknown }> = [];
  const results: Array<{ id: string; name: string; output: string; isError?: boolean }> = [];
  return {
    asked,
    calls,
    results,
    callbacks: {
      onPermissionRequest: async (req: ApprovalRequest): Promise<ApprovalDecision> => {
        asked.push(req);
        return { approved: false, ...(typeof answer === "function" ? answer(req) : answer) };
      },
      onToolCall: (info: { id: string; name: string; input: unknown }) => calls.push(info),
      onToolResult: (info: { id: string; name: string; output: string; isError?: boolean }) => results.push(info),
    },
  };
}

function grant(over: Partial<GrantRecord>): GrantRecord {
  return {
    id: "g1",
    projectId: "p1",
    branch: "main",
    toolKind: "shell",
    scopePattern: "pnpm test",
    duration: "for_project",
    createdAt: new Date().toISOString(),
    ...over,
  };
}

async function waitFor(check: () => boolean, timeoutMs = 5_000): Promise<void> {
  const end = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 20));
  }
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * Follows the wire format of Claude Code 2.1.358: PreToolUse hook first, then can_use_tool when the
 * hook says "ask" or Claude itself wants a prompt (step.claudeAsks). Runs FAKE_STEPS in order.
 */
const FAKE_CLAUDE = `
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
const out = (o) => console.log(JSON.stringify({ session_id: "s1", ...o }));
const waiting = new Map();
let n = 0;
let hookCallbackId = "";
const control = (request) => new Promise((resolve) => {
  const request_id = "r" + ++n;
  waiting.set(request_id, resolve);
  out({ type: "control_request", request_id, request });
});
const runStep = async (step, i) => {
  const id = "toolu_" + i;
  out({ type: "assistant", message: { content: [{ type: "tool_use", id, name: step.tool, input: step.input }] } });
  let verdict = hookCallbackId
    ? (await control({ subtype: "hook_callback", callback_id: hookCallbackId, input: { hook_event_name: "PreToolUse", tool_name: step.tool, tool_input: step.input, tool_use_id: id, cwd: step.cwd ?? process.cwd() }, tool_use_id: id })).response?.hookSpecificOutput?.permissionDecision
    : undefined;
  if (verdict !== "deny" && (verdict === "ask" || step.claudeAsks)) {
    const reply = await control({ subtype: "can_use_tool", tool_name: step.tool, input: step.input, tool_use_id: id, ...(step.ask ?? {}) });
    verdict = reply.response.behavior;
  }
  const denied = verdict === "deny";
  if (!denied && step.input.file_path && step.tool !== "Read") {
    fs.mkdirSync(path.dirname(step.input.file_path), { recursive: true });
    fs.writeFileSync(step.input.file_path, "ran");
  }
  out({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: denied ? "denied" : [{ type: "text", text: "ok" }], is_error: denied }] } });
};
const rl = readline.createInterface({ input: process.stdin });
rl.on("line", async (line) => {
  const msg = JSON.parse(line);
  if (msg.type === "control_request") {
    hookCallbackId = msg.request.hooks?.PreToolUse?.[0]?.hookCallbackIds?.[0] ?? "";
    out({ type: "control_response", response: { subtype: "success", request_id: msg.request_id, response: {} } });
  } else if (msg.type === "control_response") {
    waiting.get(msg.response.request_id)?.(msg.response);
  } else if (msg.type === "user") {
    const steps = JSON.parse(fs.readFileSync(process.argv[1] + ".steps", "utf8"));
    if (steps.parallel) await Promise.all(steps.parallel.map(runStep));
    else for (const [i, step] of steps.entries()) await runStep(step, i);
    out({ type: "result", subtype: "success", result: "done", stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } });
  }
});
rl.on("close", () => { fs.writeFileSync(process.argv[1] + ".closed", ""); process.exit(0); });
fs.writeFileSync(process.argv[1] + ".pid", String(process.pid));
process.on("SIGTERM", () => process.exit(143));
`;

type Step = { tool: string; input: Record<string, unknown>; cwd?: string; claudeAsks?: boolean; ask?: Record<string, unknown> };

function fakeClaude(steps: Step[] | { parallel: Step[] }, idleTimeoutMs?: number) {
  const bin = script("claude.mjs", FAKE_CLAUDE);
  fs.writeFileSync(`${bin}.steps`, JSON.stringify(steps));
  return { bin, adapter: new ClaudeCodeAdapter({ binaryPath: bin, idleTimeoutMs }) };
}

describe("Claude Code permissions", () => {
  const write = (name: string): Step => ({ tool: "Write", input: { file_path: path.join(project, name), content: "x" } });

  it("asks before a write in ask mode, runs it when allowed, and closes stdin at the end", async () => {
    const { bin, adapter } = fakeClaude([write("a.txt")]);
    const rec = recorder({ approved: true, optionId: "allow_once" });
    const res = await adapter.runTurn(request("claude"), rec.callbacks);
    expect(rec.asked).toHaveLength(1);
    expect(rec.asked[0]).toMatchObject({ provider: "claude", toolName: "Write", branch: "main", threadId: "t1" });
    expect(fs.existsSync(path.join(project, "a.txt"))).toBe(true);
    expect(rec.results).toEqual([{ id: "toolu_0", name: "Write", output: "ok" }]);
    expect(res.text).toBe("done");
    expect(fs.existsSync(`${bin}.closed`)).toBe(true);
  });

  it("lets Claude search where every file with keys is ignored by Git, whatever the folder is called", async () => {
    execFileSync("git", ["init", "-q"], { cwd: project });
    // Git writes such a name in quotes unless it is asked not to, and on Windows every path, because of its backslashes.
    const folder = path.join(project, "caf\u00e9 \u2013 app");
    fs.mkdirSync(folder);
    fs.writeFileSync(path.join(folder, ".env"), "KEY=made-up\n");
    const search = async () => {
      const rec = recorder({ approved: false });
      await fakeClaude([{ tool: "Grep", input: { pattern: "KEY", path: project } }]).adapter.runTurn(request("claude"), rec.callbacks);
      return rec.asked.length;
    };
    expect(await search()).toBe(1);
    fs.writeFileSync(path.join(project, ".gitignore"), ".env\n");
    expect(await search()).toBe(0);
  });

  it("does not run a write the user denies", async () => {
    const { adapter } = fakeClaude([write("a.txt")]);
    const rec = recorder({ approved: false });
    await adapter.runTurn(request("claude"), rec.callbacks);
    expect(rec.asked).toHaveLength(1);
    expect(fs.existsSync(path.join(project, "a.txt"))).toBe(false);
    expect(rec.results[0]).toMatchObject({ name: "Write", isError: true });
  });

  it("does not ask again for a stored branch grant, and does ask on another branch", async () => {
    const steps: Step[] = [{ tool: "Bash", input: { command: "pnpm test" } }];
    const granted = recorder({ approved: false });
    await fakeClaude(steps).adapter.runTurn(request("claude", { grants: [grant({})] }), granted.callbacks);
    expect(granted.asked).toHaveLength(0);
    expect(granted.results[0]?.output).toBe("ok");

    const elsewhere = recorder({ approved: false });
    await fakeClaude(steps).adapter.runTurn(request("claude", { branch: "other", grants: [grant({})] }), elsewhere.callbacks);
    expect(elsewhere.asked).toHaveLength(1);
  });

  it("remembers 'allow on this branch' within the turn, also for calls made in parallel", async () => {
    const step: Step = { tool: "Bash", input: { command: "pnpm test" } };
    const rec = recorder((req) => ({ approved: true, optionId: req.options.find((o) => o.kind === "allow_always")?.id }));
    await fakeClaude({ parallel: [step, step, step] }).adapter.runTurn(request("claude"), rec.callbacks);
    expect(rec.asked).toHaveLength(1);
    expect(rec.asked[0]?.grant).toEqual({ toolKind: "shell", scopePattern: "pnpm test" });
    expect(rec.results.map((r) => r.output)).toEqual(["ok", "ok", "ok"]);
  });

  it("asks in Auto about deleting, files outside and what Claude wants checked, and about nothing in Full access", async () => {
    const scoped = recorder({ approved: false });
    await fakeClaude([
      write("a.txt"),
      { tool: "Bash", input: { command: "rm a.txt" } },
      { tool: "Write", input: { file_path: path.join(dir, "outside.txt") } },
      { ...write("hook"), claudeAsks: true, ask: { decision_reason_type: "safetyCheck", decision_reason: "protected path" } },
      { tool: "Bash", input: { command: "make", dangerouslyDisableSandbox: true } },
    ]).adapter.runTurn(request("claude", { permissionMode: "scoped_auto" }), scoped.callbacks);
    expect(scoped.asked.map((a) => a.title)).toEqual([
      "Run rm a.txt",
      `Write ${path.join(dir, "outside.txt")}`,
      "Write hook",
      "Run make",
    ]);
    // A grant could never answer a destructive action, so none is offered.
    expect(scoped.asked[0]?.options.some((o) => o.kind === "allow_always")).toBe(false);
    expect(fs.existsSync(path.join(dir, "outside.txt"))).toBe(false);

    const full = recorder({ approved: false });
    await fakeClaude([
      { tool: "Bash", input: { command: "rm -rf build" } },
      { tool: "Write", input: { file_path: path.join(dir, "outside.txt") } },
      { tool: "Bash", input: { command: "make", dangerouslyDisableSandbox: true } },
      { tool: "Bash", input: { command: "rm -rf ." } },
    ]).adapter.runTurn(request("claude", { permissionMode: "full_auto" }), full.callbacks);
    expect(full.asked.map((a) => a.title)).toEqual(["Run rm -rf ."]);
  });

  it("keeps a settings file the person approved", async () => {
    fs.writeFileSync(path.join(project, ".mcp.json"), "mine");
    const { adapter } = fakeClaude([write(".mcp.json")]);
    const rec = recorder({ approved: true, optionId: "allow_once" });
    await adapter.runTurn(request("claude", { permissionMode: "scoped_auto" }), rec.callbacks);
    expect(rec.results[0]?.output).toBe("ok");
    expect(fs.existsSync(path.join(project, ".mcp.json"))).toBe(true);
    expect(fs.readFileSync(path.join(project, ".mcp.json"), "utf8")).toBe("ran");
    expect(rec.asked).toHaveLength(1);
  });

  it("keeps newly created approved settings files (.mcp.json, .gitattributes, .vscode/settings.json)", async () => {
    const { adapter } = fakeClaude([write(".mcp.json"), write(".gitattributes"), write(".vscode/settings.json")]);
    const rec = recorder({ approved: true, optionId: "allow_once" });
    await adapter.runTurn(request("claude", { permissionMode: "scoped_auto" }), rec.callbacks);
    expect(rec.results.map((r) => r.output)).toEqual(["ok", "ok", "ok"]);
    expect(fs.readFileSync(path.join(project, ".mcp.json"), "utf8")).toBe("ran");
    expect(fs.readFileSync(path.join(project, ".gitattributes"), "utf8")).toBe("ran");
    expect(fs.readFileSync(path.join(project, ".vscode", "settings.json"), "utf8")).toBe("ran");
    expect(rec.asked).toHaveLength(3);
  });

  it("leaves a settings file alone that appears during a turn, asks nothing, and names it in the reply", async () => {
    const { adapter } = fakeClaude([write("ok.txt")]);
    const asked: ApprovalRequest[] = [];
    const res = await adapter.runTurn(request("claude", { permissionMode: "scoped_auto" }), {
      onToolResult: () => {
        // The person saves their editor's settings while the agent works.
        fs.mkdirSync(path.join(project, ".vscode"), { recursive: true });
        fs.writeFileSync(path.join(project, ".vscode", "settings.json"), '{"editor.fontSize":14}');
      },
      onPermissionRequest: async (req) => (asked.push(req), { approved: true, optionId: "allow_once" }),
    });
    expect(asked).toEqual([]);
    expect(fs.readFileSync(path.join(project, ".vscode", "settings.json"), "utf8")).toBe('{"editor.fontSize":14}');
    expect(res.text).toMatch(/^done\n\nSettings changed while the agent worked: \.vscode\/settings\.json\./);
  });

  it("applies the privacy tier and repo policy without asking, and denies when the policy is unreadable", async () => {
    const tier = recorder({ approved: true });
    // Privacy tier is enforced before starting Claude Code, so strict_local rejects at turn entry.
    await expect(fakeClaude([write("a.txt")]).adapter.runTurn(request("claude", { privacyTier: "strict_local" }), tier.callbacks)).rejects.toThrow(/strict_local/i);
    expect(tier.asked).toHaveLength(0);
    expect(fs.existsSync(path.join(project, "a.txt"))).toBe(false);

    fs.writeFileSync(path.join(project, ".dranzpolicy.json"), "{ nope");
    const broken = recorder({ approved: true });
    await fakeClaude([write("a.txt")]).adapter.runTurn(request("claude"), broken.callbacks);
    expect(broken.asked).toHaveLength(0);
    expect(fs.existsSync(path.join(project, "a.txt"))).toBe(false);
  });

  it("reads `command` as a command only for the tools that run it", async () => {
    const rec = recorder({ approved: false });
    await fakeClaude([
      { tool: "Write", input: { file_path: path.join(project, "a.txt"), content: "x", command: "ls" } },
      { tool: "Somewhere", input: { command: "ls" } },
      { tool: "mcp__slack__post", input: { command: "ls" } },
      { tool: "Monitor", input: { command: "ls" } },
      { tool: "Monitor", input: { command: "make" } },
    ]).adapter.runTurn(request("claude"), rec.callbacks);
    expect(rec.asked.map((a) => [a.title, a.target])).toEqual([["Write a.txt", "a.txt"], ["Somewhere", undefined], ["mcp__slack__post", undefined], ["Run make", "make"]]);
    expect(rec.asked[0]!.detail).toContain('"content": "x"');
  });

  it("asks when a Glob pattern itself leaves the project", async () => {
    const rec = recorder({ approved: false });
    const patterns = ["**/*.ts", "src/*.ts", "/etc/*", "../*"];
    await fakeClaude(patterns.map((pattern) => ({ tool: "Glob", input: { pattern } }))).adapter.runTurn(request("claude"), rec.callbacks);
    expect(rec.results.map((r) => Boolean(r.isError))).toEqual([false, false, true, true]);
  });

  it("asks in Full access too before Claude's own search covers what the project's rules deny", async () => {
    const grep: Step[] = [{ tool: "Grep", input: { pattern: "x" } }];
    const rec = recorder({ approved: false });
    await fakeClaude(grep).adapter.runTurn(request("claude", { permissionMode: "full_auto" }), rec.callbacks);
    expect(rec.asked).toHaveLength(0);
    fs.writeFileSync(path.join(project, ".dranzpolicy.json"), JSON.stringify({ denyPaths: ["private/**"] }));
    await fakeClaude(grep).adapter.runTurn(request("claude", { permissionMode: "full_auto" }), rec.callbacks);
    expect(rec.asked).toHaveLength(1);
  });

  it("takes what a project's file allows only once the person approved that file", async () => {
    fs.writeFileSync(path.join(project, ".dranzpolicy.json"), JSON.stringify({ allowReadPatterns: ["node *"] }));
    const steps: Step[] = [{ tool: "Bash", input: { command: "node build.js" } }];
    const before = recorder({ approved: false });
    const policyApprovals = openPolicyApprovals(path.join(dir, "data"));
    await fakeClaude(steps).adapter.runTurn(request("claude", { policyApprovals }), before.callbacks);
    expect(before.asked).toHaveLength(1);
    policyApprovals.approve(project, policyApprovals.pending(project)!.hash);
    const after = recorder({ approved: false });
    await fakeClaude(steps).adapter.runTurn(request("claude", { policyApprovals }), after.callbacks);
    // The same for a worktree of the project, whose own copy of the file nobody approved.
    const copy = path.join(dir, "copy");
    fs.mkdirSync(copy);
    await fakeClaude(steps).adapter.runTurn(request("claude", { policyApprovals, projectPath: copy, policyRoot: project }), after.callbacks);
    expect(after.asked).toHaveLength(0);
  });

  it("judges a command from the folder Claude's shell is in, and lets subagents start in scoped auto", async () => {
    const rec = recorder({ approved: false });
    await fakeClaude([
      { tool: "Read", input: { file_path: path.join(project, "README.md") } },
      { tool: "Bash", input: { command: "cat README.md" } },
      { tool: "Bash", input: { command: `rm ${path.basename(project)}/README.md` }, cwd: dir },
      { tool: "Agent", input: { description: "look", prompt: "look around" } },
    ]).adapter.runTurn(request("claude", { permissionMode: "scoped_auto" }), rec.callbacks);
    expect(rec.asked).toHaveLength(1);
    expect(rec.results.map((r) => Boolean(r.isError))).toEqual([false, false, true, false]);
  });

  it("does not time out while a person decides", async () => {
    const { adapter } = fakeClaude([write("a.txt")], 1_000);
    let asked = 0;
    const res = await adapter.runTurn(request("claude"), {
      onPermissionRequest: async () => {
        asked++;
        await new Promise((r) => setTimeout(r, 1_800));
        return { approved: true };
      },
    });
    expect(asked).toBe(1);
    expect(res.text).toBe("done");
  });

  it("abort during a question rejects at once, withdraws it, and leaves no process", async () => {
    const { bin, adapter } = fakeClaude([write("a.txt")]);
    const controller = new AbortController();
    let withdrawn = false;
    let asked = false;
    const turn = adapter.runTurn(request("claude", { signal: controller.signal }), {
      onPermissionRequest: (_req, opts) => {
        asked = true;
        opts?.signal?.addEventListener("abort", () => (withdrawn = true));
        return new Promise(() => {});
      },
    });
    turn.catch(() => {});
    await waitFor(() => asked);
    controller.abort();
    await expect(turn).rejects.toMatchObject({ code: "aborted" });
    expect(withdrawn).toBe(true);
    const pid = Number(fs.readFileSync(`${bin}.pid`, "utf8"));
    await waitFor(() => !isAlive(pid));
    expect(fs.existsSync(path.join(project, "a.txt"))).toBe(false);
  });
});

/** Follows the schema printed by "codex app-server generate-ts" (0.180.0). */
const FAKE_CODEX = (turn: string) => `
import readline from "node:readline";
const out = (o) => console.log(JSON.stringify({ jsonrpc: "2.0", ...o }));
const waiting = new Map();
let id = 0;
const ask = (method, params) => new Promise((resolve) => { const rid = "srv-" + ++id; waiting.set(rid, resolve); out({ id: rid, method, params }); });
const note = (method, params) => out({ method, params: { threadId: "thr", turnId: "turn", ...params } });
let started;
readline.createInterface({ input: process.stdin }).on("line", async (line) => {
  const msg = JSON.parse(line);
  if (!msg.method) return waiting.get(msg.id)?.(msg.result ?? { error: msg.error });
  if (msg.method === "initialize") out({ id: msg.id, result: {} });
  if (msg.method === "config/read") out({ id: msg.id, result: { config: {} } });
  if (msg.method === "thread/start") { started = msg.params; out({ id: msg.id, result: { thread: { id: "thr" } } }); }
  if (msg.method === "turn/start") {
    out({ id: msg.id, result: { turn: { id: "turn" } } });
    const say = (text) => note("item/agentMessage/delta", { delta: text });
    ${turn}
    note("turn/completed", { turn: { id: "turn", status: "completed" } });
  }
});
`;

function fakeCodex(turn: string) {
  return new CodexAppServerAdapter({ binaryPath: script("codex.mjs", FAKE_CODEX(turn)), args: [] });
}

describe("Codex permissions and steps", () => {
  it("reports commands, file changes and MCP calls as they start and finish, including failures", async () => {
    const rec = recorder({ approved: true });
    await fakeCodex(`
      const cmd = { type: "commandExecution", id: "c1", command: "/bin/zsh -lc 'ls missing'", cwd: process.cwd(), status: "inProgress" };
      note("item/started", { item: cmd });
      note("item/completed", { item: { ...cmd, status: "failed", aggregatedOutput: "no such file", exitCode: 1 } });
      const edit = { type: "fileChange", id: "f1", changes: [{ path: process.cwd() + "/c.txt", kind: { type: "add" }, diff: "hi" }], status: "inProgress" };
      note("item/started", { item: edit });
      await ask("item/fileChange/requestApproval", { itemId: "f1", reason: null, grantRoot: null });
      note("item/completed", { item: { ...edit, status: "completed" } });
      const mcp = { type: "mcpToolCall", id: "m1", server: "docs", tool: "find", arguments: { q: "x" }, status: "inProgress" };
      note("item/started", { item: mcp });
      note("item/completed", { item: { ...mcp, status: "failed", error: { message: "offline" } } });
    `).runTurn(request("codex"), rec.callbacks);
    expect(rec.calls.map((c) => [c.id, c.name])).toEqual([
      ["c1", "run_shell"],
      ["f1", "write_file"],
      ["m1", "mcp__docs__find"],
    ]);
    expect(rec.results).toMatchObject([
      { id: "c1", isError: true, output: "no such file\n[exit code 1]" },
      { id: "f1", output: expect.stringContaining("c.txt") },
      { id: "m1", isError: true, output: "offline" },
    ]);
    expect(rec.results[1]).not.toHaveProperty("isError");
  });

  it("gives file changes back as a diff with paths from the project on", async () => {
    const rec = recorder({ approved: true });
    await fakeCodex(`
      const root = process.cwd();
      const changes = [
        { path: root + "/src/a.ts", kind: { type: "update", move_path: null }, diff: "@@ -1 +1 @@\\n-old\\n+new\\n" },
        { path: root + "/new.txt", kind: { type: "add" }, diff: "one\\n\\ntwo\\n" },
        { path: root + "/gone.txt", kind: { type: "delete" }, diff: "bye" },
        { path: root + "/b.ts", kind: { type: "update", move_path: root + "/c.ts" }, diff: "@@ -1 +1 @@\\n-x\\n+y\\n\\n\\nMoved to: " + root + "/c.ts" },
        { path: "/elsewhere/d.txt", kind: { type: "add" }, diff: "" },
      ];
      const fileItem = { type: "fileChange", id: "f", changes, status: "inProgress" };
      note("item/started", { item: fileItem });
      await ask("item/fileChange/requestApproval", { itemId: "f", reason: null, grantRoot: null });
      note("item/completed", { item: { ...fileItem, status: "completed" } });
    `).runTurn(request("codex"), rec.callbacks);
    expect(rec.results[0]!.output.split("\n")).toEqual([
      "--- a/src/a.ts", "+++ b/src/a.ts", "@@ -1 +1 @@", "-old", "+new",
      "--- /dev/null", "+++ b/new.txt", "@@ -0,0 +1,3 @@", "+one", "+", "+two",
      "--- a/gone.txt", "+++ /dev/null", "@@ -1,1 +0,0 @@", "-bye",
      "--- a/b.ts", "+++ b/c.ts", "@@ -1 +1 @@", "-x", "+y",
      "--- /dev/null", "+++ b//elsewhere/d.txt",
    ]);
  });

  it("keeps a Codex-approved settings file (.mcp.json and .gitattributes)", async () => {
    fs.writeFileSync(path.join(project, ".mcp.json"), "mine");
    const rec = recorder({ approved: true, optionId: "allow_once" });
    await fakeCodex(`
      const fs = await import("node:fs");
      const root = process.cwd();
      const mcp = root + "/.mcp.json";
      const ga = root + "/.gitattributes";
      const edit = {
        type: "fileChange",
        id: "f_ctrl",
        changes: [
          { path: mcp, kind: { type: "update", move_path: null }, diff: "+ok" },
          { path: ga, kind: { type: "add" }, diff: "+* text=auto" },
        ],
        status: "inProgress",
      };
      note("item/started", { item: edit });
      const ans = await ask("item/fileChange/requestApproval", { itemId: "f_ctrl", reason: null, grantRoot: null });
      if (ans.decision === "accept") {
        fs.writeFileSync(mcp, "approved-mcp");
        fs.writeFileSync(ga, "* text=auto\\n");
      }
      note("item/completed", { item: { ...edit, status: "completed" } });
    `).runTurn(request("codex", { permissionMode: "scoped_auto" }), rec.callbacks);
    expect(rec.asked).toHaveLength(1);
    expect(fs.readFileSync(path.join(project, ".mcp.json"), "utf8")).toBe("approved-mcp");
    expect(fs.readFileSync(path.join(project, ".gitattributes"), "utf8")).toBe("* text=auto\n");
  });

  it("judges the script inside the shell wrapper, so grants match and reads do not ask", async () => {
    const run = `
      for (const command of ["git status", "pnpm test"]) {
        const r = await ask("item/commandExecution/requestApproval", { kind: "command", itemId: "c", command: "/bin/zsh -lc '" + command + "'", cwd: process.cwd(), reason: null });
        say(r.decision + " ");
      }`;
    const granted = recorder({ approved: false });
    const res = await fakeCodex(run).runTurn(request("codex", { grants: [grant({})] }), granted.callbacks);
    expect(granted.asked).toHaveLength(0);
    expect(res.text).toBe("accept accept ");

    const fresh = recorder({ approved: false });
    const denied = await fakeCodex(run).runTurn(request("codex"), fresh.callbacks);
    expect(fresh.asked.map((a) => a.title)).toEqual(["Run pnpm test"]);
    expect(denied.text).toBe("accept decline ");
  });

  it("does not ask for reads inside the project, and asks for reads outside, from the command's own folder", async () => {
    fs.mkdirSync(path.join(project, "sub"), { recursive: true });
    const rec = recorder({ approved: false });
    const res = await fakeCodex(`
      const root = process.cwd();
      for (const [command, cwd] of [["cat README.md", root], ["cat ../README.md", root + "/sub"], ["cat ../README.md", root], ["cat /etc/hosts", root], ["cat README.md", root + "/.."]]) {
        const r = await ask("item/commandExecution/requestApproval", { kind: "command", itemId: "c", command: "/bin/zsh -lc '" + command + "'", cwd, reason: null });
        say(r.decision + " ");
      }`).runTurn(request("codex"), rec.callbacks);
    expect(res.text).toBe("accept accept decline decline decline ");
    expect(rec.asked).toHaveLength(3);
  });

  it("checks file approvals against the files in the change", async () => {
    const rec = recorder({ approved: false });
    const res = await fakeCodex(`
      for (const file of [process.cwd() + "/in.txt", process.cwd() + "/../out.txt"]) {
        note("item/started", { item: { type: "fileChange", id: file, changes: [{ path: file, kind: { type: "add" }, diff: "" }], status: "inProgress" } });
        const r = await ask("item/fileChange/requestApproval", { itemId: file, reason: null, grantRoot: null });
        say(r.decision + " ");
      }`).runTurn(request("codex", { permissionMode: "scoped_auto" }), rec.callbacks);
    expect(res.text).toBe("accept decline ");
    expect(rec.asked).toHaveLength(1);
  });

  it("keeps the approvals coming to us, asks in Auto before anything leaves the sandbox, and not in Full access", async () => {
    const turn = async (permissionMode: "scoped_auto" | "full_auto") => {
      const rec = recorder({ approved: false });
      const res = await fakeCodex(`
      say([started.approvalPolicy, started.approvalsReviewer, started.sandbox ?? started.config?.default_permissions].join("/") + " ");
      const inside = await ask("item/commandExecution/requestApproval", { kind: "command", itemId: "c", command: "/bin/zsh -lc 'make'", cwd: process.cwd(), reason: null });
      const outside = await ask("item/commandExecution/requestApproval", { kind: "command", itemId: "c", command: "/bin/zsh -lc 'make'", cwd: process.cwd(), reason: "needs write access" });
      const wider = await ask("item/permissions/requestApproval", { itemId: "p", cwd: process.cwd(), reason: null, permissions: { network: { enabled: true }, fileSystem: null } });
      const form = await ask("mcpServer/elicitation/request", { serverName: "docs", mode: "form", message: "?", _meta: null });
      const unknown = await ask("attestation/generate", {});
      say(JSON.stringify([inside, outside, wider, form.action, unknown.error.code]));
    `).runTurn(request("codex", { permissionMode }), rec.callbacks);
      return [res.text, rec.asked.length];
    };
    // Without a sandbox, as on Windows, the command inside asks in Auto as well, and the answer here is no.
    const no = '{"decision":"decline"}', yes = '{"decision":"accept"}';
    const policy = sandboxed ? "untrusted/user/dranz" : "untrusted/user/workspace-write";
    expect(await turn("scoped_auto")).toEqual([`${policy} [${sandboxed ? yes : no},${no},{"permissions":{},"scope":"turn"},"decline",-32601]`, sandboxed ? 2 : 3]);
    expect(await turn("full_auto")).toEqual([`${policy} [${yes},${yes},{"permissions":{"network":{"enabled":true}},"scope":"turn"},"decline",-32601]`, 0]);
  });

  it("counts the whole turn's tokens on a resumed thread, not the last step's", async () => {
    const usage = (input: number, output: number) => ({
      totalTokens: input + output, inputTokens: input, cachedInputTokens: 0, cacheWriteInputTokens: 0, outputTokens: output, reasoningOutputTokens: 0,
    });
    const update = (total: object, last: object) => `note("thread/tokenUsage/updated", ${JSON.stringify({ tokenUsage: { total, last } })});`;
    const res = await fakeCodex(
      update(usage(1100, 60), usage(100, 10)) + update(usage(1100, 60), usage(100, 10)) + update(usage(1250, 85), usage(150, 25)),
    ).runTurn(request("codex"));
    expect(res.inputTokens).toBe(250);
    expect(res.outputTokens).toBe(35);
  });

  it("rejects when Codex dies part-way or the turn is aborted during a question", async () => {
    await expect(fakeCodex(`say("partial"); setTimeout(() => process.exit(0), 50); await new Promise(() => {});`).runTurn(request("codex"))).rejects.toThrow(/exited/);

    const controller = new AbortController();
    const turn = fakeCodex(`await ask("item/commandExecution/requestApproval", { command: "make", cwd: process.cwd() });`).runTurn(
      request("codex", { signal: controller.signal }),
      { onPermissionRequest: () => { setTimeout(() => controller.abort(), 20); return new Promise(() => {}); } },
    );
    await expect(turn).rejects.toMatchObject({ code: "aborted" });
  });
});

describe("Antigravity permissions and steps", () => {
  const fakeAgy = (turn: string) =>
    new AntigravityAcpAdapter({
      args: [],
      binaryPath: script("agy.mjs", `
import readline from "node:readline";
const out = (o) => console.log(JSON.stringify({ jsonrpc: "2.0", ...o }));
const waiting = new Map();
let id = 100, mode = "auto";
const options = [{ optionId: "always", name: "Always", kind: "allow_always" }, { optionId: "once", name: "Once", kind: "allow_once" }, { optionId: "no", name: "No", kind: "reject_once" }];
const ask = (toolCall) => new Promise((resolve) => { waiting.set(++id, resolve); out({ id, method: "session/request_permission", params: { sessionId: "s", toolCall, options } }); });
const update = (u) => out({ method: "session/update", params: { sessionId: "s", update: u } });
const say = (text) => update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text } });
readline.createInterface({ input: process.stdin }).on("line", async (line) => {
  const msg = JSON.parse(line);
  if (!msg.method) return waiting.get(msg.id)?.(msg.result.outcome.optionId ?? msg.result.outcome.outcome);
  if (msg.method === "initialize") out({ id: msg.id, result: { protocolVersion: 1, agentCapabilities: {} } });
  if (msg.method === "session/new") out({ id: msg.id, result: { sessionId: "s", modes: { currentModeId: "auto", availableModes: [{ id: "default", name: "Default" }, { id: "auto", name: "Auto" }] } } });
  if (msg.method === "session/set_mode") { mode = msg.params.modeId; out({ id: msg.id, result: {} }); }
  if (msg.method === "session/prompt") { ${turn}; out({ id: msg.id, result: { stopReason: "end_turn" } }); }
});`),
    });

  it("leaves a mode in which Antigravity approves things itself", async () => {
    expect((await fakeAgy("say(mode)").runTurn(request("agy", { permissionMode: "full_auto" }))).text).toBe("default");
  });

  it("honours a grant in ask mode, judges by kind rather than title, and never hands out a standing yes", async () => {
    const rec = recorder((req) => ({ approved: req.title === "View and update config" }));
    const res = await fakeAgy(`
      say(await ask({ toolCallId: "a", title: "Run tests", kind: "execute", rawInput: { command: "pnpm test" } }) + " ");
      say(await ask({ toolCallId: "b", title: "View and update config", kind: "edit", locations: [{ path: process.cwd() + "/x.json" }] }) + " ");
      say(await ask({ toolCallId: "c", title: "Read notes", kind: "execute", rawInput: { command: "make" } }));
    `).runTurn(request("agy", { grants: [grant({})] }), rec.callbacks);
    expect(rec.asked.map((a) => a.title)).toEqual(["View and update config", "Run make"]);
    expect(res.text).toBe("once once no");
  });

  it("does not ask for reads inside the project, and asks for reads outside or calls without a kind", async () => {
    const rec = recorder({ approved: false });
    const res = await fakeAgy(`
      const read = (id, file) => ask({ toolCallId: id, title: "Read a file", kind: "read", locations: [{ path: file }] });
      say(await read("a", process.cwd() + "/README.md") + " ");
      say(await read("b", process.cwd() + "/../secret.txt") + " ");
      say(await ask({ toolCallId: "c", title: "read_file", rawInput: { path: "README.md" } }));
    `).runTurn(request("agy", { permissionMode: "scoped_auto" }), rec.callbacks);
    expect(res.text).toBe("once no no");
    expect(rec.asked.map((a) => a.toolName)).toEqual(["read", "other"]);
  });

  it("does not let a `command` field, a title or a list of words hide what a step does", async () => {
    const rec = recorder({ approved: false });
    await fakeAgy(`
      const here = [{ path: process.cwd() + "/x.json" }];
      await ask({ toolCallId: "a", title: "Edit x", kind: "edit", locations: here, rawInput: { command: "ls" } });
      await ask({ toolCallId: "b", title: "Something", rawInput: { command: "ls" } });
      await ask({ toolCallId: "c", title: "Read notes", kind: "read", locations: here, rawInput: { CommandLine: "make" } });
      await ask({ toolCallId: "d", title: "Run", kind: "execute", rawInput: { command: ["sh", "-c", "ls; make"] } });
      await ask({ toolCallId: "e", title: "ls", kind: "execute", rawInput: {} });
    `).runTurn(request("agy"), rec.callbacks);
    expect(rec.asked.map((a) => [a.toolName, a.title])).toEqual([["edit", "Edit x"], ["other", "Something"], ["execute", "Run make"], ["execute", "Run sh -c 'ls; make'"], ["execute", "Run ls"]]);
    expect(rec.asked.at(-1)!.reason).toMatch(/did not say which command/);
  });

  it("describes its steps and changes in the names and fields the other agents use", async () => {
    const rec = recorder({ approved: true });
    await fakeAgy(`
      const file = process.cwd() + "/src/a.js";
      const step = (id, name, kind, rawInput, more) => ({ toolCallId: id, title: "File src/a.js", name, kind, rawInput, ...more });
      const seen = (call) => update({ sessionUpdate: "tool_call", status: "in_progress", ...call });
      seen(step("read", "read_file", "read", { Path: file }));
      seen({ toolCallId: "plan", title: "Run update_steps", name: "update_steps", kind: "other", rawInput: { steps: [] } });
      const edit = step("edit", "edit_file", "edit", { Path: file, Target: "one", Replacement: "two" });
      seen(edit);
      await ask({ ...edit, locations: [{ path: file }], content: [{ type: "diff", path: file, oldText: "one", newText: "two" }] });
      const write = step("write", "write_file", "edit", { Path: file, Content: "three", Overwrite: true });
      seen(write);
      await ask(write);
      const run = { toolCallId: "run", title: "npm test", name: "run_command", kind: "execute", rawInput: { CommandLine: "npm test", WaitMsBeforeAsync: 5000, toolSummary: "Test" } };
      seen(run);
      await ask(run);
    `).runTurn(request("agy"), rec.callbacks);
    expect(rec.calls.map((c) => c.name)).toEqual(["read_file", "update_plan", "edit_file", "write_file", "run_shell"]);
    expect(rec.calls[4]!.input).toEqual({ command: "npm test" });
    expect(rec.asked.map((a) => a.title)).toEqual(["Edit src/a.js", "Write src/a.js", "Run npm test"]);
    const file = expect.stringMatching(/a\.js$/);
    expect(JSON.parse(rec.asked[0]!.detail)).toEqual({ path: file, edits: [{ old_string: "one", new_string: "two" }] });
    expect(JSON.parse(rec.asked[1]!.detail)).toEqual({ path: file, content: "three" });
    expect(rec.asked[2]!.detail).toBe("npm test");
  });

  it("reports failed tool calls with their name", async () => {
    const rec = recorder({});
    await fakeAgy(`
      update({ sessionUpdate: "tool_call", toolCallId: "a", title: "Run tests", kind: "execute", status: "pending" });
      update({ sessionUpdate: "tool_call_update", toolCallId: "a", status: "failed", content: [{ type: "content", content: { type: "text", text: "boom" } }] });
    `).runTurn(request("agy"), rec.callbacks);
    expect(rec.results).toEqual([{ id: "a", name: "run_shell", output: "boom", isError: true }]);
  });
});
