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
    thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    provider TEXT NOT NULL,
    model TEXT NOT NULL,
    billing_kind TEXT NOT NULL,
    input_tokens INTEGER NOT NULL,
    output_tokens INTEGER NOT NULL,
    cached_input_tokens INTEGER NOT NULL DEFAULT 0,
    estimated_cost_usd REAL NOT NULL,
    estimated_savings_usd REAL NOT NULL,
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

  CREATE TABLE IF NOT EXISTS user_memories (
    id TEXT PRIMARY KEY,
    project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
    scope TEXT NOT NULL,
    category TEXT NOT NULL,
    mem_key TEXT NOT NULL,
    mem_value TEXT NOT NULL,
    source TEXT NOT NULL DEFAULT 'commander',
    updated_at TEXT NOT NULL
  );
  CREATE UNIQUE INDEX IF NOT EXISTS idx_user_memories_scope_key ON user_memories(scope, COALESCE(project_id, ''), mem_key);

  CREATE VIRTUAL TABLE IF NOT EXISTS search_fts USING fts5(
    entity_type UNINDEXED,
    entity_id UNINDEXED,
    thread_id UNINDEXED,
    title,
    body,
    tokenize='porter unicode61'
  );
