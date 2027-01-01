// Invented data, so the screen has something to show. Replace it with yours.
import type { IncidentRoomProps } from "./IncidentRoom.js";

const DAY = "2030-04-09";
const at = (time: string) => `${DAY}T${time}:00Z`;

const POOL_DIFF = `@@ -12,9 +12,14 @@ export function createPool(config: PoolConfig) {
   const pool = new Pool({
     host: config.host,
-    max: config.workers * 4,
+    max: Math.min(config.workers * 4, config.connectionLimit),
     idleTimeoutMillis: 30_000,
+    connectionTimeoutMillis: 2_000,
   });
 
+  pool.on("error", (error) => {
+    log.warn("idle connection failed", { error });
+  });
+
   return pool;
 }`;

const TEST_DIFF = `@@ -30,3 +30,9 @@ describe("createPool", () => {
     expect(pool.options.max).toBe(8);
   });
+
+  it("stays under the database's connection limit", () => {
+    const pool = createPool({ ...base, workers: 16, connectionLimit: 40 });
+    expect(pool.options.max).toBe(40);
+  });
 });`;

export const incidentRoomSample: IncidentRoomProps = {
  title: "Checkout is timing out",
  severity: "Severity 2",
  state: "open",
  openedAt: at("14:02"),
  lead: "Ana",
  timeZone: "UTC",
  now: Date.parse(at("14:41")),
  timeline: [
    { id: "1", at: at("14:02"), kind: "alert", title: "Checkout is slower than its limit", by: "Latency monitor", detail: "The slowest one in twenty requests took 6.2 seconds over five minutes. The limit is 2 seconds." },
    { id: "2", at: at("14:04"), kind: "note", title: "Ana takes the lead", by: "On call this week" },
    { id: "3", at: at("14:06"), kind: "run", provider: "claude", title: "Reads the logs since the last release", by: "Claude, started by Ana", state: "done", detail: "Requests wait for a database connection. The pool asks for 64 and the database allows 40." },
    { id: "4", at: at("14:15"), kind: "handoff", provider: "claude", toProvider: "codex", title: "Hands over the fix", by: "2 decisions, 3 files" },
    { id: "5", at: at("14:16"), kind: "run", provider: "codex", title: "Caps the pool and adds a test", by: "Codex, started by Ana", state: "done" },
    { id: "6", at: at("14:27"), kind: "change", title: "Opens a pull request", by: "Codex", link: { label: "Keep the pool under the connection limit", href: "#pull-request" } },
    { id: "7", at: at("14:29"), kind: "approval", title: "Asks to deploy to production", by: "Ana", state: "waiting" },
  ],
  change: {
    title: "Proposed fix",
    summary: "fix/pool-limit",
    files: [
      { path: "services/checkout/src/db/pool.ts", status: "M", diffText: POOL_DIFF, defaultOpen: true },
      { path: "services/checkout/test/pool.test.ts", status: "M", diffText: TEST_DIFF, defaultOpen: true },
    ],
  },
  approval: {
    request: "Deploy the fix to production",
    command: "make deploy SERVICE=checkout ENV=production",
    requestedBy: "Ana",
    yourStepId: "operations",
    steps: [
      { id: "owner", label: "Code owner", state: "approved", decisions: [{ name: "Ben", at: at("14:33"), via: "phone" }] },
      { id: "operations", label: "Operations", state: "waiting", approvers: ["Mira", "Tomas"], since: at("14:33") },
    ],
  },
  slots: 2,
  runs: [
    { id: "r1", title: "Watch the error rate", state: "running", provider: "claude", owner: "Ana", note: "Build machine 1", since: at("14:30") },
    { id: "r2", title: "Deploy checkout", state: "held", provider: "codex", owner: "Ana", note: "Needs one more approval", since: at("14:29") },
    { id: "r3", title: "Write the follow-up", state: "queued", provider: "claude", owner: "Ben" },
    { id: "r4", title: "Update the pool settings page", state: "queued", provider: "codex", owner: "Ben" },
  ],
  connections: [
    { id: "alerts", name: "Alerts", account: "checkout on-call", state: "connected", lastSync: at("14:40"), scopes: [{ label: "Alerts", access: "read" }, { label: "Schedules", access: "read" }] },
    { id: "code", name: "Code host", account: "checkout", state: "connected", lastSync: at("14:39"), scopes: [{ label: "Code", access: "read" }, { label: "Pull requests", access: "write" }] },
    { id: "metrics", name: "Metrics", account: "production", state: "attention", lastSync: at("13:58"), problem: "The sign-in ran out. Connect again to see new figures.", actionLabel: "Reconnect", scopes: [{ label: "Dashboards", access: "read" }] },
  ],
};
