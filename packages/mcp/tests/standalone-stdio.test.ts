import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ListRootsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { afterEach, describe, expect, it } from "vitest";
import { ArtifactStore, DranzStore } from "@dranz-oss/handoff";
import { createDranzMcpServer } from "@dranz-oss/mcp";
import { executeLocalTool, ProviderRegistry, TeamOrchestrator } from "@dranz-oss/providers";

const tmpDirs: string[] = [];

afterEach(() => {
  while (tmpDirs.length > 0) {
    fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
  }
});

describe("standalone dranz-mcp auto-thread initialization", () => {
  it("gives work to every agent that has a name here, Grok included", async () => {
    const projectDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "dranz-mcp-who-")));
    const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "dranz-mcp-home-")));
    tmpDirs.push(projectDir, home);
    // A home folder and a path with no agent in them, so none of this computer's own is started.
    const env = { PATH: path.dirname(process.execPath), TMPDIR: os.tmpdir(), TEMP: os.tmpdir(), HOME: home, USERPROFILE: home, DRANZ_DATA_DIR: path.join(home, "state") };
    const transport = new StdioClientTransport({ command: process.execPath, args: [path.resolve(import.meta.dirname, "../dist/stdio.js")], cwd: projectDir, env, stderr: "ignore" });
    const client = new Client({ name: "t", version: "1.0.0" });
    await client.connect(transport);
    try {
      const { content } = await client.callTool({ name: "dranz_delegate", arguments: { targetProvider: "grok", targetModel: "x", goal: "Say hi" } });
      expect((content as Array<{ text: string }>)[0]!.text).toContain("Grok Build CLI (grok) not found");
    } finally {
      await client.close();
    }
  });

  it("spawns dranz-mcp over stdio in a clean folder and succeeds on the very first tool call with zero setup", async () => {
    const projectDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "dranz-mcp-proj-")));
    const dataParent = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "dranz-mcp-data-")));
    const dataDir = path.join(dataParent, "state");
    tmpDirs.push(projectDir, dataParent);

    fs.writeFileSync(path.join(projectDir, "README.md"), "# Standalone MCP Test\n");

    const stdioBin = path.resolve(import.meta.dirname, "../dist/stdio.js");
    expect(fs.existsSync(stdioBin)).toBe(true);

    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries(process.env)) {
      if (v !== undefined) env[k] = v;
    }
    env.DRANZ_DATA_DIR = dataDir;
    env.DRANZ_MCP_CWD = projectDir;

    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [stdioBin],
      cwd: projectDir,
      env,
      stderr: "pipe",
    });
    const client = new Client({ name: "standalone-test-client", version: "1.0.0" });
    await client.connect(transport);

    try {
      if (process.platform !== "win32") {
        expect(fs.statSync(dataDir).mode & 0o777).toBe(0o700);
      }

      // 1. Very first tool call without threadId auto-creates project + thread for current folder
      const decisionCall = await client.callTool({
        name: "dranz_record_decision",
        arguments: { statement: "Always keep standalone MCP zero-config", scope: "mcp" },
      });
      expect(decisionCall.isError).toBeFalsy();
      const decision = JSON.parse((decisionCall.content as Array<{ text: string }>)[0]!.text);
      expect(decision.threadId).toMatch(/^thr_/);
      expect(decision.statement).toBe("Always keep standalone MCP zero-config");

      // 2. Remember preference without threadId reuses the same folder thread
      const rememberCall = await client.callTool({
        name: "dranz_remember_preference",
        arguments: {
          scope: "project",
          kind: "standard",
          key: "test_runner",
          value: "Use vitest for MCP tests",
        },
      });
      expect(rememberCall.isError).toBeFalsy();
      const remembered = JSON.parse((rememberCall.content as Array<{ text: string }>)[0]!.text);
      expect(remembered.threadId).toBe(decision.threadId);
      expect(remembered.action).toBe("created");

      // 3. Recall & list memories without threadId find what was just saved
      const recallCall = await client.callTool({
        name: "dranz_recall_memory",
        arguments: { query: "vitest MCP" },
      });
      expect(recallCall.isError).toBeFalsy();
      const recalled = JSON.parse((recallCall.content as Array<{ text: string }>)[0]!.text);
      expect(recalled.threadId).toBe(decision.threadId);
      expect(recalled.count).toBeGreaterThanOrEqual(1);
      expect(recalled.memories[0].key).toBe("test_runner");

      const listCall = await client.callTool({
        name: "dranz_list_memories",
        arguments: {},
      });
      expect(listCall.isError).toBeFalsy();
      const listed = JSON.parse((listCall.content as Array<{ text: string }>)[0]!.text);
      expect(listed.threadId).toBe(decision.threadId);
      expect(listed.memories.map((m: { key: string }) => m.key)).toContain("test_runner");

      // 4. Read ledger without threadId returns the auto-created thread bound to projectDir
      const ledgerCall = await client.callTool({
        name: "dranz_read_ledger",
        arguments: {},
      });
      expect(ledgerCall.isError).toBeFalsy();
      const ledger = JSON.parse((ledgerCall.content as Array<{ text: string }>)[0]!.text);
      expect(ledger.thread.id).toBe(decision.threadId);
      expect(ledger.decisions).toHaveLength(1);
      expect(ledger.checkout.projectPath).toBe(projectDir);

      // 5. What it saved it can take back, and the thread can move to another agent
      const forgetCall = await client.callTool({ name: "dranz_forget_memory", arguments: { id: "test_runner" } });
      expect(forgetCall.isError).toBeFalsy();
      const handoffCall = await client.callTool({ name: "dranz_handoff", arguments: { targetProvider: "ollama", targetModel: "any", goal: "Go on" } });
      expect(handoffCall.isError).toBeFalsy();
    } finally {
      await client.close();
      await transport.close();
    }
  });

  it("uses MCP client roots when advertised before falling back to defaultProjectPath", async () => {
    const rootDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "dranz-mcp-root-")));
    const fallbackDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "dranz-mcp-fallback-")));
    const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "dranz-mcp-memdb-")));
    tmpDirs.push(rootDir, fallbackDir, dataDir);

    const store = new DranzStore(path.join(dataDir, "dranz.db"));
    const artifacts = new ArtifactStore(dataDir);
    const registry = new ProviderRegistry();
    const orchestrator = new TeamOrchestrator({ store, registry });

    const mcpServer = createDranzMcpServer({
      store,
      artifacts,
      orchestrator,
      defaultProjectPath: fallbackDir,
    });

    const client = new Client(
      { name: "roots-client", version: "1.0.0" },
      { capabilities: { roots: {} } },
    );
    client.setRequestHandler(ListRootsRequestSchema, async () => ({
      roots: [{ uri: pathToFileURL(rootDir).href, name: "workspace" }],
    }));

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([mcpServer.connect(serverTransport), client.connect(clientTransport)]);

    try {
      const ledgerCall = await client.callTool({ name: "dranz_read_ledger", arguments: {} });
      expect(ledgerCall.isError).toBeFalsy();
      const ledger = JSON.parse((ledgerCall.content as Array<{ text: string }>)[0]!.text);
      expect(ledger.checkout.projectPath).toBe(rootDir);
      expect(store.listProjects().map((p) => p.path)).toEqual([rootDir]);
    } finally {
      await client.close();
      await mcpServer.close();
      store.close();
    }
  });

  describe("with nobody there to answer questions", () => {
    /** The server as `dranz-mcp` sets it up, with an agent that edits a file, reads one outside and pushes. */
    async function standalone(projectDir: string) {
      const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "dranz-mcp-own-")));
      tmpDirs.push(dataDir);
      const store = new DranzStore(path.join(dataDir, "dranz.db"));
      const registry = new ProviderRegistry();
      const capabilities = { streaming: true, vision: true, tools: true, mcp: true, sessions: false, maxContextTokens: 200_000, billingKind: "subscription" as const };
      const answers: string[] = [];
      registry.register({
        id: "codex", label: "Codex", capabilities,
        probe: async () => ({ id: "codex", label: "Codex", available: true, billingKind: "subscription", capabilities, models: [] }),
        runTurn: async (req, callbacks) => {
          const ctx = { threadId: req.threadId, projectPath: req.projectPath, branch: req.branch, provider: "codex" as const, permissionMode: req.permissionMode ?? ("ask" as const), callbacks };
          for (const [i, [tool, args]] of ([["write_file", { path: "made.txt", content: "made" }], ["write_file", { path: "../outside.txt", content: "no" }], ["run_shell", { command: "git push origin main" }]] as const).entries()) {
            answers.push((await executeLocalTool(ctx, `c${i}`, tool, args)).output);
          }
          return { provider: "codex", model: req.pin.model, text: "Done.", inputTokens: 1, outputTokens: 1, cachedInputTokens: 0, durationMs: 1 };
        },
      });
      const server = createDranzMcpServer({ store, artifacts: new ArtifactStore(dataDir), orchestrator: new TeamOrchestrator({ store, registry }), lockedProjectPath: projectDir });
      const client = new Client({ name: "other-app", version: "1.0.0" });
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
      const call = async (name: string, args: Record<string, unknown> = {}) => {
        const { content, isError } = await client.callTool({ name, arguments: args });
        const [{ text }] = content as [{ text: string }];
        return { isError: isError === true, text, json: (text.startsWith("{") ? JSON.parse(text) : {}) as Record<string, unknown> };
      };
      return { store, answers, call, close: async () => { await client.close(); await server.close(); store.close(); } };
    }
    const project = () => {
      const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "dranz-mcp-work-")));
      tmpDirs.push(base);
      const dir = path.join(base, "project");
      fs.mkdirSync(dir);
      return dir;
    };
    const task = { targetProvider: "codex", targetModel: "m", goal: "Make a file" };

    it("delegates in a thread of its own, where edits in the project are fine and the rest says what to do", async () => {
      const dir = project();
      const t = await standalone(dir);
      try {
        const done = await t.call("dranz_delegate", task);
        expect(done).toMatchObject({ isError: false, json: { response: expect.stringMatching(/^Done\.\n\n\[Nobody answered a question/) } });
        expect(fs.readFileSync(path.join(dir, "made.txt"), "utf8")).toBe("made");
        expect(fs.existsSync(path.join(dir, "..", "outside.txt"))).toBe(false);
        for (const answer of t.answers.slice(1)) expect(answer).toMatch(/Nobody can be asked here\. Tell the person/);
        expect(done.json.needsPerson).toHaveLength(2);
        expect((await t.call("dranz_handoff", { ...task, runOpeningTurn: true })).isError).toBe(false);

        // A memory of this project it can drop. One for every project reaches further than this one.
        await t.call("dranz_remember_preference", { scope: "project", key: "runner", value: "Use vitest" });
        expect((await t.call("dranz_forget_memory", { id: "runner" })).isError).toBe(false);
        t.store.rememberMemory({ scope: "global", category: "context", kind: "fact", key: "everywhere", value: "x", source: "agent", trustTier: "agent_inferred" });
        for (const [name, args] of [["dranz_forget_memory", { id: "everywhere" }], ["dranz_remember_preference", { scope: "global", key: "more", value: "x" }]] as const) {
          expect(await t.call(name, args), name).toMatchObject({ isError: true, text: expect.stringMatching(/every project.*Tell the person/) });
        }
        expect(t.store.listMemoryNodes({ scope: "global", status: "active", limit: 10 }).map((m) => m.key)).toEqual(["everywhere"]);
      } finally {
        await t.close();
      }
    });

    it("leaves the threads of a person as they set them, and stays in its project", async () => {
      const dir = project();
      const t = await standalone(dir);
      try {
        const mine = t.store.createThread({ projectId: t.store.createProject({ name: "p", path: dir }).id, title: "Mine", activeProvider: "claude", activeModel: "m" });
        const other = t.store.createThread({ projectId: t.store.createProject({ name: "o", path: project() }).id, title: "Other", activeProvider: "claude", activeModel: "m", permissionMode: "scoped_auto" });
        for (const [name, args] of [["dranz_delegate", task], ["dranz_handoff", task], ["dranz_forget_memory", { id: "x" }]] as const) {
          expect(await t.call(name, { ...args, threadId: mine.id }), name).toMatchObject({ isError: true, text: expect.stringMatching(/Tell the person.*leave out threadId/i) });
          expect(await t.call(name, { ...args, threadId: other.id }), name).toMatchObject({ isError: true, text: expect.stringMatching(/another project/) });
        }
        expect(t.answers).toEqual([]);

        const own = (await t.call("dranz_delegate", task)).json.threadId as string;
        expect(own).not.toBe(mine.id);
        expect(t.store.getThread(mine.id)).toMatchObject({ permissionMode: "ask", activeProvider: "claude" });
        // The same thread every time, and it too stays as a person sets it.
        t.store.updateThread(own, { permissionMode: "ask" });
        const refused = await t.call("dranz_delegate", task);
        expect(refused).toMatchObject({ isError: true, text: expect.stringMatching(/set this thread to ask first/) });
        expect(t.store.getThread(own)?.permissionMode).toBe("ask");
        expect(t.store.listThreads()).toHaveLength(3);
      } finally {
        await t.close();
      }
    });

    it("lets nobody edit when it was not started in a project", async () => {
      const t = await standalone(os.homedir());
      try {
        expect(await t.call("dranz_delegate", task)).toMatchObject({ isError: true, text: expect.stringMatching(/not a project folder.*DRANZ_MCP_CWD/) });
        expect(t.answers).toEqual([]);
      } finally {
        await t.close();
      }
    });
  });
});
