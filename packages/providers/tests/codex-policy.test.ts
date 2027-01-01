import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createModelPin, type PermissionMode } from "@dranz-oss/protocol";
import { CodexAppServerAdapter } from "@dranz-oss/providers";
import { checkWallAvailability } from "../src/wall.js";

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true }); });

/** A Codex that refuses the policy "untrusted" with these words, and writes down every policy it was started with. */
function codexThatSays(refusal: string) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dranz-policy-"));
  dirs.push(dir);
  const script = path.join(dir, "codex.mjs"), log = path.join(dir, "policies.txt");
  fs.writeFileSync(log, "");
  fs.writeFileSync(script, `#!/usr/bin/env node
import fs from "node:fs";
import readline from "node:readline";
const out = (o) => console.log(JSON.stringify({ jsonrpc: "2.0", ...o }));
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.method === "initialize") out({ id: msg.id, result: {} });
  if (msg.method === "config/read") out({ id: msg.id, result: { config: {} } });
  if (msg.method === "thread/start") {
    fs.appendFileSync(${JSON.stringify(log)}, msg.params.approvalPolicy + "\\n");
    if (msg.params.approvalPolicy === "untrusted") out({ id: msg.id, error: { code: -32602, message: ${JSON.stringify(refusal)} } });
    else out({ id: msg.id, result: { thread: { id: "th1" } } });
  }
  if (msg.method === "turn/start") {
    out({ id: msg.id, result: { turn: { id: "tu1" } } });
    out({ method: "item/agentMessage/delta", params: { threadId: "th1", turnId: "tu1", itemId: "m1", delta: "Done." } });
    out({ method: "turn/completed", params: { threadId: "th1", turnId: "tu1", turn: { id: "tu1", status: "completed" } } });
  }
});
`, { mode: 0o755 });
  const run = (permissionMode: PermissionMode) =>
    new CodexAppServerAdapter({ binaryPath: script, args: [], idleTimeoutMs: 5_000 }).runTurn({
      threadId: "t", projectId: "p", projectPath: dir, branch: "main", pin: createModelPin("codex", "m"), prompt: "Go", permissionMode, privacyTier: "team_subscriptions",
    });
  return { run, policies: () => fs.readFileSync(log, "utf8").trim().split("\n") };
}

describe.skipIf(!(await checkWallAvailability()).available)("a Codex that does not take the policy that makes it ask", () => {
  it("is not started in Ask first", async () => {
    const { run, policies } = codexThatSays("unknown variant untrusted for approvalPolicy");
    await expect(run("ask")).rejects.toThrow("can't be made to ask before it acts");
    expect(policies()).toEqual(["untrusted"]);
  });

  it("goes on in a mode where commands may run without a question", async () => {
    const { run, policies } = codexThatSays("unknown variant untrusted for approvalPolicy");
    expect((await run("scoped_auto")).text).toBe("Done.");
    expect(policies()).toEqual(["untrusted", "on-request"]);
  });

  it.each(["Invalid request: the model does not exist", "invalid params"])("does not get a looser policy because of another error: %s", async (words) => {
    const { run, policies } = codexThatSays(words);
    await expect(run("full_auto")).rejects.toThrow();
    expect(policies()).toEqual(["untrusted"]);
  });
});
