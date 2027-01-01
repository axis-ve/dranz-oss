import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ApprovalRequest } from "@dranz-oss/protocol";
import { executeLocalTool, PermissionGate, ReplyText } from "@dranz-oss/providers";
import { describe, expect, it, vi } from "vitest";

const MB = 1024 * 1024;
const ctx = { threadId: "t", projectPath: os.tmpdir(), branch: "main", provider: "claude" as const, permissionMode: "ask" as const };

describe("what a person is asked to approve", () => {
  it("is all of it, or nothing", async () => {
    const seen: ApprovalRequest[] = [];
    const gate = new PermissionGate({ ...ctx, callbacks: { onPermissionRequest: async (r) => (seen.push(r), { approved: true }) } });
    const edit = (size: number) => gate.authorize({ toolName: "Edit", targetPaths: ["a.ts"], detail: "x".repeat(size) });
    expect((await edit(1.9 * MB)).allowed).toBe(true);
    expect(seen[0]!.detail).toHaveLength(Math.floor(1.9 * MB));
    expect(await edit(2.1 * MB)).toEqual({ allowed: false, reason: expect.stringMatching(/split it into smaller edits/i) });
    expect(await gate.authorize({ toolName: "shell", command: `node ${"x".repeat(2.1 * MB)}` })).toEqual({ allowed: false, reason: expect.stringMatching(/too long/) });
    expect(seen).toHaveLength(1);
  });

  it("shows the whole edit for models that use the built-in tools", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dranz-detail-"));
    let detail = "";
    const content = "line\n".repeat(20_000);
    await executeLocalTool({ ...ctx, projectPath: dir, callbacks: { onPermissionRequest: async (r) => ((detail = r.detail), { approved: false }) } }, "1", "write_file", { path: "a.txt", content });
    expect(JSON.parse(detail)).toEqual({ path: "a.txt", content });
    expect(fs.existsSync(path.join(dir, "a.txt"))).toBe(false);
    fs.rmSync(dir, { recursive: true });
  });
});

describe("a question names what will really run", () => {
  it("and not a `command` that the tool does not run", async () => {
    const asked: ApprovalRequest[] = [];
    const run = (tool: string, args: object) => executeLocalTool({ ...ctx, callbacks: { onPermissionRequest: async (r) => (asked.push(r), { approved: false }) } }, "1", tool, args);
    await run("write_file", { path: "new.txt", content: "x", command: "npm test" });
    await run("mcp__slack__post", { text: "hi", command: "pwd" });
    expect(asked.map((r) => [r.toolName, r.title, r.target])).toEqual([["write_file", "Write new.txt", "new.txt"], ["mcp__slack__post", "mcp__slack__post", undefined]]);
    expect(asked[0]!.detail).toContain('"content": "x"');
    const free = await executeLocalTool({ ...ctx, permissionMode: "ask", callbacks: {} }, "1", "write_file", { path: "new.txt", content: "x", command: "ls" });
    expect(free).toMatchObject({ ok: false, denied: true });
  });

  it("and writes out characters that would hide or move text", async () => {
    let asked: ApprovalRequest | undefined;
    const gate = new PermissionGate({ ...ctx, callbacks: { onPermissionRequest: async (r) => ((asked = r), { approved: false }) } });
    await gate.authorize({ toolName: "shell", command: "npm test\u202e\u00a0\r x", title: "Run the tests", detail: "Tests" });
    expect(asked).toMatchObject({ title: "Run npm test\\u{202e}\\u{a0}\\u{d} x", detail: "npm test\\u{202e}\\u{a0}\\u{d} x\n\nTests" });
  });
});

it("remembers the part of a line that needed asking", async () => {
  const offered: unknown[] = [];
  const gate = new PermissionGate({ ...ctx, callbacks: { onPermissionRequest: async (r) => (offered.push(r.grant), { approved: true, optionId: "allow_branch" }) } });
  expect((await gate.authorize({ toolName: "shell", command: "npm test 2>&1 | tail -n 12" })).allowed).toBe(true);
  expect((await gate.authorize({ toolName: "shell", command: "npm test 2>&1 | grep -c ok" })).allowed).toBe(true);
  expect((await gate.authorize({ toolName: "shell", command: "npm test && node x.js && node y.js" })).allowed).toBe(true);
  expect(offered).toEqual([
    { toolKind: "shell", scopePattern: "npm test" },
    { toolKind: "shell", scopePattern: "npm test && node x.js && node y.js" },
  ]);
});

it("a reply gets one blank line where a tool ran, whatever the model wrote around it", () => {
  const join = (...parts: string[]) => {
    const reply = new ReplyText(undefined);
    for (const p of parts) (reply.add(p), reply.pause());
    return reply.text;
  };
  expect(join("a", "b")).toBe("a\n\nb");
  expect(join("a\n", "b")).toBe("a\n\nb");
  expect(join("a\n\n", "b")).toBe("a\n\nb");
  expect(join("a", "\nb")).toBe("a\n\nb");
  expect(join("a", "", "b")).toBe("a\n\nb");
  expect(join("", "b")).toBe("b");
});

describe("a command that needs the internet", () => {
  const shell = { toolName: "run_shell", command: "npm install zod" };
  const sandboxed = { computer: { kind: "seatbelt" as const } };

  it("is asked about every time, also in Full Auto and after a yes for the branch", async () => {
    for (const permissionMode of ["ask", "scoped_auto", "full_auto"] as const) {
      const asked: ApprovalRequest[] = [];
      const gate = new PermissionGate({ ...ctx, permissionMode, callbacks: { onPermissionRequest: async (r) => (asked.push(r), { approved: true, optionId: r.options.at(-2)!.id }) } });
      if (permissionMode !== "full_auto") await gate.authorize(shell);
      const before = asked.length;
      for (let i = 0; i < 2; i++) expect(await gate.authorize({ ...shell, network: true })).toEqual({ allowed: true, asked: true });
      expect(asked.length - before).toBe(2);
      expect(asked.at(-1)).toMatchObject({ title: "Run npm install zod with internet access", reason: "This command can reach the internet." });
      expect(asked.at(-1)!.options.map((o) => o.kind)).toEqual(["allow_once", "deny"]);
    }
  });

  it("is refused where nothing may leave this computer", async () => {
    const onPermissionRequest = vi.fn();
    const done = await executeLocalTool({ ...ctx, ...sandboxed, privacyTier: "strict_local", callbacks: { onPermissionRequest } }, "1", "run_shell", { command: "npm install zod", network: true });
    expect(done).toMatchObject({ ok: false, denied: true });
    expect(onPermissionRequest).not.toHaveBeenCalled();
  });
});
