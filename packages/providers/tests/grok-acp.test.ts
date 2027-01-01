import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { billingKindForProvider, isBuiltInProviderId, isProviderAllowed } from "@dranz-oss/protocol";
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
