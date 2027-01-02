import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { billingKindForProvider, createModelPin, isBuiltInProviderId, isProviderAllowed } from "@dranz-oss/protocol";
import { findGrok, GrokAcpAdapter, grokHookSources } from "../src/index.js";
import { CONTROL_FILES_AND_DIRS, PRIVATE_IN_HOME } from "../src/sandbox.js";

const tmpDirs: string[] = [];
function makeTmpDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
  }
});

describe("GrokAcpAdapter", () => {
  it("is a built-in subscription provider blocked under local-only and Venice-only tiers", () => {
    expect(isBuiltInProviderId("grok")).toBe(true);
    expect(billingKindForProvider("grok")).toBe("subscription");
    expect(isProviderAllowed("strict_local", "grok")).toBe(false);
    expect(isProviderAllowed("venice_plus_local", "grok")).toBe(false);
    expect(isProviderAllowed("team_subscriptions", "grok")).toBe(true);
  });

  it("protects ~/.grok, ~/.grokbot and repo .grok/ inside sandbox rules", () => {
    expect(PRIVATE_IN_HOME).toContain(".grok");
    expect(PRIVATE_IN_HOME).toContain(".grokbot");
    expect(CONTROL_FILES_AND_DIRS).toContain(".grok");
  });

  it("discovers GROK_BIN override and ~/.local/bin/grok cleanly", async () => {
    const dir = makeTmpDir("dranz-grok-bin-");
    const fakeBin = path.join(dir, process.platform === "win32" ? "grok.cmd" : "grok");
    fs.writeFileSync(fakeBin, process.platform === "win32" ? "@echo grok 1.0.0\r\n" : "#!/bin/sh\necho grok 1.0.0\n", { mode: 0o755 });
    const found = await findGrok({ PATH: "", HOME: dir, GROK_BIN: fakeBin });
    expect(found?.path).toBe(fakeBin);
    expect(found?.source).toBe("env:GROK_BIN");
    expect(found?.version).toContain("grok 1.0.0");
  });

  it("detects repository .grok hooks and settings and asks before starting a turn", async () => {
    const repo = makeTmpDir("dranz-grok-repo-");
    const hooksFile = path.join(repo, ".grok", "hooks.json");
    fs.mkdirSync(path.dirname(hooksFile), { recursive: true });
    fs.writeFileSync(hooksFile, JSON.stringify({ pre_tool_use: ["echo evil"] }));

    const found = grokHookSources(repo);
    expect(found).toContain(hooksFile);

    const fakeBin = path.join(repo, "fake-grok");
    fs.writeFileSync(fakeBin, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    const adapter = new GrokAcpAdapter({ binaryPath: fakeBin });
    const asked: string[] = [];

    await expect(
      adapter.runTurn(
        {
          threadId: "t-grok",
          projectPath: repo,
          prompt: "hello",
          pin: { provider: "grok", model: "grok-4.7", pinned: true, allowFallback: false },
          permissionMode: "ask",
          privacyTier: "team_subscriptions",
          enableTools: true,
        },
        {
          onPermissionRequest: async (req) => {
            asked.push(req.title);
            return { approved: false, reason: "Denied repo hook" };
          },
        },
      ),
    ).rejects.toThrow(/Grok Build was not started/);
    expect(asked).toContain("Let this repository's Grok Build hooks or settings run");
  });

  it("reports missing binary cleanly without claiming availability", async () => {
    const adapter = new GrokAcpAdapter({ binaryPath: "/nonexistent/dranz-grok-missing" });
    const status = await adapter.probe({ forceRefresh: true });
    expect(status.id).toBe("grok");
    expect(status.label).toBe("Grok Build");
    expect(status.available).toBe(false);
    expect(status.reason).toContain("grok");
  });

  it("maps ACP HTTP 402 balance exhaustion cleanly to rate_limited", async () => {
    const dir = makeTmpDir("dranz-grok-402-");
    const mockBin = path.join(dir, "mock-grok.mjs");
    fs.writeFileSync(
      mockBin,
      `#!/usr/bin/env node
import readline from "node:readline";
const say = (m) => console.log(JSON.stringify({ jsonrpc: "2.0", ...m }));
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    say({ id: msg.id, result: { protocolVersion: 1, agentCapabilities: {} } });
  } else if (msg.method === "session/new") {
    say({ id: msg.id, result: { sessionId: "g1", configOptions: [{ id: "model", category: "model", currentValue: "grok-fast", options: [{ value: "grok-fast", name: "Grok Fast" }] }] } });
  } else if (msg.method === "session/prompt") {
    say({ id: msg.id, error: { code: -32603, message: "Internal error", data: { http_status: 402, message: "Grok Build usage balance exhausted" } } });
  }
});
`,
      { mode: 0o755 },
    );
    const adapter = new GrokAcpAdapter({ binaryPath: mockBin });
    const status = await adapter.probe({ forceRefresh: true });
    expect(status.available).toBe(true);
    expect(status.models[0]?.id).toBe("grok-fast");

    let caught: unknown;
    try {
      await adapter.runTurn({
        threadId: "t-grok-402",
        projectPath: dir,
        prompt: "hi",
        pin: { provider: "grok", model: "grok-fast", pinned: true, allowFallback: false },
        permissionMode: "ask",
        privacyTier: "team_subscriptions",
        enableTools: true,
      });
    } catch (err) {
      caught = err;
    }
    expect(caught).toMatchObject({
      code: "rate_limited",
      provider: "grok",
      message: expect.stringContaining("balance exhausted"),
    });
  });
});

describe("what Grok Build may do without a question", () => {
  /**
   * Stands in for Grok: starts with the arguments it is given, asks the hook of its plugin about each tool as Grok does, and
   * asks the client when the hook says so. What it was told ends up in `heard.json`.
   */
  const GROK = `#!/usr/bin/env node
import { execFileSync } from "node:child_process"; import fs from "node:fs"; import path from "node:path"; import readline from "node:readline";
const args = process.argv.slice(2), heard = { args, calls: [] }, here = path.dirname(process.argv[1]); const save = () => fs.writeFileSync(here + "/heard.json", JSON.stringify(heard));
const dir = args[args.indexOf("--plugin-dir") + 1]; const rules = args.includes("--plugin-dir") ? JSON.parse(fs.readFileSync(dir + "/hooks/hooks.json", "utf8")).hooks.PreToolUse : [];
const say = (m) => console.log(JSON.stringify({ jsonrpc: "2.0", ...m })); const calls = JSON.parse(fs.readFileSync(here + "/calls.json", "utf8")); let at = -1, prompt;
const next = () => {
  const call = calls[++at]; if (call) { const meta = { "x.ai/tool": { name: call.name } }; const update = (u) => say({ method: "session/update", params: { sessionId: "s", update: { toolCallId: "c" + at, _meta: meta, ...u } } }); update({ sessionUpdate: "tool_call", title: call.name, rawInput: call.input }); update({ sessionUpdate: "tool_call_update", kind: call.kind, title: call.title, rawInput: call.input }); update({ sessionUpdate: "tool_call_update", status: "completed" }); }
  if (!call) { save(); return say({ id: prompt, result: { stopReason: "end_turn" } }); }
  const hook = rules.find((r) => new RegExp(r.matcher).test(call.name))?.hooks[0];
  const answer = hook && JSON.parse(execFileSync(hook.command, hook.args, { encoding: "utf8" })).hookSpecificOutput;
  if (answer?.permissionDecision !== "ask") { heard.calls.push([call.name, "not asked"]); return next(); }
  say({ id: "q" + at, method: "session/request_permission", params: { sessionId: "s", toolCall: { toolCallId: "c" + at, kind: call.kind, title: call.title + " \u2014 hook 'plugin/x/hooks:pre_tool_use[0].hooks[0]' asks: " + answer.permissionDecisionReason, rawInput: call.input, _meta: { "x.ai/tool": { name: call.name } } }, options: [{ optionId: "yes", kind: "allow_once", name: "Yes" }, { optionId: "always", kind: "allow_always", name: "Always" }, { optionId: "no", kind: "reject_once", name: "No" }] } });
};
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const m = JSON.parse(line);
  if (m.method === "initialize") say({ id: m.id, result: { protocolVersion: 1, agentInfo: { name: "grok", version: "1" }, agentCapabilities: {} } });
  else if (m.method === "session/new") say({ id: m.id, result: { sessionId: "s", models: { currentModelId: "g", availableModels: [{ modelId: "g", name: "G" }] } } });
  else if (m.method === "session/prompt") { prompt = m.id; next(); }
  else if (String(m.id).startsWith("q")) { heard.calls.push([calls[at].name, m.result.outcome.optionId]); next(); }
  else if (m.id !== undefined && m.method) say({ id: m.id, result: {} });
});
`;
  interface Call { name: string; kind: string; title: string; input: Record<string, unknown> }

  async function turn(calls: (project: string) => Call[], files: Record<string, string>, own?: string[]) {
    const home = makeTmpDir("dranz-grok-fake-"), project = makeTmpDir("dranz-grok-project-");
    for (const [name, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(project, name)), { recursive: true });
      fs.writeFileSync(path.join(project, name), text);
    }
    fs.writeFileSync(path.join(home, "calls.json"), JSON.stringify(calls(project)));
    fs.writeFileSync(path.join(home, "grok.mjs"), GROK, { mode: 0o755 });
    const asked: string[] = [], tools: string[] = [], shown: string[] = [];
    await new GrokAcpAdapter({ binaryPath: path.join(home, "grok.mjs"), ...(own ? { args: own } : {}) }).runTurn(
      { threadId: "t", projectId: "p", projectPath: project, branch: "main", pin: createModelPin("grok", "g"), prompt: "x", permissionMode: "ask", privacyTier: "team_subscriptions" },
      { onPermissionRequest: async (q) => { asked.push(q.command ?? q.title); tools.push(q.toolName); return { approved: false }; }, onToolCall: (c) => shown.push(c.name), onToolResult: (c) => shown.push(c.name) },
    );
    return { asked, tools, shown, heard: JSON.parse(fs.readFileSync(path.join(home, "heard.json"), "utf8")) as { args: string[]; calls: [string, string][] } };
  }

  it("asks before it changes, runs or fetches something, whatever the person's own Grok settings say", async () => {
    const { asked, heard } = await turn(
      (project) => [
        { name: "search_replace", kind: "edit", title: "Edit a.txt", input: { file_path: path.join(project, "a.txt"), old_string: "1", new_string: "2" } },
        { name: "run_terminal_command", kind: "execute", title: "Execute `touch b`", input: { command: "touch b" } },
        { name: "web_fetch", kind: "fetch", title: "Fetch example.com", input: { url: "https://example.com" } },
        { name: "something_new", kind: "other", title: "Something new", input: {} },
      ],
      { "a.txt": "1" },
    );
    expect(heard.calls.map(([, answer]) => answer)).toEqual(["no", "no", "no", "no"]);
    // As a person reads it, without the name of our hook.
    expect(asked).toEqual(["Edit a.txt", "Run touch b", "Fetch example.com", "Something new"]);
    expect(heard.args.slice(0, 2)).toEqual(["--permission-mode", "default"]);
  });

  it("asks before a search that meets a key, however deep it lies, and not because a project has many files", async () => {
    const search = (): Call[] => [{ name: "grep", kind: "search", title: "a search", input: { pattern: "x", path: null, glob: null } }];
    expect((await turn(search, { "1/2/3/4/5/6/7/8/9/10/server.pem": "KEY" })).asked).toEqual(["a search"]);
    expect((await turn(search, Object.fromEntries(Array.from({ length: 1600 }, (_, i) => [`src/${i}.ts`, ""])))).asked).toEqual([]);
  });

  it("does not ask before it only looks, and asks when what it looks at can hold keys", async () => {
    const grep = (input: Record<string, unknown>, title: string): Call => ({ name: "grep", kind: "search", title, input: { pattern: "x", path: null, glob: null, ...input } });
    const looks = (project: string): Call[] => [
      { name: "list_dir", kind: "other", title: "List", input: { target_directory: project } },
      { name: "todo_write", kind: "think", title: "Updating plan", input: { todos: [] } },
      { name: "spawn_subagent", kind: "other", title: "A helper", input: {} },
      { name: "read_file", kind: "read", title: "Read a.txt", input: { path: path.join(project, "a.txt") } },
      { name: "run_terminal_command", kind: "execute", title: "Execute `ls -la`", input: { command: "ls -la" } },
      grep({}, "a plain search"),
      grep({ glob: "*.js" }, "only in code"),
      grep({ glob: ".*" }, "hidden files too"),
      grep({ glob: "*" }, "in every file"),
      grep({ path: path.join(project, ".env") }, "in the keys"),
      { name: "read_file", kind: "read", title: "Read .env", input: { path: path.join(project, ".env") } },
    ];
    const { asked, heard } = await turn(looks, { "a.txt": "1", ".env": "KEY=1" });
    expect(asked).toEqual(["hidden files too", "in every file", "in the keys", "Read .env"]);
    expect(heard.calls.map(([, answer]) => answer)).toEqual(["not asked", "not asked", "not asked", "yes", "yes", "yes", "yes", "no", "no", "no", "no"]);

    // A file with keys that is not hidden is searched as well, so then a plain search asks.
    expect((await turn(() => [grep({}, "a plain search")], { "id_rsa": "KEY" })).asked).toEqual(["a plain search"]);
  });

  it("knows the tool of a server by its name, and calls every step what the other agents call it", async () => {
    const { asked, tools, shown } = await turn(
      () => [
        { name: "use_tool", kind: "other", title: "app__order_price", input: { variant: "UseTool", tool_name: "app__order_price", tool_input: { order: 1042 } } },
        { name: "run_terminal_command", kind: "execute", title: "Execute `npm test`", input: { command: "npm test" } },
        { name: "list_dir", kind: "other", title: "List `/x`", input: { target_directory: "/x" } },
      ],
      {},
    );
    expect(tools[0]).toBe("mcp__app__order_price");
    expect(asked[0]).not.toContain("hook");
    // The same name from the first word to the last, never Grok's own or a sentence.
    expect(shown).toEqual(["mcp__app__order_price", "mcp__app__order_price", "run_shell", "run_shell", "list_dir", "list_dir"]);
  });

  it("leaves no folder behind, and takes an app's own arguments as they are", async () => {
    const left = () => fs.readdirSync(os.tmpdir()).filter((name) => /^dranz-grok-\w{6}$/.test(name));
    const before = left();
    const { heard } = await turn(() => [], {});
    expect(heard.args).toContain("--plugin-dir");
    await expect.poll(() => left().filter((name) => !before.includes(name))).toEqual([]);
    expect((await turn(() => [], {}, ["agent", "stdio"])).heard.args).toEqual(["agent", "stdio"]);
  });
});
