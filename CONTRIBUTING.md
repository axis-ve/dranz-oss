# Contributing to Dranz OSS

Contributions are welcome — bug fixes, new provider/ACP adapters, UI components, permission tests, documentation improvements, and reproducible benchmarks.

## Prerequisites

- **Node.js** `>= 22.18.0` (Node 24 recommended; see `.node-version`)
- **pnpm** `10+`
- **Git**

`dranz-oss` uses Node's built-in `node:sqlite` module — do not add `better-sqlite3` or other native C++ database bindings.

## Setup & Common Commands

```bash
pnpm install
pnpm build
pnpm typecheck
pnpm test
```

Additional quality checks:

```bash
pnpm check:models                          # Fails if versioned model names are hardcoded in source
pnpm check:format                          # Prettier check across examples/
pnpm --filter @dranz-oss/ui check:scale    # Verifies Tailwind type & spacing scale discipline
pnpm --filter dranz check:package          # Strict publint check on the unified dranz package
pnpm --filter create-dranz check:package   # Strict publint check on create-dranz
pnpm --filter @dranz-oss/ui check:package  # Strict publint + attw check on @dranz-oss/ui
```

Local benchmarks (zero model calls):

```bash
pnpm bench
pnpm bench:memory
node benchmarks/memory-recall/run.mjs
```

## Repository Structure

```text
packages/
  protocol/      Shared Zod schemas and TypeScript types
  handoff/       SQLite ledger, handoff packets, permission gate, DLP, memory recall
  providers/     Provider adapters (Claude, Codex, ACP, Ollama, LM Studio, Venice, OpenAI-compatible)
  mcp/           Model Context Protocol server and loopback bridge
  agent/         HTTP/SSE server and React hooks
  ui/            shadcn/ui + Tailwind CSS v4 + Radix UI component library and registry
  dranz/         Unified single npm package with subpath exports
  create-dranz/  Project scaffolding CLI (`npm create dranz`)
examples/        Runnable starter apps
benchmarks/      Reproducible local harness and memory recall benchmarks
```

Keep package layering strict — a package must never import a layer above it:
`protocol` -> `handoff` -> `providers` -> `mcp` / `agent` (and `ui` depends only on `protocol`).

## Engineering & Safety Expectations

- **Library-first:** Reuse established dependencies (`ai` with `@ai-sdk/openai-compatible`, `web-tree-sitter`, `@modelcontextprotocol/client` and `/server`, `@agentclientprotocol/sdk`, `zod`, Radix UI, `@secretlint/core`) instead of hand-rolling parsers or protocol plumbing.
- **No hardcoded model lists:** Fetch model catalogs dynamically from providers at runtime.
- **Safety invariants must never weaken:**
  - Pinned models are never silently swapped.
  - Local-only (`strict_local`) threads never transmit data to remote providers.
  - Credential files, paths outside the workspace, destructive commands, secret exfiltration, and unparseable shell commands always require explicit approval.
  - Repository `.dranzpolicy.json` files can tighten rules, and may only loosen rules after explicit user approval of that exact file hash.
  - Saved memories/notes are strictly advisory context and can never grant permissions or modify permission modes.
- **UI changes (`packages/ui`):** Use Tailwind CSS v4 + Radix UI + `cva` + shadcn semantic color tokens. Verify both themes at desktop (`1440×900`) and mobile (`390×844`) viewports and test keyboard navigation.

## Pull Request Checklist

Working with a coding agent? It finds the skill `contribute-to-dranz` in this repository by itself, with every check in it.

1. Keep PRs focused and include tests for new behaviour or bug fixes (test unseen edge cases, not only happy paths).
2. Run `pnpm check`.
3. Run `pnpm check:models`, `pnpm check:format`, and `pnpm --filter @dranz-oss/ui check:scale`.
4. If you changed package exports or manifests, run `pnpm --filter dranz check:package` and `pnpm --filter create-dranz check:package`.
5. Confirm no secrets or personal tokens appear in your diff.
6. Describe what changed, why, and how it was verified (clearly separating offline harness tests from live model runs).

## Releases

Two packages are published: `dranz`, which is put together from the folders in `packages/`, and `create-dranz`. The packages named `@dranz-oss/*` are parts of `dranz` and stay private. A maintainer runs `pnpm check` and both `check:package` commands, sets the version in both `package.json` files, and describes the release in `CHANGELOG.md`.

## License

By contributing to Dranz OSS, you agree that your contributions will be licensed under the [MIT License](LICENSE).
