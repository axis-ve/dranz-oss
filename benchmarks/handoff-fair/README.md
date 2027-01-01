# A handoff against good notes of the same size

Tests **Arm A (`Dranz HandoffPacket v1`)** head-to-head against **Arm B (a plain Markdown notes file of the exact same token size, ±6%)** across **10 real, self-contained Node.js coding jobs**.

## What makes it fair

- **10 real repositories:** Each job creates a real git repository with uncommitted mid-job edits and real failing `node --test` suites (zero external npm dependencies).
- **Same-size notes baseline:** Arm B receives full chronological handoff notes, recent test output, and the exact same git diff sized within **±6%** of Arm A's compiled packet.
- **Strong live coding agent:** Runs `claude` or `codex` against fresh isolated copies of each repo, then grades deterministically on:
  1. Visible `node --test test/` suite
  2. Static rule compliance (no forbidden APIs/patterns)
  3. Hidden edge-case and architectural decision tests

## Running

Verify all 10 repositories, failing baselines, and equal context sizing offline (calls no model):

```bash
pnpm build
node benchmarks/handoff-fair/run.mjs --dry-run
```

Run the live 10-job benchmark with Claude Code or Codex (requires network access and an authenticated CLI):

```bash
node benchmarks/handoff-fair/run.mjs --provider=claude
# or:
node benchmarks/handoff-fair/run.mjs --provider=codex
```
