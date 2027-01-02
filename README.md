# Dranz OSS

Open parts for coding agents: the screen, the server behind it, and everything between them and the model. Use all of it to build a full app, or take one part and leave the rest.

MIT licensed, by [Dranz](https://dranz.ai).

## Three ways to start

| Way in | Command | When to pick it |
| --- | --- | --- |
| Copy single components | `npx shadcn@latest add @dranz/composer` | Copy component source into your app and own it (add `"@dranz": "https://dranz.ai/r/{name}.json"` to `registries` in `components.json` first) |
| Install one package | `npm install dranz` | Use the server, React hooks, providers, handoff, permissions, MCP, or UI with updates |
| Start a working app | `npm create dranz@latest my-app` | Scaffold a complete starter (`chat`, `records`, `coding-agent`, `team`, `local-venice` or `workbench`) |

## Start with a working app

```bash
npm create dranz@latest my-app
```

It asks what you want to build and who should answer, then copies one of six starters:

| Starter | What you get |
| --- | --- |
| `chat` | A chat with one provider. It cannot read files or run commands. |
| `records` | No chat: your own data on a page, and a model that works on it. |
| `coding-agent` | One agent in one folder. It shows its steps, asks before it changes things, and shows the diff. |
| `team` | The coding agent plus several at once: who does what, and their work coming together. |
| `local-venice` | Local models first, with optional Venice escalation and explicit leave-computer confirmation. |
| `workbench` | Several providers, threads, handoff between them, a command palette and settings. |

You need Node 22.18 or newer, and the provider you pick, signed in. The code is yours to change from the first minute. The same starters are in [`examples`](examples).

## Or install `dranz` in your own app

```bash
npm install dranz @anthropic-ai/claude-agent-sdk
```

The second package is for Claude Code, which the example below uses. Without Claude Code, leave it out.

The server, in one file:

```ts
import { createAgentServer, serve } from "dranz/server";

const agent = createAgentServer({
  providers: ["claude-code"],
  project: "./my-project",
});

await serve(agent, { web: "dist" });
```

The screen, in another:

```tsx
import { useAgent, useModels } from "dranz/react";
import { Composer, AskDock, MessageList, ModelPicker } from "dranz/ui";
import "./styles.css";

export default function App() {
  const agent = useAgent();
  return (
    <main className="flex h-dvh flex-col gap-3 bg-background p-4 text-foreground">
      <MessageList className="min-h-0 flex-1" items={agent.messages} announcement={agent.announcement} empty="Ask something." />
      {agent.approvals[0] ? <AskDock request={agent.approvals[0]} onDecide={agent.answer} /> : null}
      {agent.error ? <p role="alert" className="text-sm text-stop-ink">{agent.error}</p> : null}
      <Composer {...agent.composer} modelSlot={<ModelPicker {...useModels()} />} />
    </main>
  );
}
```

And the colours, in `styles.css`, for Tailwind CSS v4:

```css
@import "tailwindcss";
@import "dranz/ui/theme.css";
```

Build the page, then start the server:

```bash
npm run build && node server.ts
```

Open the link it prints after the word Open. The link carries the key. Without it the page answers nobody.

One provider is enough. To add another, name it in `providers` and it appears in the model list, and a conversation can move to it without losing its goal, decisions or files.

## Entry points and source folders

One `dranz` package is built from modular source folders in `packages/`. Import only the subpaths you need. These packages are optional, so install the ones you use: `@anthropic-ai/claude-agent-sdk` for Claude Code, `react`, `react-dom` and `tailwindcss` for the screen, `@xterm/xterm` with `@xterm/addon-fit` for the terminal.

| Import | Source folder | Take it when you want |
| --- | --- | --- |
| `dranz/ui` | [`packages/ui`](packages/ui) | The components: composer, messages, steps, approvals, diffs, model list, and screens for company work |
| `dranz/server`, `dranz/react` | [`packages/agent`](packages/agent) | The server and React hooks that connect the components to an agent |
| `dranz/claude`, `dranz/codex`, `dranz/grok`, `dranz/acp`, `dranz/ollama`, `dranz/venice`, `dranz/providers` | [`packages/providers`](packages/providers) | Claude Code, Codex, Antigravity, Grok Build, any ACP agent, Ollama, LM Studio, Venice or any OpenAI-compatible model behind one interface |
| `dranz/handoff`, `dranz/permissions` | [`packages/handoff`](packages/handoff) | A local record of the work, handoffs between agents, a permission gate, and memory |
| `dranz/mcp` | [`packages/mcp`](packages/mcp) | An MCP server that lets agents hand work to each other |
| `dranz/types` | [`packages/protocol`](packages/protocol) | The types and schemas they all share |
| `dranz` | [`packages/dranz`](packages/dranz) | The one package that is published. It is put together from the folders above |
| `create-dranz` | [`packages/create-dranz`](packages/create-dranz) | The `npm create dranz` starter command |

Single components also install with the shadcn CLI using the `@dranz` registry namespace:

```bash
npx shadcn@latest add @dranz/composer
```

In `components.json`:

```json
{
  "registries": {
    "@dranz": "https://dranz.ai/r/{name}.json"
  }
}
```

## Good to know

- **It runs on your computer.** Threads, memory and files stay in a local SQLite file (`0700` dir, `0600` file on POSIX). Text goes to the providers you name, and nowhere else.
- **Model lists are live.** They come from the provider each time. No model name is written in this code.
- **OS sandbox wall + permission modes.** The commands of Claude Code and Codex, and MCP tool servers, run inside an operating-system sandbox. The commands of a model reached by an address or a key, such as Ollama, do so when you set `sandbox: true` in `createAgentServer`. In `Auto`, those of Grok Build run in it too, and those of Antigravity in its own sandbox with the same rules (on macOS, from version 1.6.7; that one also lets them write in the system's temporary folders). In the other modes, and with other ACP agents, they run without one. On macOS it is `sandbox-exec` and on Linux `bubblewrap`. It restricts writes to the project and its temp folder, blocks reading saved sign-ins (`PRIVATE_IN_HOME`), protects Git hooks/config and agent config files (your own edits always stay, and you are told when a command gets one in without your yes), and enforces `.dranzpolicy.json` `denyPaths`/`requireApprovalPatterns`. In `Auto`, macOS Seatbelt and Claude Code ask per website through a loopback proxy, while Linux `bubblewrap` and Codex keep commands offline (`--unshare-net` / `network.enabled = false`) until allowed or switched to `Full access`. On Windows (or Linux without `bubblewrap`), there is no silent fallback: in `Ask first` and `Auto`, every command that does more than read asks until an OS sandbox or Docker is configured. OS sandboxes are a second line of defence; for untrusted repositories, use Docker (`--network=none`).
- **Three modes.** `Ask first` asks before every edit and every command that does more than read. `Auto` works by itself in the sandbox, and asks before it deletes your work, publishes, pushes or touches keys. `Full access` asks nothing, also outside the folder and without a sandbox. Use it only for projects you trust. [What each mode does](docs/sandbox.md#modes).
- **No native addons.** SQLite is the one built into Node.

## Work on it

```bash
pnpm install
pnpm build
pnpm typecheck
pnpm test
```

[`AGENTS.md`](AGENTS.md) has the rules for changes, for people and for coding agents. [`EXTENDING.md`](EXTENDING.md) shows how to add your own provider, tools, rules and components.

## License and names

MIT, copyright (c) 2026 axis-ve. See [LICENSE](LICENSE) and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

The names Dranz and Cloaky and their marks (`DranzMark`, `Mark`, `CompanionPortrait`) are trademarks of Neo Intelligence Tech, Inc. The MIT license covers the code, not the use of those names and marks for another product. Provider icons keep their own licenses.
