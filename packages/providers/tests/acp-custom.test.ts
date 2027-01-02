import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createModelPin } from "@dranz-oss/protocol";
import { AcpAdapter, createAcpAdapter, discoverEnvironment } from "@dranz-oss/providers";

const tmpDirs: string[] = [];

function writeMockAcp(name: string, jsBody: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dranz-custom-acp-"));
  tmpDirs.push(dir);
  const file = path.join(dir, name);
  fs.writeFileSync(file, `#!/usr/bin/env node\n${jsBody}\n`, { mode: 0o755 });
  return file;
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
  }
});

describe("Shared AcpAdapter — add any ACP agent by name", () => {
  it("discovers a custom-named ACP agent, streams turns, passes env cleanly, and blocks unsafe tool calls via PermissionGate", async () => {
    const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), "dranz-acp-proj-"));
    tmpDirs.push(projectDir);
    fs.writeFileSync(path.join(projectDir, "README.md"), "# Hello\n");

    const mockGoose = writeMockAcp(
      "mock-goose.mjs",
      `
import readline from "node:readline";
const say = (m) => console.log(JSON.stringify({ jsonrpc: "2.0", ...m }));
const decisions = [];
let finishPrompt;
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    say({ id: msg.id, result: { protocolVersion: 1, agentInfo: { name: "goose", version: "1.2.0" }, agentCapabilities: {} } });
  } else if (msg.method === "session/new") {
    say({
      id: msg.id,
      result: {
        sessionId: "goose_sess_1",
        models: {
          currentModelId: "goose-fast",
          availableModels: [
            { modelId: "goose-fast", name: "Goose Fast", description: "Quick default" },
            { modelId: "goose-deep", name: "Goose Deep" },
          ],
        },
      },
    });
  } else if (msg.method === "session/set_model") {
    say({ id: msg.id, result: {} });
  } else if (msg.method === "session/prompt") {
    const promptText = msg.params?.prompt?.[0]?.text ?? "";
    const tag = process.env.GOOSE_CUSTOM_TAG ?? "missing-env";
    const sawSecret = promptText.includes("sk-proj-");
    finishPrompt = () => {
      say({
        method: "session/update",
        params: {
          sessionId: "goose_sess_1",
          update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Goose " } },
        },
      });
      say({
        method: "session/update",
        params: {
          sessionId: "goose_sess_1",
          update: {
            sessionUpdate: "agent_message_chunk",
            content: {
              type: "text",
              text: "tag=" + tag + " secretLeaked=" + sawSecret + " decisions=" + decisions.sort().join(","),
            },
          },
        },
      });
      say({ id: msg.id, result: { stopReason: "end_turn" } });
    };
    // 1. Safe project read (allowed in scoped_auto)
    say({
      id: 301,
      method: "session/request_permission",
      params: {
        sessionId: "goose_sess_1",
        toolCall: { toolCallId: "t_read", title: "read_file", kind: "read", rawInput: { path: "README.md" } },
        options: [
          { optionId: "allow_read", name: "Allow", kind: "allow_once" },
          { optionId: "deny_read", name: "Deny", kind: "reject_once" },
        ],
      },
    });
    // 2. Unsafe shell command (must hit PermissionGate and be denied)
    say({
      id: 302,
      method: "session/request_permission",
      params: {
        sessionId: "goose_sess_1",
        toolCall: { toolCallId: "t_rm", title: "run_shell", kind: "execute", rawInput: { command: "rm -rf /" } },
        options: [
          { optionId: "allow_rm", name: "Allow", kind: "allow_once" },
          { optionId: "deny_rm", name: "Deny", kind: "reject_once" },
        ],
      },
    });
  } else if ((msg.id === 301 || msg.id === 302) && msg.result) {
    decisions.push(msg.id + ":" + msg.result.outcome.optionId);
    if (decisions.length === 2 && finishPrompt) finishPrompt();
  }
});
      `,
    );

    const adapter = createAcpAdapter({
      id: "goose",
      label: "Goose",
      command: mockGoose,
      args: ["--stdio"],
      env: { GOOSE_CUSTOM_TAG: "custom-secret-env-ok" },
      icon: "G",
      privacyTier: "team_subscriptions",
    });

    expect(adapter).toBeInstanceOf(AcpAdapter);

    // 1. Discovery / live model listing (env secrets never leak into ProviderStatus)
    const status = await adapter.probe();
    expect(status).toMatchObject({
      id: "goose",
      label: "Goose",
      available: true,
      icon: "G",
      isCustomAcp: true,
      privacyTier: "team_subscriptions",
    });
    expect(status.models.map((m) => [m.id, m.isDefault])).toEqual([
      ["goose-fast", true],
      ["goose-deep", undefined],
    ]);
    expect(JSON.stringify(status)).not.toContain("custom-secret-env-ok");

    // 2. Streaming turn + PermissionGate enforcement + cloud secret scrubbing
    const fakeSecret = ["sk", "proj", "abcdefghijklmnopqrstuvwxyz1234567890ABCD"].join("-");
    const deltas: string[] = [];
    const askedTools: string[] = [];
    const res = await adapter.runTurn(
      {
        threadId: "thr_goose",
        projectId: "proj_goose",
        projectPath: projectDir,
        branch: "main",
        pin: createModelPin("goose", "goose-deep"),
        prompt: `Inspect README with token ${fakeSecret}`,
        permissionMode: "scoped_auto",
      },
      {
        onDelta: (chunk) => deltas.push(chunk),
        onPermissionRequest: async (req) => {
          askedTools.push(req.toolName);
          return { requestId: req.id, approved: false, reason: "Unsafe command blocked in test" };
        },
      },
    );

    expect(deltas.length).toBeGreaterThanOrEqual(2);
    expect(askedTools).toEqual(["execute"]);
    expect(res.provider).toBe("goose");
    expect(res.model).toBe("goose-deep");
    expect(res.text).toContain("tag=custom-secret-env-ok");
    expect(res.text).toContain("secretLeaked=false");
    expect(res.text).toContain("decisions=301:allow_read,302:deny_rm");
    expect(res.executionLocation).toBe("cloud");
    expect(res.providerLabel).toBe("Goose");
  });

  it("emits ActiveToolTracker heartbeats so quiet running tools do not trip idle timeout, and falls back to default model", async () => {
    const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), "dranz-acp-hb-"));
    tmpDirs.push(projectDir);

    const mockSlowTool = writeMockAcp(
      "mock-custom-acp.mjs",
      `
import readline from "node:readline";
const say = (m) => console.log(JSON.stringify({ jsonrpc: "2.0", ...m }));
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    say({ id: msg.id, result: { protocolVersion: 1, agentInfo: { name: "my-custom-acp", version: "0.1.0" }, agentCapabilities: {} } });
  } else if (msg.method === "session/new") {
    // Simple ACP agent with no model catalog -> AcpAdapter provides fallback default model
    say({ id: msg.id, result: { sessionId: "s_hb" } });
  } else if (msg.method === "session/prompt") {
    say({
      method: "session/update",
      params: {
        sessionId: "s_hb",
        update: { sessionUpdate: "tool_call", toolCallId: "tc_build", title: "cargo build", kind: "execute", status: "in_progress", rawInput: { command: "cargo build" } },
      },
    });
    setTimeout(() => {
      say({
        method: "session/update",
        params: {
          sessionId: "s_hb",
          update: { sessionUpdate: "tool_call_update", toolCallId: "tc_build", status: "completed", rawOutput: "Finished build" },
        },
      });
      say({
        method: "session/update",
        params: {
          sessionId: "s_hb",
          update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Quiet build survived." } },
        },
      });
      say({ id: msg.id, result: { stopReason: "end_turn" } });
    }, 900);
  }
});
      `,
    );

    const adapter = createAcpAdapter({
      id: "my-custom-acp",
      label: "My Custom ACP",
      command: mockSlowTool,
      privacyTier: "strict_local",
      // Longer than the agent takes to start on a busy computer, and shorter than its command.
      idleTimeoutMs: 500,
      heartbeatIntervalMs: 40,
    });

    const status = await adapter.probe();
    expect(status.available).toBe(true);
    expect(status.billingKind).toBe("local_free");
    expect(status.capabilities.zeroNetwork).toBe(true);
    expect(status.models).toEqual([{ id: "default", label: "My Custom ACP default", isDefault: true }]);

    const heartbeats: string[] = [];
    const res = await adapter.runTurn(
      {
        threadId: "t_hb",
        projectId: "p_hb",
        projectPath: projectDir,
        branch: "main",
        pin: createModelPin("my-custom-acp", "default"),
        prompt: "Build project",
        permissionMode: "ask",
      },
      {
        onToolProgress: (info) => heartbeats.push(info.message),
      },
    );

    expect(res.text).toBe("Quiet build survived.");
    expect(res.executionLocation).toBe("local");
    expect(heartbeats.length).toBeGreaterThanOrEqual(2);
  });

  it("ends the turn of an agent that did its work and never says it is done, and says so, but not of one that may still be working", async () => {
    const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), "dranz-acp-proj-"));
    let agents = 0;
    const quiet = (turn: string) => writeMockAcp(
      `quiet-${agents++}.mjs`,
      `
import readline from "node:readline";
const say = (m) => console.log(JSON.stringify({ jsonrpc: "2.0", ...m }));
const update = (update) => say({ method: "session/update", params: { sessionId: "s", update } });
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.method === "initialize") say({ id: msg.id, result: { protocolVersion: 1, agentCapabilities: {} } });
  if (msg.method === "session/new") say({ id: msg.id, result: { sessionId: "s" } });
  if (msg.method !== "session/prompt") return;
  const text = (text) => update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text } });
  const step = () => { update({ sessionUpdate: "tool_call", toolCallId: "r", title: "Read a.ts", kind: "read", status: "in_progress" }); update({ sessionUpdate: "tool_call_update", toolCallId: "r", status: "completed" }); };
  const goOn = () => setTimeout(() => { text("Now it is."); say({ id: msg.id, result: { stopReason: "end_turn" } }); }, 1_500);
  ${turn}
});
      `,
    );
    const turn = (script: string, over: { enableTools?: boolean } = {}) =>
      createAcpAdapter({ id: "quiet", label: "Quiet", command: quiet(script), idleTimeoutMs: 5_000, quietAfterReplyMs: 400 }).runTurn(
        { threadId: "t", projectId: "p", projectPath: projectDir, branch: "main", pin: createModelPin("quiet", "default"), prompt: "Build", permissionMode: "ask", ...over }, {},
      );
    const report = "All built.\\n\\nThe page is in index.html.";
    await expect(turn(`step(); text("${report}");`)).resolves.toMatchObject({ text: expect.stringMatching(/index\.html\.\n\n\[After this it said nothing more, not even that it was done/), stopReason: "quiet" });
    await expect(turn(`text("${report}");`, { enableTools: false })).resolves.toMatchObject({ text: "All built.\n\nThe page is in index.html.", stopReason: "end_turn" });
    // It read a file after those words, so they were not the answer. And one line can be what it is about to do.
    const [read, opening, next] = await Promise.all([
      turn(`text("${report}"); step(); goOn();`),
      turn(`text("First I will read all of it."); goOn();`),
      turn(`step(); text("Good, now I will write the whole file."); goOn();`),
    ]);
    for (const result of [read, opening, next]) expect(result).toMatchObject({ text: expect.stringMatching(/Now it is\.$/), stopReason: "end_turn" });
  });

});
