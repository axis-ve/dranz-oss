import type { ArtifactRef, Decision, HandoffPacketV1, ThreadRecord, UsageSummary } from "@dranz-oss/protocol";

/** Everything recorded about a thread. */
export interface ThreadLedger {
  thread: ThreadRecord;
  decisions: Decision[];
  artifacts: ArtifactRef[];
  handoffs: HandoffPacketV1[];
  usage: UsageSummary;
}

/** A place in a thread that matches a search. */
export interface SearchHit {
  entityType: "thread" | "event" | "decision" | "artifact";
  entityId: string;
  threadId: string;
  title: string;
  snippet: string;
  rank: number;
}

/** FTS5 index and triggers for `memory_nodes`, shared by initial setup and migrations. */
export const MEMORY_FTS_SQL = `
  CREATE VIRTUAL TABLE IF NOT EXISTS memory_fts USING fts5(mem_key, mem_value, tags, paths, norm_text, tokenize='porter unicode61');

  CREATE TRIGGER IF NOT EXISTS memory_fts_insert AFTER INSERT ON memory_nodes BEGIN
    INSERT INTO memory_fts (rowid, mem_key, mem_value, tags, paths, norm_text) VALUES (new.seq, new.mem_key, new.mem_value, new.tags_json,
      (SELECT group_concat(json_extract(value, '$.path'), ' ') FROM json_each(new.anchor_files_json)), new.norm_text);
  END;
  CREATE TRIGGER IF NOT EXISTS memory_fts_delete AFTER DELETE ON memory_nodes BEGIN
    DELETE FROM memory_fts WHERE rowid = old.seq;
  END;
  CREATE TRIGGER IF NOT EXISTS memory_fts_update AFTER UPDATE ON memory_nodes
  WHEN old.mem_key != new.mem_key OR old.mem_value != new.mem_value OR old.tags_json != new.tags_json
    OR old.anchor_files_json != new.anchor_files_json OR old.norm_text != new.norm_text BEGIN
    DELETE FROM memory_fts WHERE rowid = old.seq;
    INSERT INTO memory_fts (rowid, mem_key, mem_value, tags, paths, norm_text) VALUES (new.seq, new.mem_key, new.mem_value, new.tags_json,
      (SELECT group_concat(json_extract(value, '$.path'), ' ') FROM json_each(new.anchor_files_json)), new.norm_text);
  END;
`;

/** Graph edges and vector embeddings tables, shared by initial setup and step 7 migration. */
export const MEMORY_GRAPH_SQL = `
  CREATE TABLE IF NOT EXISTS memory_edges (
    seq INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    from_id TEXT NOT NULL REFERENCES memory_nodes(id) ON DELETE CASCADE,
    to_id TEXT NOT NULL REFERENCES memory_nodes(id) ON DELETE CASCADE,
    relation TEXT NOT NULL CHECK(relation IN ('updates', 'extends', 'derives', 'contradicts')),
    reason TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_memory_edges_from ON memory_edges(from_id);
  CREATE INDEX IF NOT EXISTS idx_memory_edges_to ON memory_edges(to_id);
  CREATE INDEX IF NOT EXISTS idx_memory_edges_rel ON memory_edges(relation);

  CREATE TABLE IF NOT EXISTS memory_embeddings (
    memory_id TEXT PRIMARY KEY REFERENCES memory_nodes(id) ON DELETE CASCADE,
    model TEXT NOT NULL,
    dims INTEGER NOT NULL,
    vector BLOB NOT NULL,
    updated_at TEXT NOT NULL
  );
`;

/** What a new database looks like. Changing it for existing ones takes a step in migrate.ts. */
export const SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS projects (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    path TEXT NOT NULL UNIQUE,
    privacy_tier TEXT NOT NULL DEFAULT 'team_subscriptions',
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS threads (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    active_provider TEXT NOT NULL,
    active_model TEXT NOT NULL,
    active_effort TEXT,
    permission_mode TEXT NOT NULL DEFAULT 'ask',
    privacy_tier TEXT NOT NULL DEFAULT 'team_subscriptions',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS events (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    id TEXT NOT NULL UNIQUE,
    thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    type TEXT NOT NULL,
    provider TEXT,
    model TEXT,
    payload_json TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_events_thread_seq ON events(thread_id, seq);

  CREATE TABLE IF NOT EXISTS artifacts (
    id TEXT PRIMARY KEY,
    thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    sha256 TEXT NOT NULL,
    kind TEXT NOT NULL,
    mime_type TEXT NOT NULL,
    byte_size INTEGER NOT NULL,
    width INTEGER,
    height INTEGER,
    local_path TEXT NOT NULL,
    label TEXT NOT NULL,
    caption_summary TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_artifacts_thread ON artifacts(thread_id);

  CREATE TABLE IF NOT EXISTS decisions (
    id TEXT PRIMARY KEY,
    thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    statement TEXT NOT NULL,
    rationale TEXT,
    scope TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'active',
    source_provider TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_decisions_thread ON decisions(thread_id);

  CREATE TABLE IF NOT EXISTS handoffs (
    packet_id TEXT PRIMARY KEY,
    thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    mode TEXT NOT NULL,
    source_provider TEXT NOT NULL,
    target_provider TEXT NOT NULL,
    target_model TEXT NOT NULL,
    packet_json TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_handoffs_thread ON handoffs(thread_id);

  CREATE TABLE IF NOT EXISTS provider_sessions (
    thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    provider TEXT NOT NULL,
    session_id TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (thread_id, provider)
  );

  CREATE TABLE IF NOT EXISTS usage_ledger (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    thread_id TEXT NOT NULL,
    provider TEXT NOT NULL,
    model TEXT NOT NULL,
    billing_kind TEXT NOT NULL,
    input_tokens INTEGER NOT NULL,
    output_tokens INTEGER NOT NULL,
    cached_input_tokens INTEGER NOT NULL DEFAULT 0,
    estimated_cost_usd REAL,
    estimated_savings_usd REAL,
    shared_kv_reads INTEGER,
    naive_kv_reads INTEGER,
    duration_ms INTEGER,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_usage_project ON usage_ledger(project_id);
  CREATE INDEX IF NOT EXISTS idx_usage_thread ON usage_ledger(thread_id);

  CREATE TABLE IF NOT EXISTS grants (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    thread_id TEXT REFERENCES threads(id) ON DELETE CASCADE,
    branch TEXT NOT NULL,
    tool_kind TEXT NOT NULL,
    scope_pattern TEXT NOT NULL,
    duration TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_grants_project ON grants(project_id);
  CREATE INDEX IF NOT EXISTS idx_grants_thread ON grants(thread_id);

  CREATE TABLE IF NOT EXISTS memory_nodes (
    seq INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
    scope TEXT NOT NULL,
    category TEXT NOT NULL,
    kind TEXT NOT NULL,
    mem_key TEXT NOT NULL,
    mem_value TEXT NOT NULL,
    tags_json TEXT NOT NULL,
    trust_tier TEXT NOT NULL,
    status TEXT NOT NULL,
    is_latest INTEGER NOT NULL,
    version INTEGER NOT NULL,
    root_id TEXT NOT NULL,
    supersedes_id TEXT,
    source TEXT NOT NULL,
    source_thread_id TEXT,
    source_provider TEXT,
    privacy_tier TEXT,
    valid_until TEXT,
    forget_after TEXT,
    anchor_branch TEXT,
    anchor_commit_sha TEXT,
    anchor_files_json TEXT NOT NULL,
    quarantine_reason TEXT,
    quarantine_findings_json TEXT NOT NULL,
    redaction_count INTEGER NOT NULL,
    access_count INTEGER NOT NULL DEFAULT 0,
    last_accessed_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    norm_text TEXT NOT NULL DEFAULT ''
  );
  CREATE INDEX IF NOT EXISTS idx_memory_nodes_key ON memory_nodes(scope, project_id, mem_key);
  CREATE INDEX IF NOT EXISTS idx_memory_nodes_root ON memory_nodes(root_id, version);
  CREATE INDEX IF NOT EXISTS idx_memory_nodes_project_state ON memory_nodes(project_id, status, is_latest, kind);
  CREATE INDEX IF NOT EXISTS idx_memory_nodes_scope_state ON memory_nodes(scope, status, is_latest, kind);

${MEMORY_GRAPH_SQL}
${MEMORY_FTS_SQL}

  CREATE VIRTUAL TABLE IF NOT EXISTS search_fts USING fts5(
    entity_type UNINDEXED,
    entity_id UNINDEXED,
    thread_id UNINDEXED,
    title,
    body,
    tokenize='porter unicode61'
  );
`;
