import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type {
  ArtifactRef, ComputerKind, Decision, GrantDuration, GrantRecord, HandoffPacketV1, RevokedGrantRecord,
  MemoryConflictPair, MemoryEdge, MemoryHealthSummary, MemoryProfile, MemoryRecord, MemoryRetrievalHit,
  MemoryWriteOutcome, PermissionMode, PrivacyTier, ProjectRecord, ProviderId, ReportCard, RunRecord, RunResult,
  ThreadEvent, ThreadEventType, ThreadRecord, ToolKind, UsageRecord, UsageSummary, ModelUsage,
} from "@dranz-oss/protocol";
import { memoriesWithoutEmbedding, saveMemoryEmbedding } from "./memory/embeddings.js";
import { getMemoryGraph, listMemoryEdges, type ListMemoryEdgesFilter, type MemoryGraphView } from "./memory/graph.js";
import * as memoryReads from "./memory/read.js";
import { getMemory, tierOfNote } from "./memory/rows.js";
import { searchMemories, searchMemoriesAsync, type SearchMemoriesOptions } from "./memory/search.js";
import * as memoryWrites from "./memory/write.js";
import type { RememberMemoryInput } from "./memory/write.js";
import { migrate, STORE_SCHEMA_VERSION } from "./migrate.js";
import { CONVERSATION_EVENTS, resolveSetAsideTurns } from "./history.js";
import { inTransaction, parseJson, switchToWal } from "./sqlite.js";
import { createGrantRow, listGrantRows, listRevokedGrantRows, queryModelUsage, queryUsageSummary, recordUsageRow, revokeGrantRow } from "./store-ledger.js";
import { deleteRunRow, finishRunRow, listRunRows, markRunsUndoneRows, queryReportCard, recordRunRow, recoverInterruptedRunRows, startRunRow } from "./store-runs.js";
import type { SearchHit, ThreadLedger } from "./store-schema.js";

export { STORE_SCHEMA_VERSION };
export type { SearchHit, ThreadLedger };

export interface SetAsideTurnRecord {
  seq: number;
  eventId: string;
  role: "user" | "assistant" | "delegate";
  provider?: ProviderId;
  model?: string;
  preview: string;
  reason?: string;
  setAsideAt: string;
}

type Row = Record<string, unknown>;
const PROJECT_COLS = "id, name, path, privacy_tier, created_at";
const THREAD_COLS = "id, project_id, title, active_provider, active_model, active_effort, permission_mode, privacy_tier, computer_kind, computer_id, created_at, updated_at";
const EVENT_COLS = "seq, id, thread_id, type, provider, model, payload_json, created_at";
const ARTIFACT_COLS = "id, sha256, kind, mime_type, byte_size, width, height, local_path, label, caption_summary, created_at";

const mapProject = (r: Row): ProjectRecord => ({
  id: String(r.id), name: String(r.name), path: String(r.path),
  privacyTier: r.privacy_tier as PrivacyTier, createdAt: String(r.created_at),
});

const mapThread = (r: Row): ThreadRecord => ({
  id: String(r.id), projectId: String(r.project_id), title: String(r.title),
  activeProvider: r.active_provider as ProviderId, activeModel: String(r.active_model),
  ...(r.active_effort ? { activeEffort: String(r.active_effort) } : {}),
  permissionMode: r.permission_mode as PermissionMode, privacyTier: r.privacy_tier as PrivacyTier,
  ...(r.computer_kind ? { computerKind: r.computer_kind as ComputerKind } : {}),
  ...(r.computer_id ? { computerId: String(r.computer_id) } : {}),
  createdAt: String(r.created_at), updatedAt: String(r.updated_at),
});

const mapArtifact = (r: Row): ArtifactRef => ({
  id: String(r.id), sha256: String(r.sha256), kind: r.kind as ArtifactRef["kind"],
  mimeType: String(r.mime_type), byteSize: Number(r.byte_size),
  ...(r.width != null ? { width: Number(r.width) } : {}),
  ...(r.height != null ? { height: Number(r.height) } : {}),
  localPath: String(r.local_path), label: String(r.label),
  ...(r.caption_summary ? { captionSummary: String(r.caption_summary) } : {}),
  createdAt: String(r.created_at),
});

const mapEvent = (r: Row): ThreadEvent => ({
  seq: Number(r.seq), id: String(r.id), threadId: String(r.thread_id), type: r.type as ThreadEventType,
  ...(r.provider ? { provider: r.provider as ProviderId } : {}),
  ...(r.model ? { model: String(r.model) } : {}),
  payload: parseJson<Record<string, unknown>>(String(r.payload_json), {}),
  createdAt: String(r.created_at),
});

const mapDecision = (r: Row): Decision => ({
  id: String(r.id), threadId: String(r.thread_id), statement: String(r.statement),
  ...(r.rationale ? { rationale: String(r.rationale) } : {}),
  scope: String(r.scope), status: r.status as Decision["status"], sourceProvider: r.source_provider as ProviderId,
  ...(r.recorded_by ? { recordedBy: r.recorded_by as Decision["recordedBy"] } : {}),
  createdAt: String(r.created_at),
});

/** The local record of projects, threads, decisions, grants, usage and memory, in one SQLite file. */
export class DranzStore {
  readonly db: DatabaseSync;
  readonly dbPath: string;

  constructor(dbPath: string) {
    this.dbPath = dbPath;
    if (dbPath !== ":memory:") {
      const dir = path.dirname(path.resolve(dbPath));
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    }
    this.db = new DatabaseSync(dbPath);
    try {
      this.db.exec("PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;");
      switchToWal(this.db);
      migrate(this.db);
    } catch (err) {
      // Nobody gets this store, so nobody else could close it, and Windows keeps an open file from being moved or deleted.
      this.db.close();
      throw err;
    }
    // Keep SQLite DB and WAL/SHM sidecars owner-only on POSIX.
    if (dbPath !== ":memory:" && process.platform !== "win32") {
      const abs = path.resolve(dbPath);
      for (const f of [abs, `${abs}-wal`, `${abs}-shm`]) {
        if (fs.existsSync(f)) { try { fs.chmodSync(f, 0o600); } catch { /* ignore */ } }
      }
    }
  }

  private indexSearch(entityType: SearchHit["entityType"], entityId: string, threadId: string, title: string, body: string): void {
    this.db.prepare("INSERT INTO search_fts (entity_type, entity_id, thread_id, title, body) VALUES (?, ?, ?, ?, ?)").run(entityType, entityId, threadId, title, body);
  }

  search(query: string, opts: { limit?: number; threadId?: string; /** Finds what has some of the words, best first, instead of all of them. */ any?: boolean } = {}): SearchHit[] {
    // Strip NUL/control bytes before FTS5 tokenization and never throw on malformed query syntax.
    const clean = query.replace(/[\x00-\x1f\x7f]/g, " ");
    const terms = clean.trim().split(/\s+/).map((t) => t.replace(/["*^():]/g, "").trim()).filter(Boolean);
    if (terms.length === 0) return [];
    const safeMatch = terms.map((t) => `"${t}"*`).join(opts.any ? " OR " : " AND ");
    const limit = Math.min(100, Math.max(1, opts.limit ?? 25));
    const where = opts.threadId ? "search_fts MATCH ? AND thread_id = ?" : "search_fts MATCH ?";
    const sql = `SELECT entity_type, entity_id, thread_id, title, snippet(search_fts, 4, '[', ']', '…', 18) AS snippet, rank FROM search_fts WHERE ${where} ORDER BY rank LIMIT ?`;
    let rows: Row[];
    try {
      rows = (opts.threadId ? this.db.prepare(sql).all(safeMatch, opts.threadId, limit) : this.db.prepare(sql).all(safeMatch, limit)) as Row[];
    } catch {
      return [];
    }
    return rows.map((r) => ({
      entityType: String(r.entity_type) as SearchHit["entityType"], entityId: String(r.entity_id),
      threadId: String(r.thread_id), title: String(r.title), snippet: String(r.snippet), rank: Number(r.rank),
    }));
  }

  close(): void { this.db.close(); }
  transaction<T>(work: () => T): T { return inTransaction(this.db, work); }

  createProject(input: { id?: string; name: string; path: string; privacyTier?: PrivacyTier }): ProjectRecord {
    const resolved = path.resolve(input.path);
    const existing = this.db.prepare(`SELECT ${PROJECT_COLS} FROM projects WHERE path = ?`).get(resolved) as Row | undefined;
    if (existing) return mapProject(existing);
    const rec: ProjectRecord = {
      id: input.id ?? `proj_${crypto.randomUUID().slice(0, 8)}`, name: input.name, path: resolved,
      privacyTier: input.privacyTier ?? "team_subscriptions", createdAt: new Date().toISOString(),
    };
    this.db.prepare(`INSERT INTO projects (${PROJECT_COLS}) VALUES (?, ?, ?, ?, ?)`).run(rec.id, rec.name, rec.path, rec.privacyTier, rec.createdAt);
    return rec;
  }

  getProject(id: string): ProjectRecord | undefined {
    const row = this.db.prepare(`SELECT ${PROJECT_COLS} FROM projects WHERE id = ?`).get(id) as Row | undefined;
    return row && mapProject(row);
  }

  listProjects(): ProjectRecord[] {
    return (this.db.prepare(`SELECT ${PROJECT_COLS} FROM projects ORDER BY created_at ASC`).all() as Row[]).map(mapProject);
  }

  updateProject(id: string, patch: { name?: string; privacyTier?: PrivacyTier }): ProjectRecord | undefined {
    const existing = this.getProject(id);
    if (!existing) return undefined;
    this.db.prepare("UPDATE projects SET name = ?, privacy_tier = ? WHERE id = ?").run(patch.name?.trim() || existing.name, patch.privacyTier ?? existing.privacyTier, id);
    return this.getProject(id);
  }

  setProjectPrivacyTier(id: string, privacyTier: PrivacyTier): ProjectRecord | undefined {
    return inTransaction(this.db, () => {
      this.db.prepare("UPDATE threads SET privacy_tier = ? WHERE project_id = ?").run(privacyTier, id);
      return this.updateProject(id, { privacyTier });
    });
  }

  createThread(input: {
    id?: string; projectId: string; title: string; activeProvider: ProviderId; activeModel: string;
    activeEffort?: string; permissionMode?: PermissionMode; privacyTier?: PrivacyTier;
    computerKind?: ComputerKind; computerId?: string; createdAt?: string;
  }): ThreadRecord {
    const project = this.getProject(input.projectId);
    const now = input.createdAt ?? new Date().toISOString();
    const rec: ThreadRecord = {
      id: input.id ?? `thr_${crypto.randomUUID().slice(0, 10)}`, projectId: input.projectId, title: input.title,
      activeProvider: input.activeProvider, activeModel: input.activeModel,
      ...(input.activeEffort ? { activeEffort: input.activeEffort } : {}),
      permissionMode: input.permissionMode ?? "ask",
      privacyTier: input.privacyTier ?? project?.privacyTier ?? "team_subscriptions",
      ...(input.computerKind ? { computerKind: input.computerKind } : {}),
      ...(input.computerId ? { computerId: input.computerId } : {}),
      createdAt: now, updatedAt: now,
    };
    this.db
      .prepare(`INSERT INTO threads (${THREAD_COLS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(rec.id, rec.projectId, rec.title, rec.activeProvider, rec.activeModel, rec.activeEffort ?? null, rec.permissionMode, rec.privacyTier, rec.computerKind ?? null, rec.computerId ?? null, rec.createdAt, rec.updatedAt);
    this.indexSearch("thread", rec.id, rec.id, rec.title, rec.title);
    return rec;
  }

  getThread(id: string): ThreadRecord | undefined {
    const row = this.db.prepare(`SELECT ${THREAD_COLS} FROM threads WHERE id = ?`).get(id) as Row | undefined;
    return row && mapThread(row);
  }

  listThreads(projectId?: string): ThreadRecord[] {
    return (this.db.prepare(`SELECT ${THREAD_COLS} FROM threads WHERE (:project IS NULL OR project_id = :project) ORDER BY updated_at DESC`).all({ project: projectId || null }) as Row[]).map(mapThread);
  }

  updateThread(
    id: string,
    patch: Partial<Pick<ThreadRecord, "title" | "activeProvider" | "activeModel" | "permissionMode" | "privacyTier" | "computerKind" | "computerId">> & { activeEffort?: string | null },
  ): ThreadRecord {
    const current = this.getThread(id);
    if (!current) throw new Error(`Thread not found: ${id}`);
    const { activeEffort: effort, ...rest } = patch;
    const next: ThreadRecord = { ...current, ...rest, updatedAt: new Date().toISOString() };
    const moved = next.activeProvider !== current.activeProvider || next.activeModel !== current.activeModel;
    if (effort) next.activeEffort = effort;
    else if (effort !== undefined || moved) delete next.activeEffort;
    this.db
      .prepare("UPDATE threads SET title = ?, active_provider = ?, active_model = ?, active_effort = ?, permission_mode = ?, privacy_tier = ?, computer_kind = ?, computer_id = ?, updated_at = ? WHERE id = ?")
      .run(next.title, next.activeProvider, next.activeModel, next.activeEffort ?? null, next.permissionMode, next.privacyTier, next.computerKind ?? null, next.computerId ?? null, next.updatedAt, id);
    if (next.title !== current.title) {
      this.db.prepare("UPDATE search_fts SET title = ?, body = ? WHERE entity_type = 'thread' AND entity_id = ?").run(next.title, next.title, id);
    }
    return next;
  }

  deleteThread(id: string): { unusedFiles: string[] } | undefined {
    return inTransaction(this.db, () => {
      if (!this.getThread(id)) return undefined;
      const files = this.db
        .prepare("SELECT DISTINCT local_path AS file FROM artifacts WHERE thread_id = ? AND local_path NOT IN (SELECT local_path FROM artifacts WHERE thread_id != ?)")
        .all(id, id) as Array<{ file: string }>;
      this.db.prepare("DELETE FROM search_fts WHERE thread_id = ?").run(id);
      this.db.prepare("DELETE FROM threads WHERE id = ?").run(id);
      return { unusedFiles: files.map((f) => f.file) };
    });
  }

  appendEvent(input: { id?: string; threadId: string; type: ThreadEventType; provider?: ProviderId; model?: string; payload: Record<string, unknown>; createdAt?: string }): ThreadEvent {
    const id = input.id ?? `evt_${crypto.randomUUID().slice(0, 12)}`;
    const createdAt = input.createdAt ?? new Date().toISOString();
    const res = this.db
      .prepare("INSERT INTO events (id, thread_id, type, provider, model, payload_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(id, input.threadId, input.type, input.provider ?? null, input.model ?? null, JSON.stringify(input.payload), createdAt);
    this.db.prepare("UPDATE threads SET updated_at = ? WHERE id = ?").run(createdAt, input.threadId);
    if (input.type === "user_message" || input.type === "assistant_message" || input.type === "delegate_completed") {
      const text = String(input.payload.text ?? input.payload.summary ?? "");
      if (text) this.indexSearch("event", id, input.threadId, input.type, text);
    }
    return {
      seq: Number(res.lastInsertRowid), id, threadId: input.threadId, type: input.type,
      ...(input.provider ? { provider: input.provider } : {}),
      ...(input.model ? { model: input.model } : {}),
      payload: input.payload, createdAt,
    };
  }

  updateEventPayload(id: string, payload: Record<string, unknown>): boolean {
    return Number(this.db.prepare("UPDATE events SET payload_json = ? WHERE id = ?").run(JSON.stringify(payload), id).changes) > 0;
  }

  private recordTurnSetAside(threadId: string, targetSeqOrEventId: number | string, restore: boolean, reason?: string): ThreadEvent {
    if (!restore && !this.getThread(threadId)) throw new Error(`Thread not found: ${threadId}`);
    const col = typeof targetSeqOrEventId === "number" ? "seq" : "id";
    const target = this.db.prepare(`SELECT seq, id FROM events WHERE thread_id = ? AND ${col} = ?`).get(threadId, targetSeqOrEventId) as { seq: number; id: string } | undefined;
    const trimmed = reason?.trim();
    return this.appendEvent({
      threadId,
      type: "turn_quarantined",
      payload: {
        ...(target ? { targetSeq: target.seq, targetEventId: target.id } : typeof targetSeqOrEventId === "number" ? { targetSeq: targetSeqOrEventId } : { targetEventId: targetSeqOrEventId }),
        ...(restore ? { restore: true } : {}),
        ...(trimmed ? { reason: trimmed } : {}),
      },
    });
  }

  quarantineTurn(threadId: string, targetSeqOrEventId: number | string, reason?: string): ThreadEvent {
    return this.recordTurnSetAside(threadId, targetSeqOrEventId, false, reason);
  }

  restoreTurn(threadId: string, targetSeqOrEventId: number | string, reason?: string): ThreadEvent {
    return this.recordTurnSetAside(threadId, targetSeqOrEventId, true, reason);
  }

  listSetAsideTurns(threadId: string): SetAsideTurnRecord[] {
    const { events } = this.listRecentEvents(threadId, 2_000, { types: CONVERSATION_EVENTS });
    const active = resolveSetAsideTurns(events);
    if (active.size === 0) return [];
    const bySeq = new Map(events.map((ev) => [ev.seq, ev]));
    const out: SetAsideTurnRecord[] = [];
    for (const [seq, info] of active.entries()) {
      const ev = bySeq.get(seq);
      if (!ev || (ev.type !== "user_message" && ev.type !== "assistant_message" && ev.type !== "delegate_completed" && ev.type !== "delegate_failed")) continue;
      const raw = String(ev.payload.text ?? ev.payload.summary ?? ev.payload.goal ?? "").replace(/\s+/g, " ").trim();
      out.push({
        seq: ev.seq, eventId: ev.id,
        role: ev.type === "user_message" ? "user" : ev.type === "assistant_message" ? "assistant" : "delegate",
        ...(ev.provider ? { provider: ev.provider } : {}),
        ...(ev.model ? { model: ev.model } : {}),
        preview: raw.length > 160 ? `${raw.slice(0, 159)}…` : raw,
        ...(info.reason ? { reason: info.reason } : {}),
        setAsideAt: info.setAsideAt,
      });
    }
    return out.sort((a, b) => a.seq - b.seq);
  }

  listEvents(threadId: string, limit = 500, types: ThreadEventType[] = []): ThreadEvent[] {
    const rows = this.db
      .prepare(`SELECT ${EVENT_COLS} FROM events WHERE thread_id = ?${types.length > 0 ? ` AND type IN (${types.map(() => "?").join(", ")})` : ""} ORDER BY seq ASC LIMIT ?`)
      .all(threadId, ...types, limit) as Row[];
    return rows.map(mapEvent);
  }

  listRecentEvents(
    threadId: string, limit = 400, opts: { beforeSeq?: number; types?: ThreadEventType[] } = {},
  ): { events: ThreadEvent[]; totalCount: number; omittedCount: number } {
    const safeLimit = Math.max(0, Math.floor(limit));
    const beforeSeq = opts.beforeSeq ?? Number.MAX_SAFE_INTEGER;
    const types = opts.types ?? [];
    const where = `thread_id = ?${types.length > 0 ? ` AND type IN (${types.map(() => "?").join(", ")})` : ""}`;
    const { total, older } = this.db
      .prepare(`SELECT COUNT(*) AS total, COUNT(*) FILTER (WHERE seq < ?) AS older FROM events WHERE ${where}`)
      .get(beforeSeq, threadId, ...types) as { total: number; older: number };
    const rows = this.db
      .prepare(`SELECT ${EVENT_COLS} FROM events WHERE ${where} AND seq < ? ORDER BY seq DESC LIMIT ?`)
      .all(threadId, ...types, beforeSeq, safeLimit) as Row[];
    rows.reverse();
    const events = rows.map(mapEvent);
    return { events, totalCount: total, omittedCount: older - events.length };
  }

  saveArtifact(threadId: string, artifact: ArtifactRef): ArtifactRef {
    let ref = artifact;
    for (const id of [artifact.id, `${artifact.id}_${threadId}`]) {
      const row = this.db.prepare(`SELECT ${ARTIFACT_COLS}, thread_id FROM artifacts WHERE id = ?`).get(id) as Row | undefined;
      if (row?.thread_id === threadId) return mapArtifact(row);
      ref = { ...artifact, id };
      if (!row) break;
    }
    this.db
      .prepare("INSERT INTO artifacts (id, thread_id, sha256, kind, mime_type, byte_size, width, height, local_path, label, caption_summary, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(ref.id, threadId, ref.sha256, ref.kind, ref.mimeType, ref.byteSize, ref.width ?? null, ref.height ?? null, ref.localPath, ref.label, ref.captionSummary ?? null, ref.createdAt);
    this.indexSearch("artifact", ref.id, threadId, ref.label, ref.captionSummary ?? ref.label);
    return ref;
  }

  getArtifact(id: string): ArtifactRef | undefined {
    const row = this.db.prepare(`SELECT ${ARTIFACT_COLS} FROM artifacts WHERE id = ?`).get(id) as Row | undefined;
    return row && mapArtifact(row);
  }

  listArtifacts(threadId: string): ArtifactRef[] {
    return (this.db.prepare(`SELECT ${ARTIFACT_COLS} FROM artifacts WHERE thread_id = ? ORDER BY created_at ASC`).all(threadId) as Row[]).map(mapArtifact);
  }

  recordDecision(input: { id?: string; threadId: string; statement: string; rationale?: string; scope?: string; sourceProvider: ProviderId; recordedBy?: Decision["recordedBy"] }): Decision {
    const rec: Decision = {
      id: input.id ?? `dec_${crypto.randomUUID().slice(0, 8)}`, threadId: input.threadId, statement: input.statement,
      ...(input.rationale ? { rationale: input.rationale } : {}), scope: input.scope ?? "thread", status: "active",
      sourceProvider: input.sourceProvider, ...(input.recordedBy ? { recordedBy: input.recordedBy } : {}), createdAt: new Date().toISOString(),
    };
    this.db
      .prepare("INSERT INTO decisions (id, thread_id, statement, rationale, scope, status, source_provider, created_at, recorded_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(rec.id, rec.threadId, rec.statement, rec.rationale ?? null, rec.scope, rec.status, rec.sourceProvider, rec.createdAt, rec.recordedBy ?? null);
    this.indexSearch("decision", rec.id, rec.threadId, rec.scope, `${rec.statement} ${rec.rationale ?? ""}`);
    return rec;
  }

  listDecisions(threadId: string): Decision[] {
    return (this.db.prepare("SELECT id, thread_id, statement, rationale, scope, status, source_provider, created_at, recorded_by FROM decisions WHERE thread_id = ? ORDER BY created_at ASC").all(threadId) as Row[]).map(mapDecision);
  }

  supersedeDecision(id: string): void { this.db.prepare("UPDATE decisions SET status = 'superseded' WHERE id = ?").run(id); }
  restoreDecision(id: string): void { this.db.prepare("UPDATE decisions SET status = 'active' WHERE id = ?").run(id); }

  saveHandoff(packet: HandoffPacketV1): void {
    this.db
      .prepare("INSERT INTO handoffs (packet_id, thread_id, mode, source_provider, target_provider, target_model, packet_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .run(packet.packetId, packet.source.threadId, packet.mode, packet.source.provider, packet.target.provider, packet.target.model, JSON.stringify(packet), packet.createdAt);
  }

  listHandoffs(threadId: string): HandoffPacketV1[] {
    return (this.db.prepare("SELECT packet_json FROM handoffs WHERE thread_id = ? ORDER BY created_at ASC").all(threadId) as Row[])
      .map((r) => parseJson<HandoffPacketV1 | null>(String(r.packet_json), null))
      .filter((p): p is HandoffPacketV1 => Boolean(p && typeof p === "object"));
  }

  setProviderSession(threadId: string, provider: ProviderId, sessionId: string): void {
    this.db
      .prepare("INSERT INTO provider_sessions (thread_id, provider, session_id, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(thread_id, provider) DO UPDATE SET session_id = excluded.session_id, updated_at = excluded.updated_at")
      .run(threadId, provider, sessionId, new Date().toISOString());
  }

  getProviderSession(threadId: string, provider: ProviderId): string | undefined {
    return (this.db.prepare("SELECT session_id FROM provider_sessions WHERE thread_id = ? AND provider = ?").get(threadId, provider) as { session_id: string } | undefined)?.session_id;
  }

  setSessionSeen(threadId: string, provider: ProviderId, seq: number): void {
    this.db.prepare("UPDATE provider_sessions SET seen_seq = ? WHERE thread_id = ? AND provider = ?").run(seq, threadId, provider);
  }

  getSessionSeen(threadId: string, provider: ProviderId): number | undefined {
    return (this.db.prepare("SELECT seen_seq FROM provider_sessions WHERE thread_id = ? AND provider = ?").get(threadId, provider) as { seen_seq: number | null } | undefined)?.seen_seq ?? undefined;
  }

  clearProviderSession(threadId: string, provider: ProviderId): void {
    this.db.prepare("DELETE FROM provider_sessions WHERE thread_id = ? AND provider = ?").run(threadId, provider);
  }

  clearAllProviderSessions(threadId: string): void {
    this.db.prepare("DELETE FROM provider_sessions WHERE thread_id = ?").run(threadId);
  }

  recordUsage(record: UsageRecord): UsageRecord { return recordUsageRow(this.db, record); }
  /** `since` is an ISO time. Without it, all there is. */
  getModelUsage(since?: string): ModelUsage[] { return queryModelUsage(this.db, since); }
  getUsageSummary(filter?: { projectId?: string; threadId?: string }): UsageSummary { return queryUsageSummary(this.db, filter); }
  recordRun(run: Omit<RunRecord, "id"> & { id?: string }): RunRecord { return recordRunRow(this.db, run); }
  startRun(run: Omit<RunRecord, "id" | "result" | "durationMs" | "undoneAt"> & { id?: string }): RunRecord { return startRunRow(this.db, run); }
  finishRun(id: string, patch: Pick<RunRecord, "result" | "reason" | "durationMs">): boolean { return finishRunRow(this.db, id, patch); }
  deleteRun(id: string): boolean { return deleteRunRow(this.db, id); }
  listRuns(filter?: { threadId?: string; result?: RunResult }): RunRecord[] { return listRunRows(this.db, filter); }
  recoverInterruptedRuns(): RunRecord[] { return recoverInterruptedRunRows(this.db); }
  markRunsUndone(threadId: string, since: string): number { return markRunsUndoneRows(this.db, threadId, since); }
  getReportCard(filter?: { projectId?: string }): ReportCard { return queryReportCard(this.db, filter); }
  createGrant(input: { id?: string; projectId: string; threadId?: string; branch: string; toolKind: ToolKind; scopePattern: string; duration: GrantDuration }): GrantRecord { return createGrantRow(this.db, input); }
  listGrants(filter?: { projectId?: string; threadId?: string }): GrantRecord[] { return listGrantRows(this.db, filter); }
  revokeGrant(id: string, opts?: { by?: string; reason?: string }): boolean { return revokeGrantRow(this.db, id, opts); }
  listRevokedGrants(filter?: { projectId?: string; threadId?: string; limit?: number }): RevokedGrantRecord[] { return listRevokedGrantRows(this.db, filter); }

  private folderOf(projectId?: string): { projectPath?: string } {
    const folder = projectId ? this.getProject(projectId)?.path : undefined;
    return folder && fs.existsSync(folder) ? { projectPath: folder } : {};
  }

  rememberMemory(input: RememberMemoryInput): MemoryWriteOutcome { return memoryWrites.rememberMemory(this.db, { ...this.folderOf(input.projectId), ...input }); }
  rememberMemoryAsync(input: RememberMemoryInput): Promise<MemoryWriteOutcome> { return memoryWrites.rememberMemoryAsync(this.db, { ...this.folderOf(input.projectId), ...input }); }
  getMemory(id: string): MemoryRecord | undefined { return getMemory(this.db, id); }
  /** Where a note may go: the strictest of the chat it came from and what its project allows now. */
  tierOfNote(memory: MemoryRecord): PrivacyTier { return tierOfNote(this.db, memory); }
  setMemoryPrivacy(id: string, privacyTier: PrivacyTier, nowIso?: string): MemoryRecord | undefined { return memoryWrites.setMemoryPrivacy(this.db, id, privacyTier, nowIso); }
  listMemoryNodes(filter?: memoryReads.ListMemoryNodesFilter): MemoryRecord[] { return memoryReads.listMemoryNodes(this.db, filter); }
  getMemoryHistory(id: string): MemoryRecord[] { return memoryReads.getMemoryHistory(this.db, id); }
  listMemoryConflicts(projectId?: string): MemoryConflictPair[] { return memoryReads.listMemoryConflicts(this.db, projectId); }
  approveMemory(id: string, opts: { projectPath?: string; branch?: string; commitSha?: string; nowIso?: string } = {}): MemoryRecord | undefined {
    return memoryWrites.approveMemory(this.db, id, { ...this.folderOf(this.getMemory(id)?.projectId), ...opts });
  }
  quarantineMemory(id: string, reason: string, nowIso?: string): MemoryRecord | undefined { return memoryWrites.quarantineMemory(this.db, id, reason, nowIso); }
  resolveMemoryConflict(keepId: string, supersedeId: string, nowIso?: string): { kept: MemoryRecord; superseded: MemoryRecord } {
    return memoryWrites.resolveMemoryConflict(this.db, keepId, supersedeId, nowIso);
  }
  forgetMemory(id: string, opts?: { hardDelete?: boolean; nowIso?: string }): boolean { return memoryWrites.forgetMemory(this.db, id, opts); }
  sweepExpiredMemories(nowIso?: string): number { return memoryWrites.sweepExpiredMemories(this.db, nowIso); }
  listMemoryEdges(filter?: ListMemoryEdgesFilter): MemoryEdge[] { return listMemoryEdges(this.db, filter); }
  getMemoryGraph(id: string): MemoryGraphView | undefined { return getMemoryGraph(this.db, id); }
  memoriesWithoutEmbedding(model: string): MemoryRecord[] { return memoriesWithoutEmbedding(this.db, model); }
  saveMemoryEmbedding(memoryId: string, model: string, vector: number[], updatedAt?: string): void { saveMemoryEmbedding(this.db, memoryId, model, vector, updatedAt); }
  retrieveMemories(opts: SearchMemoriesOptions): MemoryRetrievalHit[] { return searchMemories(this.db, { ...this.folderOf(opts.projectId), ...opts }); }
  retrieveMemoriesAsync(opts: SearchMemoriesOptions): Promise<MemoryRetrievalHit[]> { return searchMemoriesAsync(this.db, { ...this.folderOf(opts.projectId), ...opts }); }
  buildMemoryProfile(opts: memoryReads.MemoryProfileOptions = {}): MemoryProfile { return memoryReads.buildMemoryProfile(this.db, { ...this.folderOf(opts.projectId), ...opts }); }
  getMemoryHealth(opts: { projectId?: string; projectPath?: string; nowIso?: string } = {}): MemoryHealthSummary {
    return memoryReads.getMemoryHealth(this.db, { ...this.folderOf(opts.projectId), ...opts });
  }

  getThreadLedger(threadId: string): ThreadLedger {
    const thread = this.getThread(threadId);
    if (!thread) throw new Error(`Thread not found: ${threadId}`);
    return { thread, decisions: this.listDecisions(threadId), artifacts: this.listArtifacts(threadId), handoffs: this.listHandoffs(threadId), usage: this.getUsageSummary({ threadId }) };
  }
}
