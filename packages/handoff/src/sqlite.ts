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

const SQLITE_BUSY = 5;

/**
 * Lets others read while one writes. When two programs open a new file at once, SQLite refuses one of them on the spot and
 * doesn't wait for `busy_timeout`, so this tries again for as long.
 */
export function switchToWal(db: DatabaseSync, patience = 5000): void {
  for (const until = Date.now() + patience; ; ) {
    try {
      db.exec("PRAGMA journal_mode = WAL");
      return;
    } catch (err) {
      if ((err as { errcode?: number }).errcode !== SQLITE_BUSY || Date.now() > until) throw err;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    }
  }
}

export function parseJson<T>(raw: string, fallback: T): T {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}
