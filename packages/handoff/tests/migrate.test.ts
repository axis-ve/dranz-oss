import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DranzStore, STORE_SCHEMA_VERSION } from "@dranz-oss/handoff";

let dir: string;
let file: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "migrate-"));
  file = path.join(dir, "store.db");
});
afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
});

const OLD_MEMORIES = `
  CREATE TABLE IF NOT EXISTS user_memories (id TEXT PRIMARY KEY, project_id TEXT REFERENCES projects(id) ON DELETE CASCADE, scope TEXT NOT NULL,
    category TEXT NOT NULL, mem_key TEXT NOT NULL, mem_value TEXT NOT NULL, source TEXT NOT NULL DEFAULT 'commander', updated_at TEXT NOT NULL);
  INSERT INTO user_memories VALUES ('a', NULL, 'global', 'preference', 'tone', 'Be brief', 'user', '2026-01-01T00:00:00.000Z');
  INSERT INTO user_memories VALUES ('b', 'p', 'project', 'standard', 'pm', 'Use pnpm', 'commander', '2026-01-02T00:00:00.000Z');`;
const PROJECT = `CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL, path TEXT NOT NULL UNIQUE, privacy_tier TEXT NOT NULL DEFAULT 'team_subscriptions', created_at TEXT NOT NULL);
  INSERT INTO projects VALUES ('p', 'P', '/nowhere/p', 'team_subscriptions', '2026-01-01');`;

function setUp(sql: string): void {
  const db = new DatabaseSync(file);
  db.exec(sql);
  db.close();
}

describe("opening a new database", () => {
  it("works for several programs at the same moment", async () => {
    const open = `
      const { DranzStore } = await import(${JSON.stringify(import.meta.resolve("@dranz-oss/handoff"))});
      const [file, at] = process.argv.slice(1);
      while (Date.now() < Number(at));
      new DranzStore(file).close();`;
    for (let round = 0; round < 6; round++) {
      const at = String(Date.now() + 500);
      const problems = await Promise.all([1, 2, 3].map(() => new Promise<string>((done) => {
        const child = spawn(process.execPath, ["--no-warnings", "--input-type=module", "-e", open, path.join(dir, `new-${round}.db`), at]);
        let said = "";
        child.stderr.on("data", (text) => (said += text));
        child.on("close", () => done(said));
      })));
      expect(problems).toEqual(["", "", ""]);
    }
  });
});

describe("opening an older database", () => {
  it("finds a thread that an earlier version renamed by its new title", () => {
    const old = new DranzStore(file);
    const { id } = old.createThread({ projectId: old.createProject({ name: "P", path: dir }).id, title: "Untitled draft", activeProvider: "venice", activeModel: "m" });
    old.db.prepare("UPDATE threads SET title = 'Invoice export' WHERE id = ?").run(id);
    old.close();
    const store = new DranzStore(file);
    expect(store.search("invoice").map((hit) => hit.entityId)).toEqual([id]);
    expect(store.search("untitled")).toEqual([]);
    store.close();
  });

  it("moves saved memories over once, and again if an older version writes more", () => {
    setUp(PROJECT + OLD_MEMORIES);
    let store = new DranzStore(file);
    expect(store.listMemoryNodes().map((m) => [m.key, m.value, m.trustTier, m.updatedAt])).toEqual([
      ["pm", "Use pnpm", "agent_inferred", "2026-01-02T00:00:00.000Z"],
      ["tone", "Be brief", "user_verified", "2026-01-01T00:00:00.000Z"],
    ]);
    expect(store.retrieveMemories({ query: "pnpm", projectId: "p" })).toHaveLength(1);
    store.forgetMemory(store.listMemoryNodes()[1]!.id, { hardDelete: true });
    store.close();

    store = new DranzStore(file);
    expect(store.listMemoryNodes().map((m) => m.key)).toEqual(["pm"]);
    store.db.exec(OLD_MEMORIES.replace("Be brief", "Be kind"));
    store.close();
    store = new DranzStore(file);
    expect(store.listMemoryNodes().map((m) => m.value).sort()).toEqual(["Be kind", "Use pnpm"]);
    store.close();
  });

  it("opens one made by the unreleased memory engine, with its history and disagreements", () => {
    const node = (id: string, status: string, latest: number, version: number, supersedes: string | null, trust: string, value: string) =>
      `INSERT INTO memory_nodes VALUES ('${id}', 'p', 'project', 'standard', 'standard', 'pm', '${value}', NULL, '["x"]', '${trust}', '${status}', ${latest}, ${version}, 'v1',
        ${supersedes ? `'${supersedes}'` : "NULL"}, 'user', NULL, NULL, 't', 't', NULL, NULL, 't', 3, 90, 'main', 'abc', '[{"path":"src/a.ts","sha256":"0"}]', NULL, '[]', 0, 't', 't${version}');`;
    setUp(`${PROJECT}
      CREATE TABLE memory_nodes (id TEXT PRIMARY KEY, project_id TEXT REFERENCES projects(id) ON DELETE CASCADE, scope TEXT NOT NULL, category TEXT NOT NULL, kind TEXT NOT NULL,
        mem_key TEXT NOT NULL, mem_value TEXT NOT NULL, summary TEXT, tags_json TEXT NOT NULL DEFAULT '[]', trust_tier TEXT NOT NULL DEFAULT 'agent_inferred', status TEXT NOT NULL DEFAULT 'active',
        is_latest INTEGER NOT NULL DEFAULT 1, version INTEGER NOT NULL DEFAULT 1, root_id TEXT NOT NULL, supersedes_id TEXT, source TEXT NOT NULL DEFAULT 'commander', source_thread_id TEXT,
        source_provider TEXT, observed_at TEXT NOT NULL, valid_from TEXT NOT NULL, valid_until TEXT, forget_after TEXT, last_accessed_at TEXT NOT NULL, access_count INTEGER NOT NULL DEFAULT 0,
        stability_days REAL NOT NULL DEFAULT 90, anchor_branch TEXT, anchor_commit_sha TEXT, anchor_files_json TEXT NOT NULL DEFAULT '[]', quarantine_reason TEXT,
        quarantine_findings_json TEXT NOT NULL DEFAULT '[]', redaction_count INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE INDEX idx_memory_nodes_lookup ON memory_nodes(scope, project_id, status, is_latest);
      CREATE INDEX idx_memory_nodes_root ON memory_nodes(root_id, version);
      CREATE INDEX idx_memory_nodes_key ON memory_nodes(mem_key);
      CREATE TABLE memory_edges (id TEXT PRIMARY KEY, from_id TEXT NOT NULL REFERENCES memory_nodes(id) ON DELETE CASCADE, to_id TEXT NOT NULL, relation TEXT NOT NULL, reason TEXT, created_at TEXT NOT NULL);
      CREATE VIRTUAL TABLE memory_fts USING fts5(memory_id UNINDEXED, project_id UNINDEXED, scope UNINDEXED, mem_key, body, tags, anchor_paths, tokenize='porter unicode61');
      ${node("v1", "superseded", 0, 1, null, "user_verified", "npm")}
      ${node("v2", "active", 1, 2, "v1", "user_verified", "pnpm")}
      ${node("v3", "quarantined", 0, 3, "v2", "agent_inferred", "yarn")}
      INSERT INTO memory_edges VALUES ('e', 'v3', 'v2', 'contradicts', NULL, 't');
      ${OLD_MEMORIES.split("INSERT")[0]}
      INSERT INTO user_memories VALUES ('v1', 'p', 'project', 'standard', 'pm', 'pnpm', 'user', 't2');`);
    const store = new DranzStore(file);
    expect(store.getMemoryHistory("v2").map((m) => [m.id, m.status])).toEqual([["v1", "superseded"], ["v2", "active"], ["v3", "quarantined"]]);
    expect(store.listMemoryConflicts("p")).toMatchObject([{ active: { id: "v2" }, conflicting: { id: "v3" } }]);
    expect(store.retrieveMemories({ query: "src/a.ts", projectId: "p" }).map((h) => h.memory.id)).toEqual(["v2"]);
    expect(store.rememberMemory({ scope: "project", projectId: "p", kind: "standard", key: "pm", value: "bun", source: "user" }).memory.version).toBe(4);
    const tables = store.db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'memory_%' AND name NOT LIKE 'memory_fts%' ORDER BY name")
      .all();
    expect(tables).toEqual([{ name: "memory_edges" }, { name: "memory_embeddings" }, { name: "memory_nodes" }]);
    const edgeCols = (store.db.prepare("PRAGMA table_info(memory_edges)").all() as Array<{ name: string }>).map((c) => c.name);
    expect(edgeCols).toContain("seq");
    expect(store.listMemoryEdges({ relation: "updates" }).some((e) => e.fromId === "v2" && e.toId === "v1")).toBe(true);
    store.close();
  });

  it("upgrades a release/next v6 database to v7, adding graph/embedding tables and backfilling updates edges", () => {
    setUp(`
      ${PROJECT}
      CREATE TABLE threads (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, title TEXT NOT NULL, active_provider TEXT NOT NULL, active_model TEXT NOT NULL, active_effort TEXT, permission_mode TEXT NOT NULL DEFAULT 'ask', privacy_tier TEXT NOT NULL DEFAULT 'team_subscriptions', computer_kind TEXT, computer_id TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
      INSERT INTO threads VALUES ('t1', 'p', 'T', 'claude', 'm', NULL, 'ask', 'team_subscriptions', NULL, NULL, '2026-01-01', '2026-01-01');
      CREATE TABLE provider_sessions (thread_id TEXT NOT NULL, provider TEXT NOT NULL, session_id TEXT NOT NULL, updated_at TEXT NOT NULL, seen_seq INTEGER, PRIMARY KEY (thread_id, provider));
      INSERT INTO provider_sessions VALUES ('t1', 'claude', 'sess-1', '2026-01-01', 42);
      CREATE TABLE memory_nodes (
        seq INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
        scope TEXT NOT NULL, category TEXT NOT NULL, kind TEXT NOT NULL, mem_key TEXT NOT NULL, mem_value TEXT NOT NULL,
        tags_json TEXT NOT NULL, trust_tier TEXT NOT NULL, status TEXT NOT NULL, is_latest INTEGER NOT NULL,
        version INTEGER NOT NULL, root_id TEXT NOT NULL, supersedes_id TEXT, source TEXT NOT NULL,
        source_thread_id TEXT, source_provider TEXT, valid_until TEXT, forget_after TEXT, anchor_branch TEXT,
        anchor_commit_sha TEXT, anchor_files_json TEXT NOT NULL, quarantine_reason TEXT,
        quarantine_findings_json TEXT NOT NULL, redaction_count INTEGER NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
        norm_text TEXT NOT NULL DEFAULT ''
      );
      CREATE VIRTUAL TABLE memory_fts USING fts5(mem_key, mem_value, tags, paths, norm_text, tokenize='porter unicode61');
      CREATE TRIGGER memory_fts_insert AFTER INSERT ON memory_nodes BEGIN
        INSERT INTO memory_fts (rowid, mem_key, mem_value, tags, paths, norm_text) VALUES (new.seq, new.mem_key, new.mem_value, new.tags_json, '', new.norm_text);
      END;
      CREATE TRIGGER memory_fts_update AFTER UPDATE ON memory_nodes
      WHEN old.mem_key != new.mem_key OR old.mem_value != new.mem_value OR old.tags_json != new.tags_json OR old.anchor_files_json != new.anchor_files_json OR old.norm_text != new.norm_text BEGIN
        DELETE FROM memory_fts WHERE rowid = old.seq;
        INSERT INTO memory_fts (rowid, mem_key, mem_value, tags, paths, norm_text) VALUES (new.seq, new.mem_key, new.mem_value, new.tags_json, '', new.norm_text);
      END;
      INSERT INTO memory_nodes VALUES (1, 'm1', 'p', 'project', 'context', 'fact', 'auth', 'Old verifier', '[]', 'user_verified', 'superseded', 0, 1, 'm1', NULL, 'user', NULL, NULL, '2026-01-02T00:00:00.000Z', NULL, NULL, NULL, '[]', NULL, '[]', 0, '2026-01-01T00:00:00.000Z', '2026-01-02T00:00:00.000Z', 'auth old verifier');
      INSERT INTO memory_nodes VALUES (2, 'm2', 'p', 'project', 'context', 'fact', 'auth', 'Calls verifyEdDsaToken with better-sqlite3 and 36px inputs', '["auth"]', 'user_verified', 'active', 1, 2, 'm1', 'm1', 'user', NULL, NULL, NULL, NULL, NULL, NULL, '[]', NULL, '[]', 0, '2026-01-02T00:00:00.000Z', '2026-01-02T00:00:00.000Z', 'auth');
      INSERT INTO memory_nodes VALUES (3, 'm3', 'p', 'project', 'context', 'fact', 'auth', 'Agent challenge', '[]', 'agent_inferred', 'quarantined', 0, 3, 'm1', 'm2', 'commander', NULL, NULL, NULL, NULL, NULL, NULL, '[]', 'Disagrees', '[]', 0, '2026-01-03T00:00:00.000Z', '2026-01-03T00:00:00.000Z', 'agent challenge');
      PRAGMA user_version = 6;
    `);
    let store = new DranzStore(file);
    expect(store.db.prepare("PRAGMA user_version").get()).toEqual({ user_version: STORE_SCHEMA_VERSION });
    expect(store.getSessionSeen("t1", "claude")).toBe(42);
    expect(store.getMemoryHistory("m2").map((m) => m.id)).toEqual(["m1", "m2", "m3"]);
    const edges = store.listMemoryEdges({ relation: "updates" });
    expect(edges).toHaveLength(1);
    expect(edges[0]).toMatchObject({ fromId: "m2", toId: "m1", relation: "updates" });
    expect(store.retrieveMemories({ query: "dsa sqlite px", projectId: "p" }).map((h) => h.memory.id)).toEqual(["m2"]);
    store.saveMemoryEmbedding("m2", "local-embed", [0.6, 0.8, 0]);
    expect(store.getMemoryHealth({ projectId: "p" })).toMatchObject({ edgeCount: 1, embeddingCount: 1 });
    store.close();

    // Re-opening stays idempotent.
    store = new DranzStore(file);
    expect(store.listMemoryEdges({ relation: "updates" })).toHaveLength(1);
    store.close();
  });

  it("upgrades a feat/memory-graph-v2 v5 database (lacking seen_seq and norm_text) to v7 while preserving edges and embeddings", () => {
    setUp(`
      ${PROJECT}
      CREATE TABLE threads (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, title TEXT NOT NULL, active_provider TEXT NOT NULL, active_model TEXT NOT NULL, active_effort TEXT, permission_mode TEXT NOT NULL DEFAULT 'ask', privacy_tier TEXT NOT NULL DEFAULT 'team_subscriptions', computer_kind TEXT, computer_id TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
      INSERT INTO threads VALUES ('t1', 'p', 'T', 'claude', 'm', NULL, 'ask', 'team_subscriptions', NULL, NULL, '2026-01-01', '2026-01-01');
      CREATE TABLE provider_sessions (thread_id TEXT NOT NULL, provider TEXT NOT NULL, session_id TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY (thread_id, provider));
      INSERT INTO provider_sessions VALUES ('t1', 'claude', 'sess-v5', '2026-01-01');
      CREATE TABLE memory_nodes (
        seq INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
        scope TEXT NOT NULL, category TEXT NOT NULL, kind TEXT NOT NULL, mem_key TEXT NOT NULL, mem_value TEXT NOT NULL,
        tags_json TEXT NOT NULL, trust_tier TEXT NOT NULL, status TEXT NOT NULL, is_latest INTEGER NOT NULL,
        version INTEGER NOT NULL, root_id TEXT NOT NULL, supersedes_id TEXT, source TEXT NOT NULL,
        source_thread_id TEXT, source_provider TEXT, valid_until TEXT, forget_after TEXT, anchor_branch TEXT,
        anchor_commit_sha TEXT, anchor_files_json TEXT NOT NULL, quarantine_reason TEXT,
        quarantine_findings_json TEXT NOT NULL, redaction_count INTEGER NOT NULL,
        access_count INTEGER NOT NULL DEFAULT 0, last_accessed_at TEXT, search_tokens TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE memory_edges (
        seq INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE,
        from_id TEXT NOT NULL REFERENCES memory_nodes(id) ON DELETE CASCADE,
        to_id TEXT NOT NULL REFERENCES memory_nodes(id) ON DELETE CASCADE,
        relation TEXT NOT NULL CHECK(relation IN ('updates', 'extends', 'derives', 'contradicts')),
        reason TEXT, created_at TEXT NOT NULL
      );
      CREATE TABLE memory_embeddings (
        memory_id TEXT PRIMARY KEY REFERENCES memory_nodes(id) ON DELETE CASCADE,
        model TEXT NOT NULL, dims INTEGER NOT NULL, vector BLOB NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE VIRTUAL TABLE memory_fts USING fts5(mem_key, mem_value, tags, paths, tokens, tokenize='porter unicode61');
      INSERT INTO memory_nodes VALUES (1, 'seed', 'p', 'project', 'context', 'fact', 'phoenix_scheduler', 'Runs nightly batch', '[]', 'user_verified', 'active', 1, 1, 'seed', NULL, 'user', NULL, NULL, NULL, NULL, NULL, NULL, '[]', NULL, '[]', 0, 3, '2026-01-05T00:00:00.000Z', '', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');
      INSERT INTO memory_nodes VALUES (2, 'derived', 'p', 'project', 'context', 'fact', 'worker_cap', 'Cap workers at four', '[]', 'user_verified', 'active', 1, 1, 'derived', NULL, 'user', NULL, NULL, NULL, NULL, NULL, NULL, '[]', NULL, '[]', 0, 0, NULL, '', '2026-01-02T00:00:00.000Z', '2026-01-02T00:00:00.000Z');
      INSERT INTO memory_edges VALUES (1, 'edge_existing', 'derived', 'seed', 'derives', 'From branch', '2026-01-02T00:00:00.000Z');
      INSERT INTO memory_embeddings VALUES ('seed', 'local-embed', 2, X'0000803F00000000', '2026-01-02T00:00:00.000Z');
      PRAGMA user_version = 5;
    `);
    let store = new DranzStore(file);
    expect(store.db.prepare("PRAGMA user_version").get()).toEqual({ user_version: STORE_SCHEMA_VERSION });
    // Step 5's missing `seen_seq` column was added cleanly so session tracking works without throwing.
    expect(store.getSessionSeen("t1", "claude")).toBeUndefined();
    store.setSessionSeen("t1", "claude", 17);
    expect(store.getSessionSeen("t1", "claude")).toBe(17);
    // Existing edges, embeddings, and access counters survive intact.
    expect(store.listMemoryEdges({ memoryId: "derived", relation: "derives" })).toMatchObject([
      { id: "edge_existing", fromId: "derived", toId: "seed", relation: "derives" },
    ]);
    expect(store.getMemory("seed")).toMatchObject({ accessCount: 3, lastAccessedAt: "2026-01-05T00:00:00.000Z" });
    expect(store.getMemoryHealth({ projectId: "p" })).toMatchObject({ edgeCount: 1, embeddingCount: 1 });
    // Rebuilt FTS5 (`norm_text`) + 1-hop graph expansion + dense vector search all work immediately.
    expect(store.retrieveMemories({ query: "phoenix_scheduler", projectId: "p" }).map((h) => h.memory.id)).toEqual(["seed", "derived"]);
    expect(store.retrieveMemories({ query: "", queryEmbedding: [1, 0], projectId: "p" })[0]?.memory.id).toBe("seed");
    // Writing a new memory works cleanly despite leftover `search_tokens` column with DEFAULT ''.
    expect(store.rememberMemory({ scope: "project", projectId: "p", kind: "fact", key: "after_mig", value: "Works cleanly", source: "user" }).action).toBe("created");
    store.close();

    // Re-opening stays idempotent.
    store = new DranzStore(file);
    expect(store.getSessionSeen("t1", "claude")).toBe(17);
    expect(store.listMemoryEdges({ memoryId: "derived", relation: "derives" })).toHaveLength(1);
    store.close();
  });

  it("makes older conversations searchable", () => {
    setUp(`${PROJECT}
      CREATE TABLE threads (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, title TEXT NOT NULL, active_provider TEXT NOT NULL, active_model TEXT NOT NULL, permission_mode TEXT NOT NULL DEFAULT 'ask',
        privacy_tier TEXT NOT NULL DEFAULT 'team_subscriptions', created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
      INSERT INTO threads VALUES ('t', 'p', 'Billing', 'claude', 'm', 'ask', 'team_subscriptions', 'x', 'x');
      CREATE TABLE events (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, thread_id TEXT NOT NULL, type TEXT NOT NULL, provider TEXT, model TEXT, payload_json TEXT NOT NULL, created_at TEXT NOT NULL);
      INSERT INTO events (id, thread_id, type, payload_json, created_at) VALUES ('e1', 't', 'user_message', '{"text":"invoice rounding"}', 'x'), ('e2', 't', 'assistant_message', 'not json', 'x'), ('e3', 't', 'tool_event', '{"text":"rounding"}', 'x');`);
    const store = new DranzStore(file);
    expect(store.search("rounding").map((h) => h.entityId)).toEqual(["e1"]);
    expect(store.search("billing").map((h) => h.entityType)).toEqual(["thread"]);
    store.close();
  });

  it("changes nothing when a step fails, and says so for a newer database", () => {
    setUp(PROJECT + OLD_MEMORIES);
    const real = DatabaseSync.prototype.exec;
    vi.spyOn(DatabaseSync.prototype, "exec").mockImplementation(function (this: DatabaseSync, sql: string) {
      if (sql.startsWith("DROP TABLE user_memories")) throw new Error("disk full");
      return real.call(this, sql);
    });
    expect(() => new DranzStore(file)).toThrow("disk full");
    vi.restoreAllMocks();
    let store = new DranzStore(file);
    expect(store.listMemoryNodes()).toHaveLength(2);
    store.db.exec("PRAGMA user_version = 99");
    store.close();
    expect(() => new DranzStore(file)).toThrow("newer version");
  });
});
