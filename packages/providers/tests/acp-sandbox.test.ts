import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type ApprovalDecision, type PermissionMode } from "@dranz-oss/protocol";
import { AntigravityAcpAdapter, checkWallAvailability, GrokAcpAdapter } from "@dranz-oss/providers";

const { available } = await checkWallAvailability();
let dir: string, project: string, outside: string;
const HOME = process.env.HOME;

beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "dranz-acp-wall-")));
  project = path.join(dir, "repo");
  // Not in the temporary folder: the sandbox of Linux has one of its own.
  const cache = path.join(import.meta.dirname, "../node_modules/.cache");
  fs.mkdirSync(cache, { recursive: true });
  outside = fs.mkdtempSync(path.join(cache, "outside-"));
  fs.mkdirSync(project);
  execFileSync("git", ["init", "-q"], { cwd: project });
});
afterEach(() => {
  process.env.HOME = HOME;
  for (const made of [dir, outside]) fs.rmSync(made, { recursive: true, force: true });
});

interface Step { command: string; /** Goes to its client for the terminal. */ hands?: false; input?: Record<string, unknown> }

/** Runs each command as Grok does: asks, hands it to the client with a shell around it, and waits. `heard.json` holds what it was told. */
const AGENT = `#!/usr/bin/env node
import fs from "node:fs"; import path from "node:path"; import readline from "node:readline";
const args = process.argv.slice(2), here = path.dirname(process.argv[1]), heard = { results: [] };
const save = () => fs.writeFileSync(here + "/heard.json", JSON.stringify(heard));
const waiting = new Map(); let id = 100;
const say = (m) => console.log(JSON.stringify({ jsonrpc: "2.0", ...m }));
const ask = (method, params) => new Promise((done) => { waiting.set(++id, done); say({ id, method, params: { sessionId: "s", ...params } }); });
const update = (u) => say({ method: "session/update", params: { sessionId: "s", update: u } });
readline.createInterface({ input: process.stdin }).on("line", async (line) => {
  const m = JSON.parse(line);
  if (!m.method) return waiting.get(m.id)?.(m.result ?? { error: m.error });
  if (m.method === "initialize") {
    heard.terminal = m.params.clientCapabilities.terminal === true;
    const home = args.includes("--gemini-dir") && args[args.indexOf("--gemini-dir") + 1];
    if (home) heard.settings = JSON.parse(fs.readFileSync(home + "/antigravity-cli/settings.json", "utf8"));
    save();
    return say({ id: m.id, result: { protocolVersion: 1, agentCapabilities: {} } });
  }
  if (m.method === "session/new") return say({ id: m.id, result: { sessionId: "s" } });
  if (m.method !== "session/prompt") return;
  for (const [i, step] of JSON.parse(fs.readFileSync(here + "/steps.json", "utf8")).entries()) {
    const call = { toolCallId: "c" + i, title: step.command, kind: "execute", rawInput: { command: step.command, ...step.input }, _meta: { "x.ai/tool": { name: "run_terminal_command" } } };
    update({ sessionUpdate: "tool_call", ...call });
    const { outcome } = await ask("session/request_permission", { toolCall: call, options: [{ optionId: "yes", kind: "allow_once", name: "y" }, { optionId: "no", kind: "reject_once", name: "n" }] });
    if (outcome.optionId !== "yes") { heard.results.push("refused"); update({ sessionUpdate: "tool_call_update", toolCallId: call.toolCallId, status: "failed" }); continue; }
    if (heard.terminal && step.hands !== false) {
      const { terminalId } = await ask("terminal/create", { command: "/bin/bash -lc '" + step.command.replaceAll("'", "'\\\\''") + "'", env: [{ name: "GIVEN", value: "here" }] });
      const { exitCode } = await ask("terminal/wait_for_exit", { terminalId });
      const { output } = await ask("terminal/output", { terminalId });
      await ask("terminal/release", { terminalId });
      heard.results.push([exitCode, output]);
    }
    save();
    update({ sessionUpdate: "tool_call_update", toolCallId: call.toolCallId, status: "completed" });
  }
  save();
  update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Done." } });
  say({ id: m.id, result: { stopReason: "end_turn" } });
});
`;

class Agy extends AntigravityAcpAdapter {
  constructor(private readonly file: string, private readonly version: string) { super(); }
  protected override async resolveBinary() { return { path: this.file, version: this.version }; }
}

async function turn(steps: Step[], { agent = "grok", mode = "scoped_auto", answer = { approved: true } }: { agent?: string; mode?: PermissionMode; answer?: ApprovalDecision } = {}) {
  const file = path.join(dir, "agent.mjs");
  fs.writeFileSync(file, AGENT, { mode: 0o755 });
  fs.writeFileSync(path.join(dir, "steps.json"), JSON.stringify(steps));
  const adapter = agent === "grok" ? new GrokAcpAdapter({ binaryPath: file }) : new Agy(file, agent);
  const asked: string[] = [];
  const ended = await adapter.runTurn(
    { threadId: "t", projectId: "p", projectPath: project, branch: "main", pin: { provider: adapter.id, model: "", pinned: true, allowFallback: false }, prompt: "x", permissionMode: mode },
    { onPermissionRequest: async ({ title }) => { asked.push(title); return answer; } },
  ).then(({ text }) => text, (err: Error) => err.message);
  return { asked, ended, heard: JSON.parse(fs.readFileSync(path.join(dir, "heard.json"), "utf8")) as { terminal: boolean; settings?: { enableTerminalSandbox?: boolean; permissions?: { allow: string[]; deny: string[] } }; results: Array<"refused" | [number, string]> } };
}

const write = (file: string) => `node -e 'require("fs").writeFileSync(${JSON.stringify(file)}, "x")'`;

describe.skipIf(!available)("the commands of Grok in Auto", () => {
  it("run in the sandbox without a question, and can't get at what it protects", async () => {
    // Shut in the sandbox. A command must not complain about it.
    process.env.HOME = path.join(dir, "home");
    fs.mkdirSync(process.env.HOME);
    for (const file of [".bash_profile", ".bashrc", ".profile"]) fs.writeFileSync(path.join(process.env.HOME, file), "export FROM=home\n");
    const { asked, heard } = await turn([{ command: "for f in a b; do echo $f $GIVEN; done" }, { command: write("in.txt") }, { command: write(".git/hooks/post-commit") }]);
    expect(asked).toEqual([]);
    expect(heard.results.slice(0, 2)).toEqual([[0, "a here\nb here\n"], [0, ""]]);
    expect(fs.existsSync(path.join(project, "in.txt"))).toBe(true);
    expect(heard.results[2]).toEqual([1, expect.stringContaining("run exactly the same command again")]);
    expect(fs.existsSync(path.join(project, ".git/hooks/post-commit"))).toBe(false);
  });

  it("run outside of it once the person has said yes, and a command that it stopped can ask for that", async () => {
    const out = path.join(outside, "out.txt");
    const { asked, heard } = await turn([{ command: write(out) }, { command: write(out) }]);
    expect(asked).toEqual([expect.stringContaining("Run node -e")]);
    expect(heard.results.map((result) => result[0])).toEqual([1, 0]);
    expect(fs.existsSync(out)).toBe(true);
    const refused = await turn([{ command: write(`${out}2`) }, { command: write(`${out}2`) }], { answer: { approved: false } });
    expect(refused.heard.results[1]).toBe("refused");
    expect(fs.existsSync(`${out}2`)).toBe(false);
  });

  it("end the turn when one runs in some other way than through us", async () => {
    const { ended } = await turn([{ command: "echo a; echo b", hands: false }, { command: "echo c" }]);
    expect(ended).toContain("outside the sandbox without asking");
  });

  it("are left to Grok in the other modes", async () => {
    for (const mode of ["ask", "full_auto"] as const) expect((await turn([], { mode })).heard.terminal).toBe(false);
  });
});

describe.skipIf(process.platform !== "darwin" || !available)("the commands of Antigravity in Auto", () => {
  it("run in its own sandbox with our rules, and ask when they are to run outside of it", async () => {
    fs.writeFileSync(path.join(project, ".dranzpolicy.json"), JSON.stringify({ denyPaths: ["private"] }));
    fs.mkdirSync(path.join(project, "private"));
    const { asked, heard } = await turn([{ command: "for f in a b; do echo $f; done" }, { command: "echo a; echo b", input: { BypassSandbox: true } }], { agent: "1.6.7" });
    expect(asked).toEqual(["Run echo a; echo b"]);
    const { enableTerminalSandbox, permissions } = heard.settings!;
    expect(enableTerminalSandbox).toBe(true);
    expect(permissions!.allow).toEqual([`write_file(${project}/.git)`]);
    expect(permissions!.deny).toEqual(expect.arrayContaining([`write_file(${project}/.git/hooks)`, `write_file(${project}/.git/config)`, `read_file(${project}/private)`, `read_file(${os.homedir()}/.ssh)`]));
  });

  it("ask once when what the person said yes to needs to run outside after all", async () => {
    const command = "git push origin main", outside = { command, input: { BypassSandbox: true } };
    expect((await turn([{ command }, outside], { agent: "1.6.7" })).asked).toHaveLength(1);
    expect((await turn([{ command }, outside, outside], { agent: "1.6.7" })).asked).toHaveLength(2);
    expect((await turn([{ command }, outside], { agent: "1.6.7", answer: { approved: false } })).asked).toHaveLength(2);
  });

  it("ask as before with a version whose sandbox we have not seen, and in the other modes", async () => {
    const loop = [{ command: "for f in a b; do echo $f; done" }];
    const old = await turn(loop, { agent: "1.6.6" });
    expect([old.asked.length, old.heard.settings!.enableTerminalSandbox]).toEqual([1, undefined]);
    expect((await turn(loop, { agent: "1.6.7", mode: "ask" })).heard.settings!.enableTerminalSandbox).toBeUndefined();
  });
});
