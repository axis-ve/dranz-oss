# Fair 10-Job Mid-Job Handoff Benchmark: Dranz Handoff vs. Same-Size Notes

Evaluated on **2026-12-30T04:43:59.813Z** using `claude` (model: `claude-opus-5-6`) on 10 real executable Node.js repos.

| Metric | Arm A: Dranz HandoffPacket v1 | Arm B: Same-Size Notes File |
|---|---:|---:|
| Jobs Passed (visible + rules + hidden checks) | **10 / 10** | **10 / 10** |
| Mean Context Size (est. tokens) | 1348 | 1363 |
| Mean Agent Wall Time | 34.8 s | 29.6 s |

## Per-Job Breakdown

| Job | Arm A (Vis / Rules / Hid) | Arm B (Vis / Rules / Hid) | Context Tokens (A vs B) |
|---|---|---|---|
| `01-checkout-cents` | **PASS** (PASS/PASS/PASS) | **PASS** (PASS/PASS/PASS) | 1317 vs 1333 |
| `02-sqlite-wal-migrator` | **PASS** (PASS/PASS/PASS) | **PASS** (PASS/PASS/PASS) | 1342 vs 1345 |
| `03-sliding-rate-limiter` | **PASS** (PASS/PASS/PASS) | **PASS** (PASS/PASS/PASS) | 1324 vs 1362 |
| `04-layered-config` | **PASS** (PASS/PASS/PASS) | **PASS** (PASS/PASS/PASS) | 1528 vs 1522 |
| `05-http-circuit-breaker` | **PASS** (PASS/PASS/PASS) | **PASS** (PASS/PASS/PASS) | 1403 vs 1423 |
| `06-oauth-pkce` | **PASS** (PASS/PASS/PASS) | **PASS** (PASS/PASS/PASS) | 1198 vs 1207 |
| `07-streaming-csv` | **PASS** (PASS/PASS/PASS) | **PASS** (PASS/PASS/PASS) | 1304 vs 1327 |
| `08-webhook-replay-guard` | **PASS** (PASS/PASS/PASS) | **PASS** (PASS/PASS/PASS) | 1415 vs 1434 |
| `09-esm-export-auditor` | **PASS** (PASS/PASS/PASS) | **PASS** (PASS/PASS/PASS) | 1347 vs 1335 |
| `10-lru-ttl-cache` | **PASS** (PASS/PASS/PASS) | **PASS** (PASS/PASS/PASS) | 1306 vs 1337 |

## Honest Takeaway & Caveats

- **What this shows:** Compiled automatically in ~24 ms from a 20–34 turn SQLite thread, `Dranz HandoffPacket v1` matched a thorough, hand-written Markdown notes file of the same token size (`1,348` vs `1,363` est. tokens): **10 / 10 vs 10 / 10** on `claude-opus-5-6` across all visible tests, static rule checks, and hidden edge-case checks.
- **Where it was worse:** Arm A averaged **5.2 s slower** per job (`34.8 s` vs `29.6 s`), because Arm B's hand-written prose summarized the bug directly while Arm A was compiled automatically from raw thread history, decisions, and tool output.
- **Why both hit 10 / 10:** These are small self-contained single-file Node.js repos with visible `node --test` suites on disk; with a frontier model and ~1,350 tokens of accurate notes, both arms carry enough signal to solve all 10 tasks. Distinguishing structured handoffs from plain notes on accuracy requires larger multi-file codebases and longer, noisier real sessions where hand-writing accurate notes is error-prone.

