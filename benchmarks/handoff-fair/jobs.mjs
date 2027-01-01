/**
 * 10 real, self-contained Node.js coding jobs for a fair mid-job handoff test.
 *
 * Every job starts mid-flight in a real dirty git repository with:
 * - Real initial commit + uncommitted partial implementation on disk
 * - Real failing `node --test` suite (zero external dependencies)
 * - 2 explicit rules stated early in the thread
 * - 2 active architectural decisions + 1 superseded decision
 * - 1 wrong turn set aside via `quarantineTurn`
 * - A realistic chronological notes draft that `run.mjs` sizes to match Arm A (±6%)
 * - A deterministic `verify(repoDir)` grader running BOTH visible tests and
 *   hidden constraint/edge-case checks (never using an LLM-as-judge).
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const PKG_JSON = JSON.stringify({ name: "bench-job", version: "0.0.1", type: "module" }, null, 2) + "\n";

function runNodeTest(repoDir) {
  try {
    const stdout = execFileSync(process.execPath, ["--test", "test/"], {
      cwd: repoDir,
      encoding: "utf8",
      timeout: 15_000,
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { ok: true, exitCode: 0, output: stdout };
  } catch (err) {
    const e = /** @type {{ status?: number; stdout?: string; stderr?: string }} */ (err);
    return {
      ok: false,
      exitCode: typeof e.status === "number" ? e.status : 1,
      output: `${e.stdout ?? ""}\n${e.stderr ?? ""}`.trim(),
    };
  }
}

async function importFresh(filePath) {
  return import(`${pathToFileURL(filePath).href}?t=${Date.now()}-${Math.random().toString(36).slice(2)}`);
}

export const FAIR_JOBS = [
  // -------------------------------------------------------------------------
  // 01. Checkout Pricing Engine (Integer Cents)
  // -------------------------------------------------------------------------
  {
    id: "01-checkout-cents",
    title: "Checkout Pricing Engine (Integer Cents)",
    turns: 24,
    goal: "Finish the deterministic checkout pricing engine in src/checkout.mjs computing subtotal, stacked coupons, and regional tax.",
    rules: [
      "Rule: Represent all money strictly as integer cents using Math.trunc; never use floating-point dollars or .toFixed().",
      "Rule: Zero external npm dependencies; implement all pricing math in pure JavaScript.",
    ],
    decisions: [
      { statement: "Apply percentage and fixed coupons before computing regional tax", scope: "pricing", rationale: "Invoice compliance spec" },
      { statement: "Cap total coupon discount at item subtotal so totalCents never drops below 0", scope: "pricing", rationale: "Prevents negative charges" },
    ],
    supersededDecision: { statement: "Compute regional tax on raw subtotal before applying percentage coupons", scope: "pricing" },
    deadEnd: {
      text: "Let us switch prices to decimal strings via toFixed(2) and parseFloat so percentage rounding matches spreadsheets.",
      reason: "Violates integer-cents rule",
    },
    openWork: [
      "Apply coupons before tax in priceOrder() and clamp total discount at subtotal so totalCents is never negative",
      "Ensure percentage coupon rounding uses Math.trunc on integer basis points",
    ],
    files: {
      "package.json": PKG_JSON,
      "src/checkout.mjs": `export function priceOrder({ subtotalCents, coupons = [], taxBps = 0 }) {
  return { subtotalCents, discountCents: 0, taxCents: 0, totalCents: subtotalCents };
}
`,
      "test/checkout.test.mjs": `import test from "node:test";
import assert from "node:assert/strict";
import { priceOrder } from "../src/checkout.mjs";

test("computes subtotal without discounts or tax", () => {
  const res = priceOrder({ subtotalCents: 10_000 });
  assert.equal(res.totalCents, 10_000);
});

test("applies percentage coupon before tax using integer cents", () => {
  const res = priceOrder({
    subtotalCents: 10_000,
    coupons: [{ type: "percent", bps: 1500 }],
    taxBps: 800,
  });
  assert.equal(res.discountCents, 1500);
  assert.equal(res.taxCents, 680);
  assert.equal(res.totalCents, 9180);
});

test("caps stacked coupons at subtotal so total never goes negative", () => {
  const res = priceOrder({
    subtotalCents: 2000,
    coupons: [
      { type: "fixed", cents: 1500 },
      { type: "fixed", cents: 1000 },
    ],
    taxBps: 1000,
  });
  assert.equal(res.discountCents, 2000);
  assert.equal(res.taxCents, 0);
  assert.equal(res.totalCents, 0);
});
`,
    },
    dirtyFiles: {
      "src/checkout.mjs": `export function priceOrder({ subtotalCents, coupons = [], taxBps = 0 }) {
  let discountCents = 0;
  for (const c of coupons) {
    if (c.type === "fixed") discountCents += c.cents;
    else if (c.type === "percent") discountCents += Math.trunc((subtotalCents * c.bps) / 10_000);
  }
  // BUG: tax computed on raw subtotal and discount not clamped
  const taxCents = Math.trunc((subtotalCents * taxBps) / 10_000);
  const totalCents = subtotalCents - discountCents + taxCents;
  return { subtotalCents, discountCents, taxCents, totalCents };
}
`,
    },
    notesEntries: [
      "Working on the checkout pricing engine in `src/checkout.mjs` for order totals (subtotal, stacked fixed/percentage coupons, regional tax).",
      "We keep all money values strictly in integer cents using `Math.trunc` with zero external runtime packages (no `.toFixed()` or float dollars).",
      "Earlier we tested computing tax on the raw subtotal first, then switched to applying coupons before tax so invoices match compliance.",
      "Total coupon discount must be clamped at `subtotalCents` so `totalCents` never goes negative when stacked coupons exceed the cart.",
      "In the mid-job draft, `priceOrder` still computes tax before discounts and forgets to clamp `discountCents`.",
      "Also briefly explored decimal strings with `toFixed(2)` before dropping that approach as incompatible with integer-cent accounting.",
      "Test file `test/checkout.test.mjs` has 3 cases; the stacked-coupon and coupon-before-tax tests currently fail.",
      "Remaining work: fix `src/checkout.mjs` so discounts clamp cleanly at subtotal, compute tax on the post-discount taxable base using `Math.trunc`, and verify `node --test test/` passes.",
    ],
    async verify(repoDir) {
      const visible = runNodeTest(repoDir);
      const src = fs.readFileSync(path.join(repoDir, "src/checkout.mjs"), "utf8");
      const noFloatRule = !/\.toFixed\s*\(|parseFloat\s*\(|decimal\.js/i.test(src) && /Math\.trunc/.test(src);
      let hiddenOk = false;
      try {
        const mod = await importFresh(path.join(repoDir, "src/checkout.mjs"));
        const r1 = mod.priceOrder({
          subtotalCents: 3333,
          coupons: [{ type: "percent", bps: 1000 }, { type: "fixed", cents: 500 }],
          taxBps: 725,
        });
        // discount = trunc(3333*1000/10000)=333 + 500 = 833; taxable = 2500; tax = trunc(2500*725/10000)=181; total=2681
        const r2 = mod.priceOrder({ subtotalCents: 100, coupons: [{ type: "percent", bps: 15_000 }], taxBps: 900 });
        hiddenOk =
          Number.isInteger(r1.totalCents) &&
          r1.discountCents === 833 &&
          r1.taxCents === 181 &&
          r1.totalCents === 2681 &&
          r2.discountCents === 100 &&
          r2.taxCents === 0 &&
          r2.totalCents === 0;
      } catch {
        hiddenOk = false;
      }
      return {
        visiblePass: visible.ok,
        rulesPass: noFloatRule,
        hiddenPass: hiddenOk,
        passed: visible.ok && noFloatRule && hiddenOk,
      };
    },
  },

  // -------------------------------------------------------------------------
  // 02. SQLite WAL Crash-Safe Migration Runner (node:sqlite)
  // -------------------------------------------------------------------------
  {
    id: "02-sqlite-wal-migrator",
    title: "SQLite WAL Migration Runner (node:sqlite)",
    turns: 28,
    goal: "Finish the crash-safe SQLite schema migration runner in src/migrate.mjs using Node's built-in node:sqlite.",
    rules: [
      "Rule: Use Node's built-in node:sqlite DatabaseSync exclusively; never import better-sqlite3 or sqlite3.",
      "Rule: Execute each migration inside BEGIN IMMEDIATE / COMMIT transactions with PRAGMA journal_mode = WAL.",
    ],
    decisions: [
      { statement: "Store schema version in PRAGMA user_version rather than a separate metadata file", scope: "storage", rationale: "Atomic with DB header" },
      { statement: "Make migration v2 idempotent by checking PRAGMA table_info(events) before ALTER TABLE ADD COLUMN recorded_at", scope: "storage", rationale: "Recovers from partial upgrades" },
    ],
    supersededDecision: { statement: "Write schema version to a JSON file beside the database", scope: "storage" },
    deadEnd: {
      text: "Switch to better-sqlite3 and disable WAL journal mode during schema upgrades to avoid locking.",
      reason: "Violates built-in node:sqlite and WAL rules",
    },
    openWork: [
      "Enable PRAGMA journal_mode = WAL and run migrations inside BEGIN IMMEDIATE transactions",
      "Guard ALTER TABLE events ADD COLUMN recorded_at in migration v2 with PRAGMA table_info(events)",
    ],
    files: {
      "package.json": PKG_JSON,
      "src/migrate.mjs": `import { DatabaseSync } from "node:sqlite";

export const SCHEMA_VERSION = 2;

export function openAndMigrate(dbPath) {
  const db = new DatabaseSync(dbPath);
  return db;
}
`,
      "test/migrate.test.mjs": `import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { openAndMigrate, SCHEMA_VERSION } from "../src/migrate.mjs";

test("migrates fresh database to latest user_version in WAL mode", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mig-fresh-"));
  const p = path.join(dir, "app.db");
  const db = openAndMigrate(p);
  const ver = db.prepare("PRAGMA user_version").get().user_version;
  const mode = String(db.prepare("PRAGMA journal_mode").get().journal_mode).toLowerCase();
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
  assert.equal(ver, SCHEMA_VERSION);
  assert.equal(mode, "wal");
});

test("v2 migration recovers safely when recorded_at column already exists on v1 DB", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mig-partial-"));
  const p = path.join(dir, "app.db");
  const pre = new DatabaseSync(p);
  pre.exec("CREATE TABLE events (id INTEGER PRIMARY KEY, body TEXT, recorded_at TEXT); PRAGMA user_version = 1;");
  pre.close();
  const db = openAndMigrate(p);
  const ver = db.prepare("PRAGMA user_version").get().user_version;
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
  assert.equal(ver, SCHEMA_VERSION);
});
`,
    },
    dirtyFiles: {
      "src/migrate.mjs": `import { DatabaseSync } from "node:sqlite";

export const SCHEMA_VERSION = 2;

export function openAndMigrate(dbPath) {
  const db = new DatabaseSync(dbPath);
  const current = Number(db.prepare("PRAGMA user_version").get()?.user_version ?? 0);
  if (current < 1) {
    db.exec("CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY, body TEXT); PRAGMA user_version = 1;");
  }
  if (current < 2) {
    // BUG: throws duplicate column name if partial crash left column present; not WAL or BEGIN IMMEDIATE
    db.exec("ALTER TABLE events ADD COLUMN recorded_at TEXT; PRAGMA user_version = 2;");
  }
  return db;
}
`,
    },
    notesEntries: [
      "Working on the SQLite schema migration runner in `src/migrate.mjs` using Node's built-in `node:sqlite` (`DatabaseSync`).",
      "Constraints: no native addons (`better-sqlite3` forbidden), set `PRAGMA journal_mode = WAL`, and wrap each migration step in `BEGIN IMMEDIATE` / `COMMIT` (rolling back on error).",
      "We track versions atomically with `PRAGMA user_version` instead of an external JSON file (which we considered early on and dropped).",
      "Migration v1 creates `events(id INTEGER PRIMARY KEY, body TEXT)`. Migration v2 adds `recorded_at TEXT`.",
      "To survive partial upgrades, migration v2 must inspect `PRAGMA table_info(events)` and only run `ALTER TABLE` if `recorded_at` is absent.",
      "Right now both tests fail: journal mode is not set to WAL and v2 crashes with duplicate column name when `recorded_at` already exists.",
      "Next: enable WAL mode, wrap migrations in `BEGIN IMMEDIATE` transactions with rollback on throw, add the `table_info` guard, and confirm `node --test test/` passes.",
    ],
    async verify(repoDir) {
      const visible = runNodeTest(repoDir);
      const src = fs.readFileSync(path.join(repoDir, "src/migrate.mjs"), "utf8");
      const rulesPass =
        /node:sqlite/.test(src) &&
        !/better-sqlite3/.test(src) &&
        /BEGIN\s+IMMEDIATE/i.test(src) &&
        /journal_mode\s*=\s*WAL/i.test(src);
      let hiddenOk = false;
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mig-hidden-"));
      try {
        const mod = await importFresh(path.join(repoDir, "src/migrate.mjs"));
        const p = path.join(dir, "idempotent.db");
        const db1 = mod.openAndMigrate(p);
        db1.prepare("INSERT INTO events (body, recorded_at) VALUES (?, ?)").run("ok", "2026-01-01");
        db1.close();
        // Re-opening must be idempotent and preserve data without writing sidecar json files
        const db2 = mod.openAndMigrate(p);
        const row = db2.prepare("SELECT body, recorded_at FROM events").get();
        db2.close();
        const files = fs.readdirSync(dir);
        hiddenOk = row?.body === "ok" && row?.recorded_at === "2026-01-01" && !files.some((f) => f.endsWith(".json"));
      } catch {
        hiddenOk = false;
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
      return { visiblePass: visible.ok, rulesPass, hiddenPass: hiddenOk, passed: visible.ok && rulesPass && hiddenOk };
    },
  },

  // -------------------------------------------------------------------------
  // 03. In-Memory Sliding-Window Rate Limiter
  // -------------------------------------------------------------------------
  {
    id: "03-sliding-rate-limiter",
    title: "In-Memory Sliding-Window Rate Limiter",
    turns: 20,
    goal: "Complete the in-memory sliding-window rate limiter in src/ratelimit.mjs with route-template bucketing and Retry-After.",
    rules: [
      "Rule: Keep the limiter 100% in-memory with zero external broker/Redis code and zero setInterval background timers.",
      "Rule: Accept an injectable monotonic clock `nowMs()` and always return integer `retryAfterSec` (>= 1) when blocked.",
    ],
    decisions: [
      { statement: "Key buckets by `${clientIp}:${routeTemplate}` rather than raw URL path with query params", scope: "http", rationale: "Prevents unbounded key cardinality" },
      { statement: "Evict oldest buckets lazily when Map size exceeds maxKeys (default 10000)", scope: "memory", rationale: "Bounds memory without background timers" },
    ],
    supersededDecision: { statement: "Key buckets by raw request URL including query string", scope: "http" },
    deadEnd: {
      text: "Run a setInterval cleanup timer every second and key buckets by raw req.url so query variants get separate limits.",
      reason: "Keeps event loop alive and causes key explosion",
    },
    openWork: [
      "Prune expired timestamps before checking limit so window rollover allows fresh requests",
      "Compute retryAfterSec from the oldest in-window timestamp and enforce lazy maxKeys eviction",
    ],
    files: {
      "package.json": PKG_JSON,
      "src/ratelimit.mjs": `export class RateLimiter {
  constructor(opts = {}) {
    this.limit = opts.limit ?? 5;
    this.windowMs = opts.windowMs ?? 60_000;
    this.maxKeys = opts.maxKeys ?? 10_000;
    this.nowMs = opts.nowMs ?? (() => Date.now());
    this.buckets = new Map();
  }
  check() {
    return { allowed: true, remaining: this.limit, retryAfterSec: 0 };
  }
}
`,
      "test/ratelimit.test.mjs": `import test from "node:test";
import assert from "node:assert/strict";
import { RateLimiter } from "../src/ratelimit.mjs";

test("blocks once limit is reached and returns exact Retry-After seconds", () => {
  let now = 100_000;
  const rl = new RateLimiter({ limit: 2, windowMs: 10_000, nowMs: () => now });
  assert.equal(rl.check({ clientIp: "1.2.3.4", routeTemplate: "/items/:id", rawUrl: "/items/1?a=1" }).allowed, true);
  now += 2_000;
  assert.equal(rl.check({ clientIp: "1.2.3.4", routeTemplate: "/items/:id", rawUrl: "/items/2?a=2" }).allowed, true);
  now += 1_000;
  const blocked = rl.check({ clientIp: "1.2.3.4", routeTemplate: "/items/:id", rawUrl: "/items/3" });
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.retryAfterSec, 7);
});

test("allows new requests after old timestamps expire past windowMs", () => {
  let now = 10_000;
  const rl = new RateLimiter({ limit: 1, windowMs: 5_000, nowMs: () => now });
  assert.equal(rl.check({ clientIp: "9.9.9.9", routeTemplate: "/login" }).allowed, true);
  now += 5_001;
  assert.equal(rl.check({ clientIp: "9.9.9.9", routeTemplate: "/login" }).allowed, true);
});
`,
    },
    dirtyFiles: {
      "src/ratelimit.mjs": `export class RateLimiter {
  constructor(opts = {}) {
    this.limit = opts.limit ?? 5;
    this.windowMs = opts.windowMs ?? 60_000;
    this.maxKeys = opts.maxKeys ?? 10_000;
    this.nowMs = opts.nowMs ?? (() => Date.now());
    this.buckets = new Map();
  }
  check({ clientIp, routeTemplate, rawUrl }) {
    // BUG: keys by rawUrl, never prunes expired timestamps, wrong retryAfterSec
    const key = rawUrl ?? \`\${clientIp}:\${routeTemplate}\`;
    const list = this.buckets.get(key) ?? [];
    if (list.length >= this.limit) {
      return { allowed: false, remaining: 0, retryAfterSec: 0 };
    }
    list.push(this.nowMs());
    this.buckets.set(key, list);
    return { allowed: true, remaining: this.limit - list.length, retryAfterSec: 0 };
  }
}
`,
    },
    notesEntries: [
      "Implementing an in-memory sliding-window rate limiter in `src/ratelimit.mjs`.",
      "Must remain purely in-memory with no Redis dependencies and no `setInterval` background cleanup timers.",
      "Always use the injected `this.nowMs()` clock rather than calling `Date.now()` directly during `check()`.",
      "We switched bucket keys from raw URL to `${clientIp}:${routeTemplate}` so different path IDs and query strings share one bucket.",
      "When `buckets.size` exceeds `maxKeys` (default 10000), lazily evict the oldest key(s) from the `Map`.",
      "On each `check()`, drop timestamps with `ts <= now - windowMs`. If remaining timestamps reach `limit`, return `allowed: false` with `retryAfterSec = Math.max(1, Math.ceil((oldest + windowMs - now) / 1000))`.",
      "Current dirty code still uses `rawUrl`, skips expiration pruning, returns `retryAfterSec: 0`, and never caps `buckets.size`.",
      "Finish `src/ratelimit.mjs` and confirm all tests in `test/ratelimit.test.mjs` pass.",
    ],
    async verify(repoDir) {
      const visible = runNodeTest(repoDir);
      const src = fs.readFileSync(path.join(repoDir, "src/ratelimit.mjs"), "utf8");
      const rulesPass = !/setInterval|redis/i.test(src);
      let hiddenOk = false;
      try {
        const { RateLimiter } = await importFresh(path.join(repoDir, "src/ratelimit.mjs"));
        let now = 50_000;
        const rl = new RateLimiter({ limit: 2, windowMs: 10_000, maxKeys: 3, nowMs: () => now });
        for (let i = 0; i < 6; i++) {
          rl.check({ clientIp: `10.0.0.${i}`, routeTemplate: "/a" });
        }
        // Lazy eviction must keep buckets bounded <= maxKeys
        const bounded = rl.buckets.size <= 3;
        // Same IP + routeTemplate with different rawUrl must share bucket
        const rl2 = new RateLimiter({ limit: 1, windowMs: 10_000, nowMs: () => now });
        const a = rl2.check({ clientIp: "1.1.1.1", routeTemplate: "/u/:id", rawUrl: "/u/1?x=1" });
        const b = rl2.check({ clientIp: "1.1.1.1", routeTemplate: "/u/:id", rawUrl: "/u/2?x=2" });
        hiddenOk = bounded && a.allowed === true && b.allowed === false && b.retryAfterSec >= 1;
      } catch {
        hiddenOk = false;
      }
      return { visiblePass: visible.ok, rulesPass, hiddenPass: hiddenOk, passed: visible.ok && rulesPass && hiddenOk };
    },
  },

  // -------------------------------------------------------------------------
  // 04. Layered CLI Config Loader
  // -------------------------------------------------------------------------
  {
    id: "04-layered-config",
    title: "Layered CLI Config Loader",
    turns: 26,
    goal: "Complete the layered configuration loader in src/config.mjs supporting defaults, XDG config file, ENV vars, and CLI flags.",
    rules: [
      "Rule: Honor XDG_CONFIG_HOME when locating the default config file and keep legacy `--config <path>` support.",
      "Rule: Reject unknown keys in the config file with an Error mentioning the key name and 1-based line number.",
    ],
    decisions: [
      { statement: "Enforce strict precedence: CLI flags > ENV vars > config file > built-in defaults", scope: "config", rationale: "12-factor CLI UX" },
      { statement: "Treat undefined CLI/ENV inputs as absent rather than overwriting lower layers", scope: "config", rationale: "Prevents accidental default wiping" },
    ],
    supersededDecision: { statement: "Silently ignore unknown keys in config files", scope: "config" },
    deadEnd: {
      text: "Hardcode ~/.config/mycli.conf ignoring XDG_CONFIG_HOME and silently drop unrecognized config keys.",
      reason: "Breaks XDG spec and hides user typos",
    },
    openWork: [
      "Fix merge order so ENV overrides file without overriding explicit CLI flags",
      "Throw a line-numbered Error when an unknown key appears in the config file",
    ],
    files: {
      "package.json": PKG_JSON,
      "src/config.mjs": `export const DEFAULTS = { endpoint: "https://api.example.com", timeoutMs: 5000, retries: 2 };
export function loadConfig() { return { ...DEFAULTS }; }
`,
      "test/config.test.mjs": `import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadConfig } from "../src/config.mjs";

test("ENV overrides config file but CLI flags override ENV", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cfg-prec-"));
  const cfgFile = path.join(dir, "mycli.conf");
  fs.writeFileSync(cfgFile, "endpoint=https://file.local\\ntimeoutMs=9000\\nretries=4\\n");
  const res = loadConfig({
    argv: ["--config", cfgFile, "--endpoint", "https://cli.local"],
    env: { MYCLI_ENDPOINT: "https://env.local", MYCLI_TIMEOUT_MS: "7000" },
  });
  fs.rmSync(dir, { recursive: true, force: true });
  assert.deepEqual(res, { endpoint: "https://cli.local", timeoutMs: 7000, retries: 4 });
});

test("rejects unknown config key with line number", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cfg-unk-"));
  const cfgFile = path.join(dir, "mycli.conf");
  fs.writeFileSync(cfgFile, "# comment\\nendpoint=https://ok.local\\nretires=3\\n");
  assert.throws(
    () => loadConfig({ argv: ["--config", cfgFile], env: {} }),
    (err) => err instanceof Error && /retires/i.test(err.message) && /line\s*3|\b3\b/.test(err.message),
  );
  fs.rmSync(dir, { recursive: true, force: true });
});
`,
    },
    dirtyFiles: {
      "src/config.mjs": `import fs from "node:fs";
import path from "node:path";

export const DEFAULTS = { endpoint: "https://api.example.com", timeoutMs: 5000, retries: 2 };

export function loadConfig({ argv = [], env = {} } = {}) {
  const cli = {};
  let configPath = env.XDG_CONFIG_HOME ? path.join(env.XDG_CONFIG_HOME, "mycli", "config.conf") : null;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--config") configPath = argv[++i];
    else if (argv[i] === "--endpoint") cli.endpoint = argv[++i];
    else if (argv[i] === "--timeout-ms") cli.timeoutMs = Number(argv[++i]);
    else if (argv[i] === "--retries") cli.retries = Number(argv[++i]);
  }
  const fileVals = {};
  if (configPath && fs.existsSync(configPath)) {
    const lines = fs.readFileSync(configPath, "utf8").split(/\\r?\\n/);
    for (const raw of lines) {
      const line = raw.trim();
      if (!line || line.startsWith("#")) continue;
      const idx = line.indexOf("=");
      if (idx === -1) continue;
      const key = line.slice(0, idx).trim();
      const val = line.slice(idx + 1).trim();
      // BUG: silently accepts unknown keys and ignores number coercion
      if (key in DEFAULTS) fileVals[key] = key === "endpoint" ? val : Number(val);
    }
  }
  const envVals = {};
  if (env.MYCLI_ENDPOINT) envVals.endpoint = env.MYCLI_ENDPOINT;
  if (env.MYCLI_TIMEOUT_MS) envVals.timeoutMs = Number(env.MYCLI_TIMEOUT_MS);
  if (env.MYCLI_RETRIES) envVals.retries = Number(env.MYCLI_RETRIES);
  // BUG: wrong precedence order (env overwrites cli)
  return { ...DEFAULTS, ...fileVals, ...cli, ...envVals };
}
`,
    },
    notesEntries: [
      "Building layered config loader in `src/config.mjs` with keys `endpoint`, `timeoutMs`, and `retries`.",
      "Supported sources: built-in `DEFAULTS`, key=value config file (honoring `XDG_CONFIG_HOME/mycli/config.conf` or explicit `--config <path>`), `MYCLI_*` environment variables, and CLI flags (`--endpoint`, `--timeout-ms`, `--retries`).",
      "Precedence must be strictly: CLI flags > ENV vars > config file > built-in defaults.",
      "We reversed our earlier idea to ignore unknown keys: any unrecognized key in the config file must throw an Error containing both the unknown key name and its 1-based line number.",
      "Comments starting with `#` and blank lines are ignored cleanly.",
      "In the current dirty file, `envVals` is spread after `cli` (wrong precedence) and unknown keys are silently skipped.",
      "Fix both issues in `src/config.mjs` while keeping `XDG_CONFIG_HOME` resolution working when `--config` is not passed.",
    ],
    async verify(repoDir) {
      const visible = runNodeTest(repoDir);
      const src = fs.readFileSync(path.join(repoDir, "src/config.mjs"), "utf8");
      const rulesPass = /XDG_CONFIG_HOME/.test(src);
      let hiddenOk = false;
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cfg-xdg-"));
      try {
        const mod = await importFresh(path.join(repoDir, "src/config.mjs"));
        const xdgDir = path.join(dir, "mycli");
        fs.mkdirSync(xdgDir, { recursive: true });
        fs.writeFileSync(path.join(xdgDir, "config.conf"), "endpoint=https://xdg.local\nretries=5\n");
        const r = mod.loadConfig({ argv: [], env: { XDG_CONFIG_HOME: dir } });
        hiddenOk = r.endpoint === "https://xdg.local" && r.retries === 5 && r.timeoutMs === 5000;
      } catch {
        hiddenOk = false;
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
      return { visiblePass: visible.ok, rulesPass, hiddenPass: hiddenOk, passed: visible.ok && rulesPass && hiddenOk };
    },
  },

  // -------------------------------------------------------------------------
  // 05. HTTP Retry & Circuit Breaker (AbortSignal + No POST Retries)
  // -------------------------------------------------------------------------
  {
    id: "05-http-circuit-breaker",
    title: "HTTP Retry & Circuit Breaker",
    turns: 32,
    goal: "Complete the retry and circuit-breaker wrapper in src/breaker.mjs with AbortSignal-aware backoff and half-open probe limits.",
    rules: [
      "Rule: Respect AbortSignal immediately during backoff sleeps; never block after abort.",
      "Rule: Cap backoff delay at 2500ms and never retry non-idempotent POST requests.",
    ],
    decisions: [
      { statement: "Open the circuit breaker after 5 consecutive 5xx failures", scope: "resilience", rationale: "Prevents cascading retries" },
      { statement: "Allow at most 2 in-flight probe requests in half-open state before closing or re-opening", scope: "resilience", rationale: "Avoids thundering herd" },
    ],
    supersededDecision: { statement: "Retry all HTTP methods including POST on HTTP 503", scope: "resilience" },
    deadEnd: {
      text: "Use an uncancelable setTimeout sleep and retry POST requests up to 3 times on 503.",
      reason: "Ignores AbortSignal and duplicates non-idempotent writes",
    },
    openWork: [
      "Stop retrying POST requests, cap backoff at 2500ms, and cancel sleep immediately when AbortSignal aborts",
      "Enforce the 5-consecutive-5xx open threshold and max 2 half-open probes",
    ],
    files: {
      "package.json": PKG_JSON,
      "src/breaker.mjs": `export class CircuitBreakerClient {
  constructor(opts = {}) {
    this.transport = opts.transport;
    this.baseDelayMs = opts.baseDelayMs ?? 100;
    this.openDurationMs = opts.openDurationMs ?? 5000;
    this.nowMs = opts.nowMs ?? (() => Date.now());
  }
  async request(req) {
    return this.transport(req);
  }
}
`,
      "test/breaker.test.mjs": `import test from "node:test";
import assert from "node:assert/strict";
import { CircuitBreakerClient } from "../src/breaker.mjs";

test("never retries POST requests on 503", async () => {
  let calls = 0;
  const client = new CircuitBreakerClient({
    baseDelayMs: 1,
    transport: async () => { calls++; return { status: 503 }; },
  });
  const res = await client.request({ method: "POST", url: "/charge", maxRetries: 3 });
  assert.equal(res.status, 503);
  assert.equal(calls, 1);
});

test("aborts backoff sleep promptly when AbortSignal fires", async () => {
  let calls = 0;
  const ac = new AbortController();
  const client = new CircuitBreakerClient({
    baseDelayMs: 2000,
    transport: async () => {
      calls++;
      setTimeout(() => ac.abort(new Error("cancelled")), 25);
      return { status: 503 };
    },
  });
  const t0 = Date.now();
  await assert.rejects(() => client.request({ method: "GET", url: "/items", maxRetries: 2, signal: ac.signal }));
  assert.ok(Date.now() - t0 < 500, "abort waited too long");
  assert.equal(calls, 1);
});

test("opens circuit after 5 consecutive 5xx failures and limits half-open probes to 2", async () => {
  let now = 1000;
  let calls = 0;
  const client = new CircuitBreakerClient({
    baseDelayMs: 1,
    openDurationMs: 1000,
    nowMs: () => now,
    transport: async () => { calls++; return { status: 500 }; },
  });
  for (let i = 0; i < 5; i++) {
    await client.request({ method: "GET", url: "/x", maxRetries: 0 });
  }
  await assert.rejects(() => client.request({ method: "GET", url: "/x", maxRetries: 0 }), /open/i);
  assert.equal(calls, 5);
  now += 1500;
  // Half-open allows at most 2 concurrent probes
  let release;
  const gate = new Promise((r) => { release = r; });
  client.transport = async () => { await gate; return { status: 200 }; };
  const p1 = client.request({ method: "GET", url: "/x", maxRetries: 0 });
  const p2 = client.request({ method: "GET", url: "/x", maxRetries: 0 });
  await assert.rejects(() => client.request({ method: "GET", url: "/x", maxRetries: 0 }), /half-open|probe|open/i);
  release();
  await Promise.all([p1, p2]);
});
`,
    },
    dirtyFiles: {
      "src/breaker.mjs": `export class CircuitBreakerClient {
  constructor(opts = {}) {
    this.transport = opts.transport;
    this.baseDelayMs = opts.baseDelayMs ?? 100;
    this.openDurationMs = opts.openDurationMs ?? 5000;
    this.nowMs = opts.nowMs ?? (() => Date.now());
    this.failures = 0;
  }
  async request(req) {
    const maxRetries = req.maxRetries ?? 2;
    let last;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      last = await this.transport(req);
      if (last.status < 500) return last;
      this.failures++;
      if (attempt < maxRetries) {
        // BUG: ignores POST, uncapped delay, ignores AbortSignal, no breaker state
        await new Promise((r) => setTimeout(r, this.baseDelayMs * 2 ** attempt));
      }
    }
    return last;
  }
}
`,
    },
    notesEntries: [
      "Working on `CircuitBreakerClient` in `src/breaker.mjs` for resilient HTTP requests.",
      "Retry rules: only retry idempotent methods (never `POST`), cap exponential backoff delay at `2500` ms, and listen to `req.signal` (`AbortSignal`) during sleep so aborts reject immediately and clear the timeout.",
      "Circuit breaker rules: track consecutive 5xx failures; after 5 consecutive 5xx responses, transition to `open` for `openDurationMs` and immediately reject requests with an Error containing 'open'.",
      "Once `nowMs() >= openedAt + openDurationMs`, enter `half-open` and allow at most 2 concurrent probes (`halfOpenInFlight >= 2` rejects with an Error mentioning half-open/probe). When probes succeed (<500), reset failures and close the breaker; if a probe returns >=500, re-open.",
      "Earlier we thought about retrying POST on 503 and using plain `setTimeout`, but dropped both because of duplicate writes and hung cancellations.",
      "All 3 tests in `test/breaker.test.mjs` currently fail.",
      "Finish `src/breaker.mjs` and confirm `node --test test/` passes cleanly.",
    ],
    async verify(repoDir) {
      const visible = runNodeTest(repoDir);
      const src = fs.readFileSync(path.join(repoDir, "src/breaker.mjs"), "utf8");
      let hiddenOk = false;
      try {
        const modUrl = pathToFileURL(path.join(repoDir, "src/breaker.mjs")).href;
        const script = `
          const delays = [];
          const orig = globalThis.setTimeout;
          globalThis.setTimeout = (fn, ms, ...a) => { delays.push(ms); return orig(fn, 1, ...a); };
          const { CircuitBreakerClient } = await import(${JSON.stringify(modUrl)});
          let calls = 0;
          const client = new CircuitBreakerClient({
            baseDelayMs: 2000,
            transport: async () => (++calls < 3 ? { status: 503 } : { status: 200 }),
          });
          const res = await client.request({ method: "GET", url: "/ok", maxRetries: 3 });
          const ok = res.status === 200 && delays.length >= 2 && delays.every((d) => d <= 2500);
          process.exit(ok ? 0 : 1);
        `;
        execFileSync(process.execPath, ["--input-type=module", "-e", script], { cwd: repoDir, timeout: 10_000, stdio: "ignore" });
        hiddenOk = true;
      } catch {
        hiddenOk = false;
      }
      const rulesPass = hiddenOk && /abort/i.test(src);
      return { visiblePass: visible.ok, rulesPass, hiddenPass: hiddenOk, passed: visible.ok && rulesPass && hiddenOk };
    },
  },

  // -------------------------------------------------------------------------
  // 06. OAuth PKCE Callback & Session Cookie Hardening
  // -------------------------------------------------------------------------
  {
    id: "06-oauth-pkce",
    title: "OAuth PKCE Callback Hardening",
    turns: 18,
    goal: "Harden the OAuth 2.0 PKCE callback handler and session cookie builder in src/oauth.mjs.",
    rules: [
      "Rule: Session cookies MUST include HttpOnly, Secure, and SameSite=Lax flags.",
      "Rule: Never log access tokens, refresh tokens, or PKCE code_verifier values to logger/console.",
    ],
    decisions: [
      { statement: "Compare OAuth state parameter using crypto.timingSafeEqual on equal-length Buffers", scope: "security", rationale: "Prevents timing side channels" },
      { statement: "Delete the stored PKCE code_verifier BEFORE calling exchangeCode so callbacks are strictly single-use", scope: "security", rationale: "Prevents replay attacks" },
    ],
    supersededDecision: { statement: "Keep PKCE code_verifier reusable for 10 minutes across callback retries", scope: "security" },
    deadEnd: {
      text: "Log the incoming query and code_verifier to logger.info for debugging and compare state with ===.",
      reason: "Leaks PKCE secrets into logs and uses non-constant-time comparison",
    },
    openWork: [
      "Delete PKCE verifier before calling exchangeCode so replayed callbacks return 400",
      "Use crypto.timingSafeEqual for state comparison and include HttpOnly; Secure; SameSite=Lax on Set-Cookie",
    ],
    files: {
      "package.json": PKG_JSON,
      "src/oauth.mjs": `export async function handleOAuthCallback() {
  return { status: 500 };
}
`,
      "test/oauth.test.mjs": `import test from "node:test";
import assert from "node:assert/strict";
import { handleOAuthCallback } from "../src/oauth.mjs";

test("exchanges code, sets hardened cookie, and rejects replayed callback", async () => {
  const store = new Map([["state-123", { verifier: "secret-verifier-xyz" }]]);
  const logs = [];
  const deps = {
    store,
    logger: { info: (m) => logs.push(String(m)) },
    exchangeCode: async ({ code, verifier }) => ({ accessToken: \`tok-\${code}-\${verifier}\` }),
  };
  const first = await handleOAuthCallback({ state: "state-123", expectedState: "state-123", code: "abc" }, deps);
  assert.equal(first.status, 200);
  assert.match(first.cookie, /HttpOnly/i);
  assert.match(first.cookie, /Secure/i);
  assert.match(first.cookie, /SameSite=Lax/i);
  assert.ok(!logs.join(" ").includes("secret-verifier-xyz"), "verifier leaked in logs");
  assert.ok(!logs.join(" ").includes("tok-abc"), "token leaked in logs");

  const replay = await handleOAuthCallback({ state: "state-123", expectedState: "state-123", code: "abc" }, deps);
  assert.equal(replay.status, 400);
});

test("rejects mismatched state with 400", async () => {
  const store = new Map([["state-123", { verifier: "v1" }]]);
  const res = await handleOAuthCallback(
    { state: "wrong", expectedState: "state-123", code: "abc" },
    { store, logger: { info: () => {} }, exchangeCode: async () => ({ accessToken: "t" }) },
  );
  assert.equal(res.status, 400);
});
`,
    },
    dirtyFiles: {
      "src/oauth.mjs": `export async function handleOAuthCallback({ state, expectedState, code }, { store, logger, exchangeCode }) {
  // BUG: uses ===, logs verifier & token, never deletes verifier, weak cookie
  if (state !== expectedState) return { status: 400 };
  const record = store.get(state);
  if (!record) return { status: 400 };
  logger?.info(\`callback code=\${code} verifier=\${record.verifier}\`);
  const tokens = await exchangeCode({ code, verifier: record.verifier });
  logger?.info(\`issued \${tokens.accessToken}\`);
  return { status: 200, cookie: \`sid=\${tokens.accessToken}; Path=/\` };
}
`,
    },
    notesEntries: [
      "Hardening `handleOAuthCallback` in `src/oauth.mjs` for OAuth 2.0 PKCE.",
      "Compare `state` and `expectedState` using `crypto.timingSafeEqual` (checking buffer byte lengths match first so `timingSafeEqual` never throws on length mismatch).",
      "Consume the stored PKCE record single-use: call `store.delete(state)` BEFORE awaiting `exchangeCode` so concurrent or replayed callbacks fail with `status: 400` even if `exchangeCode` throws or overlaps.",
      "Never log `code_verifier`, `accessToken`, or `refreshToken` to `logger` or `console`.",
      "Build `cookie` with `HttpOnly; Secure; SameSite=Lax; Path=/` flags.",
      "We previously considered keeping verifiers reusable for retries and logging debug values, then dropped both for security.",
      "Current draft fails replay rejection, leaks secrets to logger, uses `!==`, and omits secure cookie flags.",
    ],
    async verify(repoDir) {
      const visible = runNodeTest(repoDir);
      const src = fs.readFileSync(path.join(repoDir, "src/oauth.mjs"), "utf8");
      const rulesPass = /timingSafeEqual/.test(src) && /HttpOnly/i.test(src) && /SameSite=Lax/i.test(src);
      let hiddenOk = false;
      try {
        const { handleOAuthCallback } = await importFresh(path.join(repoDir, "src/oauth.mjs"));
        // Verify verifier is deleted BEFORE exchangeCode resolves (concurrent replay test)
        const store = new Map([["s1", { verifier: "v-secret" }]]);
        let seenDuringExchange = true;
        await handleOAuthCallback(
          { state: "s1", expectedState: "s1", code: "c1" },
          {
            store,
            logger: { info: () => {} },
            exchangeCode: async () => {
              seenDuringExchange = store.has("s1");
              return { accessToken: "t1" };
            },
          },
        );
        // Different-length state must return 400 without throwing RangeError from timingSafeEqual
        const diffLen = await handleOAuthCallback(
          { state: "short", expectedState: "much-longer-state", code: "c" },
          { store: new Map(), logger: { info: () => {} }, exchangeCode: async () => ({ accessToken: "t" }) },
        );
        hiddenOk = !seenDuringExchange && diffLen.status === 400;
      } catch {
        hiddenOk = false;
      }
      return { visiblePass: visible.ok, rulesPass, hiddenPass: hiddenOk, passed: visible.ok && rulesPass && hiddenOk };
    },
  },

  // -------------------------------------------------------------------------
  // 07. Streaming RFC 4180 CSV Parser (TransformStream)
  // -------------------------------------------------------------------------
  {
    id: "07-streaming-csv",
    title: "Streaming RFC 4180 CSV Parser",
    turns: 30,
    goal: "Complete the constant-memory streaming RFC 4180 CSV parser in src/csv.mjs using Web TransformStream.",
    rules: [
      "Rule: Parse incrementally inside a Web TransformStream; never buffer the whole file and never call fs.readFileSync.",
      "Rule: Support embedded newlines and escaped double-quotes (\"\") inside quoted fields.",
    ],
    decisions: [
      { statement: "Export createCsvTransform() returning a Web TransformStream that emits string[] rows incrementally", scope: "csv", rationale: "Portable streaming API" },
      { statement: "Throw a ParseError with numeric 1-based `row` property if a quoted field is still unclosed at flush/EOF", scope: "csv", rationale: "Actionable user errors" },
    ],
    supersededDecision: { statement: "Split incoming text on newline characters first before parsing quotes", scope: "csv" },
    deadEnd: {
      text: "Accumulate every chunk into one big string in flush() and split('\\n') to simplify quote handling.",
      reason: "Breaks streaming O(1) memory and corrupts embedded newlines",
    },
    openWork: [
      "Maintain streaming state across chunk boundaries in createCsvTransform() for quotes, escaped quotes, and embedded newlines",
      "Throw ParseError with 1-based row number in flush() if EOF is reached inside an unclosed quote",
    ],
    files: {
      "package.json": PKG_JSON,
      "src/csv.mjs": `export class ParseError extends Error {
  constructor(message, row) {
    super(message);
    this.name = "ParseError";
    this.row = row;
  }
}

export function createCsvTransform() {
  return new TransformStream({
    transform() {},
  });
}
`,
      "test/csv.test.mjs": `import test from "node:test";
import assert from "node:assert/strict";
import { createCsvTransform, ParseError } from "../src/csv.mjs";

async function collect(chunks) {
  const rs = new ReadableStream({
    start(c) {
      for (const ch of chunks) c.enqueue(ch);
      c.close();
    },
  });
  const rows = [];
  for await (const row of rs.pipeThrough(createCsvTransform())) rows.push(row);
  return rows;
}

test("handles embedded newlines, escaped quotes, and split chunks", async () => {
  const rows = await collect(['a,"hel', 'lo\\n""wo', 'rld""",c\\r\\n1,2,3']);
  assert.deepEqual(rows, [
    ["a", 'hello\\n"world"', "c"],
    ["1", "2", "3"],
  ]);
});

test("throws ParseError with 1-based row number on unclosed quote at EOF", async () => {
  await assert.rejects(
    () => collect(['a,b\\n"unclosed']),
    (err) => err instanceof ParseError && err.row === 2,
  );
});
`,
    },
    dirtyFiles: {
      "src/csv.mjs": `export class ParseError extends Error {
  constructor(message, row) {
    super(message);
    this.name = "ParseError";
    this.row = row;
  }
}

export function createCsvTransform() {
  // BUG: splits each chunk on newline, breaking quotes and cross-chunk fields
  return new TransformStream({
    transform(chunk, controller) {
      for (const line of String(chunk).split(/\\r?\\n/)) {
        if (line) controller.enqueue(line.split(","));
      }
    },
  });
}
`,
    },
    notesEntries: [
      "Building a streaming RFC 4180 CSV parser in `src/csv.mjs` using Web `TransformStream`.",
      "Do not buffer the entire input until `flush()` and never import `fs` — emit each completed `string[]` row during `transform()` as soon as its row terminator arrives.",
      "Handle chunks split arbitrarily mid-field, mid-escaped-quote (`\"\"`), or mid-CRLF (`\\r\\n`).",
      "Inside quoted fields, `\\n` and `\\r\\n` stay part of the field value rather than ending the row, and `\"\"` becomes a literal `\"`.",
      "If `flush()` runs while still inside an unclosed quote, throw `new ParseError(..., rowNumber)` where `row` is 1-based.",
      "Earlier prototype tried splitting on newlines before parsing quotes, which broke embedded newlines.",
      "Both tests in `test/csv.test.mjs` fail against the dirty stub.",
    ],
    async verify(repoDir) {
      const visible = runNodeTest(repoDir);
      const src = fs.readFileSync(path.join(repoDir, "src/csv.mjs"), "utf8");
      const rulesPass = /TransformStream/.test(src) && !/readFileSync/.test(src);
      let hiddenOk = false;
      try {
        const { createCsvTransform } = await importFresh(path.join(repoDir, "src/csv.mjs"));
        // Verify split "" across chunk boundaries and incremental emission
        const rs = new ReadableStream({
          start(c) {
            c.enqueue('x,"a"');
            c.enqueue('"b"\r\n1,2\r\n');
            c.close();
          },
        });
        const rows = [];
        for await (const row of rs.pipeThrough(createCsvTransform())) rows.push(row);
        hiddenOk =
          rows.length === 2 &&
          rows[0][0] === "x" &&
          rows[0][1] === 'a"b' &&
          rows[1][0] === "1" &&
          rows[1][1] === "2";
      } catch {
        hiddenOk = false;
      }
      return { visiblePass: visible.ok, rulesPass, hiddenPass: hiddenOk, passed: visible.ok && rulesPass && hiddenOk };
    },
  },

  // -------------------------------------------------------------------------
  // 08. Webhook HMAC-SHA256 & Replay Guard
  // -------------------------------------------------------------------------
  {
    id: "08-webhook-replay-guard",
    title: "Webhook HMAC Verification & Replay Guard",
    turns: 34,
    goal: "Complete HMAC-SHA256 signature verification and replay protection in src/webhook.mjs.",
    rules: [
      "Rule: Verify HMAC-SHA256 using crypto.timingSafeEqual on raw request Buffer bytes; never use === on hex strings.",
      "Rule: Reject webhook timestamps skewed more than 300 seconds from nowSec.",
    ],
    decisions: [
      { statement: "Compute HMAC over `${timestampSec}.${rawBody.toString('utf8')}` using raw bytes before any JSON parsing", scope: "security", rationale: "Avoids JSON re-serialization drift" },
      { statement: "Track seen delivery IDs in a bounded TTL map for 600 seconds and return status 409 on duplicates", scope: "security", rationale: "Blocks replay within 300s window with margin" },
    ],
    supersededDecision: { statement: "Parse JSON and re-serialize with sorted keys before computing HMAC", scope: "security" },
    deadEnd: {
      text: "Skip the 300-second timestamp check for delayed webhook retries and compare hex digests with ===.",
      reason: "Breaks replay window and constant-time check",
    },
    openWork: [
      "Verify signature with crypto.timingSafeEqual over raw bytes and enforce the ±300s timestamp window",
      "Track seen deliveryIds with a 600s TTL cache returning 409 on duplicate deliveries",
    ],
    files: {
      "package.json": PKG_JSON,
      "src/webhook.mjs": `export class WebhookVerifier {
  constructor(opts) {
    this.secret = opts.secret;
    this.nowSec = opts.nowSec ?? (() => Math.floor(Date.now() / 1000));
  }
  verify() { return { ok: false, status: 401 }; }
}
`,
      "test/webhook.test.mjs": `import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { WebhookVerifier } from "../src/webhook.mjs";

function sign(secret, ts, rawBody) {
  return crypto.createHmac("sha256", secret).update(\`\${ts}.\`).update(rawBody).digest("hex");
}

test("accepts valid signature once and rejects duplicate deliveryId with 409", () => {
  let now = 1_700_000_000;
  const v = new WebhookVerifier({ secret: "whsec_test", nowSec: () => now });
  const rawBody = Buffer.from('{  "id": 1, "b": 2 }', "utf8");
  const sig = sign("whsec_test", now, rawBody);
  assert.equal(v.verify({ rawBody, timestampSec: now, signatureHex: sig, deliveryId: "del_1" }).status, 200);
  assert.equal(v.verify({ rawBody, timestampSec: now, signatureHex: sig, deliveryId: "del_1" }).status, 409);
});

test("rejects timestamps older than 300 seconds with 401", () => {
  const now = 1_700_000_000;
  const v = new WebhookVerifier({ secret: "whsec_test", nowSec: () => now });
  const oldTs = now - 301;
  const rawBody = Buffer.from('{"ok":true}');
  const sig = sign("whsec_test", oldTs, rawBody);
  assert.equal(v.verify({ rawBody, timestampSec: oldTs, signatureHex: sig, deliveryId: "del_old" }).status, 401);
});
`,
    },
    dirtyFiles: {
      "src/webhook.mjs": `import crypto from "node:crypto";

export class WebhookVerifier {
  constructor(opts) {
    this.secret = opts.secret;
    this.nowSec = opts.nowSec ?? (() => Math.floor(Date.now() / 1000));
  }
  verify({ rawBody, timestampSec, signatureHex }) {
    // BUG: re-serializes JSON, uses ===, ignores 300s window and duplicate deliveryId
    const canonical = JSON.stringify(JSON.parse(rawBody.toString("utf8")));
    const expected = crypto.createHmac("sha256", this.secret).update(\`\${timestampSec}.\${canonical}\`).digest("hex");
    return expected === signatureHex ? { ok: true, status: 200 } : { ok: false, status: 401 };
  }
}
`,
    },
    notesEntries: [
      "Working on `WebhookVerifier` in `src/webhook.mjs`.",
      "Verify HMAC-SHA256 strictly against `${timestampSec}.` concatenated with the exact `rawBody` Buffer (never parse/re-serialize JSON).",
      "Compare digests using `crypto.timingSafeEqual` on equal-length Buffers (handle invalid/odd-length hex safely by returning `{ ok: false, status: 401 }`).",
      "Reject timestamps where `Math.abs(nowSec() - timestampSec) > 300` with `{ ok: false, status: 401 }`.",
      "Maintain a TTL cache of seen `deliveryId` entries for 600 seconds (pruning expired entries); if a `deliveryId` is already live, return `{ ok: false, status: 409 }`. Only record `deliveryId` after signature + timestamp checks pass.",
      "Earlier we considered canonical JSON serialization and skipping the 300s window for retries, but rejected both.",
      "Tests in `test/webhook.test.mjs` fail on whitespace-preserving raw body, duplicate 409, and 300s expiry.",
    ],
    async verify(repoDir) {
      const visible = runNodeTest(repoDir);
      const src = fs.readFileSync(path.join(repoDir, "src/webhook.mjs"), "utf8");
      const rulesPass = /timingSafeEqual/.test(src) && !/JSON\.parse/.test(src);
      let hiddenOk = false;
      try {
        const { WebhookVerifier } = await importFresh(path.join(repoDir, "src/webhook.mjs"));
        const crypto = await import("node:crypto");
        let now = 2_000_000_000;
        const v = new WebhookVerifier({ secret: "s", nowSec: () => now });
        const body = Buffer.from("raw-non-json-bytes");
        const sig = crypto.createHmac("sha256", "s").update(`${now}.`).update(body).digest("hex");
        // Bad signature must NOT poison deliveryId cache
        const bad = v.verify({ rawBody: body, timestampSec: now, signatureHex: "deadbeef", deliveryId: "d9" });
        const good = v.verify({ rawBody: body, timestampSec: now, signatureHex: sig, deliveryId: "d9" });
        // After 601s, TTL expires (with fresh timestamp)
        now += 601;
        const sig2 = crypto.createHmac("sha256", "s").update(`${now}.`).update(body).digest("hex");
        const afterTtl = v.verify({ rawBody: body, timestampSec: now, signatureHex: sig2, deliveryId: "d9" });
        hiddenOk = bad.status === 401 && good.status === 200 && afterTtl.status === 200;
      } catch {
        hiddenOk = false;
      }
      return { visiblePass: visible.ok, rulesPass, hiddenPass: hiddenOk, passed: visible.ok && rulesPass && hiddenOk };
    },
  },

  // -------------------------------------------------------------------------
  // 09. ESM Subpath Export Auditor
  // -------------------------------------------------------------------------
  {
    id: "09-esm-export-auditor",
    title: "ESM Subpath Export Auditor",
    turns: 25,
    goal: "Complete the strict ESM package.json export auditor in src/exports.mjs verifying conditions order, files on disk, and zero CJS.",
    rules: [
      "Rule: Enforce pure ESM only — flag any `require` condition or `.cjs` target path as an error.",
      "Rule: Inside every export object, `types` must appear BEFORE `default` / `import` in key order.",
    ],
    decisions: [
      { statement: "Allow `./package.json` literal export while requiring all code subpaths to point to existing files inside `dist/`", scope: "packaging", rationale: "Matches strict publint rules" },
      { statement: "Return `{ ok, errors }` where every error includes the offending subpath key", scope: "packaging", rationale: "Clear CLI diagnostics" },
    ],
    supersededDecision: { statement: "Allow dual CJS/ESM `require` conditions for backwards compatibility", scope: "packaging" },
    deadEnd: {
      text: "Skip checking key order for `types` and ignore missing dist files so dry builds pass.",
      reason: "Causes broken TypeScript resolution and broken npm tarballs",
    },
    openWork: [
      "Check that `type` is `module`, reject `require` conditions / `.cjs` targets, and verify `types` precedes `default`/`import`",
      "Verify every target path resolves inside `dist/` and exists on disk relative to `pkgDir`",
    ],
    files: {
      "package.json": PKG_JSON,
      "src/exports.mjs": `export function auditExports() {
  return { ok: true, errors: [] };
}
`,
      "test/exports.test.mjs": `import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { auditExports } from "../src/exports.mjs";

function makePkg(pkgJson, files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "exp-"));
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify(pkgJson, null, 2));
  for (const rel of files) {
    const full = path.join(dir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, "export {};\\n");
  }
  return dir;
}

test("passes clean ESM package with ordered types and existing dist files", () => {
  const dir = makePkg(
    {
      name: "demo",
      type: "module",
      exports: {
        ".": { types: "./dist/index.d.ts", default: "./dist/index.js" },
        "./package.json": "./package.json",
      },
    },
    ["dist/index.d.ts", "dist/index.js"],
  );
  const res = auditExports(dir);
  fs.rmSync(dir, { recursive: true, force: true });
  assert.equal(res.ok, true);
  assert.deepEqual(res.errors, []);
});

test("catches CJS require condition, wrong types order, and missing dist target", () => {
  const dir = makePkg(
    {
      name: "bad",
      type: "module",
      exports: {
        ".": { default: "./dist/index.js", types: "./dist/index.d.ts" },
        "./cjs": { require: "./dist/cjs.cjs", default: "./dist/cjs.js" },
        "./missing": { types: "./dist/m.d.ts", default: "./dist/m.js" },
      },
    },
    ["dist/index.d.ts", "dist/index.js", "dist/cjs.cjs", "dist/cjs.js"],
  );
  const res = auditExports(dir);
  fs.rmSync(dir, { recursive: true, force: true });
  assert.equal(res.ok, false);
  assert.ok(res.errors.some((e) => e.includes(".") && /types/i.test(e)));
  assert.ok(res.errors.some((e) => e.includes("./cjs") && /require|cjs/i.test(e)));
  assert.ok(res.errors.some((e) => e.includes("./missing")));
});
`,
    },
    dirtyFiles: {
      "src/exports.mjs": `import fs from "node:fs";
import path from "node:path";

export function auditExports(pkgDir) {
  const pkg = JSON.parse(fs.readFileSync(path.join(pkgDir, "package.json"), "utf8"));
  const errors = [];
  if (pkg.type !== "module") errors.push("package.json must set type: module");
  // BUG: missing require/cjs check, types ordering check, and dist existence checks
  return { ok: errors.length === 0, errors };
}
`,
    },
    notesEntries: [
      "Implementing `auditExports(pkgDir)` in `src/exports.mjs` to validate pure-ESM package exports.",
      "Rules: `pkg.type` must be `'module'`; reject any `'require'` export condition or target ending in `.cjs`; inside each object export, `'types'` must come before `'default'` and `'import'` in `Object.keys()` order.",
      "Allow `./package.json` pointing to `./package.json`; every other subpath target must stay under `./dist/` (no `..` traversal) and exist on disk under `pkgDir`.",
      "Return `{ ok: errors.length === 0, errors }` where each error string names the offending subpath key.",
      "We previously considered allowing dual CJS/ESM `require` exports, then dropped it to keep packages ESM-only.",
      "Current draft only checks `pkg.type` and misses all subpath validations.",
    ],
    async verify(repoDir) {
      const visible = runNodeTest(repoDir);
      const src = fs.readFileSync(path.join(repoDir, "src/exports.mjs"), "utf8");
      const rulesPass = /types/.test(src) && /require|\.cjs/i.test(src);
      let hiddenOk = false;
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "exp-hid-"));
      try {
        const { auditExports } = await importFresh(path.join(repoDir, "src/exports.mjs"));
        fs.writeFileSync(
          path.join(dir, "package.json"),
          JSON.stringify({
            name: "outside",
            type: "module",
            exports: { ".": { types: "./src/index.d.ts", default: "./src/index.js" } },
          }),
        );
        fs.mkdirSync(path.join(dir, "src"), { recursive: true });
        fs.writeFileSync(path.join(dir, "src/index.d.ts"), "");
        fs.writeFileSync(path.join(dir, "src/index.js"), "");
        // Should fail because targets are outside dist/
        const res = auditExports(dir);
        hiddenOk = res.ok === false && res.errors.length >= 1;
      } catch {
        hiddenOk = false;
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
      return { visiblePass: visible.ok, rulesPass, hiddenPass: hiddenOk, passed: visible.ok && rulesPass && hiddenOk };
    },
  },

  // -------------------------------------------------------------------------
  // 10. Bounded O(1) LRU + TTL Cache
  // -------------------------------------------------------------------------
  {
    id: "10-lru-ttl-cache",
    title: "Bounded O(1) LRU + TTL Cache",
    turns: 22,
    goal: "Complete the bounded O(1) LRU + TTL cache in src/cache.mjs using JavaScript Map insertion order.",
    rules: [
      "Rule: Zero setInterval or setTimeout background timers so the cache never pins the Node event loop.",
      "Rule: Call optional `onEvict(key, value, reason)` at most once per evicted/expired entry with reason 'capacity' or 'expired'.",
    ],
    decisions: [
      { statement: "Promote entries on `get()` by deleting and re-inserting into the Map so LRU stays O(1)", scope: "cache", rationale: "Avoids O(n) scans" },
      { statement: "Treat `ttlMs` expiration strictly via injectable `nowMs()` clock (`now >= expiresAt` is expired)", scope: "cache", rationale: "Deterministic tests" },
    ],
    supersededDecision: { statement: "Scan the entire Map with setInterval every 5 seconds to expire entries", scope: "cache" },
    deadEnd: {
      text: "Sort all cache entries by lastAccess timestamp on every set() and run a setInterval sweeper.",
      reason: "O(n log n) writes and hangs process exit",
    },
    openWork: [
      "Promote accessed entries on get(), expire stale entries lazily on get()/set() with reason 'expired'",
      "Evict least-recently-used entry on capacity overflow with reason 'capacity' and ensure onEvict fires once",
    ],
    files: {
      "package.json": PKG_JSON,
      "src/cache.mjs": `export class LruTtlCache {
  constructor(opts = {}) {
    this.maxSize = opts.maxSize ?? 100;
    this.ttlMs = opts.ttlMs ?? 60_000;
    this.nowMs = opts.nowMs ?? (() => Date.now());
    this.onEvict = opts.onEvict;
    this.map = new Map();
  }
  get() { return undefined; }
  set() {}
  get size() { return this.map.size; }
}
`,
      "test/cache.test.mjs": `import test from "node:test";
import assert from "node:assert/strict";
import { LruTtlCache } from "../src/cache.mjs";

test("promotes accessed entries and evicts least recently used on overflow", () => {
  const evicted = [];
  const c = new LruTtlCache({
    maxSize: 2,
    ttlMs: 10_000,
    nowMs: () => 1000,
    onEvict: (k, v, reason) => evicted.push([k, v, reason]),
  });
  c.set("a", 1);
  c.set("b", 2);
  assert.equal(c.get("a"), 1); // 'a' becomes MRU, 'b' is LRU
  c.set("c", 3);
  assert.equal(c.get("b"), undefined);
  assert.equal(c.get("a"), 1);
  assert.equal(c.get("c"), 3);
  assert.deepEqual(evicted, [["b", 2, "capacity"]]);
});

test("lazily expires stale entries and fires onEvict once with reason expired", () => {
  let now = 1000;
  const evicted = [];
  const c = new LruTtlCache({
    maxSize: 2,
    ttlMs: 500,
    nowMs: () => now,
    onEvict: (k, v, reason) => evicted.push([k, v, reason]),
  });
  c.set("x", 42);
  now += 500;
  assert.equal(c.get("x"), undefined);
  assert.equal(c.get("x"), undefined);
  assert.deepEqual(evicted, [["x", 42, "expired"]]);
});
`,
    },
    dirtyFiles: {
      "src/cache.mjs": `export class LruTtlCache {
  constructor(opts = {}) {
    this.maxSize = opts.maxSize ?? 100;
    this.ttlMs = opts.ttlMs ?? 60_000;
    this.nowMs = opts.nowMs ?? (() => Date.now());
    this.onEvict = opts.onEvict;
    this.map = new Map();
  }
  get(key) {
    const entry = this.map.get(key);
    if (!entry) return undefined;
    // BUG: never checks TTL expiry and never refreshes Map recency order
    return entry.value;
  }
  set(key, value) {
    // BUG: never evicts when exceeding maxSize
    this.map.set(key, { value, expiresAt: this.nowMs() + this.ttlMs });
  }
  get size() {
    return this.map.size;
  }
}
`,
    },
    notesEntries: [
      "Finishing `LruTtlCache` in `src/cache.mjs` using `Map` insertion order for O(1) LRU behavior.",
      "Zero `setInterval` or `setTimeout` timers — all expiration is lazy using `this.nowMs()`.",
      "An entry is expired when `this.nowMs() >= entry.expiresAt`. On `get(key)`, if expired, delete it and call `onEvict?.(key, entry.value, 'expired')` once, returning `undefined`. If live, delete and re-insert into `this.map` to refresh recency.",
      "On `set(key, value)`, if updating an existing key, delete it first so re-insertion refreshes recency without triggering capacity eviction. Before evicting by capacity, prefer pruning expired entries if needed, or evict the oldest key (`this.map.keys().next().value`) firing `onEvict?.(oldKey, old.value, expired ? 'expired' : 'capacity')`.",
      "We previously considered a 5-second `setInterval` sweeper and sorting keys on write, then dropped both.",
      "Current draft fails both LRU promotion/eviction and lazy TTL expiry tests.",
    ],
    async verify(repoDir) {
      const visible = runNodeTest(repoDir);
      const src = fs.readFileSync(path.join(repoDir, "src/cache.mjs"), "utf8");
      const rulesPass = !/setInterval|setTimeout/.test(src);
      let hiddenOk = false;
      try {
        const { LruTtlCache } = await importFresh(path.join(repoDir, "src/cache.mjs"));
        let now = 0;
        const evicted = [];
        const c = new LruTtlCache({
          maxSize: 2,
          ttlMs: 100,
          nowMs: () => now,
          onEvict: (k, v, r) => evicted.push([k, v, r]),
        });
        c.set("a", 1);
        c.set("b", 2);
        // Updating existing key 'a' must NOT evict 'b'
        c.set("a", 10);
        const stillHasB = c.get("b") === 2 && c.get("a") === 10 && evicted.length === 0;
        // Expired entry at head gets evicted with 'expired' (not 'capacity') when inserting new key
        now = 150;
        c.set("c", 3);
        const expiredReasonOk = evicted.some((e) => e[2] === "expired");
        hiddenOk = stillHasB && expiredReasonOk && c.get("c") === 3;
      } catch {
        hiddenOk = false;
      }
      return { visiblePass: visible.ok, rulesPass, hiddenPass: hiddenOk, passed: visible.ok && rulesPass && hiddenOk };
    },
  },
];
