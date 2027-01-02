import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createModelPin, type ProviderTurnRequest } from "@dranz-oss/protocol";
import { ClaudeCodeAdapter, CodexAppServerAdapter } from "@dranz-oss/providers";
import { afterEach, describe, expect, it } from "vitest";

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((dir) => fs.rmSync(dir, { recursive: true, force: true })));

/** A stand-in for a CLI. It writes down how it was started and prints `lines`. */
function fakeClaude(lines: string) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dranz-cli-"));
  dirs.push(dir);
  const file = path.join(dir, "claude.mjs");
  fs.writeFileSync(file, `#!/usr/bin/env node
import fs from "node:fs";
import readline from "node:readline";
const args = process.argv.slice(2);
if (args.includes("--version")) { console.log("2.1.358"); process.exit(0); }
const seenLines = [];
let initRequest = null;
const say = (o) => console.log(typeof o === "string" ? o : JSON.stringify(o));
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  seenLines.push(line);
  const msg = JSON.parse(line);
  if (msg.type === "control_request" && msg.request?.subtype === "initialize") {
    initRequest = msg.request;
    say({ type: "control_response", response: { subtype: "success", request_id: msg.request_id, response: { mcp_servers_applied: true } } });
    return;
  }
  if (msg.type !== "user") return;
  fs.writeFileSync(${JSON.stringify(path.join(dir, "seen.json"))}, JSON.stringify({ args, stdin: seenLines.join("\\n"), init: initRequest }));
  ${lines}
});
`);
  fs.chmodSync(file, 0o755);
  return { path: file, seen: () => JSON.parse(fs.readFileSync(path.join(dir, "seen.json"), "utf8")) as { args: string[]; stdin: string; init: Record<string, unknown> | null } };
}
const request = (more: Partial<ProviderTurnRequest> = {}): ProviderTurnRequest => ({ threadId: "t", projectId: "p", projectPath: os.tmpdir(), branch: "main", pin: createModelPin("claude", "m"), prompt: "hi", permissionMode: "ask", ...more });
const DONE = 'say({ type: "result", subtype: "success", result: "ok", session_id: "s1", usage: {} }); process.exit(0);';

describe("Claude Code", () => {
  it("sends instructions over stdin initialize on every turn (never on argv) and includes the moment with the message", async () => {
    const cli = fakeClaude(DONE);
    await new ClaudeCodeAdapter({ binaryPath: cli.path }).runTurn(request({ sessionId: "s1", systemPrompt: "RULES", turnContext: "ON BRANCH X", history: [{ role: "user", content: "missed this" }] }));
    const seen = cli.seen();
    expect(seen.init).toMatchObject({ appendSystemPrompt: "RULES", systemPromptSnapshot: false });
    expect(seen.args.some((a) => a === "--resume=s1" || a === "--resume")).toBe(true);
    expect(seen.args.join(" ")).not.toContain("RULES");
    expect(seen.args).toContain("--include-partial-messages");
    for (const text of ["ON BRANCH X", "missed this", "hi"]) expect(seen.stdin).toContain(text);
  });

  it("starts only the MCP servers it was given, unless the person's own are asked for", async () => {
    const mcpServers = [{ name: "notes", command: "notes-server" }];
    const run = async (more: Partial<ProviderTurnRequest>, personalMcpServers?: boolean) => {
      const cli = fakeClaude(DONE);
      // Without a sandbox, as on Windows, the person is asked before a server starts.
      await new ClaudeCodeAdapter({ binaryPath: cli.path, personalMcpServers }).runTurn(request(more), { onPermissionRequest: async (q) => ({ approved: q.toolName === "mcp_server" }) });
      const s = cli.seen();
      const hasMcp = Boolean(s.init && s.init.mcpServers && Object.keys(s.init.mcpServers as Record<string, unknown>).length > 0);
      return [s.args.includes("--strict-mcp-config"), hasMcp];
    };
    expect(await run({ mcpServers })).toEqual([true, true]);
    expect(await run({})).toEqual([true, false]);
    expect(await run({ mcpServers }, true)).toEqual([false, true]);
    // A chat without tools gets none of them, asked for or not.
    expect(await run({ mcpServers, enableTools: false }, true)).toEqual([true, false]);
  });

  it("says when another model answered than the one that was chosen", async () => {
    const swap = (more: string) => `say({ type: "system", subtype: "model_refusal_fallback", trigger: "refusal", direction: "retry", original_model: "m", fallback_model: "other", session_id: "s1"${more} }); say({ type: "assistant", message: { content: [{ type: "text", text: "Here." }] }, session_id: "s1" }); `;
    const answer = (lines: string) => new ClaudeCodeAdapter({ binaryPath: fakeClaude(lines + DONE).path }).runTurn(request());
    expect(await answer(swap(""))).toMatchObject({ model: "other", text: "Here.\n\n[m declined this, so Claude Code let other answer.]" });
    // Only a helper of it fell back.
    expect(await answer(swap(', scope: "local"'))).toMatchObject({ model: "m", text: "Here." });
  });

  it("reports an error result with its structured SDK error code, not as the reply", async () => {
    const cli = fakeClaude('say({ type: "assistant", error: "rate_limit", message: { content: [{ type: "text", text: "API Error: limit" }] } }); say({ type: "result", is_error: true, result: "API Error: limit" }); process.exit(1);');
    const deltas: string[] = [];
    await expect(new ClaudeCodeAdapter({ binaryPath: cli.path }).runTurn(request(), { onDelta: (d) => deltas.push(d) })).rejects.toMatchObject({ code: "rate_limited", message: expect.stringContaining("API Error: limit") });
    expect(deltas).toEqual([]);
  });

  it("says when the session it should continue is gone", async () => {
    const cli = fakeClaude('say({ type: "result", is_error: true, errors: ["No conversation found with session ID: s1"] }); process.exit(1);');
    await expect(new ClaudeCodeAdapter({ binaryPath: cli.path }).runTurn(request({ sessionId: "s1" }))).rejects.toMatchObject({ code: "session_missing" });
  });

  it.each([
    ["streamed", `for (const [i, t] of [[0, "First."], [1, "tool"], [2, "Second."]]) {
      if (t === "tool") { say({ type: "assistant", message: { id: "a", content: [{ type: "tool_use", id: "u", name: "Read", input: { file_path: "a.ts" } }] } }); say({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "u", content: "x" }] } }); continue; }
      say({ type: "stream_event", event: { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } } });
      for (const c of [t.slice(0, 3), t.slice(3)]) say({ type: "stream_event", event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: c } } });
      say({ type: "assistant", message: { id: "m" + i, content: [{ type: "text", text: t }] } });
    } ${DONE}`],
    ["whole", `say({ type: "assistant", message: { content: [{ type: "text", text: "First." }] } }); say({ type: "assistant", message: { content: [{ type: "tool_use", id: "u", name: "Read", input: {} }] } }); say({ type: "assistant", message: { content: [{ type: "text", text: "Second." }] } }); ${DONE}`],
  ])("puts a blank line between text before and after a tool (%s)", async (_name, lines) => {
    const cli = fakeClaude(lines);
    let streamed = "";
    const res = await new ClaudeCodeAdapter({ binaryPath: cli.path }).runTurn(request(), { onDelta: (d) => (streamed += d) });
    expect(res.text).toBe("First.\n\nSecond.");
    expect(streamed).toBe("First.\n\nSecond.");
  });
});

describe("Codex", () => {
  const fake = (onTurn: string, onResume = "reply({ thread: { id: 'th1' } });") => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dranz-cli-"));
    dirs.push(dir);
    const file = path.join(dir, "codex.mjs");
    const log = path.join(dir, "log.jsonl");
    fs.writeFileSync(file, `#!/usr/bin/env node
import fs from "node:fs"; import readline from "node:readline";
const send = (o) => console.log(JSON.stringify({ jsonrpc: "2.0", ...o }));
const note = (method, params) => send({ method, params: { threadId: "th1", turnId: "tu1", ...params } });
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const msg = JSON.parse(line); fs.appendFileSync(${JSON.stringify(log)}, line + "\\n");
  const reply = (result) => send({ id: msg.id, result });
  const refuse = (error) => send({ id: msg.id, error });
  const end = () => note("turn/completed", { turn: { id: "tu1", status: "completed", items: [] } });
  if (msg.method === "initialize") reply({});
  else if (msg.method === "model/list") reply({ data: [{ id: "m", model: "m", isDefault: true }] });
  else if (msg.method === "config/read") reply({ config: {} });
  else if (msg.method === "thread/start") reply({ thread: { id: "th1" } });
  else if (msg.method === "thread/resume") { ${onResume} }
  else if (msg.method === "turn/start") { reply({ turn: { id: "tu1", status: "inProgress", items: [] } }); ${onTurn} }
  else if (msg.id !== undefined && !msg.method) { globalThis.answered?.(msg); }
});
`);
    fs.chmodSync(file, 0o755);
    return { path: file, log: () => fs.readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l) as { method?: string; params?: Record<string, unknown>; result?: { decision?: string } }) };
  };
  const pin = createModelPin("codex", "m");

  it("gets instructions when it starts and when it continues, and a sandbox it can write in", async () => {
    const cli = fake('note("item/agentMessage/delta", { itemId: "i", delta: "ok" }); end();');
    const codex = new CodexAppServerAdapter({ binaryPath: cli.path });
    await codex.runTurn(request({ pin, systemPrompt: "RULES", turnContext: "ON BRANCH X" }));
    await codex.runTurn(request({ pin, systemPrompt: "NEW RULES", sessionId: "th1" }));
    const calls = cli.log().filter((m) => m.method?.startsWith("thread/"));
    expect(calls.map((c) => [c.method, c.params!.developerInstructions])).toEqual([["thread/start", "RULES"], ["thread/resume", "NEW RULES"]]);
    for (const c of calls) {
      expect(c.params).toMatchObject({ approvalPolicy: "untrusted", approvalsReviewer: "user" });
      // Enforce `permissions.dranz` OS sandbox wall in `"ask"` mode too when an OS wall is available.
      const cfg = c.params!.config as { default_permissions?: string } | undefined;
      expect(cfg?.default_permissions === "dranz" || c.params!.sandbox === "workspace-write").toBe(true);
    }
    expect(JSON.stringify(cli.log().find((m) => m.method === "turn/start"))).toContain("ON BRANCH X");
  });

  it("says when the thread it should continue is gone", async () => {
    const cli = fake("end();", 'refuse({ code: -32600, message: "thread not found" });');
    await expect(new CodexAppServerAdapter({ binaryPath: cli.path }).runTurn(request({ pin, sessionId: "old" }))).rejects.toMatchObject({ code: "session_missing" });
  });

  it("puts a blank line between two messages", async () => {
    const cli = fake('note("item/agentMessage/delta", { itemId: "i1", delta: "Fir" }); note("item/agentMessage/delta", { itemId: "i1", delta: "st." }); note("item/agentMessage/delta", { itemId: "i2", delta: "Second." }); end();');
    let streamed = "";
    const res = await new CodexAppServerAdapter({ binaryPath: cli.path }).runTurn(request({ pin }), { onDelta: (d) => (streamed += d) });
    expect([res.text, streamed]).toEqual(["First.\n\nSecond.", "First.\n\nSecond."]);
  });

  it.each([
    ["one at the end", 'Done.\n\n::browser-complete{id="1" note="a } b"}', "Done."],
    ["two on a line, then more text", '::git-stage{cwd="/x"} ::git-commit{cwd="/x"}\nCommitted.', "Committed."],
    ["one between paragraphs", "One.\n::done{}\nTwo.", "One.\n\nTwo."],
    ["code and text that only look like one", "```css\n::done{}\n```\n::before{ content: 'x' }\n::std::move(a)\nsee ::done{} here", undefined],
  ])("leaves out lines meant for Codex's own app: %s", async (_name, text, want = text) => {
    for (const size of [1, 7, text.length]) {
      const pieces = text.match(new RegExp(`[^]{1,${size}}`, "g"))!;
      const cli = fake(`for (const delta of ${JSON.stringify(pieces)}) note("item/agentMessage/delta", { itemId: "i", delta }); end();`);
      let streamed = "";
      const res = await new CodexAppServerAdapter({ binaryPath: cli.path }).runTurn(request({ pin }), { onDelta: (d) => (streamed += d) });
      expect(streamed.trim()).toBe(want);
      expect(res.text).toBe(streamed);
    }
    const whole = fake(`note("item/completed", { item: { type: "agentMessage", id: "i", text: ${JSON.stringify(text)} } }); end();`);
    expect((await new CodexAppServerAdapter({ binaryPath: whole.path }).runTurn(request({ pin }))).text.trim()).toBe(want);
  });

  it("asks again when Codex retries outside the sandbox and for any other command", async () => {
    const ask = (id: number, item: string, command: string, approvalId?: string) => `send({ id: ${id}, method: "item/commandExecution/requestApproval", params: { threadId: "th1", turnId: "tu1", itemId: "${item}", kind: "command", command: "${command}", cwd: process.cwd()${approvalId ? `, approvalId: "${approvalId}", reason: "command failed; retry without sandbox?"` : ""} } });`;
    const cli = fake(`globalThis.answered = (m) => { if (m.id === 91) { ${ask(92, "a", "make x", "r1")} } else if (m.id === 92) { ${ask(93, "a", "make y", "r2")} } else if (m.id === 93) { ${ask(94, "b", "make x", "r3")} } else end(); }; ${ask(91, "a", "make x")}`);
    const asked: string[] = [];
    await new CodexAppServerAdapter({ binaryPath: cli.path })
      .runTurn(request({ pin }), { onPermissionRequest: async (r) => (asked.push(r.detail.split("\n")[0]!), { approved: true, optionId: "allow_once" }) })
      .catch(() => undefined);
    // A sandboxed approval for `make x` must NEVER auto-approve an unsandboxed escalation retry.
    expect(asked).toEqual(["make x", "make x", "make y", "make x"]);
    expect(cli.log().filter((m) => m.result?.decision).map((m) => m.result!.decision)).toEqual(["accept", "accept", "accept", "accept"]);
  });
});
