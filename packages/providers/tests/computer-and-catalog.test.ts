import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildBwrapArgs,
  buildSeatbeltProfile,
  detectComputers,
  executeInComputer,
  executeLocalTool,
  VeniceAdapter,
} from "../src/index.js";

describe("Bot Computer & dynamic provider catalogs", () => {
  it.skipIf(process.platform === "win32")("builds a Seatbelt profile restricting writes to the project and blocking credential dirs", () => {
    const projectDir = os.tmpdir();
    const tmpDir = path.join(os.tmpdir(), "dranz-sb-unit");
    const profile = buildSeatbeltProfile(projectDir, tmpDir, "/Users/example");
    expect(profile).toBeTruthy();
    expect(profile).toContain("(deny file-write*)");
    expect(profile).toContain("/Users/example/.ssh");
    expect(profile).toContain("/Users/example/.aws");
    expect(profile).toContain("/Users/example/.npmrc");
    expect(profile).toContain("/Users/example/.config/gh");
    expect(profile).toContain("/Users/example/.config/gcloud");
    expect(profile).toContain("/Users/example/.azure");
    expect(profile).toContain("/Users/example/.claude");
    expect(profile).toContain("/Users/example/.codex");
    expect(profile).toContain("/Users/example/Library/Keychains");
    expect(profile).toContain("/Users/example/Library/Application Support/Google/Chrome");
    expect(profile).toContain("/Users/example/Library/Application Support/Arc");
    expect(profile).toContain("/Users/example/Library/Application Support/BraveSoftware");
    expect(profile).toContain("(deny network*)");
    expect(profile).not.toContain('(allow network-outbound (remote ip "*:*"))');

    const offlineProfile = buildSeatbeltProfile(projectDir, tmpDir, "/Users/example", { noNetwork: true });
    expect(offlineProfile).not.toContain('(allow network-outbound (remote ip "*:*"))');

    const onlineProfile = buildSeatbeltProfile(projectDir, tmpDir, "/Users/example", { noNetwork: false });
    expect(onlineProfile).not.toContain('(allow network-outbound (remote ip "*:*"))');
  });

  it("blocks read_file, edit_file, and write_file through a symlink escaping the checkout", async () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), "dranz-symlink-test-"));
    const projectDir = path.join(base, "repo");
    const secretFile = path.join(base, "external-secret.txt");
    // Windows lets anyone make a directory junction, but a file symlink needs extra rights.
    const windows = process.platform === "win32";
    const linkPath = path.join(projectDir, windows ? "escape" : "escape.txt");
    const linkedFile = windows ? "escape/external-secret.txt" : "escape.txt";
    try {
      fs.mkdirSync(projectDir, { recursive: true });
      fs.writeFileSync(secretFile, "TOP_SECRET_VALUE", "utf8");
      if (windows) fs.symlinkSync(base, linkPath, "junction");
      else fs.symlinkSync(secretFile, linkPath);

      const ctx = {
        threadId: "t-sym",
        projectPath: projectDir,
        branch: "main",
        provider: "venice" as const,
        permissionMode: "scoped_auto" as const,
      };

      const readRes = await executeLocalTool(ctx, "c1", "read_file", { path: linkedFile });
      expect(readRes.ok).toBe(false);
      expect(readRes.isError).toBe(true);
      expect(readRes.denied).toBe(true);
      expect(readRes.output).not.toContain("TOP_SECRET_VALUE");

      const writeRes = await executeLocalTool(ctx, "c2", "write_file", {
        path: linkedFile,
        content: "OVERWRITTEN",
      });
      expect(writeRes.ok).toBe(false);
      expect(writeRes.isError).toBe(true);
      expect(writeRes.denied).toBe(true);

      const editRes = await executeLocalTool(ctx, "c3", "edit_file", {
        path: linkedFile,
        target: "TOP_SECRET_VALUE",
        replacement: "HACKED",
      });
      expect(editRes.ok).toBe(false);
      expect(editRes.isError).toBe(true);
      expect(editRes.denied).toBe(true);

      expect(fs.readFileSync(secretFile, "utf8")).toBe("TOP_SECRET_VALUE");
    } finally {
      fs.rmSync(base, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform === "win32")("reads a file through a link to another file of the project, and changes nothing through it", async () => {
    const projectPath = fs.mkdtempSync(path.join(os.tmpdir(), "dranz-link-test-"));
    try {
      fs.writeFileSync(path.join(projectPath, "AGENTS.md"), "RULES\n");
      fs.symlinkSync("AGENTS.md", path.join(projectPath, "CLAUDE.md"));
      const ctx = { threadId: "t", projectPath, branch: "main", provider: "venice" as const, permissionMode: "scoped_auto" as const };
      const read = await executeLocalTool(ctx, "c1", "read_file", { path: "CLAUDE.md" });
      expect(JSON.parse(read.output)).toMatchObject({ ok: true, content: "RULES\n" });
      const edit = await executeLocalTool(ctx, "c2", "edit_file", { path: "CLAUDE.md", target: "RULES", replacement: "NONE" });
      expect(edit).toMatchObject({ ok: false, output: expect.stringMatching(/link.*AGENTS\.md/) });
      expect((await executeLocalTool(ctx, "c3", "write_file", { path: "CLAUDE.md", content: "NONE" })).ok).toBe(false);
      expect(fs.readFileSync(path.join(projectPath, "AGENTS.md"), "utf8")).toBe("RULES\n");
    } finally {
      fs.rmSync(projectPath, { recursive: true, force: true });
    }
  });

  it("fails closed when codespace ID is missing instead of running on host", async () => {
    const res = await executeInComputer({
      computer: { kind: "codespace" },
      projectPath: process.cwd(),
      command: "echo should-not-run",
      timeoutMs: 2_000,
    });
    expect(res.ok).toBe(false);
    expect(res.stdout).toBe("");
    expect(res.error).toMatch(/refusing silent Host fallback/i);
  });

  it.skipIf(process.platform === "win32")("builds safe Linux bwrap argv with conditional system dirs and unshared network by default", () => {
    const projectDir = "/workspace/repo";
    const existing = new Set(["/usr", "/lib", "/lib64", "/bin", "/etc"]);
    const defaultArgs = buildBwrapArgs(projectDir, "echo hi", {
      existsSync: (p) => existing.has(p),
    });
    expect(defaultArgs).toContain("--die-with-parent");
    expect(defaultArgs).toContain("--unshare-net");
    expect(defaultArgs).toEqual(
      expect.arrayContaining([
        "--ro-bind",
        "/usr",
        "/usr",
        "--ro-bind",
        "/lib",
        "/lib",
        "--ro-bind",
        "/lib64",
        "/lib64",
        "--ro-bind",
        "/bin",
        "/bin",
        "--ro-bind",
        "/etc",
        "/etc",
        "--dev",
        "/dev",
        "--proc",
        "/proc",
        "--tmpfs",
        "/tmp",
        "--bind",
        projectDir,
        projectDir,
        "--chdir",
        projectDir,
        "--",
        "/bin/sh",
        "-lc",
        "echo hi",
      ]),
    );
    expect(defaultArgs).not.toContain("/sbin");

    const onlineArgs = buildBwrapArgs(projectDir, "curl example.com", {
      allowNetwork: true,
      existsSync: (p) => existing.has(p),
    });
    expect(onlineArgs).not.toContain("--unshare-net");

    const forcedOfflineArgs = buildBwrapArgs(projectDir, "curl example.com", {
      allowNetwork: true,
      noNetwork: true,
      cwd: "/workspace/repo/sub",
      existsSync: (p) => existing.has(p),
    });
    expect(forcedOfflineArgs).toContain("--unshare-net");
    expect(forcedOfflineArgs).toContain("--chdir");
    expect(forcedOfflineArgs).toContain("/workspace/repo/sub");
  });

  it("fails closed for bwrap when unavailable instead of running on host", async () => {
    if (process.platform === "linux") return;
    const res = await executeInComputer({
      computer: { kind: "bwrap" },
      projectPath: process.cwd(),
      command: "echo should-not-run",
      timeoutMs: 2_000,
    });
    expect(res.ok).toBe(false);
    expect(res.stdout).toBe("");
    expect(res.computerKind).toBe("bwrap");
    expect(res.error).toMatch(/bwrap.*refusing silent Host fallback/i);
  });

  it("detects available computer targets including host and macOS sandbox", async () => {
    const computers = await detectComputers(process.cwd());
    expect(computers.some((c) => c.kind === "host" && c.available)).toBe(true);
    expect(computers.some((c) => c.kind === "seatbelt")).toBe(true);
    if (process.platform === "darwin") {
      const sb = computers.find((c) => c.kind === "seatbelt");
      expect(sb?.isolated).toBe(true);
    }
  });

  it("parses Venice public catalog with pricing even when no API key is configured", async () => {
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          data: [
            {
              id: "live-test-offline",
              type: "text",
              model_spec: { name: "Offline Model", offline: true },
            },
            {
              id: "live-test-coder",
              type: "text",
              model_spec: {
                name: "Live Coder",
                availableContextTokens: 131072,
                traits: ["default_code"],
                pricing: { input: { usd: 0.42 }, output: { usd: 1.25 } },
                capabilities: { supportsVision: true, supportsFunctionCalling: true, supportsReasoning: true },
              },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      )) as typeof fetch;

    try {
      const venice = new VeniceAdapter({ apiKey: "" });
      const status = await venice.probe({ forceRefresh: true });
      expect(status.available).toBe(false);
      expect(status.catalogCount).toBe(1);
      expect(status.models[0]?.id).toBe("live-test-coder");
      expect(status.models[0]?.inputPricePerMillionUsd).toBe(0.42);
      expect(status.models[0]?.vision).toBe(true);
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});
