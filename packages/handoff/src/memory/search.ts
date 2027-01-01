import type { DatabaseSync } from "node:sqlite";
import type { MemoryAnchorState, MemoryRecord, MemoryRetrievalHit, MemoryScope, MemoryTrustTier } from "@dranz-oss/protocol";
import { redactSecrets } from "../dlp.js";
import { verifyCodeAnchors } from "./anchors.js";
import { freshnessFactor, touchMemoryHits } from "./decay.js";
import { searchByEmbedding, type EmbeddingProvider } from "./embeddings.js";
import { expandGraphNeighbors } from "./graph.js";
import { analyzeQuery, buildMemoryNormText, splitIdentifierParts, stemWord, type AnalyzedQuery, type QuerySlot } from "./normalize.js";
import { IN_USE, loadMemoriesByIds, SELECT_MEMORY, toMemory, visibleTo, type Row } from "./rows.js";

export interface SearchMemoriesOptions {
  query: string;
  projectId?: string;
  projectPath?: string;
  scope?: MemoryScope;
  limit?: number;
  includeHistory?: boolean;
  nowIso?: string;
  queryEmbedding?: number[];
  /** The model behind `queryEmbedding`. Only its own vectors are compared. */
  embeddingModel?: string;
  embeddingProvider?: EmbeddingProvider;
  /** For a message nobody meant as a search: a few notes that clearly stand out, and none for "thanks". */
  onlyClose?: boolean;
  /** Include `external_untrusted` memories (off by default so untrusted notes are never recalled into agent context). */
  includeExternalUntrusted?: boolean;
  touchOnHit?: boolean;
  expandGraph?: boolean;
  /** Leaves out what the model that gets this may not see, see `DranzStore.tierOfNote`. */
  mayRead?: (memory: MemoryRecord) => boolean;
}

const escapeFts = (term: string) => term.replace(/"/g, '""');
const escapeLike = (term: string) => term.replace(/[\\%_]/g, "\\$&");

const TRUST_WEIGHT: Record<MemoryTrustTier, number> = {
  user_verified: 1.15, tool_verified: 1.1, agent_inferred: 1.0, external_untrusted: 0.7,
};
const ANCHOR_WEIGHT: Record<MemoryAnchorState, number> = {
  verified: 1.15, unanchored: 1.0, stale: 0.7, missing: 0.5,
};
const RRF_K = 60, W_LEXICAL = 1.6, W_GRAPH = 0.65, W_EMBEDDING = 1.5;
/** Unrelated text is never far from every note, so a message that did not ask gets few by meaning alone. */
const CLOSE_LIMIT = 4;
/** "Thanks", "go on": one or two words say too little to look anything up by meaning. Scripts without spaces are left alone. */
const BRIEF = /^\P{L}*\p{Script=Latin}+(?:\P{L}+\p{Script=Latin}+)?\P{L}*$/u;

function buildFtsQuery(analyzed: AnalyzedQuery): string | undefined {
  const parts = new Set<string>([
    ...analyzed.primaryTerms.map((t) => `"${escapeFts(t)}"`),
    ...analyzed.prefixTerms.map((p) => `"${escapeFts(p)}"*`),
  ]);
  return parts.size > 0 ? [...parts].slice(0, 96).join(" OR ") : undefined;
}

interface CandidateRow {
  memory: MemoryRecord;
  seq: number;
  bm25: number;
  normText: string;
}

interface TokenSet {
  rawSet: Set<string>;
  stemSet: Set<string>;
}

const tokenizeField = (text: string): TokenSet => {
  const rawSet = new Set<string>();
  const stemSet = new Set<string>();
  for (const part of splitIdentifierParts(text)) {
    rawSet.add(part);
    stemSet.add(stemWord(part));
  }
  return { rawSet, stemSet };
};

const hasDirect = (t: TokenSet, s: QuerySlot) => t.rawSet.has(s.raw) || t.stemSet.has(s.stem);

function matchesPrefixOrInfix(needle: string, haystack: Set<string>): boolean {
  if (needle.length < 3) return false;
  for (const tok of haystack) {
    if (tok.startsWith(needle) && tok.length >= needle.length) return true;
    if (needle.length >= 4 && tok.length >= 4 && needle.startsWith(tok) && tok.length / needle.length >= 0.35) return true;
    if (needle.length >= 4 && tok.length >= needle.length + 2 && tok.includes(needle)) return true;
  }
  return false;
}

const hasFuzzy = (t: TokenSet, s: QuerySlot, includeRootsPrefix: boolean) =>
  s.roots.some((r) => t.rawSet.has(r) || t.stemSet.has(r)) ||
  matchesPrefixOrInfix(s.raw, t.rawSet) ||
  matchesPrefixOrInfix(s.stem, t.stemSet) ||
  (includeRootsPrefix && s.roots.some((r) => matchesPrefixOrInfix(r, t.rawSet)));

function scoreLexicalCandidates(candidates: CandidateRow[], analyzed: AnalyzedQuery) {
  if (candidates.length === 0) return [];
  const maxBm25 = Math.max(...candidates.map((c) => c.bm25), Number.EPSILON);

  const items = candidates.map((c) => {
    const keyInfo = tokenizeField(c.memory.key);
    const tagInfo = tokenizeField(c.memory.tags.join(" "));
    const pathInfo = tokenizeField(c.memory.anchorFiles.map((a) => a.path).join(" "));
    const rawSet = new Set<string>(c.normText.split(" ").filter(Boolean));
    const stemSet = new Set<string>([...rawSet].map(stemWord));
    const all: TokenSet = { rawSet, stemSet };
    const meta: TokenSet = {
      rawSet: new Set([...keyInfo.rawSet, ...tagInfo.rawSet, ...pathInfo.rawSet]),
      stemSet: new Set([...keyInfo.stemSet, ...tagInfo.stemSet, ...pathInfo.stemSet]),
    };
    const lowerCombined = `${c.memory.key}\n${c.memory.value}\n${c.memory.tags.join(" ")}\n${c.memory.anchorFiles.map((a) => a.path).join(" ")}`.toLowerCase();
    return { c, keyInfo, tagInfo, pathInfo, all, meta, lowerCombined };
  });

  const slotWeights = analyzed.slots.map((slot) => {
    const df = items.reduce((n, item) => n + (hasDirect(item.all, slot) ? 1 : 0), 0);
    return slot.weight * (0.65 + 0.35 * Math.log(1 + (items.length + 1) / (df + 1)));
  });
  const totalWeight = slotWeights.reduce((a, b) => a + b, 0) || 1;
  const out: Array<{ candidate: CandidateRow; rawScore: number; directHits: number; coverage: number }> = [];

  for (const { c, keyInfo, tagInfo, pathInfo, all, meta, lowerCombined } of items) {
    let slotSum = 0, directHits = 0, fieldBonus = 0;

    for (let i = 0; i < analyzed.slots.length; i++) {
      const slot = analyzed.slots[i]!;
      const w = slotWeights[i]!;
      const direct = hasDirect(all, slot);
      const strength = direct ? 1.0 : hasFuzzy(all, slot, true) ? 0.82 : 0;
      if (strength === 0) continue;

      directHits++;
      slotSum += w * strength;
      const inMeta = direct ? hasDirect(meta, slot) : hasFuzzy(meta, slot, false);
      if (inMeta) {
        const mult = hasDirect(keyInfo, slot) ? 0.32 : hasDirect(tagInfo, slot) || hasDirect(pathInfo, slot) ? 0.24 : 0.14;
        fieldBonus += mult * w;
      }
    }

    let exactBonus = 0;
    for (const lit of analyzed.exactLiterals) if (lowerCombined.includes(lit)) exactBonus += 0.45;
    for (const phr of analyzed.exactPhrases) if (lowerCombined.includes(phr) || c.normText.includes(phr)) exactBonus += 0.3;
    if (directHits === 0 && exactBonus === 0) continue;

    const coverageRatio = analyzed.slots.length > 0 ? directHits / analyzed.slots.length : 0;
    const bm25Norm = c.bm25 > 0 ? Math.min(1, c.bm25 / maxBm25) : 0;
    const rawScore = (slotSum / totalWeight) * (0.55 + 0.45 * coverageRatio) * 2.4 + bm25Norm * 0.65 + fieldBonus * 0.45 + exactBonus;
    out.push({ candidate: c, rawScore, directHits, coverage: exactBonus > 0 ? 1 : coverageRatio });
  }

  return out.sort((a, b) => b.rawScore - a.rawScore || b.directHits - a.directHits || b.candidate.seq - a.candidate.seq);
}

const rowToCandidate = (row: Row, bm25: number): CandidateRow => {
  const memory = toMemory(row);
  const normText = typeof row.norm_text === "string" && row.norm_text ? row.norm_text : buildMemoryNormText(memory);
  return { memory, seq: Number(row._seq ?? row.seq ?? 0), bm25, normText };
};

/** Graceful bounded LIKE fallback when FTS5 yields fewer than `limit` hits (e.g. non-Latin scripts or infix substrings). */
function likeFallback(
  db: DatabaseSync,
  analyzed: AnalyzedQuery,
  inUse: { sql: string; params: (string | number)[] },
  visible: { sql: string; params: string[] },
  excludeSeqs: Set<number>,
  needed: number,
): CandidateRow[] {
  const needles = [...new Set([...analyzed.exactLiterals, ...analyzed.slots.flatMap((s) => [s.raw, s.stem])])]
    .filter((t) => t.length >= 2)
    .slice(0, 12);
  if (needles.length === 0) return [];

  const cols = "(LOWER(n.mem_key) LIKE ? ESCAPE '\\' OR LOWER(n.mem_value) LIKE ? ESCAPE '\\' OR LOWER(n.tags_json) LIKE ? ESCAPE '\\' OR LOWER(n.anchor_files_json) LIKE ? ESCAPE '\\')";
  const likeParams = needles.flatMap((n) => Array<string>(4).fill(`%${escapeLike(n.toLowerCase())}%`));
  const rows = db
    .prepare(`${SELECT_MEMORY}, n.seq AS _seq FROM memory_nodes n WHERE ${inUse.sql} AND ${visible.sql} AND (${needles.map(() => cols).join(" OR ")}) ORDER BY n.seq DESC LIMIT ?`)
    .all(...inUse.params, ...visible.params, ...likeParams, Math.min(80, Math.max(needed * 4, 24))) as Row[];

  return rows.filter((r) => !excludeSeqs.has(Number(r._seq ?? r.seq ?? 0))).map((r) => rowToCandidate(r, 0));
}

/**
 * 3-channel hybrid memory search:
 * 1. Lexical FTS5 BM25 + identifier/morphology coverage + CJK/infix LIKE fallback,
 * 2. 1-hop associative graph expansion (`extends` / `derives`),
 * 3. Optional Float32 cosine similarity embeddings,
 * fused via calibrated RRF x FadeMem freshness x trust tier x code anchor state.
 */
export function searchMemories(db: DatabaseSync, opts: SearchMemoriesOptions): MemoryRetrievalHit[] {
  const analyzed = analyzeQuery(opts.query);
  const match = buildFtsQuery(analyzed);
  const nothingToFind = analyzed.slots.length === 0 && analyzed.exactLiterals.length === 0;
  const hasVector = Boolean(opts.queryEmbedding && opts.queryEmbedding.length > 0) && !(opts.onlyClose && (nothingToFind || BRIEF.test(opts.query)));
  if (!match && nothingToFind && !hasVector) return [];

  const nowIso = opts.nowIso ?? new Date().toISOString();
  const nowMs = Date.parse(nowIso);
  const limit = Math.min(100, Math.max(1, opts.limit ?? 10));
  const poolLimit = Math.min(120, Math.max(limit * 6, 48));
  const visible = visibleTo(opts.projectId, opts.scope);
  const inUseBase = opts.includeHistory ? { sql: "n.status != 'quarantined'", params: [] as string[] } : { sql: IN_USE, params: [nowIso] };
  const inUse = opts.includeExternalUntrusted
    ? inUseBase
    : { sql: `${inUseBase.sql} AND n.trust_tier != 'external_untrusted'`, params: inUseBase.params };

  // Channel 1: Lexical FTS5 + coverage ranking (+ bounded LIKE fallback).
  const candidates: CandidateRow[] = [];
  const seenSeqs = new Set<number>();
  if (match) {
    const rows = db
      .prepare(
        `${SELECT_MEMORY}, n.seq AS _seq, -bm25(memory_fts, 3.2, 1.0, 2.2, 2.2, 1.3) AS relevance
         FROM memory_fts JOIN memory_nodes n ON n.seq = memory_fts.rowid
         WHERE memory_fts MATCH ? AND ${inUse.sql} AND ${visible.sql}
         ORDER BY relevance DESC, n.seq DESC LIMIT ?`,
      )
      .all(match, ...inUse.params, ...visible.params, poolLimit) as Row[];
    for (const row of rows) {
      const c = rowToCandidate(row, Math.max(0, Number(row.relevance ?? 0)));
      seenSeqs.add(c.seq);
      candidates.push(c);
    }
  }
  if (candidates.length < limit && (analyzed.slots.length > 0 || analyzed.exactLiterals.length > 0)) {
    for (const item of likeFallback(db, analyzed, inUse, visible, seenSeqs, limit - candidates.length)) {
      seenSeqs.add(item.seq);
      candidates.push(item);
    }
  }

  const lexicalScored = scoreLexicalCandidates(candidates, analyzed);
  const memories = new Map<string, MemoryRecord>();
  const rrfScores = new Map<string, number>();
  const addScore = (id: string, delta: number) => rrfScores.set(id, (rrfScores.get(id) ?? 0) + delta);
  const fuseChannel = (entries: Array<{ id: string; delta: number }>) => {
    if (entries.length === 0) return;
    const missing = entries.map((e) => e.id).filter((id) => !memories.has(id));
    for (const [id, mem] of loadMemoriesByIds(db, missing)) memories.set(id, mem);
    for (const { id, delta } of entries) if (memories.has(id)) addScore(id, delta);
  };

  const maxLex = Math.max(lexicalScored[0]?.rawScore ?? 0, Number.EPSILON);
  lexicalScored.forEach(({ candidate, rawScore, coverage }, rank) => {
    memories.set(candidate.memory.id, candidate.memory);
    // Beside meaning, one shared word out of six is a weak sign, even when no other note has more.
    addScore(candidate.memory.id, (W_LEXICAL / (RRF_K + rank)) * (rawScore / maxLex) * (hasVector ? coverage : 1));
  });

  // Channel 2: 1-hop graph neighbors along `extends` and `derives` edges.
  if (opts.expandGraph !== false && memories.size > 0) {
    const seedIds = [...rrfScores.entries()].sort((a, b) => b[1] - a[1]).slice(0, Math.min(10, limit * 2)).map(([id]) => id);
    const neighborWeights = expandGraphNeighbors(db, seedIds, { projectId: opts.projectId, scope: opts.scope, nowIso, limit: Math.max(12, limit * 2) });
    fuseChannel([...neighborWeights.entries()].sort((a, b) => b[1] - a[1]).map(([id], rank) => ({ id, delta: W_GRAPH / (RRF_K + rank) })));
  }

  // Channel 3: Optional dense semantic embeddings.
  if (hasVector && opts.queryEmbedding) {
    const vecHits = searchByEmbedding(db, opts.queryEmbedding, {
      model: opts.embeddingModel, projectId: opts.projectId, scope: opts.scope, includeHistory: opts.includeHistory, nowIso,
      ...(opts.onlyClose ? { limit: CLOSE_LIMIT, standOut: true } : { limit: poolLimit }),
    });
    fuseChannel(vecHits.map(({ id, similarity }, rank) => ({ id, delta: (W_EMBEDDING * similarity) / (RRF_K + rank) })));
  }

  if (rrfScores.size === 0) return [];

  const ranked = [...rrfScores.entries()]
    .map(([id, base]) => {
      const memory = memories.get(id)!;
      return { memory, base };
    })
    .filter(({ memory }) => (opts.includeExternalUntrusted || memory.trustTier !== "external_untrusted") && (opts.mayRead?.(memory) ?? true))
    .map(({ memory, base }) => {
      const hit = withAnchorState(memory, 1, opts.projectPath);
      const freshness = Number.isNaN(nowMs) ? 1 : freshnessFactor(memory, nowMs);
      return { hit, finalScore: base * freshness * TRUST_WEIGHT[memory.trustTier] * ANCHOR_WEIGHT[hit.anchorState] };
    })
    .sort((a, b) => b.finalScore - a.finalScore || b.hit.memory.updatedAt.localeCompare(a.hit.memory.updatedAt))
    .slice(0, limit);

  const best = Math.max(ranked[0]?.finalScore ?? 0, Number.EPSILON);
  const results = ranked.map(({ hit, finalScore }) => ({ ...hit, score: Math.min(1, Math.max(0, finalScore / best)) }));

  if (opts.touchOnHit === true && results.length > 0) {
    touchMemoryHits(db, results.map((h) => h.memory.id), nowIso);
    for (const hit of results) {
      hit.memory = { ...hit.memory, accessCount: (hit.memory.accessCount ?? 0) + 1, lastAccessedAt: nowIso };
    }
  }
  return results;
}

/** Async wrapper around `searchMemories` that computes a query vector via `embeddingProvider` when supplied, redacting outbound queries. */
export async function searchMemoriesAsync(db: DatabaseSync, opts: SearchMemoriesOptions): Promise<MemoryRetrievalHit[]> {
  let queryEmbedding = opts.queryEmbedding;
  if (!queryEmbedding && opts.embeddingProvider && opts.query.trim()) {
    const embedQuery = opts.embeddingProvider.zeroNetwork ? opts.query : redactSecrets(opts.query).text;
    const vectors = await opts.embeddingProvider.embed([embedQuery]);
    if (vectors[0]?.length) queryEmbedding = vectors[0];
  }
  const embeddingModel = opts.embeddingModel ?? opts.embeddingProvider?.model;
  return searchMemories(db, { ...opts, ...(queryEmbedding ? { queryEmbedding, embeddingModel } : {}) });
}

/** A search result with the state of the files the memory is about. */
export function withAnchorState(memory: MemoryRecord, score: number, projectPath: string | undefined): MemoryRetrievalHit {
  const { state, changedFiles, missingFiles } = verifyCodeAnchors(projectPath, memory.anchorFiles);
  return {
    memory, score, anchorState: state,
    ...(changedFiles.length > 0 ? { changedFiles } : {}),
    ...(missingFiles.length > 0 ? { missingFiles } : {}),
  };
}
