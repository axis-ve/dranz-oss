import type { DatabaseSync } from "node:sqlite";
import {
  memoryKindToCategory, strictestTier,
  type CodeAnchor, type MemoryCategory, type MemoryEdge, type MemoryKind,
  type MemoryRecord, type MemoryScope, type MemoryTrustTier, type MemoryWriteOutcome, type PrivacyTier, type ProviderId,
} from "@dranz-oss/protocol";
import { inTransaction } from "../sqlite.js";
import { inspectMemory, type MemoryAdmission } from "./admission.js";
import { captureAnchors, currentCommit } from "./anchors.js";
import { addMemoryEdge, deleteContradictionEdges, detectCrossKeyContradictions, hasContradictionEdge } from "./graph.js";
import { findCurrent, getMemory, isAsked, newMemoryId, RULE_KINDS, saveMemory, SELECT_MEMORY, toMemory, TRUST_RANK } from "./rows.js";

const TIER_FOR_SOURCE: Record<MemoryRecord["source"], MemoryTrustTier> = {
  user: "user_verified", tool: "tool_verified", commander: "agent_inferred", reflector: "agent_inferred", external: "external_untrusted",
};

export interface RememberMemoryInput {
  projectId?: string;
  scope: MemoryScope;
  kind?: MemoryKind;
  category?: MemoryCategory;
  key: string;
  value: string;
  tags?: string[];
  source?: MemoryRecord["source"];
  trustTier?: MemoryTrustTier;
  /**
   * The user saw `value`, where it applies, when it ends and what it replaces, and said yes. Makes it theirs. It is a
   * sentence of theirs from the conversation `sourceThreadId`.
   */
  agreed?: boolean;
  sourceThreadId?: string;
  sourceProvider?: ProviderId;
  /** Where it may go. Left out, only its project decides. */
  privacyTier?: PrivacyTier;
  forgetAfter?: string;
  ttlHours?: number;
  anchorPaths?: string[];
  projectPath?: string;
  anchorBranch?: string;
  anchorCommitSha?: string;
  relationHint?: "updates" | "extends";
  derivedFromIds?: string[];
  skipContradictionCheck?: boolean;
  redactSecrets?: boolean;
  nowIso?: string;
}

function forgetDate(input: RememberMemoryInput, now: string): string | undefined {
  if (input.forgetAfter) {
    const at = new Date(input.forgetAfter);
    if (Number.isNaN(at.getTime())) throw new Error(`Not a date: ${input.forgetAfter}`);
    return at.toISOString();
  }
  return input.ttlHours && input.ttlHours > 0 ? new Date(Date.parse(now) + input.ttlHours * 3_600_000).toISOString() : undefined;
}

const sameText = (a: string, b: string) => a.replace(/\s+/g, " ").toLowerCase() === b.replace(/\s+/g, " ").toLowerCase();
const union = <T>(a: T[], b: T[]) => [...new Set([...a, ...b])];
const mergeAnchors = (a: CodeAnchor[], b: CodeAnchor[]) => [...new Map([...a, ...b].map((x) => [x.path, x])).values()];
/** Whether a memory in use may not be changed by an incoming one, because it is trusted more. */
const outranks = (inUse: MemoryRecord, incoming: MemoryRecord) => TRUST_RANK[inUse.trustTier] > TRUST_RANK[incoming.trustTier];
/** What the user writes in a chat goes through the filter too. Only what they save themselves is theirs to decide. */
const mustPassFilter = (m: MemoryRecord) => m.trustTier !== "user_verified" || isAsked(m);
const supersede = (db: DatabaseSync, m: MemoryRecord, now: string) =>
  saveMemory(db, { ...m, status: "superseded", isLatest: false, validUntil: now, updatedAt: now });

/**
 * Saves a memory. Identical values reinforce, newer values supersede old ones while preserving history,
 * and a less-trusted writer never overwrites a more-trusted memory (its proposal is quarantined for review).
 */
export function rememberMemory(db: DatabaseSync, input: RememberMemoryInput): MemoryWriteOutcome {
  if (input.scope === "project" && !input.projectId) throw new Error("A project memory needs a projectId.");
  const now = input.nowIso ?? new Date().toISOString();
  const projectId = input.scope === "project" ? input.projectId : undefined;
  const source = input.agreed ? "user" : (input.source ?? "commander");
  const trustTier = input.trustTier ?? TIER_FOR_SOURCE[source];
  const kind = input.kind ?? input.category ?? "context";
  const rawTags = union((input.tags ?? []).map((t) => t.trim()).filter(Boolean), []);
  const admission = inspectMemory({ key: input.key, value: input.value, tags: rawTags, redactSecrets: input.redactSecrets });
  const tags = admission.tags;
  const anchorFiles =
    input.projectPath && projectId && !RULE_KINDS.has(kind)
      ? captureAnchors(input.projectPath, { paths: input.anchorPaths, text: `${admission.key}\n${admission.value}` })
      : [];
  const id = newMemoryId();
  const forgetAfter = forgetDate(input, now);

  const incoming: MemoryRecord = {
    id, scope: input.scope, category: input.category ?? memoryKindToCategory(kind), kind,
    key: admission.key, value: admission.value, tags, trustTier, status: "active", isLatest: true,
    version: 1, rootId: id, source, anchorFiles, quarantineFindings: admission.findings,
    redactionCount: admission.redactionCount, createdAt: now, updatedAt: now,
    ...(projectId ? { projectId } : {}),
    ...(input.sourceThreadId ? { sourceThreadId: input.sourceThreadId } : {}),
    ...(input.sourceProvider ? { sourceProvider: input.sourceProvider } : {}),
    ...(input.privacyTier ? { privacyTier: input.privacyTier } : {}),
    ...(forgetAfter ? { forgetAfter } : {}),
    ...(input.anchorBranch ? { anchorBranch: input.anchorBranch } : {}),
    ...(input.anchorCommitSha ? { anchorCommitSha: input.anchorCommitSha } : {}),
  };
  return inTransaction(db, () =>
    place(db, incoming, admission, {
      extend: input.relationHint === "extends",
      derivedFromIds: input.derivedFromIds,
      skipContradictionCheck: input.skipContradictionCheck,
      redactSecrets: input.redactSecrets,
    }),
  );
}

function recordDerives(db: DatabaseSync, memory: MemoryRecord, derivedFromIds: string[] | undefined, now: string): void {
  for (const sourceId of new Set(derivedFromIds ?? [])) {
    if (!sourceId || sourceId === memory.id) continue;
    const source = getMemory(db, sourceId);
    // Only allow deriving from active memories in the same project or global scope.
    if (source && source.status === "active" && (source.scope === "global" || source.projectId === memory.projectId)) {
      addMemoryEdge(db, { fromId: memory.id, toId: sourceId, relation: "derives", createdAt: now });
    }
  }
}

function findContradictions(db: DatabaseSync, memory: MemoryRecord, skip: boolean | undefined) {
  return skip ? [] : detectCrossKeyContradictions(db, memory);
}

function recordContradictionEdges(
  db: DatabaseSync,
  memory: MemoryRecord,
  hits: ReturnType<typeof detectCrossKeyContradictions>,
  now: string,
): MemoryEdge[] {
  return hits.map(({ target, reason }) =>
    addMemoryEdge(db, { fromId: memory.id, toId: target.id, relation: "contradicts", reason, createdAt: now }),
  );
}

function place(
  db: DatabaseSync,
  incoming: MemoryRecord,
  admission: MemoryAdmission,
  opts: { extend: boolean; derivedFromIds?: string[]; skipContradictionCheck?: boolean; redactSecrets?: boolean },
): MemoryWriteOutcome {
  const { findings, redactionCount } = admission;
  const now = incoming.createdAt;

  if (admission.suspicious && mustPassFilter(incoming)) {
    const quarantineReason = `Set aside for review. ${findings.filter((f) => f.severity === "high").map((f) => f.message).join(" ")}`;
    const memory = saveMemory(db, { ...incoming, status: "quarantined", isLatest: false, quarantineReason });
    return { action: "quarantined", memory, findings, redactionCount, reason: quarantineReason };
  }

  const current = findCurrent(db, incoming.scope, incoming.projectId, incoming.key);
  if (!current) {
    // Quarantine any incoming memory that contradicts a higher-trust memory under another key.
    const hits = findContradictions(db, incoming, opts.skipContradictionCheck);
    const higher = hits.find(({ target }) => outranks(target, incoming));
    if (higher) {
      const reason = `Disagrees with a more-trusted memory ("${higher.target.key}"). Set aside for review.`;
      const quarantined = saveMemory(db, { ...incoming, status: "quarantined", isLatest: false, quarantineReason: reason });
      const contradictions = recordContradictionEdges(db, quarantined, hits, now);
      return { action: "conflict", memory: quarantined, previousMemory: higher.target, contradictions, findings, redactionCount, reason };
    }
    const memory = saveMemory(db, incoming);
    recordDerives(db, memory, opts.derivedFromIds, now);
    const contradictions = recordContradictionEdges(db, memory, hits, now);
    return { action: "created", memory, ...(contradictions.length > 0 ? { contradictions } : {}), findings, redactionCount };
  }

  const mayChange = !outranks(current, incoming);
  if (sameText(current.value, incoming.value) && (current.kind === incoming.kind || !mayChange)) {
    if (!mayChange) return { action: "reinforced", memory: current, previousMemory: current, findings, redactionCount };
    const raised = incoming.trustTier !== current.trustTier;
    const { forgetAfter: until, ...rest } = current;
    const forgetAfter = incoming.forgetAfter ?? (raised ? undefined : until);
    const memory = saveMemory(db, {
      ...rest, ...(forgetAfter ? { forgetAfter } : {}),
      trustTier: incoming.trustTier,
      source: raised ? incoming.source : current.source,
      ...(raised && incoming.sourceThreadId ? { sourceThreadId: incoming.sourceThreadId } : {}),
      // Saying yes to it again, for more models than before, opens it to them.
      ...(incoming.privacyTier && (raised || (isAsked(incoming) && strictestTier(current.privacyTier, incoming.privacyTier) !== incoming.privacyTier)) ? { privacyTier: incoming.privacyTier } : {}),
      tags: union(current.tags, incoming.tags),
      anchorFiles: incoming.anchorFiles.length > 0 ? incoming.anchorFiles : current.anchorFiles,
      anchorBranch: incoming.anchorBranch ?? current.anchorBranch,
      anchorCommitSha: incoming.anchorCommitSha ?? current.anchorCommitSha,
      updatedAt: now,
    });
    recordDerives(db, memory, opts.derivedFromIds, now);
    return { action: "reinforced", memory, previousMemory: current, findings, redactionCount };
  }

  const maxVer = (db.prepare("SELECT MAX(version) AS v FROM memory_nodes WHERE root_id = ?").get(current.rootId) as { v: number }).v;
  const next: MemoryRecord = { ...incoming, rootId: current.rootId, supersedesId: current.id, version: maxVer + 1 };

  if (!mayChange) {
    const reason = "Disagrees with a memory that is trusted more. Choose which one to keep.";
    const challenges = db
      .prepare(`${SELECT_MEMORY} FROM memory_nodes n WHERE n.root_id = ? AND n.status = 'quarantined' AND n.supersedes_id IS NOT NULL`)
      .all(current.rootId)
      .map(toMemory);
    const memory = challenges.find((m) => sameText(m.value, incoming.value)) ??
      saveMemory(db, { ...next, status: "quarantined", isLatest: false, quarantineReason: reason });
    return { action: "conflict", memory, previousMemory: current, findings, redactionCount, reason };
  }

  let memory: MemoryRecord = next;
  let allFindings = findings;
  let totalRedactions = redactionCount;
  if (opts.extend) {
    const mergedTags = union(current.tags, next.tags);
    const combined = inspectMemory({
      key: next.key,
      value: `${current.value}\n${next.value}`,
      tags: mergedTags,
      redactSecrets: opts.redactSecrets,
    });
    allFindings = [...findings, ...combined.findings].filter(
      (f, i, arr) => arr.findIndex((o) => o.rule === f.rule && o.severity === f.severity) === i,
    );
    totalRedactions += combined.redactionCount;
    if (combined.suspicious && mustPassFilter(incoming)) {
      const quarantineReason = `Set aside for review. ${allFindings.filter((f) => f.severity === "high").map((f) => f.message).join(" ")}`;
      const quarantined = saveMemory(db, {
        ...next,
        value: combined.value,
        tags: mergedTags,
        quarantineFindings: allFindings,
        redactionCount: totalRedactions,
        status: "quarantined",
        isLatest: false,
        quarantineReason,
      });
      return { action: "quarantined", memory: quarantined, previousMemory: current, findings: allFindings, redactionCount: totalRedactions, reason: quarantineReason };
    }
    memory = {
      ...next,
      ...(current.privacyTier || next.privacyTier ? { privacyTier: strictestTier(current.privacyTier, next.privacyTier) } : {}),
      value: combined.value,
      tags: mergedTags,
      anchorFiles: mergeAnchors(current.anchorFiles, next.anchorFiles),
      quarantineFindings: allFindings,
      redactionCount: totalRedactions,
    };
  }
  const hits = findContradictions(db, memory, opts.skipContradictionCheck);
  const higher = hits.find(({ target }) => target.id !== current.id && outranks(target, memory));
  if (higher) {
    const reason = `Disagrees with a more-trusted memory ("${higher.target.key}"). Set aside for review.`;
    const quarantined = saveMemory(db, { ...memory, status: "quarantined", isLatest: false, quarantineReason: reason });
    const contradictions = recordContradictionEdges(db, quarantined, hits, now);
    return { action: "conflict", memory: quarantined, previousMemory: higher.target, contradictions, findings: allFindings, redactionCount: totalRedactions, reason };
  }
  const previousMemory = supersede(db, current, now);
  const saved = saveMemory(db, memory);
  const edge = addMemoryEdge(db, { fromId: saved.id, toId: current.id, relation: opts.extend ? "extends" : "updates", createdAt: now });
  recordDerives(db, saved, opts.derivedFromIds, now);
  const contradictions = recordContradictionEdges(db, saved, hits, now);
  return {
    action: opts.extend ? "extended" : "updated", memory: saved, previousMemory, edge,
    ...(contradictions.length > 0 ? { contradictions } : {}), findings: allFindings, redactionCount: totalRedactions,
  };
}

/** `rememberMemory`, with the project's current branch and commit recorded too. */
export async function rememberMemoryAsync(db: DatabaseSync, input: RememberMemoryInput): Promise<MemoryWriteOutcome> {
  const commit = input.projectPath && !input.anchorCommitSha ? await currentCommit(input.projectPath) : {};
  return rememberMemory(db, { ...commit, ...input });
}

function confirm(db: DatabaseSync, memory: MemoryRecord, now: string): MemoryRecord {
  const current = findCurrent(db, memory.scope, memory.projectId, memory.key);
  if (current && current.id !== memory.id) supersede(db, current, now);
  const { quarantineReason: _reason, validUntil: _until, forgetAfter, ...rest } = memory;
  const stillAhead = forgetAfter && Date.parse(forgetAfter) > Date.parse(now) ? { forgetAfter } : {};
  // An agent wrote it down and the user confirmed it, so it is no longer only something they once asked for.
  const source = isAsked(memory) ? "commander" : memory.source;
  return saveMemory(db, { ...rest, ...stillAhead, source, trustTier: "user_verified", status: "active", isLatest: true, updatedAt: now });
}

/** The user says a memory is right. Its files are read again, so it counts as up to date. */
export function approveMemory(
  db: DatabaseSync, id: string, opts: { projectPath?: string; branch?: string; commitSha?: string; nowIso?: string } = {},
): MemoryRecord | undefined {
  const memory = getMemory(db, id);
  if (!memory) return undefined;
  const anchorFiles =
    opts.projectPath && memory.projectId && !RULE_KINDS.has(memory.kind)
      ? captureAnchors(opts.projectPath, { paths: memory.anchorFiles.map((a) => a.path), text: `${memory.key}\n${memory.value}` })
      : memory.anchorFiles;
  const anchored: MemoryRecord = {
    ...memory, anchorFiles,
    ...(opts.branch ? { anchorBranch: opts.branch } : {}),
    ...(opts.commitSha ? { anchorCommitSha: opts.commitSha } : {}),
  };
  return inTransaction(db, () => confirm(db, anchored, opts.nowIso ?? new Date().toISOString()));
}

/** The user decides where a note may go. */
export function setMemoryPrivacy(db: DatabaseSync, id: string, privacyTier: PrivacyTier, nowIso?: string): MemoryRecord | undefined {
  const memory = getMemory(db, id);
  return memory && saveMemory(db, { ...memory, privacyTier, updatedAt: nowIso ?? new Date().toISOString() });
}

/** Takes a memory out of use until someone approves it. */
export function quarantineMemory(db: DatabaseSync, id: string, reason: string, nowIso?: string): MemoryRecord | undefined {
  const memory = getMemory(db, id);
  if (!memory) return undefined;
  return saveMemory(db, { ...memory, status: "quarantined", isLatest: false, quarantineReason: reason, updatedAt: nowIso ?? new Date().toISOString() });
}

/** The user's choice between two conflicting memories (same key or linked by a `contradicts` edge). */
export function resolveMemoryConflict(
  db: DatabaseSync, keepId: string, supersedeId: string, nowIso?: string,
): { kept: MemoryRecord; superseded: MemoryRecord } {
  const now = nowIso ?? new Date().toISOString();
  return inTransaction(db, () => {
    const keep = getMemory(db, keepId);
    const drop = getMemory(db, supersedeId);
    if (!keep) throw new Error(`Memory not found: ${keepId}`);
    if (!drop) throw new Error(`Memory not found: ${supersedeId}`);
    if (keep.id === drop.id || (keep.rootId !== drop.rootId && !hasContradictionEdge(db, keep.id, drop.id))) {
      throw new Error("These are not two versions of the same memory.");
    }
    const superseded = supersede(db, drop, now);
    const kept = confirm(db, keep, now);
    deleteContradictionEdges(db, kept.id, superseded.id);
    addMemoryEdge(db, { fromId: kept.id, toId: superseded.id, relation: "updates", reason: "Resolved conflict", createdAt: now });
    return { kept, superseded };
  });
}

/** Stops using a memory. With `hardDelete`, it and every earlier version are erased. */
export function forgetMemory(db: DatabaseSync, id: string, opts: { hardDelete?: boolean; nowIso?: string } = {}): boolean {
  const memory = getMemory(db, id);
  if (!memory) return false;
  if (opts.hardDelete) return db.prepare("DELETE FROM memory_nodes WHERE root_id = ?").run(memory.rootId).changes > 0;
  if (memory.status === "expired") return false;
  const now = opts.nowIso ?? new Date().toISOString();
  saveMemory(db, { ...memory, status: "expired", isLatest: false, validUntil: memory.validUntil ?? now, updatedAt: now });
  return true;
}

/** Marks memories past their end date as expired. Reads already skip them; this only tidies the list. */
export function sweepExpiredMemories(db: DatabaseSync, nowIso?: string): number {
  const now = nowIso ?? new Date().toISOString();
  return Number(
    db
      .prepare(
        `UPDATE memory_nodes SET status = 'expired', is_latest = 0, valid_until = COALESCE(valid_until, forget_after), updated_at = ?
         WHERE status = 'active' AND julianday(forget_after) <= julianday(?)`,
      )
      .run(now, now).changes,
  );
}
