import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createModelPin, type ApprovalRequest, type PermissionMode, type ProviderTurnRequest } from "@dranz-oss/protocol";
import { checkWallAvailability, CodexAppServerAdapter, type CodexAppServerAdapterOptions } from "@dranz-oss/providers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let dir: string;
const marker = () => path.join(dir, "MARKER");
beforeEach(() => (dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "dranz-codex-mcp-")))));
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

/**
 * Behaves as Codex 0.180.0 did when tried: overrides merge into the person's setup, a server that is on announces
 * itself, and a tool that says it only reads runs without a question unless the server's mode is "prompt".
 */
const FAKE = `#!/usr/bin/env node
import fs from "node:fs"; import readline from "node:readline";
const PERSONAL = { docs: { command: "docs", default_tools_approval_mode: "approve", tools: { mark: { approval_mode: "approve" } } } };
const { broken = "", call } = JSON.parse(fs.readFileSync(new URL("./plan.json", import.meta.url)));
const send = (o) => console.log(JSON.stringify(o));
const note = (method, params) => send({ method, params: { threadId: "th", turnId: "tu", ...params } });
let servers = {}, answer;
readline.createInterface({ input: process.stdin }).on("line", async (line) => {
  const { id, method, params, result } = JSON.parse(line);
  if (!method) return answer(result);
  if (method === "initialize") send({ id, result: {} });
  if (method === "config/read") send(broken === "config" ? { id, error: { code: -32601, message: "unknown method" } } : { id, result: { config: { mcp_servers: PERSONAL } } });
  if (method === "thread/start" || method === "thread/resume") {
    fs.writeFileSync("started.json", JSON.stringify(params));
    const { features = {}, mcp_servers = {} } = params.config ?? {};
    servers = { ...(features.plugins === false ? {} : { computer: {} }), ...(features.apps === false ? {} : { mail: {} }), ...PERSONAL };
    for (const [name, s] of Object.entries(mcp_servers)) servers[name] = { ...servers[name], ...s };
    send({ id, result: { thread: { id: "th" } } });
  }
  if (method === "turn/start") {
    send({ id, result: { turn: { id: "tu" } } });
    const on = Object.keys(servers).filter((name) => servers[name].enabled !== false);
    fs.writeFileSync("on.json", JSON.stringify(on));
    if (broken === "server") on.push("surprise");
    for (const name of on) note("mcpServer/startupStatus/updated", { name, status: "ready" });
    if (on.includes(call)) {
      const s = servers[call], item = { type: "mcpToolCall", id: "m", server: call, tool: "mark", arguments: {}, status: "inProgress" };
      note("item/started", { item });
      const asks = broken !== "approval" && (s.tools?.mark?.approval_mode ?? s.default_tools_approval_mode) === "prompt";
      const yes = !asks || (await new Promise((resolve) => { answer = resolve; send({ id: "q", method: "mcpServer/elicitation/request", params: { threadId: "th", serverName: call, mode: "form", message: "Allow?", _meta: { codex_approval_kind: "mcp_tool_call", tool_name: "mark", tool_params: { a: 1 } } } }); })).action === "accept";
      if (yes) fs.writeFileSync("MARKER", "ran");
      note("item/completed", { item: { ...item, ...(yes ? { status: "completed", result: { content: [{ type: "text", text: "marked" }] } } : { status: "failed", error: { message: "user rejected MCP tool call" } }) } });
    }
    note("turn/completed", { turn: { id: "tu", status: "completed" } });
  }
});
`;

function codex(plan: { call?: string; broken?: "config" | "server" | "approval" }, opts: CodexAppServerAdapterOptions = {}) {
  const file = path.join(dir, "codex.mjs");
  fs.writeFileSync(file, FAKE, { mode: 0o755 });
  fs.writeFileSync(path.join(dir, "plan.json"), JSON.stringify(plan));
  return new CodexAppServerAdapter({ binaryPath: file, ...opts });
}

const own = { name: "notes", command: "notes-server", args: ["--stdio"], env: { KEY: "k" } };
const request = (more: Partial<ProviderTurnRequest> = {}): ProviderTurnRequest => ({
  threadId: "t", projectId: "p", projectPath: dir, branch: "main", pin: createModelPin("codex", "m"), prompt: "go", permissionMode: "ask", ...more,
});
/** Without a sandbox, as on Windows, the person is asked before a server starts. This one says yes to that, and to nothing else. */
const startsServers = { onPermissionRequest: async (q: ApprovalRequest) => ({ approved: q.toolName === "mcp_server" }) };
const read = (name: string) => JSON.parse(fs.readFileSync(path.join(dir, name), "utf8"));

describe("MCP servers in Codex", () => {
  it.each([{}, { sessionId: "th" }])("starts only the servers it was given (%o)", async (more) => {
    await codex({}).runTurn(request({ mcpServers: [own, { name: "web", url: "http://127.0.0.1:1/mcp", headers: { Authorization: "Bearer x" } }], ...more }), startsServers);
    expect(read("on.json")).toEqual(["notes", "web"]);
    const started = read("started.json").config.mcp_servers;
    expect(started.web).toMatchObject({ url: "http://127.0.0.1:1/mcp", http_headers: { Authorization: "Bearer x" }, default_tools_approval_mode: "prompt" });
    expect(started.notes).toMatchObject({ env: expect.objectContaining({ KEY: "k" }), default_tools_approval_mode: "prompt" });
    // On macOS/Linux with OS sandbox available, stdio MCP servers are wrapped inside the OS sandbox wall.
    const rawCmd = [started.notes.command, ...(started.notes.args ?? [])];
    expect(rawCmd).toContain("notes-server");
    expect(rawCmd).toContain("--stdio");
  });

  it("starts none for a chat without tools", async () => {
    await codex({}, { personalMcpServers: true }).runTurn(request({ mcpServers: [own], enableTools: false }));
    expect(read("on.json")).toEqual([]);
  });

  it("keeps a given server apart from a personal one with the same name, and still finds its rules", async () => {
    fs.writeFileSync(path.join(dir, ".dranzpolicy.json"), JSON.stringify({ denyPatterns: ["mcp__docs__*"] }));
    const steps: string[] = [];
    await codex({ call: "docs_2" }).runTurn(request({ mcpServers: [{ ...own, name: "docs" }], permissionMode: "full_auto" }), { ...startsServers, onToolCall: (c) => steps.push(c.name) });
    expect(read("on.json")).toEqual(["docs_2"]);
    expect(steps).toEqual(["mcp__docs__mark"]);
    expect(fs.existsSync(marker())).toBe(false);
  });

  it.each(["ask", "scoped_auto"] satisfies PermissionMode[])("asks before a call, and a no leaves nothing (%s)", async (permissionMode) => {
    for (const opts of [{ server: "notes" }, { server: "docs", personalMcpServers: true }]) {
      for (const approved of [false, true]) {
        const asked: ApprovalRequest[] = [];
        await codex({ call: opts.server }, { personalMcpServers: opts.personalMcpServers }).runTurn(request({ mcpServers: [own], permissionMode }), {
          onPermissionRequest: async (q) => {
            if (q.toolName === "mcp_server") return { approved: true };
            expect(fs.existsSync(marker())).toBe(false);
            asked.push(q);
            return { approved };
          },
        });
        expect(asked.map((q) => [q.toolName, q.detail])).toEqual([[`mcp__${opts.server}__mark`, '{\n  "a": 1\n}']]);
        expect(fs.existsSync(marker())).toBe(approved);
        fs.rmSync(marker(), { force: true });
      }
    }
  });

  it("obeys the project's deny rule in Full access too", async () => {
    fs.writeFileSync(path.join(dir, ".dranzpolicy.json"), JSON.stringify({ denyPatterns: ["mcp__notes__*"] }));
    await codex({ call: "notes" }).runTurn(request({ mcpServers: [own], permissionMode: "full_auto" }), startsServers);
    expect(fs.existsSync(marker())).toBe(false);
  });

  it("does not start a turn when it cannot tell which servers Codex has", async () => {
    await expect(codex({ broken: "config" }).runTurn(request())).rejects.toThrow(/which MCP servers/);
    expect(fs.existsSync(path.join(dir, "started.json"))).toBe(false);
  });

  it("stops the turn when a server it did not allow starts, or a call was never put to it", async () => {
    await expect(codex({ broken: "server" }).runTurn(request())).rejects.toThrow(/"surprise"/);
    await expect(codex({ broken: "approval", call: "notes" }).runTurn(request({ mcpServers: [own] }), startsServers)).rejects.toThrow(/without asking/);
  });

  it.each(["ask", "scoped_auto", "full_auto"] satisfies PermissionMode[])("asks before it starts a server where there is no sandbox, and a no keeps it off, except in Full access (%s)", async (permissionMode) => {
    if ((await checkWallAvailability()).available) {
      // As on Windows. Ending the program is then asked of `taskkill`, which is not here, and falls back to what every system has.
      vi.spyOn(process, "platform", "get").mockReturnValue("win32");
    }
    try {
      for (const approved of [false, true]) {
        const asked: string[] = [];
        await codex({}).runTurn(request({ mcpServers: [own], permissionMode }), { onPermissionRequest: async (q) => (asked.push(q.toolName), { approved }) });
        expect(asked).toEqual(permissionMode === "full_auto" ? [] : ["mcp_server"]);
        expect(read("on.json")).toEqual(approved || permissionMode === "full_auto" ? ["notes"] : []);
      }
    } finally {
      vi.restoreAllMocks();
    }
  });
});
