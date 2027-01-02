# create-dranz

Starts an agent app.

```bash
npm create dranz@latest my-app
```

It asks what you want to build and who should answer, copies the starter, and prints the next two commands. The second one, `npm run dev`, prints a link to open. It carries a key that is new on every start, so nobody else can use your agent.

**New here?** [Your first app with Dranz](https://dranz.ai/research/your-first-app) goes through every step.

| Starter | |
| --- | --- |
| `chat` | Chat only. It cannot read files or run commands. |
| `records` | No chat: your own data on a page, and a model that works on it. |
| `coding-agent` | One agent that works in one folder and asks before it changes anything. |
| `team` | The coding agent, with a button that splits a job between several agents and shows their work coming together. |
| `local-venice` | Local models first. Venice can take over, after you agree. |
| `workbench` | Several providers, threads, handoff, command palette and settings. |

It needs Node 22.18 or newer.

## Without questions

```bash
npm create dranz@latest my-app -- --template chat --provider claude-code --yes
```

| Flag | |
| --- | --- |
| `--template` | `chat`, `records`, `coding-agent`, `team`, `local-venice` or `workbench` |
| `--provider` | `claude-code`, `codex`, `antigravity`, `grok`, `ollama`, `lmstudio`, `venice` or `openai-compatible`. Repeat it for more than one. `codex`, `antigravity` and `grok` cannot switch all their tools off, so `chat` and `records` do not take them. |
| `--name` | What the app is called, in its header and its tab: `--name "Front desk"`. |
| `--colour` | One colour, such as `"#1f5c46"`. The app gets its own look from it, by day and by night. |
| `--yes` | Do not ask. Uses `chat`, `claude-code` and `my-agent` for anything left out. |
| `--no-git` | Do not start a git repository. The agent uses git to show what it changed. |
| `--packages` | Where the `dranz` package comes from: a version, a tag, a `.tgz` tarball, or a folder of tarballs. Also `DRANZ_PACKAGES`. |

With `openai-compatible` or `venice`, copy `.env.example` to `.env` and fill it in. What you write there stays on the server.

## Trying it from this repository

The starters are copied from `examples/` when this package is built.

```bash
pnpm install && pnpm build
mkdir -p /tmp/packs
pnpm --dir packages/dranz pack --pack-destination /tmp/packs
pnpm --dir packages/create-dranz pack --pack-destination /tmp/packs
cd /tmp
npx --package /tmp/packs/create-dranz-0.2.2.tgz create-dranz my-app --packages /tmp/packs
```
