import crypto from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { GrantDuration, GrantRecord, ModelUsage, RevokedGrantRecord, ToolKind, UsageRecord, UsageSummary } from "@dranz-oss/protocol";
import { inTransaction } from "./sqlite.js";

const round6 = (n: number) => Math.round(n * 1_000_000) / 1_000_000;

/** Saves what a turn used. The same id again replaces what was saved, so a turn can be counted while it goes on. */
export function recordUsageRow(db: DatabaseSync, record: UsageRecord): UsageRecord {
  db.prepare(
    `INSERT INTO usage_ledger (
      id, project_id, thread_id, provider, model, billing_kind, input_tokens, output_tokens, cached_input_tokens,
      estimated_cost_usd, estimated_savings_usd, shared_kv_reads, naive_kv_reads, duration_ms, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      model = excluded.model, billing_kind = excluded.billing_kind, input_tokens = excluded.input_tokens,
      output_tokens = excluded.output_tokens, cached_input_tokens = excluded.cached_input_tokens,
      estimated_cost_usd = excluded.estimated_cost_usd, estimated_savings_usd = excluded.estimated_savings_usd,
      shared_kv_reads = excluded.shared_kv_reads, naive_kv_reads = excluded.naive_kv_reads,
      duration_ms = excluded.duration_ms, created_at = excluded.created_at`,
  ).run(
    record.id, record.projectId, record.threadId, record.provider, record.model, record.billingKind,
    record.inputTokens, record.outputTokens, record.cachedInputTokens, record.estimatedCostUsd,
    record.estimatedSavingsUsd, record.sharedKvReads ?? null, record.naiveKvReads ?? null, record.durationMs ?? null, record.createdAt,
  );
  return record;
}

export function queryUsageSummary(db: DatabaseSync, filter?: { projectId?: string; threadId?: string }): UsageSummary {
  const where = filter?.threadId ? "WHERE thread_id = ?" : filter?.projectId ? "WHERE project_id = ?" : "";
  const params = filter?.threadId ? [filter.threadId] : filter?.projectId ? [filter.projectId] : [];
  const rows = db
    .prepare(
      `SELECT provider, COUNT(*) AS turns,
              SUM(billing_kind = 'local_free') AS local_free_turns,
              SUM(billing_kind = 'subscription') AS subscription_turns,
              SUM(billing_kind NOT IN ('local_free', 'subscription')) AS api_metered_turns,
              SUM(estimated_cost_usd IS NULL) AS unknown_cost_turns,
              COALESCE(SUM(estimated_cost_usd), 0) AS cost_usd,
              COALESCE(SUM(estimated_savings_usd), 0) AS savings_usd,
              COALESCE(SUM(input_tokens), 0) AS input_tokens,
              COALESCE(SUM(output_tokens), 0) AS output_tokens,
              COALESCE(SUM(cached_input_tokens), 0) AS cached_tokens,
              COALESCE(SUM(shared_kv_reads), 0) AS shared_kv_reads,
              COALESCE(SUM(naive_kv_reads), 0) AS naive_kv_reads
       FROM usage_ledger ${where} GROUP BY provider`,
    )
    .all(...params) as Record<string, unknown>[];

  const summary: UsageSummary = {
    totalTurns: 0, localFreeTurns: 0, subscriptionTurns: 0, apiMeteredTurns: 0, unknownCostTurns: 0,
    totalVeniceUsd: 0, totalSavingsUsd: 0, totalInputTokens: 0, totalOutputTokens: 0, totalCachedTokens: 0,
    totalSharedKvReads: 0, totalNaiveKvReads: 0, byProvider: {},
  };

  for (const r of rows) {
    const provider = String(r.provider), turns = Number(r.turns), unknownCostTurns = Number(r.unknown_cost_turns);
    const cost = Number(r.cost_usd), savings = Number(r.savings_usd);
    const inputTokens = Number(r.input_tokens), outputTokens = Number(r.output_tokens), cachedTokens = Number(r.cached_tokens);
    summary.totalTurns += turns;
    summary.localFreeTurns += Number(r.local_free_turns);
    summary.subscriptionTurns += Number(r.subscription_turns);
    summary.apiMeteredTurns += Number(r.api_metered_turns);
    summary.unknownCostTurns += unknownCostTurns;
    if (provider === "venice") summary.totalVeniceUsd += cost;
    summary.totalSavingsUsd += savings;
    summary.totalInputTokens += inputTokens;
    summary.totalOutputTokens += outputTokens;
    summary.totalCachedTokens += cachedTokens;
    summary.totalSharedKvReads += Number(r.shared_kv_reads);
    summary.totalNaiveKvReads += Number(r.naive_kv_reads);
    summary.byProvider[provider] = { turns, inputTokens, outputTokens, cachedTokens, unknownCostTurns, costUsd: round6(cost), savingsUsd: round6(savings) };
  }
  summary.totalVeniceUsd = round6(summary.totalVeniceUsd);
  summary.totalSavingsUsd = round6(summary.totalSavingsUsd);
  return summary;
}

/** Each model with what it used, most tokens first. */
export function queryModelUsage(db: DatabaseSync, since?: string): ModelUsage[] {
  const rows = db
    .prepare(
      `SELECT provider, model, billing_kind, COUNT(*) AS turns, SUM(input_tokens) AS input_tokens, SUM(output_tokens) AS output_tokens,
              SUM(estimated_cost_usd IS NULL) AS unknown_cost_turns, COALESCE(SUM(estimated_cost_usd), 0) AS cost_usd
       FROM usage_ledger WHERE created_at >= ? GROUP BY provider, model, billing_kind ORDER BY SUM(input_tokens + output_tokens) DESC`,
    )
    .all(since ?? "") as Record<string, unknown>[];
  return rows.map((r) => ({
    provider: r.provider as ModelUsage["provider"], model: String(r.model), billingKind: r.billing_kind as ModelUsage["billingKind"],
    turns: Number(r.turns), inputTokens: Number(r.input_tokens), outputTokens: Number(r.output_tokens),
    unknownCostTurns: Number(r.unknown_cost_turns), costUsd: round6(Number(r.cost_usd)),
  }));
}

const toGrant = (r: Record<string, unknown>): GrantRecord => ({
  id: String(r.id), projectId: String(r.project_id),
  ...(r.thread_id ? { threadId: String(r.thread_id) } : {}),
  branch: String(r.branch), toolKind: r.tool_kind as ToolKind, scopePattern: String(r.scope_pattern),
  duration: r.duration as GrantDuration, createdAt: String(r.created_at),
});

export function createGrantRow(
  db: DatabaseSync,
  input: { id?: string; projectId: string; threadId?: string; branch: string; toolKind: ToolKind; scopePattern: string; duration: GrantDuration },
): GrantRecord {
  const rec: GrantRecord = {
    id: input.id ?? `gr_${crypto.randomUUID().slice(0, 8)}`, projectId: input.projectId,
    ...(input.threadId ? { threadId: input.threadId } : {}),
    branch: input.branch, toolKind: input.toolKind, scopePattern: input.scopePattern,
    duration: input.duration, createdAt: new Date().toISOString(),
  };
  db.prepare("INSERT INTO grants (id, project_id, thread_id, branch, tool_kind, scope_pattern, duration, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run(
    rec.id, rec.projectId, rec.threadId ?? null, rec.branch, rec.toolKind, rec.scopePattern, rec.duration, rec.createdAt,
  );
  return rec;
}

export function listGrantRows(db: DatabaseSync, filter?: { projectId?: string; threadId?: string }): GrantRecord[] {
  const rows = (
    filter?.threadId
      ? db.prepare("SELECT * FROM grants WHERE thread_id = ? OR (project_id = ? AND duration = 'for_project') ORDER BY created_at DESC").all(filter.threadId, filter.projectId ?? "")
      : filter?.projectId
        ? db.prepare("SELECT * FROM grants WHERE project_id = ? ORDER BY created_at DESC").all(filter.projectId)
        : db.prepare("SELECT * FROM grants ORDER BY created_at DESC").all()
  ) as Record<string, unknown>[];
  return rows.map(toGrant);
}

export function revokeGrantRow(db: DatabaseSync, id: string, opts: { by?: string; reason?: string } = {}): boolean {
  return inTransaction(db, () => {
    const row = db.prepare("DELETE FROM grants WHERE id = ? RETURNING *").get(id);
    if (!row) return false;
    const grant = toGrant(row);
    db.prepare("INSERT INTO revoked_grants (project_id, thread_id, grant_json, revoked_at, revoked_by, reason) VALUES (?, ?, ?, ?, ?, ?)").run(
      grant.projectId, grant.threadId ?? null, JSON.stringify(grant), new Date().toISOString(), opts.by ?? null, opts.reason ?? null,
    );
    return true;
  });
}

export function listRevokedGrantRows(db: DatabaseSync, filter: { projectId?: string; threadId?: string; limit?: number } = {}): RevokedGrantRecord[] {
  const { projectId = null, threadId = null, limit = 200 } = filter;
  const rows = db
    .prepare("SELECT * FROM revoked_grants WHERE (:projectId IS NULL OR project_id = :projectId) AND (:threadId IS NULL OR thread_id = :threadId) ORDER BY seq DESC LIMIT :limit")
    .all({ projectId, threadId, limit });
  return rows.map((r) => ({
    ...(JSON.parse(String(r.grant_json)) as GrantRecord),
    revokedAt: String(r.revoked_at),
    ...(r.revoked_by ? { revokedBy: String(r.revoked_by) } : {}),
    ...(r.reason ? { reason: String(r.reason) } : {}),
  }));
}
