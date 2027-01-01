import crypto from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { MemoryEdge, MemoryRecord, MemoryRelationType, MemoryScope } from "@dranz-oss/protocol";
import { escapeRegExp } from "../path-scope.js";
import { splitIdentifierParts, STOPWORDS } from "./normalize.js";
import { getMemory, IN_USE, loadMemoriesByIds, SELECT_MEMORY, toMemory, visibleTo } from "./rows.js";

export interface AddMemoryEdgeInput {
  fromId: string;
  toId: string;
  relation: MemoryRelationType;
  reason?: string;
  createdAt?: string;
}

export interface ListMemoryEdgesFilter {
  memoryId?: string;
  relation?: MemoryRelationType;
  limit?: number;
}

export interface MemoryGraphView {
  memory: MemoryRecord;
  edges: MemoryEdge[];
  related: MemoryRecord[];
}

const EDGE_COLS = "id, from_id, to_id, relation, reason, created_at";
const CONTRA_PAIR = "relation = 'contradicts' AND ((from_id = ? AND to_id = ?) OR (from_id = ? AND to_id = ?))";

function toEdge(r: Record<string, unknown>): MemoryEdge {
  return {
    id: String(r.id),
    fromId: String(r.from_id),
    toId: String(r.to_id),
    relation: r.relation as MemoryRelationType,
    ...(r.reason ? { reason: String(r.reason) } : {}),
    createdAt: String(r.created_at),
  };
}

/** Adds a directed edge between two memories, deduplicating identical `(fromId, toId, relation)` links. */
export function addMemoryEdge(db: DatabaseSync, input: AddMemoryEdgeInput): MemoryEdge {
  if (input.fromId === input.toId) throw new Error("A memory cannot link to itself.");
  const existing = db
    .prepare(`SELECT ${EDGE_COLS} FROM memory_edges WHERE from_id = ? AND to_id = ? AND relation = ? LIMIT 1`)
    .get(input.fromId, input.toId, input.relation) as Record<string, unknown> | undefined;
  if (existing) return toEdge(existing);

  const edge: MemoryEdge = {
    id: `edge_${crypto.randomUUID().slice(0, 12)}`,
    fromId: input.fromId,
    toId: input.toId,
    relation: input.relation,
    ...(input.reason ? { reason: input.reason } : {}),
    createdAt: input.createdAt ?? new Date().toISOString(),
  };
  db.prepare(`INSERT INTO memory_edges (${EDGE_COLS}) VALUES (?, ?, ?, ?, ?, ?)`).run(
    edge.id, edge.fromId, edge.toId, edge.relation, edge.reason ?? null, edge.createdAt,
  );
  return edge;
}

/** Lists directed edges in the memory graph, newest first. */
export function listMemoryEdges(db: DatabaseSync, filter: ListMemoryEdgesFilter = {}): MemoryEdge[] {
  const limit = Math.min(1000, Math.max(1, filter.limit ?? 200));
  const rows = db
    .prepare(`SELECT ${EDGE_COLS} FROM memory_edges WHERE (:memory IS NULL OR from_id = :memory OR to_id = :memory) AND (:relation IS NULL OR relation = :relation) ORDER BY seq DESC LIMIT :limit`)
    .all({ memory: filter.memoryId || null, relation: filter.relation || null, limit }) as Record<string, unknown>[];
  return rows.map(toEdge);
}

/** Whether two memories currently have a `contradicts` edge in either direction. */
export function hasContradictionEdge(db: DatabaseSync, aId: string, bId: string): boolean {
  return db.prepare(`SELECT 1 FROM memory_edges WHERE ${CONTRA_PAIR} LIMIT 1`).get(aId, bId, bId, aId) !== undefined;
}

/** Removes any `contradicts` edges linking `aId` and `bId` in either direction. */
export function deleteContradictionEdges(db: DatabaseSync, aId: string, bId: string): void {
  db.prepare(`DELETE FROM memory_edges WHERE ${CONTRA_PAIR}`).run(aId, bId, bId, aId);
}

/** A memory together with all edges touching it and the memories at the other end of those edges. */
export function getMemoryGraph(db: DatabaseSync, id: string): MemoryGraphView | undefined {
  const memory = getMemory(db, id);
  if (!memory) return undefined;
  const edges = listMemoryEdges(db, { memoryId: id });
  const relatedIds = [...new Set(edges.map((e) => (e.fromId === id ? e.toId : e.fromId)))];
  const byId = loadMemoriesByIds(db, relatedIds);
  return { memory, edges, related: relatedIds.map((r) => byId.get(r)).filter((m): m is MemoryRecord => m !== undefined) };
}

/** 1-hop bi-directional expansion along `extends` and `derives` edges into active, visible memories. */
export function expandGraphNeighbors(
  db: DatabaseSync,
  seedIds: string[],
  opts: { projectId?: string; scope?: MemoryScope; nowIso: string; limit?: number },
): Map<string, number> {
  const out = new Map<string, number>();
  if (seedIds.length === 0) return out;
  if (!db.prepare("SELECT 1 FROM memory_edges WHERE relation IN ('extends', 'derives') LIMIT 1").get()) return out;

  const seedRank = new Map<string, number>();
  seedIds.forEach((id, idx) => { if (!seedRank.has(id)) seedRank.set(id, idx); });
  const uniqueSeeds = [...seedRank.keys()];
  const ph = uniqueSeeds.map(() => "?").join(", ");
  const visible = visibleTo(opts.projectId, opts.scope);
  const rows = db
    .prepare(
      `SELECT e.from_id, e.to_id, n.id AS neighbor_id FROM memory_edges e
       JOIN memory_nodes n ON n.id = CASE WHEN e.from_id IN (${ph}) THEN e.to_id ELSE e.from_id END
       WHERE e.relation IN ('extends', 'derives') AND (e.from_id IN (${ph}) OR e.to_id IN (${ph}))
         AND ${IN_USE} AND ${visible.sql} ORDER BY e.seq DESC LIMIT ?`,
    )
    .all(...uniqueSeeds, ...uniqueSeeds, ...uniqueSeeds, opts.nowIso, ...visible.params, Math.min(100, Math.max(1, opts.limit ?? 30))) as Array<{
    from_id: string; to_id: string; neighbor_id: string;
  }>;

  for (const row of rows) {
    if (seedRank.has(row.neighbor_id)) continue;
    const rank = seedRank.get(seedRank.has(row.from_id) ? row.from_id : row.to_id) ?? uniqueSeeds.length;
    out.set(row.neighbor_id, (out.get(row.neighbor_id) ?? 0) + 1 / (1 + rank));
  }
  return out;
}

// --- Cross-key contradiction detection ---

interface ExclusiveGroup {
  name: string;
  projectWide?: boolean;
  options: readonly (readonly string[])[];
}

const EXCLUSIVE_GROUPS: readonly ExclusiveGroup[] = [
  { name: "package manager", projectWide: true, options: [["npm"], ["pnpm"], ["yarn"], ["bun"]] },
  { name: "test runner", projectWide: true, options: [["vitest"], ["jest"], ["mocha"]] },
  { name: "linter", projectWide: true, options: [["eslint"], ["biome"], ["oxlint"]] },
  { name: "bundler", projectWide: true, options: [["webpack"], ["vite"], ["esbuild"], ["turbopack"]] },
  { name: "quote style", projectWide: true, options: [["single quotes", "single-quotes"], ["double quotes", "double-quotes"]] },
  { name: "privacy tier", projectWide: true, options: [["strict_local", "strict local"], ["team_subscriptions", "team subscriptions"]] },
  { name: "database", options: [["sqlite", "sqlite3"], ["postgresql", "postgres"], ["mysql"], ["mongodb", "mongo"]] },
  { name: "auth strategy", options: [["jwt", "jwts"], ["session cookies", "opaque cookies", "opaque sessions", "cookie sessions"]] },
  { name: "API style", options: [["rest", "restful"], ["graphql"], ["grpc"]] },
  { name: "indentation", options: [["tabs"], ["spaces"]] },
];

const TOPIC_FILLER = new Set([...STOPWORDS, ..."prefer instead rather switched replaced migrated moved dropped stopped longer avoid".split(" ")]);
const NEGATION_BEFORE = /\b(?:not|never|no|don't|do not|avoid|forbid|forbids|without|instead of|rather than|replaced|replacing|switched from|migrated from|moved from|dropped|dropping|stopped using|no longer use|zero|ban)\s+(?:[\w-]+\s+){0,2}$/i;
const REPLACEMENT_CUES = "instead of|rather than|replaced|replacing|switched from|migrated from|moved from|dropped|dropping|stopped using|no longer use|never use|do not use|don't use|avoid using|avoid";
const REPLACEMENT_PATTERN = new RegExp(String.raw`\b(?:${REPLACEMENT_CUES})\s+([a-z0-9][a-z0-9_./+-]*(?:\s+[a-z0-9][a-z0-9_./+-]*){0,2})`, "gi");
const HAS_REPLACEMENT_CUE = new RegExp(String.raw`\b(?:${REPLACEMENT_CUES})\b`, "i");
const phraseRe = (phrase: string) => new RegExp(`(?<![a-z0-9_])${escapeRegExp(phrase)}(?![a-z0-9_])`, "gi");

const COMPILED_GROUPS = EXCLUSIVE_GROUPS.map((group) => ({
  group,
  options: group.options.map((aliases) => ({
    canonical: aliases[0]!,
    aliases: aliases.map((phrase) => ({ phrase, re: phraseRe(phrase) })),
  })),
}));
const ANY_EXCLUSIVE_RE = new RegExp(`(?<![a-z0-9_])(?:${EXCLUSIVE_GROUPS.flatMap((g) => g.options.flat()).map(escapeRegExp).join("|")})(?![a-z0-9_])`, "i");

const isNegatedAt = (text: string, index: number) => {
  const before = text.slice(Math.max(0, index - 48), index);
  return NEGATION_BEFORE.test(before.split(/[.;,!?]/).at(-1) ?? before);
};

function hasPositiveMatch(text: string, re: RegExp, skip?: (idx: number) => boolean): boolean {
  re.lastIndex = 0;
  for (const m of text.matchAll(re)) {
    if (m.index !== undefined && !skip?.(m.index) && !isNegatedAt(text, m.index)) return true;
  }
  return false;
}

/** Returns positively asserted options per exclusive group (ignoring negated mentions like "instead of JWT"). */
function assertedGroupChoices(text: string): Map<ExclusiveGroup, Set<string>> {
  const found = new Map<ExclusiveGroup, Set<string>>();
  if (!ANY_EXCLUSIVE_RE.test(text)) return found;
  for (const { group, options } of COMPILED_GROUPS) {
    for (const { canonical, aliases } of options) {
      const positive = aliases.some(({ phrase, re }) =>
        hasPositiveMatch(text, re, phrase === "npm" ? (idx) => /^npm\s+publish\b/i.test(text.slice(idx)) : undefined),
      );
      if (positive) (found.get(group) ?? found.set(group, new Set()).get(group)!).add(canonical);
    }
  }
  return found;
}

function extractReplacedTargets(text: string): string[] {
  if (!HAS_REPLACEMENT_CUE.test(text)) return [];
  const targets = new Set<string>();
  for (const m of text.matchAll(REPLACEMENT_PATTERN)) {
    const raw = (m[1] ?? "").trim().replace(/[.,;:!?]+$/, "");
    const cleaned = raw.replace(/\s+(?:to|with|for|in|on|at|by|from|as|and|or)\b.*$/i, "").trim().toLowerCase();
    if (cleaned.length >= 2 && !TOPIC_FILLER.has(cleaned)) targets.add(cleaned);
  }
  return [...targets];
}

const memoryText = (m: MemoryRecord) => `${m.key} ${m.value} ${m.tags.join(" ")}`;
const topicTokens = (m: MemoryRecord) => new Set(splitIdentifierParts(memoryText(m)).filter((t) => t.length >= 2 && !TOPIC_FILLER.has(t)));

function sharedTopicCount(a: MemoryRecord, b: MemoryRecord, exclude?: Set<string>): number {
  const bTokens = topicTokens(b);
  let count = 0;
  for (const t of topicTokens(a)) if (bTokens.has(t) && !exclude?.has(t)) count++;
  return count;
}

function sharesAnchoredFile(a: MemoryRecord, b: MemoryRecord): boolean {
  if (a.anchorFiles.length === 0 || b.anchorFiles.length === 0) return false;
  const aPaths = new Set(a.anchorFiles.map((f) => f.path));
  return b.anchorFiles.some((f) => aPaths.has(f.path));
}

/**
 * Scans active memories in the same namespace for cross-key contradictions with `incoming`.
 * Uses SQLite FTS5 pre-filtering so inserts stay O(log N) even with thousands of memories.
 */
export function detectCrossKeyContradictions(db: DatabaseSync, incoming: MemoryRecord): Array<{ target: MemoryRecord; reason: string }> {
  const replaced = extractReplacedTargets(incoming.value);
  const incomingChoices = assertedGroupChoices(memoryText(incoming));

  const ftsTerms = new Set<string>();
  for (const term of replaced) {
    for (const part of splitIdentifierParts(term)) if (part.length >= 2 && !TOPIC_FILLER.has(part)) ftsTerms.add(part);
  }
  for (const [group, chosen] of incomingChoices) {
    if (chosen.size !== 1) continue;
    const [picked] = chosen;
    for (const aliases of group.options) {
      if (aliases[0] === picked) continue;
      for (const part of splitIdentifierParts(aliases.join(" "))) if (part.length >= 2) ftsTerms.add(part);
    }
  }
  if (ftsTerms.size === 0) return [];

  const matchQuery = [...ftsTerms].slice(0, 32).map((t) => `"${t}"`).join(" OR ");
  const candidates = db
    .prepare(
      `${SELECT_MEMORY} FROM memory_fts JOIN memory_nodes n ON n.seq = memory_fts.rowid
       WHERE memory_fts MATCH ? AND n.scope = ? AND n.project_id IS ?
         AND n.root_id != ? AND n.trust_tier != 'external_untrusted' AND ${IN_USE}
       ORDER BY n.seq DESC LIMIT 25`,
    )
    .all(matchQuery, incoming.scope, incoming.projectId ?? null, incoming.rootId, incoming.updatedAt)
    .map(toMemory);

  const hits: Array<{ target: MemoryRecord; reason: string }> = [];
  for (const target of candidates) {
    const targetText = memoryText(target);
    const sharedFile = sharesAnchoredFile(incoming, target);
    let reason: string | undefined;

    for (const term of replaced) {
      if (!hasPositiveMatch(targetText, phraseRe(term))) continue;
      if (sharedFile || sharedTopicCount(incoming, target, new Set(splitIdentifierParts(term))) >= 1) {
        reason = `Replaces or rejects "${term}", which "${target.key}" relies on.`;
        break;
      }
    }

    if (!reason && incomingChoices.size > 0) {
      const targetChoices = assertedGroupChoices(targetText);
      for (const [group, incSet] of incomingChoices) {
        const tgtSet = targetChoices.get(group);
        if (incSet.size !== 1 || !tgtSet || tgtSet.size !== 1) continue;
        const [incOpt] = incSet;
        const [tgtOpt] = tgtSet;
        if (incOpt !== tgtOpt && (group.projectWide || sharedFile || sharedTopicCount(incoming, target) >= 2)) {
          reason = `Chooses "${incOpt}" for ${group.name}, conflicting with "${tgtOpt}" in "${target.key}".`;
          break;
        }
      }
    }
    if (reason) hits.push({ target, reason });
  }
  return hits;
}
