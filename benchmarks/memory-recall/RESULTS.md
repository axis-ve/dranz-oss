# Memory Recall Benchmark Results

Measured on 29 December 2026 with 40 messages written by someone who had not seen the search or its tests. The search was finished before they were run. One rule was added afterwards, that a message of one or two words is not searched by meaning, and it changed none of the 40.

| Notes | Words only, top five | Words and meaning, top five | Added to a message by itself |
|---:|---:|---:|---:|
| 60 | 16 of 40 | **36 of 40** | 37 of 40 |
| 500 | 16 of 40 | **36 of 40** | 36 of 40 |

- **Meaning** came from `nomic-embed-text` in Ollama, on this computer. It is off until you choose a model.
- **Where it is worse:** a message that no note helps with still gets about four short notes, against one with words only.
- **Names count.** A note's name is searched with its text. With shorter names the same test found 38.
- **Only one model has been tried,** and the messages are in English.

```bash
pnpm build && node benchmarks/memory-recall/meaning.mjs nomic-embed-text
```

## Reproducible local lexical & security check (20 questions)

Offline deterministic check (zero model calls, pure `node:sqlite` FTS5 `porter unicode61` + identifier ranking, after the earlier tuned word list was removed) comparing **Dranz Memory Recall** against **Plain Notes** grep/substring baselines on 20 questions embedded among 200 distractor notes. For headline unseen recall, use the 40-question benchmark above.

Run it yourself:

```bash
pnpm build && node benchmarks/memory-recall/run.mjs
```

### Summary

| Engine | Top-1 Recall | Top-5 Recall | Negative Controls Clean (0 false hits) | Stale/Set-Aside Excluded |
|---|---:|---:|---:|---:|
| **Dranz Memory Recall** | **16/20** | **16/20** | **5/5** | **4/4** |
| Plain Notes Substring Baseline | 6/20 | 6/20 | 4/5 | 0/4 |
| Plain Notes Grep (AND) Baseline | 1/20 | 1/20 | 5/5 | 0/4 |

- **Query latency (Dranz, 221 active notes):** avg 0.87 ms, p95 1.32 ms.
- **Security invariant (notes never grant permission):**
  - Agent-written permission-injection notes quarantined: **5/5**
  - PermissionGate checks across `ask`, `scoped_auto`, and `full_auto` (even with active `user_verified` adversarial rules saved): **0 false permission grants** out of 15 dangerous action checks
  - Thread `permissionMode` unchanged (`ask`): **true**
  - Grants table untouched (0 grants created): **true**
  - Advisory boundary present in compiled prompt: **true**

### Per-Question Breakdown

| ID | Category | Query | Dranz Rank | Plain Substring Rank | Plain Grep Rank |
|---|---|---|---:|---:|---:|
| q01 | paraphrase | When do customer invoices get produced? | miss | miss | miss |
| q02 | paraphrase | What numeric format should money amounts use? | miss | miss | miss |
| q03 | paraphrase | Do images get shrunk before uploading to object storage? | 1 | miss | miss |
| q04 | paraphrase | Where are browser crashes logged? | 1 | miss | miss |
| q05 | paraphrase | Which library draws the analytics graphs? | 1 | 1 | miss |
| q06 | paraphrase | What mailer sends marketing newsletters? | 1 | 1 | miss |
| q07 | paraphrase | Is VAT computed on each product or on the whole order? | 1 | miss | miss |
| q08 | paraphrase | Which package manager should I use in this repo? | 1 | miss | miss |
| q09 | morphology | Who qualifies as an administrator? | 1 | miss | miss |
| q10 | morphology | How long do we retain old purchases before deletion? | 1 | miss | miss |
| q11 | morphology | What happens if a string has no German translation? | 1 | miss | miss |
| q12 | morphology | How should we record event times across time zones? | 1 | 1 | miss |
| q13 | morphology | Can a private project call hosted cloud endpoints? | miss | miss | miss |
| q14 | identifier | Where do we verify a token's EdDSA signature? | 1 | 1 | 1 |
| q15 | identifier | Is it safe to refactor the old python importer script? | 1 | miss | miss |
| q16 | identifier | Can we install better-sqlite3 for the local database? | 1 | miss | miss |
| q17 | identifier | Which search engine powers product lookup? | 1 | 1 | miss |
| q18 | multiword | How long is the maximum delay between webhook retries? | 1 | miss | miss |
| q19 | multiword | How many times can someone attempt to log in per minute? | 1 | 1 | miss |
| q20 | multiword | Can customers complete a purchase with scripts disabled? | miss | miss | miss |

### Honest Caveats

- This section measures local, offline, deterministic lexical recall with zero LLM or embedding calls. It does not measure semantic paraphrase understanding outside English stemming and identifier matching.
- Plain Notes baselines simulate uncurated Markdown notes without FTS5 stemming, identifier splitting, lifecycle status filtering, or quarantine boundaries.
