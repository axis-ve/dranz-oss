import type { DatabaseSync } from "node:sqlite";

const inside = new WeakSet<DatabaseSync>();

/** Runs `work` in one write transaction: all of it is saved, or none of it. Joins the one already open. */
export function inTransaction<T>(db: DatabaseSync, work: () => T): T {
  if (inside.has(db) || db.isTransaction) return work();
  db.exec("BEGIN IMMEDIATE");
  inside.add(db);
  try {
    const result = work();
    db.exec("COMMIT");
    return result;
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  } finally {
    inside.delete(db);
  }
}

export function parseJson<T>(raw: string, fallback: T): T {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}
