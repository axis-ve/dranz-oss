import crypto from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  allowedProvidersForTier, MemoryKindSchema, memoryKindToCategory, strictestTier,
  type CodeAnchor, type MemoryKind, type MemoryQuarantineFinding, type MemoryRecord, type MemoryScope, type MemoryTrustTier, type PrivacyTier, type ProviderId,
} from "@dranz-oss/protocol";
import { parseJson } from "../sqlite.js";
import { buildMemoryNormText } from "./normalize.js";

/** Rules about how to work. They apply to every turn and do not depend on what a file says. */
export const RULE_KINDS: ReadonlySet<MemoryKind> = new Set(["standard", "preference", "workflow", "errand"]);
export const TRUST_RANK: Record<MemoryTrustTier, number> = {
  user_verified: 4, tool_verified: 3, agent_inferred: 2, external_untrusted: 1,
};

/**
 * A memory an agent saved in the user's own words, after they said yes to it. It counts as set by the user. The name it
 * has is still the agent's, and what it says goes through the filter like anything else from a conversation.
 */
export const isAsked = (m: Pick<MemoryRecord, "source" | "sourceThreadId" | "trustTier">): boolean =>
  m.source === "user" && m.trustTier === "user_verified" && m.sourceThreadId !== undefined;

type Value = string | number | null;
const COLUMNS: Record<string, (m: MemoryRecord) => Value> = {
  id: (m) => m.id,
  project_id: (m) => m.projectId ?? null,
  scope: (m) => m.scope,
  category: (m) => m.category,
  kind: (m) => m.kind,
  mem_key: (m) => m.key,
  mem_value: (m) => m.value,
  tags_json: (m) => JSON.stringify(m.tags),
  trust_tier: (m) => m.trustTier,
  status: (m) => m.status,
  is_latest: (m) => (m.isLatest ? 1 : 0),
  version: (m) => m.version,
  root_id: (m) => m.rootId,
  supersedes_id: (m) => m.supersedesId ?? null,
  source: (m) => m.source,
  source_thread_id: (m) => m.sourceThreadId ?? null,
  source_provider: (m) => m.sourceProvider ?? null,
  privacy_tier: (m) => m.privacyTier ?? null,
  valid_until: (m) => m.validUntil ?? null,
  forget_after: (m) => m.forgetAfter ?? null,
  anchor_branch: (m) => m.anchorBranch ?? null,
  anchor_commit_sha: (m) => m.anchorCommitSha ?? null,
  anchor_files_json: (m) => JSON.stringify(m.anchorFiles),
  quarantine_reason: (m) => m.quarantineReason ?? null,
  quarantine_findings_json: (m) => JSON.stringify(m.quarantineFindings),
  redaction_count: (m) => m.redactionCount,
  access_count: (m) => m.accessCount ?? 0,
  last_accessed_at: (m) => m.lastAccessedAt ?? null,
  created_at: (m) => m.createdAt,
  updated_at: (m) => m.updatedAt,
  norm_text: (m) => buildMemoryNormText(m),
};

const NAMES = Object.keys(COLUMNS);
export const SELECT_MEMORY = `SELECT ${NAMES.map((n) => `n.${n}`).join(", ")}`;
const SAVE_SQL = `INSERT INTO memory_nodes (${NAMES.join(", ")}) VALUES (${NAMES.map(() => "?").join(", ")})
  ON CONFLICT(id) DO UPDATE SET ${NAMES.filter((n) => n !== "id").map((n) => `${n} = excluded.${n}`).join(", ")}`;

export type Row = Record<string, unknown>;

const OPTIONAL_TEXT: ReadonlyArray<readonly [keyof MemoryRecord, string]> = [
  ["projectId", "project_id"], ["supersedesId", "supersedes_id"], ["sourceThreadId", "source_thread_id"],
  ["sourceProvider", "source_provider"], ["privacyTier", "privacy_tier"], ["validUntil", "valid_until"], ["forgetAfter", "forget_after"],
  ["anchorBranch", "anchor_branch"], ["anchorCommitSha", "anchor_commit_sha"],
  ["quarantineReason", "quarantine_reason"], ["lastAccessedAt", "last_accessed_at"],
];

export function toMemory(r: Row): MemoryRecord {
  const kind = MemoryKindSchema.catch("context").parse(r.kind);
  const accessCount = r.access_count != null ? Number(r.access_count) : 0;
  const record: MemoryRecord = {
    id: String(r.id),
    scope: r.scope as MemoryScope,
    category: (r.category as MemoryRecord["category"]) ?? memoryKindToCategory(kind),
    kind,
    key: String(r.mem_key),
    value: String(r.mem_value),
    tags: parseJson<string[]>(String(r.tags_json), []),
    trustTier: r.trust_tier as MemoryTrustTier,
    status: r.status as MemoryRecord["status"],
    isLatest: r.is_latest === 1,
    version: Number(r.version),
    rootId: String(r.root_id),
    source: r.source as MemoryRecord["source"],
    anchorFiles: parseJson<CodeAnchor[]>(String(r.anchor_files_json), []),
    quarantineFindings: parseJson<MemoryQuarantineFinding[]>(String(r.quarantine_findings_json), []),
    redactionCount: Number(r.redaction_count),
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
    ...(accessCount > 0 ? { accessCount } : {}),
  };
  for (const [prop, col] of OPTIONAL_TEXT) {
    if (r[col]) (record as unknown as Record<string, unknown>)[prop] = String(r[col]);
  }
  return record;
}

export function saveMemory(db: DatabaseSync, m: MemoryRecord): MemoryRecord {
  db.prepare(SAVE_SQL).run(...NAMES.map((n) => COLUMNS[n]!(m)));
  return m;
}

export const newMemoryId = (): string => `mem_${crypto.randomUUID().slice(0, 13)}`;

export function getMemory(db: DatabaseSync, id: string): MemoryRecord | undefined {
  const row = db.prepare(`${SELECT_MEMORY} FROM memory_nodes n WHERE n.id = ?`).get(id);
  return row && toMemory(row);
}

export function loadMemoriesByIds(db: DatabaseSync, ids: string[]): Map<string, MemoryRecord> {
  const out = new Map<string, MemoryRecord>();
  if (ids.length === 0) return out;
  const rows = db.prepare(`${SELECT_MEMORY} FROM memory_nodes n WHERE n.id IN (${ids.map(() => "?").join(", ")})`).all(...ids) as Row[];
  for (const row of rows) {
    const m = toMemory(row);
    out.set(m.id, m);
  }
  return out;
}

/** The memory in use for this key, if there is one. */
export function findCurrent(db: DatabaseSync, scope: MemoryScope, projectId: string | undefined, key: string): MemoryRecord | undefined {
  const row = db
    .prepare(`${SELECT_MEMORY} FROM memory_nodes n WHERE n.scope = ? AND n.project_id IS ? AND n.mem_key = ? AND n.is_latest = 1 AND n.status = 'active' ORDER BY n.version DESC LIMIT 1`)
    .get(scope, projectId ?? null, key);
  return row && toMemory(row);
}

/** SQL for memories in use at a moment. Takes that moment as its one parameter. */
export const IN_USE = "n.status = 'active' AND n.is_latest = 1 AND (n.forget_after IS NULL OR julianday(n.forget_after) > julianday(?))";

/** SQL and parameters for what a project may see: its own memories and the global ones. */
export function visibleTo(projectId?: string, scope?: MemoryScope): { sql: string; params: string[] } {
  if (scope === "global") return { sql: "n.scope = 'global'", params: [] };
  if (scope === "project") return projectId ? { sql: "n.project_id = ?", params: [projectId] } : { sql: "n.scope = 'project'", params: [] };
  return projectId ? { sql: "(n.scope = 'global' OR n.project_id = ?)", params: [projectId] } : { sql: "n.scope = 'global'", params: [] };
}

/** These always run elsewhere, so what one of them wrote had left the computer already. */
const ALWAYS_ELSEWHERE: ReadonlySet<ProviderId> = new Set(["claude", "codex", "agy", "grok"]);

/**
 * Where a note may go: the strictest of what it was saved with and what its project allows now. An older note has nothing
 * saved, so the chat it came from decides. When that chat is gone, so is what it allowed, and who wrote the note decides.
 */
export function tierOfNote(db: DatabaseSync, m: MemoryRecord): PrivacyTier {
  const tierIn = (table: "threads" | "projects", id: string) => (db.prepare(`SELECT privacy_tier AS tier FROM ${table} WHERE id = ?`).get(id) as { tier: PrivacyTier } | undefined)?.tier;
  const ofItsChat = (id: string): PrivacyTier => {
    const by = m.sourceProvider;
    if (by && allowedProvidersForTier("strict_local").includes(by)) return "strict_local";
    return tierIn("threads", id) ?? (by && ALWAYS_ELSEWHERE.has(by) ? "team_subscriptions" : "strict_local");
  };
  return strictestTier(m.privacyTier ?? (m.sourceThreadId ? ofItsChat(m.sourceThreadId) : undefined), m.projectId ? (tierIn("projects", m.projectId) ?? "strict_local") : undefined);
}
