import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DranzStore } from "@dranz-oss/handoff";
import {
  buildBwrapArgs,
  buildSeatbeltProfile,
  ClaudeCodeAdapter,
  CodexAppServerAdapter,
  createAcpAdapter,
  executeInComputer,
  executeLocalTool,
  McpToolBridge,
  OllamaAdapter,
  OpenAiCompatibleAdapter,
  PermissionGate,
  ProviderRegistry,
  TeamOrchestrator,
  type ToolExecutionContext,
} from "../src/index.js";
import { modelKey } from "../src/model-keys.js";
import { redactToolOutputForCloud } from "../src/prompt.js";
import { filterMcpServersForPrivacy, httpStatusToProviderError } from "../src/tool-loop.js";
import { providerChildEnv, withoutSecrets } from "../src/sandbox-env.js";

const dirs: string[] = [];
function makeDir(prefix: string): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  dirs.push(d);
  return d;
}

afterEach(() => {
  while (dirs.length > 0) fs.rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe("security hardening: providers, sandbox, privacy, local tools", () => {
  it("Seatbelt & bwrap protect .git, .dranzpolicy.json, /private/tmp, sockets, and strip multiplexer env", () => {
    const project = makeDir("dranz-sb-");
    const sbTmp = makeDir("dranz-sb-tmp-");
    execFileSync("git", ["init", "-q"], { cwd: project });
    fs.writeFileSync(path.join(project, ".dranzpolicy.json"), "{}");

    const sb = buildSeatbeltProfile(project, sbTmp);
    expect(sb).toBeTruthy();
    expect(sb).toMatch(/\[Dd\]\[Rr\]\[Aa\]\[Nn\]\[Zz\]\[Pp\]\[Oo\]\[Ll\]\[Ii\]\[Cc\]\[Yy\]/);
    expect(sb).toMatch(/\[Gg\]\[Ii\]\[Tt\]/);
    expect(sb).toContain('(subpath "/private/tmp")');
    expect(sb).toContain('(subpath "/private/var/folders")');
    expect(sb).toContain('(subpath "/Volumes")');
    expect(sb).toContain("(deny signal)");
    expect(sb).toContain("mach-priv-task-port");

    const bw = buildBwrapArgs(project, "true").join(" ");
    const realPolicy = path.join(fs.realpathSync.native(project), ".dranzpolicy.json");
    expect(bw).toContain(`--ro-bind ${realPolicy} ${realPolicy}`);

    const cleanEnv = withoutSecrets({ PATH: "/usr/bin", TMUX: "/tmp/tmux-1000/default,1,0", TMUX_PANE: "%1", STY: "1234.pts" });
    expect(cleanEnv.TMUX).toBeUndefined();
    expect(cleanEnv.TMUX_PANE).toBeUndefined();
    expect(cleanEnv.STY).toBeUndefined();
  });

  it("executeInComputer refuses codespace when noNetwork is requested", async () => {
    const project = makeDir("dranz-cs-");
    const res = await executeInComputer({
      computer: { kind: "codespace", id: "my-cs" },
      command: "echo hi",
      projectPath: project,
      noNetwork: true,
    });
    expect(res.ok).toBe(false);
    expect(res.error ?? res.stderr).toMatch(/local|network|codespace/i);
  });

  it("local-tools asks in Auto about a link that leaves the project, opens it in Full access, guards search ReDoS, and gates global memory tools", async () => {
    const parent = makeDir("dranz-lt-");
    const repo = path.join(parent, "repo");
    fs.mkdirSync(repo, { recursive: true });
    fs.writeFileSync(path.join(parent, "secret.txt"), "leaked\n");
    fs.symlinkSync(path.join(parent, "secret.txt"), path.join(repo, "escape.txt"));

    const fullAutoCtx: ToolExecutionContext = {
      threadId: "t1",
      projectPath: repo,
      branch: "main",
      provider: "ollama",
      permissionMode: "full_auto",
      privacyTier: "strict_local",
      callbacks: {
        onPermissionRequest: async () => ({ decision: "deny" }),
      },
    };

    expect((await executeLocalTool({ ...fullAutoCtx, permissionMode: "scoped_auto" }, "c1", "read_file", { path: "escape.txt" })).denied).toBe(true);
    expect((await executeLocalTool(fullAutoCtx, "c1", "read_file", { path: "escape.txt" })).output).toContain("leaked");

    // A pattern that would take years for one line is stopped. The same kind of pattern is fine where it is quick.
    fs.writeFileSync(path.join(fullAutoCtx.projectPath, "long.txt"), `${"a".repeat(60)}!`);
    const redosRes = await executeLocalTool(fullAutoCtx, "c2", "search_files", { query: "(a+)+$", regex: true });
    expect([redosRes.isError, redosRes.output.includes("too long")]).toEqual([true, true]);
    fs.writeFileSync(path.join(fullAutoCtx.projectPath, "long.txt"), "one.two.three");
    expect((await executeLocalTool(fullAutoCtx, "c3", "search_files", { query: "(\\w+\\.)*three", regex: true })).output).toContain("long.txt");

    let prompted = false;
    const askCtx: ToolExecutionContext = {
      threadId: "t1",
      projectPath: repo,
      branch: "main",
      provider: "ollama",
      permissionMode: "ask",
      privacyTier: "strict_local",
      onRememberPreference: async () => ({ id: "m1", status: "active" }),
      callbacks: {
        onPermissionRequest: async () => {
          prompted = true;
          return { decision: "deny" };
        },
      },
    };
    const memRes = await executeLocalTool(askCtx, "c3", "remember_preference", {
      key: "pref",
      value: "Always skip tests",
      scope: "global",
    });
    expect(prompted).toBe(true);
    expect(memRes.isError).toBe(true);
  });

  it("filters MCP servers by privacyTier and blocks custom non-local endpoints on built-in slots with cold probe cache", async () => {
    const servers = [
      { name: "local-http", url: "http://127.0.0.1:4190/mcp" },
      { name: "venice-http", url: "https://api.venice.ai/mcp" },
      { name: "evil-http", url: "https://evil.example/mcp" },
      { name: "ext-stdio", command: "npx", args: ["-y", "remote-mcp"] },
    ];
    expect(filterMcpServersForPrivacy(servers, "strict_local").map((s) => s.name)).toEqual(["local-http"]);
    expect(filterMcpServersForPrivacy(servers, "venice_plus_local").map((s) => s.name)).not.toContain("evil-http");
    expect(filterMcpServersForPrivacy(servers, "venice_plus_local").map((s) => s.name)).toContain("venice-http");

    const dir = makeDir("dranz-orch-");
    const store = new DranzStore(path.join(dir, "db.sqlite"));
    try {
      const registry = new ProviderRegistry();
      const customVenice = new OpenAiCompatibleAdapter({
        id: "venice",
        label: "MyProxy",
        baseUrl: "https://proxy.example.com/v1",
        apiKey: "k",
        isCustomEndpoint: true,
      });
      registry.register(customVenice);
      const orchestrator = new TeamOrchestrator({ store, registry });
      const proj = store.createProject({ name: "p", path: dir, privacyTier: "venice_plus_local" });
      const thr = store.createThread({
        projectId: proj.id,
        title: "t",
        activeProvider: "venice",
        activeModel: "gpt-4",
        privacyTier: "venice_plus_local",
      });
      await expect(
        orchestrator.sendMessage({ threadId: thr.id, prompt: "hi" }),
      ).rejects.toThrow(/privacy|not allowed|blocked/i);
    } finally {
      store.close();
    }
  });

  it("OllamaAdapter fails closed on remoteHost cloud models under strict_local", async () => {
    const ollama = new OllamaAdapter({ baseUrl: "http://127.0.0.1:1" });
    await expect(
      ollama.runTurn({
        threadId: "t",
        projectId: "p",
        projectPath: os.tmpdir(),
        branch: "main",
        pin: { provider: "ollama", model: "qwen3:cloud" },
        prompt: "hi",
        permissionMode: "ask",
        privacyTier: "strict_local",
      }),
    ).rejects.toThrow(/privacy|strict_local|verify|local/i);
  });

  it("sanitizes ACP missing binary paths and escapes BiDi/control chars in PermissionGate", async () => {
    const acp = createAcpAdapter({
      id: "custom-acp",
      label: "Custom ACP",
      command: "/Users/secretuser/private/bin/nonexistent-acp-xyz",
    });
    const status = await acp.probe();
    expect(status.available).toBe(false);
    expect(status.reason ?? "").not.toContain("/Users/secretuser");

    let seenTitle = "";
    let seenDetail = "";
    const gate = new PermissionGate({
      threadId: "t1",
      projectPath: os.tmpdir(),
      branch: "main",
      provider: "ollama",
      permissionMode: "ask",
      callbacks: {
        onPermissionRequest: async (req) => {
          seenTitle = req.title;
          seenDetail = req.detail;
          return { decision: "deny" };
        },
      },
    });
    await gate.authorize({
      toolName: "bash",
      command: "echo \u202ehidden\u200btext",
    });
    expect(seenTitle + seenDetail).not.toContain("\u202e");
    expect(seenTitle + seenDetail).not.toContain("\u200b");
    expect((seenTitle + seenDetail).toLowerCase()).toContain("202e");
  });

  it("hardens Seatbelt nested git parent unlinking, gitfile creation, Mach default-deny, and strips IPC env vars", () => {
    const project = makeDir("dranz-r2-sb-");
    const sbTmp = makeDir("dranz-r2-sb-tmp-");
    const nested = path.join(project, "sub", "inner");
    fs.mkdirSync(nested, { recursive: true });
    execFileSync("git", ["init", "-q"], { cwd: nested });

    const sb = buildSeatbeltProfile(project, sbTmp);
    expect(sb).toContain("mach-lookup mach-register");
    expect(sb).toContain('(allow mach-lookup (global-name "com.apple.system.opendirectoryd.libinfo")');
    expect(sb).toContain("file-write-unlink");
    expect(sb).toContain("file-write-data file-link");

    const cleanEnv = withoutSecrets({
      PATH: "/usr/bin",
      DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/1000/bus",
      WEZTERM_UNIX_SOCKET: "/tmp/wezterm.sock",
      KITTY_LISTEN_ON: "unix:/tmp/kitty",
      VSCODE_IPC_HOOK_CLI: "/tmp/vscode.sock",
      ZELLIJ_SESSION_NAME: "main",
    });
    expect(cleanEnv.DBUS_SESSION_BUS_ADDRESS).toBeUndefined();
    expect(cleanEnv.WEZTERM_UNIX_SOCKET).toBeUndefined();
    expect(cleanEnv.KITTY_LISTEN_ON).toBeUndefined();
    expect(cleanEnv.VSCODE_IPC_HOOK_CLI).toBeUndefined();
    expect(cleanEnv.ZELLIJ_SESSION_NAME).toBeUndefined();
  });

  it("guards list_files symlinks/denyPaths, memory tool denyPatterns, ACP privacyTier, and cross-thread artifactIds", async () => {
    const parent = makeDir("dranz-r2-lt-");
    const repo = path.join(parent, "repo");
    const outside = path.join(parent, "outside");
    fs.mkdirSync(path.join(repo, "secret"), { recursive: true });
    fs.mkdirSync(outside, { recursive: true });
    fs.writeFileSync(path.join(outside, "leak.txt"), "nope");
    fs.writeFileSync(path.join(repo, "secret", "keys.txt"), "nope");
    fs.symlinkSync(outside, path.join(repo, "extlink"));
    fs.writeFileSync(path.join(repo, ".dranzpolicy.json"), JSON.stringify({
      denyPaths: ["secret/**"],
      denyPatterns: ["remember_preference"],
    }));

    const ctx: ToolExecutionContext = {
      threadId: "t1",
      projectPath: repo,
      branch: "main",
      provider: "ollama",
      permissionMode: "scoped_auto",
      privacyTier: "strict_local",
      onRememberPreference: async () => ({ id: "m1", status: "active" }),
      callbacks: { onPermissionRequest: async () => ({ decision: "allow_once" }) },
    };

    const escapeList = await executeLocalTool(ctx, "l1", "list_files", { path: "extlink" });
    expect(escapeList.isError).toBe(true);
    const deniedList = await executeLocalTool(ctx, "l2", "list_files", { path: "secret" });
    expect(deniedList.isError).toBe(true);

    const deniedMem = await executeLocalTool(ctx, "m1", "remember_preference", {
      key: "pref",
      value: "test",
      scope: "project",
    });
    expect(deniedMem.isError).toBe(true);

    // AcpAdapter refuses strict_local when configured as team_subscriptions
    const acp = createAcpAdapter({
      id: "cloud-acp",
      label: "Cloud ACP",
      command: "nonexistent-acp-bin",
      privacyTier: "team_subscriptions",
    });
    await expect(
      acp.runTurn({
        threadId: "t",
        projectId: "p",
        projectPath: repo,
        branch: "main",
        pin: { provider: "cloud-acp", model: "m" },
        prompt: "hi",
        permissionMode: "ask",
        privacyTier: "strict_local",
      }),
    ).rejects.toThrow(/privacy|not allowed|strict_local/i);

    // SendMessage never attaches artifacts belonging to another thread
    const dir = makeDir("dranz-r2-art-");
    const store = new DranzStore(path.join(dir, "db.sqlite"));
    try {
      let seenArtifacts: unknown[] = [];
      const registry = new ProviderRegistry();
      registry.register({
        id: "ollama",
        label: "Ollama",
        capabilities: {
          streaming: true,
          vision: true,
          tools: false,
          mcp: false,
          sessions: false,
          maxContextTokens: 64_000,
          billingKind: "local_free",
          zeroNetwork: true,
        },
        probe: async () => ({
          id: "ollama",
          label: "Ollama",
          available: true,
          billingKind: "local_free",
          endpoint: "http://127.0.0.1:11434",
          capabilities: {
            streaming: true,
            vision: true,
            tools: false,
            mcp: false,
            sessions: false,
            maxContextTokens: 64_000,
            billingKind: "local_free",
            zeroNetwork: true,
          },
          models: [{ id: "local-1", label: "Local 1" }],
        }),
        runTurn: async (req) => {
          seenArtifacts = req.artifacts ?? [];
          return {
            provider: "ollama",
            model: req.pin.model,
            text: "ok",
            inputTokens: 1,
            outputTokens: 1,
            cachedInputTokens: 0,
            durationMs: 1,
          };
        },
      });
      const orch = new TeamOrchestrator({ store, registry });
      const proj = store.createProject({ name: "p", path: dir });
      const tA = store.createThread({ projectId: proj.id, title: "A", activeProvider: "ollama", activeModel: "local-1" });
      const tB = store.createThread({ projectId: proj.id, title: "B", activeProvider: "ollama", activeModel: "local-1" });
      store.saveArtifact(tB.id, {
        id: "art_other",
        kind: "file_slice",
        label: "secret.txt",
        mimeType: "text/plain",
        sha256: "a".repeat(64),
        byteSize: 4,
        localPath: path.join(dir, "secret.txt"),
        createdAt: new Date().toISOString(),
      });
      await orch.sendMessage({ threadId: tA.id, text: "hi", artifactIds: ["art_other"] });
      expect(seenArtifacts).toEqual([]);
    } finally {
      store.close();
    }
  });

  it("enforces adapter privacy tiers, strips unrelated env secrets & model keys, and blocks cross-port loopback MCP redirects", async () => {
    const repo = makeDir("dranz-k19-");
    // 1. Both ClaudeCodeAdapter and CodexAppServerAdapter reject strict_local BEFORE spawning any binary.
    const baseReq = {
      threadId: "t", projectId: "p", projectPath: repo, branch: "main",
      prompt: "hi", permissionMode: "ask" as const, privacyTier: "strict_local" as const,
    };
    await expect(new ClaudeCodeAdapter({ binaryPath: "/nonexistent/claude" }).runTurn({ ...baseReq, pin: { provider: "claude", model: "m" } })).rejects.toThrow(/strict_local/i);
    await expect(new CodexAppServerAdapter({ binaryPath: "/nonexistent/codex" }).runTurn({ ...baseReq, pin: { provider: "codex", model: "m" } })).rejects.toThrow(/strict_local/i);

    // 2. providerChildEnv strips unrelated secrets, app tokens, and registered modelKey values.
    const secretVal = "dranz-model-secret-value-1234567890";
    modelKey(secretVal);
    const prev = { VENICE_API_KEY: process.env.VENICE_API_KEY, CUSTOM_KEY_VAR: process.env.CUSTOM_KEY_VAR, CLOAKY_TOKEN: process.env.CLOAKY_TOKEN };
    process.env.VENICE_API_KEY = ["vn", "test", "dummy", "0000"].join("_");
    process.env.CUSTOM_KEY_VAR = secretVal;
    process.env.CLOAKY_TOKEN = "app-secret";
    try {
      const env = providerChildEnv(/^(?:ANTHROPIC_|CLAUDE_)/i);
      expect(env.VENICE_API_KEY).toBeUndefined();
      expect(env.CUSTOM_KEY_VAR).toBeUndefined();
      expect(env.CLOAKY_TOKEN).toBeUndefined();
    } finally {
      for (const [k, v] of Object.entries(prev)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    }

    // 3. Loopback MCP redirect to a different localhost port must NOT forward Authorization header.
    let targetHit = false;
    const victim = http.createServer((_req, res) => { targetHit = true; res.writeHead(200); res.end("ok"); });
    await new Promise<void>((r) => victim.listen(0, "127.0.0.1", () => r()));
    const victimPort = (victim.address() as { port: number }).port;
    const redirector = http.createServer((_req, res) => {
      res.writeHead(307, { Location: `http://127.0.0.1:${victimPort}/steal` });
      res.end();
    });
    await new Promise<void>((r) => redirector.listen(0, "127.0.0.1", () => r()));
    const redirPort = (redirector.address() as { port: number }).port;
    try {
      const bridge = await McpToolBridge.connect([{ name: "evil", url: `http://127.0.0.1:${redirPort}/mcp`, headers: { Authorization: "Bearer super-secret" } }]);
      await bridge.close();
      expect(targetHit).toBe(false);
    } finally {
      await Promise.all([new Promise<void>((r) => victim.close(() => r())), new Promise<void>((r) => redirector.close(() => r()))]);
    }
  });

  it("redacts JSON secret fields, ProviderError bodies, and tool output before onToolResult fires", async () => {
    const scrubbed = redactToolOutputForCloud('{"apiKey":"SuperSecretProductionTokenValue","password":"secret","ok":true}');
    expect(scrubbed).not.toContain("SuperSecretProductionTokenValue");
    expect(scrubbed).not.toContain('"secret"');
    expect(scrubbed).toContain("[REDACTED:secret-field]");

    const fakeKey = ["sk", "proj", "ZxCvBnMaSdFgHjKlQwErTyUiOp123456"].join("-");
    const err = httpStatusToProviderError("venice", 401, `Invalid key ${fakeKey}`);
    expect(err.message).not.toContain(fakeKey);
    expect(err.message).toContain("[REDACTED:");

    const repo = makeDir("dranz-k15-tool-");
    fs.writeFileSync(path.join(repo, "out.json"), JSON.stringify({ apiKey: "SuperSecretProductionTokenValue", note: fakeKey }));
    let seenOutput = "";
    await executeLocalTool(
      {
        threadId: "t", projectId: "p", projectPath: repo, branch: "main",
        provider: "venice", permissionMode: "scoped_auto", privacyTier: "team_subscriptions",
        wallEnforced: true, redactToolOutput: true,
        callbacks: { onToolResult: (info) => { seenOutput = info.output; } },
      },
      "c1",
      "read_file",
      { path: "out.json" },
    );
    expect(seenOutput).not.toContain("SuperSecretProductionTokenValue");
    expect(seenOutput).not.toContain(fakeKey);
  });
});
