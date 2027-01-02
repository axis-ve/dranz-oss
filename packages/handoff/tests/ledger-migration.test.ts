import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DranzStore } from "@dranz-oss/handoff";

/** The schema version 0.2.0 shipped with. */
const OLD_SCHEMA = fs.readFileSync(path.join(import.meta.dirname, "fixtures", "schema-0.2.0.sql"), "utf8");

let dir: string;
let file: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "dranz-ledger-"));
  file = path.join(dir, "state.db");
  const db = new DatabaseSync(file);
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec(OLD_SCHEMA);
  db.exec("CREATE INDEX idx_mine ON usage_ledger(model);");
  db.exec("INSERT INTO projects VALUES ('p', 'P', '/p', 'team_subscriptions', 't');");
  db.exec("INSERT INTO threads (id, project_id, title, active_provider, active_model, created_at, updated_at) VALUES ('t', 'p', 'T', 'venice', 'm', 'a', 'a');");
  const insert = db.prepare("INSERT INTO usage_ledger VALUES (?, 'p', 't', ?, 'm', ?, ?, ?, ?, ?, ?, NULL, NULL, 5, ?)");
  for (let i = 0; i < 250; i++) {
    const metered = i % 3 !== 0;
    insert.run(`u${i}`, metered ? "venice" : "claude", metered ? "api_metered" : "subscription", i, i * 2, i, metered ? i / 1000 : 0, i / 500, `2026-01-${i}`);
  }
  // Old databases can hold a row whose thread is gone. Upgrading must not trip over it.
  db.exec("PRAGMA foreign_keys = OFF;");
  insert.run("orphan", "venice", "api_metered", 1, 1, 0, 0.25, 0, "x");
  db.exec("UPDATE usage_ledger SET thread_id = 'gone' WHERE id = 'orphan';");
  db.close();
});
afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
});

function inspect() {
  const db = new DatabaseSync(file);
  const state = {
    rows: db.prepare("SELECT rowid, * FROM usage_ledger ORDER BY rowid").all(),
    parts: db.prepare("SELECT type, name FROM sqlite_master WHERE tbl_name LIKE 'usage_ledger%' ORDER BY name").all(),
    keys: db.prepare("PRAGMA foreign_key_list(usage_ledger)").all(),
    required: (db.prepare("PRAGMA table_info(usage_ledger)").all() as Array<{ name: string; notnull: number }>).filter((c) => c.notnull).map((c) => c.name),
    version: (db.prepare("PRAGMA schema_version").get() as { schema_version: number }).schema_version,
  };
  db.close();
  return state;
}

describe("usage ledger upgrade", () => {
  it("keeps every row, index and total, makes the two cost columns optional, and no longer loses rows with their thread", () => {
    const before = inspect();
    const store = new DranzStore(file);
    const summary = store.getUsageSummary();
    expect(store.db.prepare("PRAGMA foreign_keys").get()).toEqual({ foreign_keys: 1 });
    store.close();

    const after = inspect();
    expect(after.rows).toEqual(before.rows);
    expect(after.parts).toEqual(before.parts);
    expect(before.keys.map((k) => k.table).sort()).toEqual(["projects", "threads"]);
    expect(after.keys).toEqual([{ ...before.keys.find((k) => k.table === "projects"), id: 0 }]);
    expect(before.required.filter((c) => !after.required.includes(c))).toEqual(["estimated_cost_usd", "estimated_savings_usd"]);

    const sum = (key: string) => before.rows.reduce((s, r) => s + Number((r as Record<string, unknown>)[key]), 0);
    expect(summary.totalTurns).toBe(251);
    expect(summary.unknownCostTurns).toBe(0);
    expect(summary.totalVeniceUsd).toBeCloseTo(sum("estimated_cost_usd"), 6);
    expect(summary.totalSavingsUsd).toBeCloseTo(sum("estimated_savings_usd"), 6);
  });

  it("changes nothing the second time", () => {
    new DranzStore(file).close();
    const once = inspect();
    new DranzStore(file).close();
    expect(inspect()).toEqual(once);
  });

  it.each(["INSERT INTO usage_ledger_new", "ALTER TABLE usage_ledger_new RENAME", "CREATE INDEX idx_mine"])(
    "leaves the old table untouched when it fails at: %s",
    (step) => {
      const { version: _before, ...before } = inspect();
      const real = DatabaseSync.prototype.exec;
      let opened: DatabaseSync | undefined;
      vi.spyOn(DatabaseSync.prototype, "exec").mockImplementation(function (this: DatabaseSync, sql: string) {
        opened = this;
        if (sql.startsWith(step)) throw new Error("disk full");
        return real.call(this, sql);
      });
      expect(() => new DranzStore(file)).toThrow("disk full");
      // On Windows nobody could move, restore or delete the file while it is open.
      expect(opened?.isOpen).toBe(false);
      vi.restoreAllMocks();
      const { version: _after, ...after } = inspect();
      expect(after).toEqual(before);

      const store = new DranzStore(file);
      expect(store.getUsageSummary().totalTurns).toBe(251);
      store.close();
    },
  );

  it("stores an unknown cost as unknown and keeps it out of the totals", () => {
    const store = new DranzStore(file);
    const before = store.getUsageSummary();
    store.recordUsage({
      id: "new", projectId: "p", threadId: "t", provider: "venice", model: "m", billingKind: "api_metered",
      inputTokens: 10, outputTokens: 5, cachedInputTokens: 0, estimatedCostUsd: null, estimatedSavingsUsd: null, createdAt: "z",
    });
    const after = store.getUsageSummary();
    expect(after).toMatchObject({ unknownCostTurns: 1, totalVeniceUsd: before.totalVeniceUsd, totalSavingsUsd: before.totalSavingsUsd });
    expect(after.byProvider.venice?.unknownCostTurns).toBe(1);
    store.close();
  });
});

describe("thread effort", () => {
  it("is saved with the thread and cleared when the route changes", () => {
    let store = new DranzStore(file);
    expect(store.getThread("t")).not.toHaveProperty("activeEffort");
    store.updateThread("t", { activeEffort: "high" });
    store.close();
    store = new DranzStore(file);
    expect(store.getThread("t")?.activeEffort).toBe("high");
    expect(store.updateThread("t", { title: "Renamed" }).activeEffort).toBe("high");
    expect(store.updateThread("t", { activeModel: "other" })).not.toHaveProperty("activeEffort");
    expect(store.updateThread("t", { activeModel: "third", activeEffort: "low" }).activeEffort).toBe("low");
    store.updateThread("t", { activeEffort: null });
    expect(store.getThread("t")).not.toHaveProperty("activeEffort");
    store.close();
  });
});
