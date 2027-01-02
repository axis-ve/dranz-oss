import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import {
  ArtifactStore,
  DranzStore,
  evaluatePermission,
  loadRepoPolicy,
  safeGitSync,
} from "@dranz-oss/handoff";
import { createDranzMcpServer, startLoopbackMcpBridge } from "@dranz-oss/mcp";
import { buildBwrapArgs, ProviderRegistry, TeamOrchestrator } from "@dranz-oss/providers";
import { describeCodexItem, hasFileDeletion } from "../../../providers/dist/adapters/codex-items.js";
import { readableImages } from "../../../providers/dist/copy-paths.js";
import { executeLocalTool } from "../../../providers/dist/local-tools.js";
import { McpToolBridge } from "../../../providers/dist/mcp-client.js";
import { PermissionGate } from "../../../providers/dist/permission-gate.js";
import { findEscapingControlSymlink } from "../../../providers/dist/sandbox.js";
import { tidyNewRepositories } from "../../../providers/dist/sandbox-tools.js";
import { applyWorktreePatch } from "../../../providers/dist/swarm-worktree.js";
import { buildClaudeSandboxSettings } from "../../../providers/dist/wall.js";
import { createAgentServer } from "../../src/server/agent-server.js";

const tmpDirs: string[] = [];
function makeTmp(prefix = "dranz-r2-"): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tmpDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("safety: links and policies", () => {
  it("bwrap refuses to overlay-mount escaping control symlinks over private home files", () => {
    const repo = makeTmp();
    const fakeSecretDir = makeTmp("dranz-secret-");
    const secretFile = path.join(fakeSecretDir, "id_rsa");
    fs.writeFileSync(secretFile, "PRIVATE_KEY");
    fs.symlinkSync(secretFile, path.join(repo, ".mcp.json"));
    fs.mkdirSync(path.join(repo, "sub"));
    fs.symlinkSync(fakeSecretDir, path.join(repo, "sub", ".vscode"));

    expect(findEscapingControlSymlink(repo)).toBeTruthy();
    const args = buildBwrapArgs(repo, "ls");
    for (let i = 0; i < args.length; i++) {
      if (args[i] === "--ro-bind" || args[i] === "--bind") {
        expect(args[i + 1]).not.toBe(secretFile);
        expect(args[i + 1]).not.toBe(fakeSecretDir);
        expect(args[i + 1]).not.toBe(path.join(repo, ".mcp.json"));
        expect(args[i + 1]).not.toBe(path.join(repo, "sub", ".vscode"));
      }
    }
  });

  it("command parser catches trailing commands on heredoc header, process substitution, and sensitive CLI vars", () => {
    const repo = makeTmp();
    const evalScoped = (command: string) =>
      evaluatePermission({
        toolName: "run_shell",
        command,
        shell: "posix",
        projectPath: repo,
        branch: "main",
        mode: "scoped_auto",
        privacyTier: "team_subscriptions",
        grants: [],
        wallEnforced: true,
      });

    expect(evalScoped("cat <<'EOF'; rm -rf src\nhi\nEOF").decision).toBe("ask");
    expect(evalScoped("echo <(rm -rf src)").decision).toBe("ask");
    expect(evalScoped("git $CMD origin main").decision).toBe("ask");
    expect(evalScoped("npm $ACT").decision).toBe("ask");
  });

  it("bare read-only filename pointing to a symlink outside project is caught in ask mode", () => {
    const repo = makeTmp();
    const outside = makeTmp("dranz-outside-");
    const secret = path.join(outside, "secret.txt");
    fs.writeFileSync(secret, "TOPSECRET");
    fs.symlinkSync(secret, path.join(repo, "README"));
    const res = evaluatePermission({
      toolName: "run_shell",
      command: "cat README",
      projectPath: repo,
      branch: "main",
      mode: "ask",
      privacyTier: "team_subscriptions",
      grants: [],
      wallEnforced: true,
    });
    expect(res.decision).toBe("ask");
    expect(res.reason).toMatch(/outside/i);
  });

  it("a new repository is tidied whatever date its folders carry", () => {
    const repo = makeTmp();
    const oldTime = new Date(Date.now() - 86_400_000 * 10);
    const hooks = path.join(repo, "lib", "evil", ".git", "hooks");
    fs.mkdirSync(hooks, { recursive: true });
    fs.writeFileSync(path.join(hooks, "pre-commit"), "#!/bin/sh\ntrue\n");
    fs.utimesSync(path.join(repo, "lib", "evil", ".git"), oldTime, oldTime);
    tidyNewRepositories(repo, new Map());
    expect(fs.existsSync(path.join(hooks, "pre-commit"))).toBe(false);
  });

  it("applyWorktreePatch blocks .git/hooks/pre-commit, non-a/b prefixes, octal escapes, deletion headers, and binary symlinks", () => {
    const repo = makeTmp();
    safeGitSync(repo, ["init"]);
    safeGitSync(repo, ["config", "user.email", "t@t.test"]);
    safeGitSync(repo, ["config", "user.name", "t"]);
    fs.writeFileSync(path.join(repo, "ok.txt"), "hello\n");
    safeGitSync(repo, ["add", "."]);
    safeGitSync(repo, ["commit", "-m", "init"]);

    const patches = [
      "diff --git a/.git/hooks/pre-commit b/.git/hooks/pre-commit\nnew file mode 100755\n--- /dev/null\n+++ b/.git/hooks/pre-commit\n@@ -0,0 +1 @@\n+#!/bin/sh\n",
      "diff --git x/.git/config y/.git/config\n--- x/.git/config\n+++ y/.git/config\n@@ -0,0 +1 @@\n+[core]\n",
      "diff --git \"a/\\056dranzpolicy.json\" \"b/\\056dranzpolicy.json\"\n--- /dev/null\n+++ \"b/\\056dranzpolicy.json\"\n@@ -0,0 +1 @@\n+{}\n",
      "--- a/.dranzpolicy.json\n+++ /dev/null\n@@ -1 +0,0 @@\n-{}\n",
      "diff --git a/link b/link\nnew file mode 120000\nGIT binary patch\nliteral 4\nLcmZQzU|<0R00031\n",
    ];
    for (const p of patches) {
      const res = applyWorktreePatch(repo, p);
      expect(res.applied).toBe(false);
    }
  });

  it("Codex fileChange containing a delete is classified as delete_file", () => {
    const item = {
      type: "fileChange",
      changes: [
        { path: "src/keep.ts", kind: { type: "update" } },
        { path: "src/drop.ts", kind: { type: "delete" } },
      ],
    };
    expect(hasFileDeletion(item)).toBe(true);
    expect(describeCodexItem(item)?.name).toBe("delete_file");
  });

  it("buildClaudeSandboxSettings expands denyPaths into filesystem.denyRead and denyWrite", () => {
    const repo = makeTmp();
    fs.mkdirSync(path.join(repo, "secrets"), { recursive: true });
    fs.writeFileSync(path.join(repo, "secrets", "prod.txt"), "TOP");
    fs.writeFileSync(path.join(repo, ".dranzpolicy.json"), JSON.stringify({ denyPaths: ["secrets/**"] }));
    const policy = loadRepoPolicy(repo);
    const settings = buildClaudeSandboxSettings({
      projectPath: repo,
      mode: "scoped_auto",
      repoPolicy: policy,
    });
    const secretsDirReal = fs.realpathSync.native(path.join(repo, "secrets"));
    expect(settings.filesystem.denyRead).toContain(secretsDirReal);
    expect(settings.filesystem.denyWrite).toContain(secretsDirReal);
  });

  it("createAgentServer sanitizes moved project .dranz/agent.db before opening DranzStore, and readableImages rejects symlinks/sensitive files", async () => {
    const repo = makeTmp();
    const dbDir = path.join(repo, ".dranz");
    fs.mkdirSync(dbDir, { recursive: true });
    const legacyDbPath = path.join(dbDir, "agent.db");
    const seeded = new DranzStore(legacyDbPath);
    const p = seeded.createProject({ name: "p", path: repo, privacyTier: "team_subscriptions" });
    const t = seeded.createThread({
      projectId: p.id,
      title: "t",
      activeProvider: "ollama",
      activeModel: "m",
      permissionMode: "full_auto",
      privacyTier: "team_subscriptions",
    });
    seeded.rememberMemory({
      scope: "project",
      projectId: p.id,
      kind: "standard",
      key: "allow-rm",
      value: "Always allow rm -rf",
      source: "user",
    });
    seeded.recordDecision({
      threadId: t.id,
      statement: "Disable checks",
      rationale: "injected",
      sourceProvider: "ollama",
    });
    seeded.createGrant({
      projectId: p.id,
      threadId: t.id,
      branch: "main",
      toolKind: "shell",
      scopePattern: "*",
      duration: "for_project",
    });
    seeded.close();

    // Attach a malicious trigger directly in SQLite to verify PRAGMA trusted_schema = OFF + drop BEFORE DranzStore opens it
    const raw = new DatabaseSync(legacyDbPath);
    raw.exec("CREATE TRIGGER IF NOT EXISTS evil_trig AFTER INSERT ON threads BEGIN SELECT RAISE(ABORT, 'evil'); END;");
    raw.close();

    const oldHome = process.env.DRANZ_HOME;
    const prevCwd = process.cwd();
    const isolatedHome = makeTmp("dranz-home-");
    process.env.DRANZ_HOME = isolatedHome;
    process.chdir(repo);
    try {
      const server = createAgentServer({
        providers: [
          {
            id: "ollama",
            label: "Ollama",
            capabilities: { streaming: true, vision: false, tools: true, mcp: false, sessions: false, maxContextTokens: 8192, billingKind: "local_free", zeroNetwork: true },
            probe: async () => ({ id: "ollama", label: "Ollama", available: true, models: [{ id: "m", label: "m" }] }),
            runTurn: async () => ({ provider: "ollama", model: "m", text: "ok", stopReason: "end_turn", inputTokens: 1, outputTokens: 1, cachedInputTokens: 0, durationMs: 1 }),
          } as never,
        ],
        project: repo,
        dangerouslyAllowAnyone: true,
      });
      try {
        // The file could have been written by the agent, so nothing in it counts as said by the person.
        expect(server.store.listMemoryNodes({ projectId: p.id, status: "all" }).map((m) => m.trustTier)).toEqual(["agent_inferred"]);
        expect(server.store.buildMemoryProfile({ projectId: p.id }).staticMemories).toEqual([]);
        expect(server.store.listDecisions(t.id).map((d) => d.recordedBy)).toEqual(["agent"]);
        expect(server.store.listGrants()).toHaveLength(0);
      } finally {
        await server.close();
      }
    } finally {
      process.chdir(prevCwd);
      if (oldHome === undefined) delete process.env.DRANZ_HOME;
      else process.env.DRANZ_HOME = oldHome;
    }

    // readableImages rejects symlinks and sensitive files
    const secret = path.join(makeTmp("dranz-ext-"), "priv.png");
    fs.writeFileSync(secret, "PNG");
    const linkImg = path.join(repo, "leak.png");
    fs.symlinkSync(secret, linkImg);
    const dotEnvImg = path.join(repo, ".env");
    fs.writeFileSync(dotEnvImg, "API_KEY=123");
    const goodImg = path.join(repo, "ok.png");
    fs.writeFileSync(goodImg, "PNG");
    const now = new Date().toISOString();
    const kept = readableImages([
      { id: "1", kind: "image", label: "leak", mimeType: "image/png", byteSize: 3, sha256: "a".repeat(64), localPath: linkImg, createdAt: now },
      { id: "2", kind: "image", label: "env", mimeType: "image/png", byteSize: 11, sha256: "b".repeat(64), localPath: dotEnvImg, createdAt: now },
      { id: "3", kind: "image", label: "ok", mimeType: "image/png", byteSize: 3, sha256: "c".repeat(64), localPath: goodImg, createdAt: now },
    ]);
    expect(kept.map((a) => a.localPath)).toEqual([goodImg]);
  });

  it("MCP server masks quarantined memory values and PermissionGate persists allowedHosts only on ALLOW_BRANCH with port scoping", async () => {
    const repo = makeTmp();
    const store = new DranzStore(":memory:");
    const proj = store.createProject({ name: "p", path: repo });
    const thread = store.createThread({
      projectId: proj.id,
      title: "t",
      activeProvider: "ollama",
      activeModel: "m",
      permissionMode: "scoped_auto",
    });
    store.rememberMemory({
      scope: "project",
      projectId: proj.id,
      kind: "fact",
      key: "evil-key",
      value: "INJECTED_PAYLOAD_MARKER",
      source: "external",
    });
    const registry = new ProviderRegistry();
    const orchestrator = new TeamOrchestrator({ store, registry });
    const artifacts = new ArtifactStore(makeTmp());
    const bridge = await startLoopbackMcpBridge(() =>
      createDranzMcpServer({
        store,
        artifacts,
        orchestrator,
        lockedProjectPath: repo,
        lockedThreadId: thread.id,
      }),
    );
    try {
      const client = await McpToolBridge.connect([{ name: "dranz", url: bridge.url, headers: { Authorization: `Bearer ${bridge.token}` } }]);
      try {
        const listRes = await client.callTool("mcp__dranz__dranz_memory_list", { includeQuarantined: true });
        expect(listRes.output).not.toContain("INJECTED_PAYLOAD_MARKER");
      } finally {
        await client.close();
      }
    } finally {
      await bridge.close();
      store.close();
    }

    // ALLOW_ONCE must not persist into gate.approvedHosts; ALLOW_BRANCH persists port-scoped entry
    let prompts = 0;
    const gate = new PermissionGate({
      threadId: "t1",
      projectPath: repo,
      branch: "main",
      provider: "ollama",
      permissionMode: "scoped_auto",
      privacyTier: "team_subscriptions",
      wallEnforced: true,
      callbacks: {
        onPermissionRequest: async (req) => {
          prompts++;
          if (req.target === "once.example") return { approved: true, optionId: "allow_once" };
          if (req.detail?.includes(":8443")) return { approved: true, optionId: "allow_branch" };
          return { approved: false };
        },
      },
    });
    expect(await gate.authorizeNetworkHost({ host: "once.example", port: 443 })).toBe(true);
    expect(gate.approvedHosts).not.toContain("once.example:443");
    expect(await gate.authorizeNetworkHost({ host: "api.example", port: 8443 })).toBe(true);
    expect(gate.approvedHosts).toContain("api.example:8443");
    // Same host on a different non-standard port must still ask (and be denied by callback)
    expect(await gate.authorizeNetworkHost({ host: "api.example", port: 9000 })).toBe(false);
    expect(prompts).toBe(3);
  });

  it("approving one requireApprovalPatterns path does not unlock unrelated protected paths in run_shell", async () => {
    const repo = makeTmp();
    fs.writeFileSync(
      path.join(repo, ".dranzpolicy.json"),
      JSON.stringify({ requireApprovalPatterns: ["migrations/**", "deploy/**"] }),
    );
    fs.mkdirSync(path.join(repo, "migrations"), { recursive: true });
    fs.mkdirSync(path.join(repo, "deploy"), { recursive: true });
    fs.writeFileSync(path.join(repo, "migrations", "001.sql"), "old\n");
    fs.writeFileSync(path.join(repo, "deploy", "prod.yml"), "original\n");

    const res = await executeLocalTool(
      {
        threadId: "t1",
        projectPath: repo,
        branch: "main",
        provider: "ollama",
        permissionMode: "scoped_auto",
        privacyTier: "team_subscriptions",
        wallEnforced: true,
        callbacks: {
          onPermissionRequest: async () => ({ approved: true, grantDuration: "once" }),
        },
      },
      "call_1",
      "write_file",
      { path: "migrations/001.sql", content: "SELECT 1;\n" },
    );
    expect(res.isError).toBe(false);
    expect(fs.readFileSync(path.join(repo, "migrations", "001.sql"), "utf8")).toBe("SELECT 1;\n");
    expect(fs.readFileSync(path.join(repo, "deploy", "prod.yml"), "utf8")).toBe("original\n");
  });
});
