import type { DatabaseSync } from "node:sqlite";
import { MemoryCategorySchema, type CodeAnchor } from "@dranz-oss/protocol";
import { addMemoryEdge } from "./memory/graph.js";
import { buildMemoryNormText } from "./memory/normalize.js";
import { rememberMemory } from "./memory/write.js";
import { inTransaction, parseJson } from "./sqlite.js";
import { MEMORY_FTS_SQL, MEMORY_GRAPH_SQL, SCHEMA_SQL } from "./store-schema.js";

/** Each step runs once per database, in order. Add new ones at the end and never edit an old one. */
const STEPS: Array<(db: DatabaseSync) => void> = [toVersion1, toVersion2, toVersion3, toVersion4, toVersion5, toVersion6, toVersion7, toVersion8];
export const STORE_SCHEMA_VERSION = STEPS.length;

/** Brings a database up to the current schema. Every step is saved whole or not at all. */
export function migrate(db: DatabaseSync): void {
  const version = () => (db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version;
  if (version() > STEPS.length) throw new Error("This database was made by a newer version of @dranz-oss/handoff. Update the package to open it.");

  if (version() < STEPS.length) {
    db.exec("PRAGMA foreign_keys = OFF");
    try {
      inTransaction(db, () => {
        for (let step = version(); step < STEPS.length; step++) {
          STEPS[step]!(db);
          db.exec(`PRAGMA user_version = ${step + 1}`);
        }
      });
    } finally {
      db.exec("PRAGMA foreign_keys = ON");
    }
  }
  moveOldMemories(db);
  indexNewTitles(db);
}

/** Up to 0.2.1 a renamed thread was found by its old title only. No step of its own, so those versions can still open the database. */
function indexNewTitles(db: DatabaseSync): void {
  if (columns(db, "search_fts").length === 0 || columns(db, "threads").length === 0) return;
  const stale = db.prepare("SELECT f.rowid AS row, t.title FROM search_fts f JOIN threads t ON t.id = f.entity_id WHERE f.entity_type = 'thread' AND f.title != t.title").all() as Array<{ row: number; title: string }>;
  const update = db.prepare("UPDATE search_fts SET title = ?, body = ? WHERE rowid = ?");
  for (const { row, title } of stale) update.run(title, title, row);
}

const columns = (db: DatabaseSync, table: string): string[] =>
  (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map((c) => c.name);
const countRows = (db: DatabaseSync, table: string): number =>
  (db.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get() as { c: number }).c;
const addColumnIfMissing = (db: DatabaseSync, table: string, col: string, def: string) => {
  if (!columns(db, table).includes(col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`);
};

function refreshMemoryNormText(db: DatabaseSync, onlyEmpty: boolean): void {
  const rows = db
    .prepare("SELECT seq, mem_key, mem_value, tags_json, anchor_files_json, norm_text FROM memory_nodes")
    .all() as Array<{ seq: number; mem_key: string; mem_value: string; tags_json: string; anchor_files_json: string; norm_text: string }>;
  const updateNorm = db.prepare("UPDATE memory_nodes SET norm_text = ? WHERE seq = ?");
  for (const row of rows) {
    if (onlyEmpty && row.norm_text) continue;
    const norm = buildMemoryNormText({
      key: row.mem_key, value: row.mem_value,
      tags: parseJson<string[]>(row.tags_json, []),
      anchorFiles: parseJson<CodeAnchor[]>(row.anchor_files_json, []),
    });
    if (norm !== row.norm_text) updateNorm.run(norm, row.seq);
  }
}

function toVersion1(db: DatabaseSync): void {
  const early = columns(db, "memory_nodes");
  const rebuildMem = early.length > 0 && !early.includes("seq");
  if (rebuildMem) {
    db.exec("DROP TABLE memory_fts");
    db.exec("ALTER TABLE memory_nodes RENAME TO memory_nodes_old");
    for (const name of ["lookup", "root", "key", "forget"]) db.exec(`DROP INDEX IF EXISTS idx_memory_nodes_${name}`);
  }
  db.exec(SCHEMA_SQL);
  if (rebuildMem) {
    const kept = columns(db, "memory_nodes").filter((c) => early.includes(c)).join(", ");
    db.exec(`INSERT INTO memory_nodes (${kept}) SELECT ${kept} FROM memory_nodes_old ORDER BY rowid`);
    db.exec("DROP TABLE IF EXISTS memory_edges");
    db.exec("DROP TABLE memory_nodes_old");
  }

  for (const name of ["computer_kind", "computer_id", "active_effort"]) addColumnIfMissing(db, "threads", name, "TEXT");
  addColumnIfMissing(db, "decisions", "recorded_by", "TEXT");
  if (costIsRequired(db)) rebuildUsageLedger(db, (sql) => sql.replace(/(estimated_(?:cost|savings)_usd\s+REAL)\s+NOT\s+NULL/gi, "$1"));

  if (countRows(db, "search_fts") === 0) {
    db.exec(`
      INSERT INTO search_fts (entity_type, entity_id, thread_id, title, body) SELECT 'thread', id, id, title, title FROM threads;
      INSERT INTO search_fts (entity_type, entity_id, thread_id, title, body)
        SELECT 'event', id, thread_id, type, COALESCE(json_extract(payload_json, '$.text'), json_extract(payload_json, '$.summary'))
        FROM events WHERE type IN ('user_message', 'assistant_message', 'delegate_completed')
        AND json_valid(payload_json) AND COALESCE(json_extract(payload_json, '$.text'), json_extract(payload_json, '$.summary'), '') != '';
      INSERT INTO search_fts (entity_type, entity_id, thread_id, title, body) SELECT 'decision', id, thread_id, scope, statement || ' ' || COALESCE(rationale, '') FROM decisions;
      INSERT INTO search_fts (entity_type, entity_id, thread_id, title, body) SELECT 'artifact', id, thread_id, label, COALESCE(caption_summary, label) FROM artifacts;
    `);
  }
}

function toVersion2(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS revoked_grants (
      seq INTEGER PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      thread_id TEXT, grant_json TEXT NOT NULL, revoked_at TEXT NOT NULL, revoked_by TEXT, reason TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_revoked_grants_project ON revoked_grants(project_id, seq);
  `);
}

function toVersion3(db: DatabaseSync): void {
  const keys = db.prepare("PRAGMA foreign_key_list(usage_ledger)").all() as Array<{ table: string }>;
  if (keys.some((k) => k.table === "threads")) {
    rebuildUsageLedger(db, (sql) => sql.replace(/(thread_id\s+TEXT\s+NOT\s+NULL)\s+REFERENCES\s+threads\s*\(\s*id\s*\)\s+ON\s+DELETE\s+CASCADE/i, "$1"));
  }
}

function toVersion4(db: DatabaseSync): void {
  if (columns(db, "runs").length > 0) return;
  db.exec(`
    CREATE TABLE runs (
      id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE, provider TEXT NOT NULL, model TEXT NOT NULL,
      kind TEXT NOT NULL, result TEXT NOT NULL, reason TEXT, started_at TEXT NOT NULL, duration_ms INTEGER, undone_at TEXT
    );
    CREATE INDEX idx_runs_thread ON runs(thread_id, started_at);
    CREATE INDEX idx_runs_project ON runs(project_id);
    INSERT INTO runs (id, project_id, thread_id, provider, model, kind, result, started_at, duration_ms)
      SELECT 'run_' || u.id, t.project_id, t.id, u.provider, u.model, 'history', 'finished', u.created_at, u.duration_ms
      FROM usage_ledger u JOIN threads t ON t.id = u.thread_id JOIN projects p ON p.id = t.project_id;
  `);
}

function toVersion5(db: DatabaseSync): void {
  addColumnIfMissing(db, "provider_sessions", "seen_seq", "INTEGER");
}

function toVersion6(db: DatabaseSync): void {
  addColumnIfMissing(db, "memory_nodes", "norm_text", "TEXT NOT NULL DEFAULT ''");
  const ftsDef = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'memory_fts'").get() as { sql?: string } | undefined;
  const needsRebuild = !ftsDef?.sql || !ftsDef.sql.includes("norm_text") || !/porter\s+unicode61/i.test(ftsDef.sql);
  if (needsRebuild) {
    db.exec("DROP TRIGGER IF EXISTS memory_fts_insert; DROP TRIGGER IF EXISTS memory_fts_delete; DROP TRIGGER IF EXISTS memory_fts_update; DROP TABLE IF EXISTS memory_fts;");
    db.exec(MEMORY_FTS_SQL);
  }
  refreshMemoryNormText(db, true);
  if (needsRebuild) {
    db.exec(`
      DELETE FROM memory_fts;
      INSERT INTO memory_fts (rowid, mem_key, mem_value, tags, paths, norm_text)
      SELECT seq, mem_key, mem_value, tags_json,
        (SELECT group_concat(json_extract(value, '$.path'), ' ') FROM json_each(anchor_files_json)), norm_text
      FROM memory_nodes;
    `);
  }
}

function toVersion7(db: DatabaseSync): void {
  addColumnIfMissing(db, "provider_sessions", "seen_seq", "INTEGER");
  addColumnIfMissing(db, "memory_nodes", "access_count", "INTEGER NOT NULL DEFAULT 0");
  addColumnIfMissing(db, "memory_nodes", "last_accessed_at", "TEXT");
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_memory_nodes_project_state ON memory_nodes(project_id, status, is_latest, kind);
    CREATE INDEX IF NOT EXISTS idx_memory_nodes_scope_state ON memory_nodes(scope, status, is_latest, kind);
  `);
  db.exec(MEMORY_GRAPH_SQL);

  const superseded = db
    .prepare("SELECT n.id, n.supersedes_id, n.created_at FROM memory_nodes n JOIN memory_nodes p ON p.id = n.supersedes_id WHERE n.supersedes_id IS NOT NULL AND n.status != 'quarantined'")
    .all() as Array<{ id: string; supersedes_id: string; created_at: string }>;
  for (const row of superseded) addMemoryEdge(db, { fromId: row.id, toId: row.supersedes_id, relation: "updates", createdAt: row.created_at });
  refreshMemoryNormText(db, false);
}

function toVersion8(db: DatabaseSync): void {
  addColumnIfMissing(db, "memory_nodes", "privacy_tier", "TEXT");
}

function costIsRequired(db: DatabaseSync): boolean {
  const cols = db.prepare("PRAGMA table_info(usage_ledger)").all() as Array<{ name: string; notnull: number }>;
  return cols.some((c) => /^estimated_(cost|savings)_usd$/.test(c.name) && c.notnull === 1);
}

function rebuildUsageLedger(db: DatabaseSync, edit: (createTable: string) => string): void {
  const parts = db.prepare("SELECT type, sql FROM sqlite_master WHERE tbl_name = 'usage_ledger' AND sql IS NOT NULL").all() as Array<{ type: string; sql: string }>;
  const table = parts.find((p) => p.type === "table")!.sql;
  const edited = edit(table);
  if (edited === table) throw new Error("usage_ledger has a definition this version cannot change");
  db.exec(edited.replace(/"?usage_ledger"?/, "usage_ledger_new"));
  db.exec("INSERT INTO usage_ledger_new SELECT * FROM usage_ledger ORDER BY rowid;");
  if (countRows(db, "usage_ledger_new") !== countRows(db, "usage_ledger")) throw new Error("usage_ledger rebuild lost rows");
  db.exec("DROP TABLE usage_ledger;");
  db.exec("ALTER TABLE usage_ledger_new RENAME TO usage_ledger;");
  for (const p of parts) if (p.type !== "table") db.exec(p.sql);
}

function moveOldMemories(db: DatabaseSync): void {
  if (columns(db, "user_memories").length === 0) return;
  inTransaction(db, () => {
    const rows = db
      .prepare("SELECT m.* FROM user_memories m LEFT JOIN projects p ON p.id = m.project_id WHERE m.mem_key != '' AND m.mem_value != '' AND (m.scope = 'global' OR p.id IS NOT NULL) ORDER BY m.updated_at")
      .all() as Array<Record<"scope" | "category" | "mem_key" | "mem_value" | "source" | "updated_at", string> & { project_id: string | null }>;
    for (const row of rows) {
      rememberMemory(db, {
        scope: row.scope === "global" ? "global" : "project",
        ...(row.project_id ? { projectId: row.project_id } : {}),
        category: MemoryCategorySchema.catch("context").parse(row.category),
        key: row.mem_key, value: row.mem_value,
        source: row.source === "user" ? "user" : "commander",
        nowIso: row.updated_at,
      });
    }
    db.exec("DROP TABLE user_memories");
  });
}
