import crypto from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { AuditEventSchema, type AuditEvent, type AuditSink } from "@dranz-oss/protocol";
import { redactSecrets } from "./dlp.js";
import { isSecretName } from "./secret-names.js";
import { inTransaction } from "./sqlite.js";

/**
 * A hash chain: every record's hash covers the hash before it, so changing, removing or reordering
 * a record breaks every hash after it.
 *
 * What it proves: these records have not changed since the last hash you kept somewhere else.
 * What it does not prove: that the records were true when written, that nothing was left out, or who
 * wrote them. Whoever can write the database file can also rebuild the whole chain, and records cut
 * from the end leave no gap. Both only show against a hash kept outside this computer.
 */
export interface ChainedRecord {
  /** Starts at 1 and has no gaps. */
  seq: number;
  /** The event as the exact JSON text that was hashed. */
  body: string;
  prevHash: string;
  hash: string;
}

/** The newest record of a chain. Keep a copy elsewhere to notice records cut off the end. */
export interface ChainHead {
  seq: number;
  hash: string;
}

/** Whether a chain is intact, and if not, where it breaks. */
export type ChainCheck =
  | { ok: true; count: number; head: ChainHead | null }
  | { ok: false; count: number; brokenAt: number; reason: string };

/** What the first record points back to. */
export const CHAIN_START = "0".repeat(64);

/** SHA-256 of `seq`, `prevHash` and `body`, joined by line feeds. */
export function hashRecord(seq: number, prevHash: string, body: string): string {
  return crypto.createHash("sha256").update(`${seq}\n${prevHash}\n${body}`).digest("hex");
}

/**
 * Checks records in order. Pass `kept`, a head you stored elsewhere, to also catch a rebuilt,
 * prefix-truncated, or shortened chain. Set `requireStart: true` to require starting at record 1.
 */
export function verifyChain(records: Iterable<ChainedRecord>, kept?: ChainHead, opts?: { requireStart?: boolean }): ChainCheck {
  // Default requireStart to true so prefix truncation fails unless explicitly opted out.
  const mustStartAtOne = opts?.requireStart !== false || kept !== undefined;
  if (kept !== undefined) {
    if (!Number.isInteger(kept.seq) || kept.seq < 0) {
      return { ok: false, count: 0, brokenAt: kept.seq, reason: "The kept checkpoint sequence number is invalid." };
    }
    if (kept.seq === 0 && kept.hash !== CHAIN_START) {
      return { ok: false, count: 0, brokenAt: 0, reason: "The kept empty-chain hash does not match CHAIN_START." };
    }
  }
  let head: ChainHead | null = null;
  let count = 0;
  let sawKept = !kept || kept.seq === 0;
  for (const record of records) {
    const broken = (reason: string): ChainCheck => ({ ok: false, count, brokenAt: record.seq, reason });
    if (!head && mustStartAtOne && record.seq !== 1) return broken("Record 1 is missing.");
    if (head && record.seq !== head.seq + 1) return broken(`Record ${head.seq + 1} is missing.`);
    const expected: string | undefined = head?.hash ?? (record.seq === 1 ? CHAIN_START : undefined);
    if (expected !== undefined && record.prevHash !== expected) return broken("It does not follow the record before it.");
    if (hashRecord(record.seq, record.prevHash, record.body) !== record.hash) return broken("Its content does not match its hash.");
    if (kept?.seq === record.seq) {
      if (kept.hash !== record.hash) return broken("It is not the record whose hash you kept.");
      sawKept = true;
    }
    head = { seq: record.seq, hash: record.hash };
    count += 1;
  }
  if (!sawKept) return { ok: false, count, brokenAt: kept!.seq, reason: "The record whose hash you kept is not here." };
  return { ok: true, count, head };
}

const COLS = "seq, body, prev_hash AS prevHash, hash";

/**
 * An `AuditSink` that keeps events in a hash chain, in a table of its own. Use the ledger's
 * database (`new AuditChain(store.db)`) or a separate one. Known secret formats are removed before
 * an event is hashed, so they are never stored.
 */
export class AuditChain implements AuditSink {
  constructor(private readonly db: DatabaseSync) {
    // The triggers stop mistakes in an app. They do not stop someone who can open the file.
    db.exec(`
      CREATE TABLE IF NOT EXISTS audit_chain (
        seq INTEGER PRIMARY KEY,
        body TEXT NOT NULL,
        prev_hash TEXT NOT NULL,
        hash TEXT NOT NULL UNIQUE
      );
      CREATE TRIGGER IF NOT EXISTS audit_chain_no_update BEFORE UPDATE ON audit_chain
        BEGIN SELECT RAISE(ABORT, 'audit_chain only takes new records'); END;
      CREATE TRIGGER IF NOT EXISTS audit_chain_no_delete BEFORE DELETE ON audit_chain
        BEGIN SELECT RAISE(ABORT, 'audit_chain only takes new records'); END;
    `);
  }

  record(event: AuditEvent): void {
    this.append(event);
  }

  /** Same as `record`, and returns what was stored. */
  append(event: AuditEvent): ChainedRecord {
    const scrub = (value: unknown, inSecretField = false): unknown => {
      if (typeof value === "string") {
        if (inSecretField && value.length > 0) return "[REDACTED:secret-field]";
        return redactSecrets(value).text;
      }
      if (inSecretField && value !== null && value !== undefined && typeof value !== "object") {
        return "[REDACTED:secret-field]";
      }
      if (Array.isArray(value)) return value.map((item) => scrub(item, inSecretField));
      if (value && typeof value === "object") {
        const out: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
          const cleanKey = redactSecrets(k).text;
          out[cleanKey] = scrub(v, inSecretField || isSecretName(k));
        }
        return out;
      }
      return value;
    };
    const clean = JSON.stringify(scrub(AuditEventSchema.parse(event)));
    // Two processes may write at once: take the write lock before reading the last hash.
    return inTransaction(this.db, () => {
      const head = this.head();
      const seq = (head?.seq ?? 0) + 1;
      const prevHash = head?.hash ?? CHAIN_START;
      const record = { seq, body: clean, prevHash, hash: hashRecord(seq, prevHash, clean) };
      this.db.prepare("INSERT INTO audit_chain (seq, body, prev_hash, hash) VALUES (?, ?, ?, ?)").run(seq, clean, prevHash, record.hash);
      return record;
    });
  }

  /** The last record's number and hash. Keep a copy somewhere else to check against later. */
  head(): ChainHead | null {
    return (this.db.prepare("SELECT seq, hash FROM audit_chain ORDER BY seq DESC LIMIT 1").get() as unknown as ChainHead | undefined) ?? null;
  }

  /** Newest first. Pass the last `seq` you have as `before` to read further back. */
  list(opts: { limit?: number; before?: number } = {}): ChainedRecord[] {
    return this.db
      .prepare(`SELECT ${COLS} FROM audit_chain WHERE seq < ? ORDER BY seq DESC LIMIT ?`)
      .all(opts.before ?? Number.MAX_SAFE_INTEGER, opts.limit ?? 500) as unknown as ChainedRecord[];
  }

  verify(kept?: ChainHead): ChainCheck {
    return verifyChain(this.all(), kept, { requireStart: true });
  }

  /** One JSON record per line, oldest first. `verifyChain` reads the parsed lines back. */
  *exportLines(): Generator<string> {
    for (const record of this.all()) yield JSON.stringify(record);
  }

  private all(): Iterable<ChainedRecord> {
    return this.db.prepare(`SELECT ${COLS} FROM audit_chain ORDER BY seq`).iterate() as unknown as Iterable<ChainedRecord>;
  }
}
