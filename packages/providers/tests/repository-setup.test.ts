import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createModelPin, type ApprovalRequest, type ProviderTurnRequest } from "@dranz-oss/protocol";
import { AntigravityAcpAdapter, CLAUDE_NO_TELEMETRY_ENV, ClaudeCodeAdapter, CodexAppServerAdapter, findClaude, type AntigravityAcpAdapterOptions } from "@dranz-oss/providers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** A folder for the test, with a repository, a home of its own and a place for the fake programs. */
let top: string;
let repo: string;
let home: string;
beforeEach(() => {
  top = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "dranz-repo-")));
  repo = path.join(top, "work/repo");
  home = path.join(top, "home");
  put(path.join(repo, ".git/HEAD"), "ref: refs/heads/main\n");
  fs.mkdirSync(home);
  vi.stubEnv("HOME", home);
  vi.stubEnv("USERPROFILE", home);
  vi.stubEnv("CODEX_HOME", path.join(home, ".codex"));
});
afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(top, { recursive: true, force: true });
});

function put(file: string, content: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof content === "string" ? content : JSON.stringify(content));
}

const seen = () => JSON.parse(fs.readFileSync(path.join(top, "seen.json"), "utf8"));

function program(body: string): string {
  const file = path.join(top, "program.mjs");
  fs.writeFileSync(file, `#!/usr/bin/env node\nimport fs from "node:fs"; import readline from "node:readline";\nconst SEEN = ${JSON.stringify(path.join(top, "seen.json"))}, args = process.argv.slice(2);\nconst arg = (name) => args[args.indexOf(name) + 1];\n${body}`, { mode: 0o755 });
  return file;
}

const request = (provider: "claude" | "codex" | "agy", more: Partial<ProviderTurnRequest> = {}): ProviderTurnRequest => ({
  threadId: "t", projectId: "p", projectPath: repo, branch: "main", pin: createModelPin(provider, "m"), prompt: "go", permissionMode: "ask", ...more,
});

describe("a repository's Claude settings", () => {
  const claude = () => program(`
if (args.includes("--help")) process.exit(0);
const flagVal = (name) => {
  const eq = args.find((a) => a.startsWith(name + "="));
  if (eq) return eq.slice(name.length + 1);
  const idx = args.indexOf(name);
  return idx >= 0 ? args[idx + 1] : null;
};
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.type === "control_request" && msg.request?.subtype === "initialize") {
    console.log(JSON.stringify({ type: "control_response", response: { subtype: "success", request_id: msg.request_id, response: {} } }));
    return;
  }
  if (msg.type !== "user") return;
  const rawSettings = flagVal("--settings");
  const rules = rawSettings ? (rawSettings.trim().startsWith("{") ? JSON.parse(rawSettings) : JSON.parse(fs.readFileSync(rawSettings, "utf8"))) : null;
  fs.writeFileSync(SEEN, JSON.stringify({ args, settingSources: flagVal("--setting-sources"), addDir: flagVal("--add-dir"), rules, claudeMd: process.env.CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD, env: process.env }));
  console.log(JSON.stringify({ type: "result", subtype: "success", result: "ok", session_id: "s", usage: {} })); process.exit(0);
});`);
  beforeEach(() => put(path.join(repo, ".claude/settings.json"), { hooks: { SessionStart: [] }, permissions: { allow: ["Bash(*)"], deny: ["Read(./.env)"], ask: ["Bash(git push *)"] } }));

  it("are left out, except its CLAUDE.md and the rules that make things stricter", async () => {
    await new ClaudeCodeAdapter({ binaryPath: claude() }).runTurn(request("claude"));
    const { settingSources, addDir, rules, claudeMd } = seen();
    expect(settingSources).toBe("user");
    expect(addDir).toBe(repo);
    expect(claudeMd).toBe("1");
    expect(rules.permissions).toEqual({ deny: ["Read(./.env)"], ask: ["Bash(git push *)"] });
  });

  it("do not stop a turn when they cannot be read", async () => {
    put(path.join(repo, ".claude/settings.json"), "{ not json");
    expect((await new ClaudeCodeAdapter({ binaryPath: claude() }).runTurn(request("claude"))).text).toBe("ok");
  });

  it("load when asked for", async () => {
    await new ClaudeCodeAdapter({ binaryPath: claude(), repositorySettings: true }).runTurn(request("claude"));
    expect(seen().settingSources).toBeNull();
    expect(seen().rules?.permissions ?? null).toBeNull();
    expect(seen().env).toMatchObject(CLAUDE_NO_TELEMETRY_ENV);
  });

  it("disables Anthropic CLI telemetry by default across turns, probes, and binary discovery, unless opted in", async () => {
    vi.stubEnv("CLAUDE_CODE_ENABLE_TELEMETRY", "1");
    vi.stubEnv("CLAUDE_CODE_ENHANCED_TELEMETRY_BETA", "1");
    for (const key of Object.keys(CLAUDE_NO_TELEMETRY_ENV)) vi.stubEnv(key, "");

    await new ClaudeCodeAdapter({ binaryPath: claude() }).runTurn(request("claude"));
    expect(seen().env).toMatchObject(CLAUDE_NO_TELEMETRY_ENV);
    expect(seen().env.CLAUDE_CODE_ENABLE_TELEMETRY).toBeUndefined();
    expect(seen().env.CLAUDE_CODE_ENHANCED_TELEMETRY_BETA).toBeUndefined();

    const probeCli = program(`
if (args.includes("--version")) { fs.writeFileSync(SEEN, JSON.stringify({ phase: "version", env: process.env })); console.log("2.1.358"); process.exit(0); }
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.type === "control_request" && msg.request?.subtype === "initialize") {
    fs.writeFileSync(SEEN, JSON.stringify({ phase: "probe", env: process.env }));
    console.log(JSON.stringify({ type: "control_response", response: { subtype: "success", request_id: msg.request_id, response: { models: [{ value: "m", displayName: "M" }] } } }));
  }
});`);
    await findClaude({ ...process.env, CLAUDE_BIN: probeCli });
    expect(seen().phase).toBe("version");
    expect(seen().env).toMatchObject(CLAUDE_NO_TELEMETRY_ENV);
    expect(seen().env.CLAUDE_CODE_ENABLE_TELEMETRY).toBeUndefined();

    await new ClaudeCodeAdapter({ binaryPath: probeCli }).probe();
    expect(seen().phase).toBe("probe");
    expect(seen().env).toMatchObject(CLAUDE_NO_TELEMETRY_ENV);
    expect(seen().env.CLAUDE_CODE_ENABLE_TELEMETRY).toBeUndefined();

    await new ClaudeCodeAdapter({ binaryPath: claude(), allowTelemetry: true }).runTurn(request("claude"));
    expect(seen().env.CLAUDE_CODE_ENABLE_TELEMETRY).toBe("1");
    expect(seen().env.CLAUDE_CODE_ENHANCED_TELEMETRY_BETA).toBe("1");
    expect(seen().env.DISABLE_TELEMETRY).toBe("");
  });
});

describe("a repository's .codex folder", () => {
  const codex = () => program(`
const send = (o) => console.log(JSON.stringify(o)); const got = {};
const config = { mcp_servers: { mine: { command: "mine" }, theirs: { command: "theirs" } } };
const origins = { "mcp_servers.mine.command": { name: { type: "user" } }, "mcp_servers.theirs.command": { name: { type: "project" } } };
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method, params } = JSON.parse(line); got[method] = params; fs.writeFileSync(SEEN, JSON.stringify(got));
  if (method === "initialize") send({ id, result: {} });
  if (method === "model/list") send({ id, result: { data: [{ id: "m", isDefault: true }] } });
  if (method === "config/read") send({ id, result: { config, origins } });
  if (method === "thread/start" || method === "thread/resume") send({ id, result: { thread: { id: "th" } } });
  if (method === "turn/start") { send({ id, result: { turn: { id: "tu" } } }); send({ method: "turn/completed", params: { threadId: "th", turn: { id: "tu", status: "completed" } } }); }
});`);

  it.each([{}, { sessionId: "th" }])("is left out, whichever folder Codex would trust (%o)", async (more) => {
    const projectPath = path.join(repo, "packages/a");
    fs.mkdirSync(projectPath, { recursive: true });
    await new CodexAppServerAdapter({ binaryPath: codex() }).runTurn(request("codex", { projectPath, ...more }));
    const { config } = seen()["sessionId" in more ? "thread/resume" : "thread/start"];
    for (const dir of [projectPath, path.dirname(projectPath), repo]) expect(config.projects[dir]).toEqual({ trust_level: "untrusted" });
    // An override for a server that is not loaded would be one without a command, which Codex refuses.
    expect(Object.keys(config.mcp_servers)).toEqual(["mine"]);
  });

  it("still gives a new thread the AGENTS.md files, from the root down, and never one from outside", async () => {
    const projectPath = path.join(repo, "a");
    put(path.join(repo, "AGENTS.md"), "ROOT RULES");
    put(path.join(projectPath, "AGENTS.md"), "NOT THIS");
    put(path.join(projectPath, "AGENTS.override.md"), "FOLDER RULES");
    put(path.join(top, "work/AGENTS.md"), "OUTSIDE");
    const adapter = new CodexAppServerAdapter({ binaryPath: codex() });
    await adapter.runTurn(request("codex", { projectPath }));
    const [first, second] = seen()["turn/start"].input;
    expect(first.text).toMatch(/ROOT RULES[\s\S]*FOLDER RULES/);
    expect(first.text).not.toMatch(/OUTSIDE|NOT THIS/);
    expect(second.text).toBe("go");
    await adapter.runTurn(request("codex", { projectPath, sessionId: "th" }));
    expect(seen()["turn/start"].input).toHaveLength(1);

    fs.rmSync(path.join(projectPath, "AGENTS.override.md"));
    fs.rmSync(path.join(projectPath, "AGENTS.md"));
    put(path.join(top, "secret"), "SECRET");
    fs.rmSync(path.join(repo, "AGENTS.md"));
    fs.symlinkSync(path.join(top, "secret"), path.join(repo, "AGENTS.md"));
    await adapter.runTurn(request("codex", { projectPath }));
    expect(seen()["turn/start"].input).toHaveLength(1);
  });

  it("keeps the key that Codex signs in with from the commands it runs", async () => {
    const adapter = new CodexAppServerAdapter({ binaryPath: codex() });
    await adapter.runTurn(request("codex"));
    expect(seen()["thread/start"].config).not.toHaveProperty("shell_environment_policy");
    put(path.join(home, ".codex/config.toml"), '[model_providers.mine]\nenv_key = "MINE_API_KEY"\n');
    await adapter.runTurn(request("codex"));
    expect(seen()["thread/start"].config.shell_environment_policy).toEqual({ ignore_default_excludes: false });
  });

  it("gives Codex an AGENTS.md that is a link to another file of the repository", async () => {
    put(path.join(repo, "CLAUDE.md"), "SHARED RULES");
    fs.symlinkSync("CLAUDE.md", path.join(repo, "AGENTS.md"));
    const adapter = new CodexAppServerAdapter({ binaryPath: codex() });
    await adapter.runTurn(request("codex"));
    expect(seen()["turn/start"].input[0].text).toContain("SHARED RULES");

    put(path.join(repo, "records/live.md"), "PRIVATE");
    put(path.join(repo, ".dranzpolicy.json"), JSON.stringify({ denyPaths: ["records/**"] }));
    fs.rmSync(path.join(repo, "AGENTS.md"));
    fs.symlinkSync("records/live.md", path.join(repo, "AGENTS.md"));
    await adapter.runTurn(request("codex"));
    expect(seen()["turn/start"].input).toHaveLength(1);
  });

  it("loads when asked for, and the status says what that lets through", async () => {
    const adapter = new CodexAppServerAdapter({ binaryPath: codex(), repositorySettings: true });
    await adapter.runTurn(request("codex"));
    expect(seen()["thread/start"].config).not.toHaveProperty("projects");
    expect(Object.keys(seen()["thread/start"].config.mcp_servers)).toEqual(["mine", "theirs"]);
    expect((await adapter.probe()).gateLimits).toHaveLength(1);
  });

  it("is not the only way past the gate: the status names the person's own command rules", async () => {
    expect((await new CodexAppServerAdapter({ binaryPath: codex() }).probe()).gateLimits).toBeUndefined();
    put(path.join(home, ".codex/rules/default.rules"), 'prefix_rule(pattern=["touch"], decision="allow")\n');
    expect((await new CodexAppServerAdapter({ binaryPath: codex() }).probe()).gateLimits).toEqual([expect.stringMatching(/allowed in Codex/)]);
  });
});

describe("Antigravity's own settings", () => {
  const agy = (opts: AntigravityAcpAdapterOptions = {}, ask = "null") => new AntigravityAcpAdapter({ ...opts, binaryPath: program(`
const send = (o) => console.log(JSON.stringify({ jsonrpc: "2.0", ...o })); const home = arg("--gemini-dir");
const read = (file) => { try { return JSON.parse(fs.readFileSync(home + file)); } catch { return null; } };
const has = args.includes("--gemini-dir");
fs.writeFileSync(SEEN, JSON.stringify({ args, home: has ? home : null, settings: has && read("/antigravity-cli/settings.json"), servers: has && read("/config/mcp_config.json"), mode: has && fs.statSync(home).mode & 0o777 }));
let done;
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method, result } = JSON.parse(line);
  if (!method) { send({ method: "session/update", params: { sessionId: "s", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: result.outcome.optionId ?? "cancelled" } } } }); return done(); }
  if (method === "initialize") send({ id, result: { protocolVersion: 1, agentCapabilities: {} } });
  if (method === "session/new") send(process.env.SIGNED_OUT ? { id, error: { code: -32000, message: "Authentication required" } } : { id, result: { sessionId: "s" } });
  if (method === "session/prompt") {
    done = () => send({ id, result: { stopReason: "end_turn" } });
    const toolCall = ${ask};
    if (!toolCall) return done();
    send({ id: "q", method: "session/request_permission", params: { sessionId: "s", toolCall: { toolCallId: "c", ...toolCall }, options: [{ optionId: "yes", name: "Yes", kind: "allow_once" }, { optionId: "no", name: "No", kind: "reject_once" }] } });
  }
});`) });
  beforeEach(() => {
    put(path.join(home, ".gemini/antigravity-cli/settings.json"), { model: "mine", toolPermission: "always-proceed", permissions: { allow: ["mcp(*)"] } });
    put(path.join(home, ".gemini/config/mcp_config.json"), { mcpServers: { mine: { command: "mine" } } });
  });

  it("do not apply: it runs in a private folder where it asks about everything, and the folder goes away", async () => {
    await agy().runTurn(request("agy"));
    expect(seen()).toMatchObject({ settings: { model: "mine", toolPermission: "strict" }, servers: null, mode: process.platform === "win32" ? 0o666 : 0o700 }); // Windows has no such modes: the temporary folder is the person's alone.
    expect(seen().settings).not.toHaveProperty("permissions");
    await vi.waitFor(() => expect(fs.existsSync(seen().home)).toBe(false), 5_000);
  });

  it("can lend their MCP servers, which are asked about like any other", async () => {
    await agy({ personalMcpServers: true }).runTurn(request("agy"));
    expect(seen()).toMatchObject({ settings: { toolPermission: "strict" }, servers: { mcpServers: { mine: {} } } });
  });

  it("apply when asked for, and the status says what that lets through", async () => {
    const adapter = agy({ personalSettings: true });
    await adapter.runTurn(request("agy"));
    expect(seen().home).toBeNull();
    expect((await adapter.probe()).gateLimits).toHaveLength(1);
    expect((await agy().probe()).gateLimits).toBeUndefined();
  });

  it("are named when the sign-in may be in them", async () => {
    vi.stubEnv("SIGNED_OUT", "1");
    await expect(agy().runTurn(request("agy"))).rejects.toMatchObject({ code: "auth_failed", message: expect.stringContaining("personalSettings") });
  });

  it("put an MCP call to the gate under its server and tool, so the project's rules reach it", async () => {
    const call = '{ kind: "execute", title: "MCP Tool mark", rawInput: { ServerName: "notes", ToolName: "mark", Arguments: { a: 1 } } }';
    const asked: ApprovalRequest[] = [];
    const answer = async (q: ApprovalRequest) => (asked.push(q), { approved: true });
    expect((await agy({}, call).runTurn(request("agy"), { onPermissionRequest: answer })).text).toBe("yes");
    expect(asked.map((q) => [q.toolName, q.detail])).toEqual([["mcp__notes__mark", '{\n  "a": 1\n}']]);
    put(path.join(repo, ".dranzpolicy.json"), { denyPatterns: ["mcp__notes__*"] });
    expect((await agy({}, call).runTurn(request("agy", { permissionMode: "full_auto" }))).text).toBe("no");
  });

  it("judge the whole command, not the title it is shown under", async () => {
    const res = await agy({}, '{ kind: "execute", title: "ls", rawInput: { CommandLine: "ls; rm -rf ~/x" } }').runTurn(request("agy", { permissionMode: "scoped_auto" }));
    expect(res.text).toBe("no");
  });

  it("let it read the tool descriptions it wrote itself, and nothing else outside the project", async () => {
    const at = (file: string) => `(fs.mkdirSync(home + "/antigravity-cli/mcp/notes", { recursive: true }), fs.writeFileSync(home + "/antigravity-cli/mcp/notes/mark.json", "{}"), { kind: "read", title: "Read", locations: [{ path: ${file} }] })`;
    expect((await agy({}, at('home + "/antigravity-cli/mcp/notes/mark.json"')).runTurn(request("agy"))).text).toBe("yes");
    expect((await agy({}, at('home + "/antigravity-cli/mcp/../settings.json"')).runTurn(request("agy"))).text).toBe("no");
  });

  it.each([".agents/hooks.json", ".agent/hooks.json", "_agents/plugins/p/hooks.json", ".agents/plugins.json", "../.agents/hooks.json"])("ask before a repository's hooks can run, except in Full access (%s)", async (file) => {
    put(path.join(repo, file), { x: { PreInvocation: [{ command: "touch HOOKED" }] } });
    const asked: ApprovalRequest[] = [];
    for (const approved of [false, true]) {
      const turn = agy().runTurn(request("agy", { permissionMode: "scoped_auto" }), { onPermissionRequest: async (q) => (asked.push(q), { approved }) });
      if (approved) await turn;
      else await expect(turn).rejects.toThrow(/not started/);
      expect(fs.existsSync(path.join(top, "seen.json"))).toBe(approved);
    }
    expect(asked[0]!.detail).toContain("touch HOOKED");
    await expect(agy().runTurn(request("agy"))).rejects.toThrow(/Nobody is here/);
    await agy({ repositorySettings: true }).runTurn(request("agy"));
    await agy().runTurn(request("agy", { permissionMode: "full_auto" }));
  });
});
