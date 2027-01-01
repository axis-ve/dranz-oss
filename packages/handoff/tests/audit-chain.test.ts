import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { AuditChain, CHAIN_START, DranzStore, hashRecord, verifyChain, type ChainedRecord } from "@dranz-oss/handoff";

const event = (n: number, extra = {}) => ({ id: `evt_${n}`, timestamp: `2030-01-01T00:00:0${n}Z`, action: "tool.run", decision: "ask" as const, ...extra });

function filled(count = 4) {
  const log = new AuditChain(new DatabaseSync(":memory:"));
  for (let n = 1; n <= count; n++) log.record(event(n));
  return log;
}
const oldestFirst = (log: AuditChain) => log.list().reverse();

describe("audit chain", () => {
  it("links each record to the one before it", () => {
    const [first, second] = oldestFirst(filled(2));
    expect(first).toMatchObject({ seq: 1, prevHash: CHAIN_START });
    expect(second!.prevHash).toBe(first!.hash);
    expect(second!.hash).toBe(hashRecord(2, first!.hash, second!.body));
  });

  it("finds a changed, removed or moved record", () => {
    const records = oldestFirst(filled());
    expect(verifyChain(records)).toMatchObject({ ok: true, count: 4, head: { seq: 4 } });
    const changed = records.map((r) => (r.seq === 3 ? { ...r, body: r.body.replace("ask", "allow") } : r));
    expect(verifyChain(changed)).toMatchObject({ ok: false, brokenAt: 3, count: 2 });
    expect(verifyChain(records.filter((r) => r.seq !== 2))).toMatchObject({ ok: false, brokenAt: 3 });
    expect(verifyChain([records[1]!, records[0]!])).toMatchObject({ ok: false, brokenAt: 2 });
  });

  it("needs a kept hash to notice a rebuilt or shortened chain", () => {
    const records = oldestFirst(filled());
    const kept = { seq: 4, hash: records[3]!.hash };
    const rebuilt: ChainedRecord[] = [];
    for (const { seq, body } of records) {
      const prevHash = rebuilt.at(-1)?.hash ?? CHAIN_START;
      const next = seq === 1 ? body.replace("ask", "allow") : body;
      rebuilt.push({ seq, body: next, prevHash, hash: hashRecord(seq, prevHash, next) });
    }
    expect(verifyChain(rebuilt).ok).toBe(true);
    expect(verifyChain(rebuilt, kept)).toMatchObject({ ok: false, brokenAt: 4 });
    expect(verifyChain(records.slice(0, 2)).ok).toBe(true);
    expect(verifyChain(records.slice(0, 2), kept)).toMatchObject({ ok: false, brokenAt: 4 });
    expect(verifyChain(records, kept).ok).toBe(true);
  });

  it("checks an excerpt from where it starts", () => {
    expect(verifyChain(oldestFirst(filled()).slice(2), undefined, { requireStart: false })).toMatchObject({ ok: true, count: 2 });
  });

  it("removes known secrets before it stores and hashes an event", () => {
    const log = filled(0);
    const { body } = log.append(event(1, { reason: `used AKIA${"A".repeat(16)}`, metadata: { header: `token ghp_${"b".repeat(36)}` } }));
    expect(body).not.toMatch(/AKIAA|ghp_b/);
    expect(JSON.parse(body).reason).toContain("REDACTED");
  });

  it("refuses updates and deletes, and shares a database with the ledger", () => {
    const store = new DranzStore(":memory:");
    const log = new AuditChain(store.db);
    log.record(event(1));
    expect(() => store.db.exec("UPDATE audit_chain SET body = ''")).toThrow(/only takes new records/);
    expect(() => store.db.exec("DELETE FROM audit_chain")).toThrow(/only takes new records/);
    expect(new AuditChain(store.db).verify()).toMatchObject({ ok: true, count: 1 });
    store.close();
  });

  it("leaves an open transaction to its owner", () => {
    const db = new DatabaseSync(":memory:");
    const log = new AuditChain(db);
    db.exec("BEGIN");
    log.record(event(1));
    db.exec("ROLLBACK");
    expect(log.head()).toBeNull();
  });

  it("exports lines that check out on their own", () => {
    const lines = [...filled().exportLines()];
    expect(lines).toHaveLength(4);
    expect(verifyChain(lines.map((line) => JSON.parse(line) as ChainedRecord)).ok).toBe(true);
  });
});
