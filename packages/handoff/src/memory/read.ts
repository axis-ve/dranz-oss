import type { DatabaseSync } from "node:sqlite";
import type {
  MemoryConflictPair, MemoryHealthSummary, MemoryKind, MemoryProfile, MemoryRecord,
  MemoryRetrievalHit, MemoryScope, MemoryStatus, MemoryTrustTier,
} from "@dranz-oss/protocol";
import { verifyCodeAnchors } from "./anchors.js";
import { getMemory, IN_USE, RULE_KINDS, SELECT_MEMORY, toMemory, TRUST_RANK, visibleTo } from "./rows.js";
import { searchMemories, withAnchorState } from "./search.js";

const RULE_SQL = [...RULE_KINDS].map((n) => `'${n}'`).join(", ");

export interface ListMemoryNodesFilter {
  projectId?: string;
  scope?: MemoryScope;
  status?: MemoryStatus | "all";
  trustTier?: MemoryTrustTier;
  kind?: MemoryKind;
  includeHistory?: boolean;
  limit?: number;
}

export function listMemoryNodes(db: DatabaseSync, filter: ListMemoryNodesFilter = {}): MemoryRecord[] {
  const where: string[] = [];
  const params: (string | number)[] = [];
  const add = (sql: string, ...values: (string | number)[]) => { where.push(sql); params.push(...values); };

  if (filter.projectId || filter.scope) {
    const visible = visibleTo(filter.projectId, filter.scope);
    add(visible.sql, ...visible.params);
  }
  if (filter.status && filter.status !== "all") add("n.status = ?", filter.status);
  else if (!filter.status && !filter.includeHistory) add("n.is_latest = 1");
  if (filter.trustTier) add("n.trust_tier = ?", filter.trustTier);
  if (filter.kind) add("n.kind = ?", filter.kind);

  return db
    .prepare(`${SELECT_MEMORY} FROM memory_nodes n ${where.length > 0 ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY n.updated_at DESC, n.seq DESC LIMIT ?`)
    .all(...params, Math.min(1000, Math.max(1, filter.limit ?? 200)))
    .map(toMemory);
}

/** Every version of a memory, oldest first. Accepts the id of any version. */
export function getMemoryHistory(db: DatabaseSync, id: string): MemoryRecord[] {
  return db
    .prepare(`${SELECT_MEMORY} FROM memory_nodes n WHERE n.root_id = COALESCE((SELECT root_id FROM memory_nodes WHERE id = ?), ?) ORDER BY n.version`)
    .all(id, id)
    .map(toMemory);
}

/** Memories in use that disagree: both same-key trust challenges and cross-key `contradicts` edges. */
export function listMemoryConflicts(db: DatabaseSync, projectId?: string): MemoryConflictPair[] {
  const visible = projectId ? visibleTo(projectId) : { sql: "1", params: [] };
  const seen = new Set<string>();
  const out: MemoryConflictPair[] = [];
  const pushPair = (edgeId: string, activeId: string, conflictingId: string, reason: string | undefined, createdAt?: string) => {
    const pairKey = [activeId, conflictingId].sort().join("|");
    if (seen.has(pairKey)) return;
    seen.add(pairKey);
    const active = getMemory(db, activeId);
    const conflicting = getMemory(db, conflictingId);
    if (!active || !conflicting) return;
    const r = reason ?? conflicting.quarantineReason;
    out.push({ edgeId, active, conflicting, ...(r ? { reason: r } : {}), createdAt: createdAt ?? conflicting.createdAt });
  };

  const sameKey = db
    .prepare(
      `SELECT n.id AS proposed, a.id AS active FROM memory_nodes n
       JOIN memory_nodes a ON a.root_id = n.root_id AND a.is_latest = 1 AND a.status = 'active'
       WHERE n.status = 'quarantined' AND n.supersedes_id IS NOT NULL AND ${visible.sql} ORDER BY n.seq DESC`,
    )
    .all(...visible.params) as Array<{ proposed: string; active: string }>;
  for (const { proposed, active } of sameKey) pushPair(proposed, active, proposed, undefined);

  const crossKey = db
    .prepare(
      `SELECT e.id AS edge_id, e.from_id, e.to_id, e.reason, e.created_at FROM memory_edges e
       JOIN memory_nodes n ON n.id = e.from_id JOIN memory_nodes t ON t.id = e.to_id
       WHERE e.relation = 'contradicts' AND n.status = 'active' AND n.is_latest = 1
         AND t.status = 'active' AND t.is_latest = 1 AND ${visible.sql} ORDER BY e.seq DESC`,
    )
    .all(...visible.params) as Array<{ edge_id: string; from_id: string; to_id: string; reason: string | null; created_at: string }>;
  for (const row of crossKey) pushPair(row.edge_id, row.to_id, row.from_id, row.reason ?? undefined, row.created_at);
  return out;
}

/** The memories for one turn, with the ones among them that disagree. */
export interface TurnMemoryProfile extends MemoryProfile {
  /** Pairs in use that are trusted equally, so that only the user can say which one counts. */
  conflicts?: MemoryConflictPair[];
}

export interface MemoryProfileOptions {
  projectId?: string;
  projectPath?: string;
  query?: string;
  queryEmbedding?: number[];
  embeddingModel?: string;
  factLimit?: number;
  touchOnHit?: boolean;
  nowIso?: string;
  /** Leaves out what the model that gets this may not see, see `DranzStore.tierOfNote`. */
  mayRead?: (memory: MemoryRecord) => boolean;
}

/** What an agent should be told at the start of a turn: every standing rule, and matching facts (excluding external_untrusted). */
export function buildMemoryProfile(db: DatabaseSync, opts: MemoryProfileOptions = {}): TurnMemoryProfile {
  const now = opts.nowIso ?? new Date().toISOString();
  const limit = opts.factLimit ?? 8;
  const visible = visibleTo(opts.projectId);
  const mayRead = opts.mayRead ?? (() => true);

  // Only user-verified memories become standing rules (`<saved_rules>`); everything else is quoted as information.
  const staticMemories = db
    .prepare(`${SELECT_MEMORY} FROM memory_nodes n WHERE ${IN_USE} AND ${visible.sql} AND n.kind IN (${RULE_SQL}) AND n.trust_tier = 'user_verified' ORDER BY n.seq`)
    .all(now, ...visible.params)
    .map(toMemory)
    .filter(mayRead)
    .sort((a, b) => TRUST_RANK[b.trustTier] - TRUST_RANK[a.trustTier]);

  const isFact = (m: MemoryRecord) =>
    !(RULE_KINDS.has(m.kind) && m.trustTier === "user_verified") && m.trustTier !== "external_untrusted";
  const found: MemoryRetrievalHit[] =
    opts.query?.trim() || opts.queryEmbedding?.length
      ? searchMemories(db, { ...opts, onlyClose: true, query: opts.query ?? "", limit: limit * 2, nowIso: now }).filter((h) => isFact(h.memory))
      : db
          .prepare(`${SELECT_MEMORY} FROM memory_nodes n WHERE ${IN_USE} AND ${visible.sql} AND NOT (n.kind IN (${RULE_SQL}) AND n.trust_tier = 'user_verified') AND n.trust_tier != 'external_untrusted' ORDER BY n.updated_at DESC, n.seq DESC LIMIT ?`)
          .all(now, ...visible.params, opts.mayRead ? 200 : limit * 2)
          .map(toMemory)
          .filter(mayRead)
          .slice(0, limit * 2)
          .map((memory) => withAnchorState(memory, 1, opts.projectPath))
          .filter((h) => isFact(h.memory));

  const outdated = (h: MemoryRetrievalHit) => (h.anchorState === "stale" || h.anchorState === "missing") && h.memory.trustTier !== "user_verified";
  const counts = db
    .prepare(
      `SELECT COALESCE(SUM(n.status = 'quarantined'), 0) AS quarantinedCount, COALESCE(SUM(n.status = 'expired'), 0) AS expiredCount,
              COALESCE(SUM(n.status = 'superseded'), 0) AS supersededCount FROM memory_nodes n WHERE ${visible.sql}`,
    )
    .get(...visible.params) as Pick<MemoryProfile, "quarantinedCount" | "expiredCount" | "supersededCount">;

  const inUse = (m: MemoryRecord) =>
    m.status === "active" && (m.scope === "global" || m.projectId === opts.projectId) && !(m.forgetAfter && Date.parse(m.forgetAfter) <= Date.parse(now));
  const conflicts = listMemoryConflicts(db, opts.projectId).filter(
    ({ active, conflicting }) => inUse(active) && inUse(conflicting) && mayRead(active) && mayRead(conflicting) && active.trustTier === conflicting.trustTier,
  );

  return { staticMemories, ...(conflicts.length > 0 ? { conflicts } : {}), dynamicMemories: found.filter((h) => !outdated(h)).slice(0, limit), staleMemories: found.filter(outdated), ...counts };
}

/** Counts for a settings screen. Reads every anchored file once, so do not call it on each turn. */
export function getMemoryHealth(db: DatabaseSync, opts: { projectId?: string; projectPath?: string; nowIso?: string } = {}): MemoryHealthSummary {
  const now = opts.nowIso ?? new Date().toISOString();
  const visible = opts.projectId ? visibleTo(opts.projectId) : { sql: "1", params: [] };
  const inUse = db.prepare(`${SELECT_MEMORY} FROM memory_nodes n WHERE ${IN_USE} AND ${visible.sql}`).all(now, ...visible.params).map(toMemory);
  const states = inUse.map((m) => verifyCodeAnchors(opts.projectPath, m.anchorFiles).state);
  const groupCount = (col: "status" | "trust_tier" | "kind") =>
    Object.fromEntries(
      (db.prepare(`SELECT n.${col} AS k, COUNT(*) AS c FROM memory_nodes n WHERE ${visible.sql} GROUP BY 1`).all(...visible.params) as Array<{ k: string; c: number }>).map(
        (r) => [r.k, r.c],
      ),
    );
  const byStatus = groupCount("status");
  const totals = db.prepare(`SELECT COUNT(*) AS nodes, COALESCE(SUM(n.redaction_count), 0) AS redactions FROM memory_nodes n WHERE ${visible.sql}`).get(...visible.params) as {
    nodes: number; redactions: number;
  };
  const edgeCount = (db.prepare(`SELECT COUNT(*) AS c FROM memory_edges e WHERE EXISTS (SELECT 1 FROM memory_nodes n WHERE (n.id = e.from_id OR n.id = e.to_id) AND ${visible.sql})`).get(...visible.params) as { c: number }).c;
  const embeddingCount = (db.prepare(`SELECT COUNT(*) AS c FROM memory_embeddings e JOIN memory_nodes n ON n.id = e.memory_id WHERE ${IN_USE} AND ${visible.sql}`).get(now, ...visible.params) as { c: number }).c;

  return {
    totalNodes: totals.nodes,
    activeCount: inUse.length,
    staticCount: inUse.filter((m) => RULE_KINDS.has(m.kind) && m.trustTier === "user_verified").length,
    staleCount: states.filter((s) => s === "stale").length,
    missingAnchorCount: states.filter((s) => s === "missing").length,
    supersededCount: byStatus.superseded ?? 0,
    expiredCount: byStatus.expired ?? 0,
    quarantinedCount: byStatus.quarantined ?? 0,
    conflictCount: listMemoryConflicts(db, opts.projectId).length,
    totalRedactions: totals.redactions,
    edgeCount,
    embeddingCount,
    byTrustTier: { user_verified: 0, tool_verified: 0, agent_inferred: 0, external_untrusted: 0, ...groupCount("trust_tier") },
    byKind: groupCount("kind"),
  };
}
