import type { DatabaseSync } from "node:sqlite";
import type { MemoryKind, MemoryRecord } from "@dranz-oss/protocol";

/** Base stability (in days) before recall reinforcement, modeled on Ebbinghaus / FadeMem curves. */
export const DEFAULT_STABILITY_DAYS: Record<MemoryKind, number> = {
  standard: 3650,
  preference: 1825,
  workflow: 730,
  procedure: 365,
  fact: 180,
  context: 90,
  episode: 21,
  errand: 7,
};

const DAY_MS = 86_400_000;
const MIN_FRESHNESS = 0.65;

/**
 * Adaptive retention factor in `[0.65, 1.0]` for an active memory.
 * Recent or frequently recalled memories break ties over stale unaccessed episodes without crushing exact matches.
 */
export function freshnessFactor(
  mem: Pick<MemoryRecord, "kind" | "trustTier" | "updatedAt" | "lastAccessedAt" | "accessCount">,
  nowMs: number,
): number {
  const refMs = Date.parse(mem.lastAccessedAt ?? mem.updatedAt);
  if (Number.isNaN(refMs)) return 1;
  const elapsedDays = Math.max(0, (nowMs - refMs) / DAY_MS);
  const base = DEFAULT_STABILITY_DAYS[mem.kind] ?? 90;
  const count = Math.max(0, mem.accessCount ?? 0);
  const trustMultiplier = mem.trustTier === "user_verified" ? 2.0 : 1.0;
  const stability = base * (1 + 0.5 * Math.log(1 + count)) * trustMultiplier;
  const retention = Math.exp(-elapsedDays / stability);
  return MIN_FRESHNESS + (1 - MIN_FRESHNESS) * retention;
}

/** Records a recall hit for the given memories, strengthening their stability. Called only when `touchOnHit` is enabled. */
export function touchMemoryHits(db: DatabaseSync, ids: string[], nowIso: string): void {
  const unique = [...new Set(ids)].filter(Boolean);
  if (unique.length === 0) return;
  const placeholders = unique.map(() => "?").join(", ");
  db.prepare(`UPDATE memory_nodes SET access_count = access_count + 1, last_accessed_at = ? WHERE id IN (${placeholders})`).run(nowIso, ...unique);
}
