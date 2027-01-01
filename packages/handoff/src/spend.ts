import type { DatabaseSync } from "node:sqlite";
import type { BillingKind } from "@dranz-oss/protocol";

/** Which turns to add up. */
export interface SpendQuery {
  groupBy: "provider" | "model" | "project" | "thread";
  /** ISO time, included. */
  from?: string;
  /** ISO time, not included. */
  to?: string;
  /** Whose days to count, as an IANA name such as "America/New_York". UTC when left out. */
  timeZone?: string;
}

/** The spend of one group. */
export interface SpendRow {
  /** The provider, model, project or thread id. */
  id: string;
  billingKind: BillingKind;
  /** Metered cost with a known price. Zero for plan and local turns. */
  costUsd: number;
  turns: number;
  /** Metered turns with no known price. They are missing from `costUsd`. */
  unknownCostTurns: number;
  tokens: number;
}

/** The spend of one day. */
export interface SpendDay {
  /** A day in the time zone asked for, for example "2030-04-09". Days without a turn are left out. */
  date: string;
  costUsd: number;
  turns: number;
  unknownCostTurns: number;
}

const COLUMN = { provider: "provider", model: "model", project: "project_id", thread: "thread_id" } as const;
const SUMS = `
  ROUND(SUM(CASE WHEN billing_kind = 'api_metered' THEN COALESCE(estimated_cost_usd, 0) ELSE 0 END), 6) AS costUsd,
  COUNT(*) AS turns,
  SUM(billing_kind = 'api_metered' AND estimated_cost_usd IS NULL) AS unknownCostTurns`;

/** Metered spend from the local usage ledger, per group and per day. One group billed in two ways gives two rows. */
export function querySpend(db: DatabaseSync, { groupBy, from, to, timeZone = "UTC" }: SpendQuery): { rows: SpendRow[]; days: SpendDay[] } {
  // Swedish dates are written year first, like the ones in the ledger.
  const format = new Intl.DateTimeFormat("sv-SE", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" });
  db.function("day_of", (time) => {
    const at = new Date(String(time));
    return Number.isNaN(at.getTime()) ? String(time).slice(0, 10) : format.format(at);
  });
  const range = [from ?? "", to ?? "9999"];
  const where = "WHERE created_at >= ? AND created_at < ?";
  return {
    rows: db
      .prepare(
        `SELECT ${COLUMN[groupBy]} AS id, billing_kind AS billingKind, ${SUMS}, SUM(input_tokens + output_tokens) AS tokens
         FROM usage_ledger ${where} GROUP BY 1, 2 ORDER BY costUsd DESC, turns DESC, id`,
      )
      .all(...range) as unknown as SpendRow[],
    days: db
      .prepare(`SELECT day_of(created_at) AS date, ${SUMS} FROM usage_ledger ${where} GROUP BY 1 ORDER BY 1`)
      .all(...range) as unknown as SpendDay[],
  };
}
