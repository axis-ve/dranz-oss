import crypto from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { ModelReport, ProviderId, ReportCard, ReportGrade, RunKind, RunRecord, RunResult } from "@dranz-oss/protocol";
import { inTransaction, parseJson } from "./sqlite.js";

const RUNS_TO_GRADE = 10;
const RUN_COLS = "id, project_id, thread_id, provider, model, kind, result, reason, started_at, duration_ms, undone_at";

const mapRunRow = (r: Record<string, unknown>): RunRecord => ({
  id: String(r.id), projectId: String(r.project_id), threadId: String(r.thread_id),
  provider: r.provider as ProviderId, model: String(r.model), kind: r.kind as RunKind, result: r.result as RunResult,
  ...(r.reason ? { reason: String(r.reason) } : {}),
  startedAt: String(r.started_at),
  ...(r.duration_ms != null ? { durationMs: Number(r.duration_ms) } : {}),
  ...(r.undone_at ? { undoneAt: String(r.undone_at) } : {}),
});

export function recordRunRow(db: DatabaseSync, input: Omit<RunRecord, "id"> & { id?: string }): RunRecord {
  const run: RunRecord = { ...input, id: input.id ?? `run_${crypto.randomUUID().slice(0, 12)}` };
  db.prepare(`INSERT INTO runs (${RUN_COLS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    run.id, run.projectId, run.threadId, run.provider, run.model, run.kind, run.result,
    run.reason ?? null, run.startedAt, run.durationMs ?? null, run.undoneAt ?? null,
  );
  return run;
}

export function startRunRow(db: DatabaseSync, input: Omit<RunRecord, "id" | "result" | "durationMs" | "undoneAt"> & { id?: string }): RunRecord {
  return recordRunRow(db, { ...input, result: "running" });
}

export function finishRunRow(db: DatabaseSync, id: string, patch: Pick<RunRecord, "result" | "reason" | "durationMs">): boolean {
  return Number(db.prepare("UPDATE runs SET result = ?, reason = ?, duration_ms = ? WHERE id = ?").run(patch.result, patch.reason ?? null, patch.durationMs ?? null, id).changes) > 0;
}

export function deleteRunRow(db: DatabaseSync, id: string): boolean {
  return Number(db.prepare("DELETE FROM runs WHERE id = ?").run(id).changes) > 0;
}

export function listRunRows(db: DatabaseSync, filter?: { threadId?: string; result?: RunResult }): RunRecord[] {
  return (db
    .prepare(`SELECT ${RUN_COLS} FROM runs WHERE (:thread IS NULL OR thread_id = :thread) AND (:result IS NULL OR result = :result) ORDER BY rowid ASC`)
    .all({ thread: filter?.threadId || null, result: filter?.result || null }) as Record<string, unknown>[]).map(mapRunRow);
}

/** Crash recovery: marks still-running runs and tool steps as `interrupted` and logs `turn_interrupted`. */
export function recoverInterruptedRunRows(db: DatabaseSync): RunRecord[] {
  return inTransaction(db, () => {
    const running = listRunRows(db, { result: "running" });
    if (running.length === 0) return [];
    const now = new Date().toISOString();
    const updateRun = db.prepare("UPDATE runs SET result = 'interrupted', reason = 'cut_off', duration_ms = ? WHERE id = ?");
    const updateEvent = db.prepare("UPDATE events SET payload_json = ? WHERE id = ?");
    const insertEvent = db.prepare("INSERT INTO events (id, thread_id, type, provider, model, payload_json, created_at) VALUES (?, ?, 'turn_interrupted', ?, ?, ?, ?)");
    const touchThread = db.prepare("UPDATE threads SET updated_at = ? WHERE id = ?");

    const recovered: RunRecord[] = [];
    for (const run of running) {
      const elapsed = Math.max(0, Date.now() - Date.parse(run.startedAt));
      const durationMs = Number.isFinite(elapsed) ? elapsed : undefined;
      updateRun.run(durationMs ?? null, run.id);
      recovered.push({ ...run, result: "interrupted", reason: "cut_off", ...(durationMs !== undefined ? { durationMs } : {}) });

      const toolRows = db.prepare("SELECT id, payload_json FROM events WHERE thread_id = ? AND type = 'tool_event' ORDER BY seq ASC").all(run.threadId) as Array<{ id: string; payload_json: string }>;
      const interruptedSteps: Array<{ id: string; name: string; detail?: string }> = [];
      for (const row of toolRows) {
        const payload = parseJson<Record<string, unknown>>(row.payload_json, {});
        if (payload.status !== "running") continue;
        payload.status = "interrupted";
        updateEvent.run(JSON.stringify(payload), row.id);
        interruptedSteps.push({ id: String(payload.id ?? row.id), name: String(payload.name ?? "tool"), ...(typeof payload.detail === "string" && payload.detail ? { detail: payload.detail } : {}) });
      }
      insertEvent.run(`evt_${crypto.randomUUID().slice(0, 12)}`, run.threadId, run.provider, run.model, JSON.stringify({ runId: run.id, kind: run.kind, startedAt: run.startedAt, interruptedSteps }), now);
      touchThread.run(now, run.threadId);
    }
    return recovered;
  });
}

export function markRunsUndoneRows(db: DatabaseSync, threadId: string, since: string): number {
  return inTransaction(db, () => {
    db.prepare("UPDATE runs SET undone_at = NULL WHERE thread_id = ? AND started_at < ? AND undone_at >= ?").run(threadId, since, since);
    return Number(db.prepare("UPDATE runs SET undone_at = ? WHERE thread_id = ? AND started_at >= ? AND result = 'finished' AND undone_at IS NULL").run(new Date().toISOString(), threadId, since).changes);
  });
}

const gradeFor = (rate: number): ReportGrade => (rate >= 0.95 ? "A" : rate >= 0.85 ? "B" : rate >= 0.7 ? "C" : "D");

function surely(kept: number, graded: number): number {
  const z = 1.28, p = kept / graded;
  const spread = z * Math.sqrt((p * (1 - p)) / graded + (z * z) / (4 * graded * graded));
  return (p + (z * z) / (2 * graded) - spread) / (1 + (z * z) / graded);
}

function median(values: number[]): number | undefined {
  if (!values.length) return undefined;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid]! : Math.round((sorted[mid - 1]! + sorted[mid]!) / 2);
}

export function queryReportCard(db: DatabaseSync, filter?: { projectId?: string }): ReportCard {
  const rows = db.prepare("SELECT provider, model, kind, result, reason, started_at, duration_ms, undone_at FROM runs WHERE :project IS NULL OR project_id = :project").all({ project: filter?.projectId ?? null });
  const found = new Map<string, ModelReport & { times: number[] }>();

  for (const row of rows) {
    const provider = row.provider as ProviderId, model = String(row.model);
    const key = `${provider}\n${model}`;
    const report = found.get(key) ?? found.set(key, {
      provider, model, runs: 0, graded: 0, kept: 0, undone: 0, failed: 0, stopped: 0, blocked: 0,
      toGo: RUNS_TO_GRADE, lastUsedAt: "", times: [],
    }).get(key)!;
    const startedAt = String(row.started_at);
    if (startedAt > report.lastUsedAt) report.lastUsedAt = startedAt;

    const result = row.result as RunRecord["result"];
    if (result === "running" || result === "interrupted") continue;
    if (result === "blocked") {
      report.blocked += 1;
      const reason = String(row.reason ?? "unknown");
      report.blockedBy = { ...report.blockedBy, [reason]: (report.blockedBy?.[reason] ?? 0) + 1 };
      continue;
    }
    report.runs += 1;
    if (result === "stopped") { report.stopped += 1; continue; }
    if (result === "finished" && row.duration_ms != null) report.times.push(Number(row.duration_ms));
    if (row.kind === "history") continue;
    report.graded += 1;
    if (result === "failed") report.failed += 1;
    else if (row.undone_at) report.undone += 1;
    else report.kept += 1;
  }

  const models = [...found.values()]
    .map(({ times, ...report }): ModelReport => {
      const typicalMs = median(times);
      return {
        ...report, toGo: Math.max(0, RUNS_TO_GRADE - report.graded),
        ...(typicalMs !== undefined ? { typicalMs } : {}),
        ...(report.graded >= RUNS_TO_GRADE ? { grade: gradeFor(report.kept / report.graded) } : {}),
      };
    })
    .filter((r) => r.runs > 0)
    .sort((a, b) => b.runs - a.runs || b.lastUsedAt.localeCompare(a.lastUsedAt));

  const [first, second] = models.filter((m) => m.grade).map((m) => ({ m, sure: surely(m.kept, m.graded) })).sort((a, b) => b.sure - a.sure);
  const best = first && second && first.sure - second.sure >= 0.03 ? { provider: first.m.provider, model: first.m.model } : undefined;
  return { models, runsToGrade: RUNS_TO_GRADE, ...(best ? { best } : {}), tied: Boolean(first && second && !best) };
}
