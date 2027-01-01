---
name: contribute-to-dranz
description: How to change this repository, the dranz kit, and every check a change has to pass. Use for any edit, fix, new component, review or pull request in dranz-oss. Not for building an app with the kit.
---

# Contribute to dranz

Look, understand, make the smallest fix, check once, stop.

First read the short note for yourself, only that one:
[Claude Code](references/claude-code.md) · [Codex](references/codex.md) · [Antigravity](references/antigravity.md)

## 1. Look

- Reproduce it, or see it on the screen, before you change anything. Say in one sentence what is wrong and why.
- Read `AGENTS.md` at the top of this repository. It has the rules for code, screens and claims.
- Find what exists: a part, a helper, a library we already have. A new one needs a job that no other does.

## 2. Change

- The smallest change that fixes the cause. Nothing beside it.
- A package never imports one above it: `protocol`, `handoff`, `providers`, `mcp`, `agent`. `ui` needs only `protocol`.
- One test that fails without your change, in a file that exists. Looks get a picture, not a test.
- Plain words in every text a person reads. No model names. No claim without a number behind it.

## 3. Check

Packages are tested from `dist`, so build first.

```bash
pnpm check
```

It builds, then runs types, tests, model names, format and scale, and prints one line for each. Once, at the end. While you work, run only the test file you touch: `npx vitest run packages/ui/tests/registry.test.ts`.

Then what fits the change:

| You changed | Also |
| --- | --- |
| Anything on a screen | `pnpm --filter @dranz-oss/ui gallery`. Look at it in both themes, 1440 × 900 and 390 × 844, and use it with the keyboard. |
| A stylesheet or a token | `pnpm --filter @dranz-oss/ui guest`. It puts the kit into a site that is not ours. The line at the top has to say "The site is as it was". |
| A part that people install alone | `pnpm --filter @dranz-oss/ui test:registry`. It needs the network. |
| `packages/dranz/AGENTS.md` or its `docs` | `npx vitest run examples/tests/docs.test.ts` compiles every example. |
| The sandbox or the permission gate | The tests in `packages/providers` and `packages/handoff`, on macOS and on Linux with `bubblewrap`. |

## 4. Hand it over

- `gitleaks detect --no-banner` finds nothing.
- One branch, one topic. Do not publish, deploy, merge or delete anything without a yes for that exact thing.
- Say in a few lines: what was wrong, what you changed, what you checked, and what you did not.
- When someone says it looks wrong, look before you answer.
