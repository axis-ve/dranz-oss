# Examples

Small, complete apps. `npm create dranz@latest my-app` gives
you a copy of one of them.

| Folder                         | What it is                                                                               |
| ------------------------------ | ---------------------------------------------------------------------------------------- |
| [`chat`](chat)                 | Chat with one provider. No files, no commands.                                           |
| [`records`](records)           | No chat: your own data on a page, and a model that works on it.                          |
| [`coding-agent`](coding-agent) | One agent in one folder: live steps, permission questions, a diff of what changed, stop. |
| [`local-venice`](local-venice) | Runs on your computer with Ollama. Venice can take over, after you agree.                |
| [`team`](team)                 | The coding agent, plus a button that splits a job between several agents.                |
| [`workbench`](workbench)       | Several providers with handoff between them, threads, a command palette, and settings.   |

## Run one here

```bash
pnpm install && pnpm build
pnpm --dir examples/chat dev
```

Open the link that starts with `Open`, not the shorter address Vite
prints below it: the link carries a key that is new on every start.
After you change `server.ts` it starts again, so open the new link.
You need Node 22.18 or newer and
the CLI of the provider in `server.ts`, signed in. For the first two
that is `claude`.

`coding-agent`, `team` and `workbench` work in the folder they run in. Point
them somewhere else with `PROJECT`:

```bash
PROJECT=~/code/my-project pnpm --dir examples/coding-agent dev
```

To run it as one server without Vite, build it first:

```bash
pnpm --dir examples/chat build
pnpm --dir examples/chat start
```

## Change the provider

It is one line in `server.ts`:

```ts
providers: ["claude-code"],
providers: ["codex"], // not in chat
providers: ["ollama"],
providers: ["lmstudio"],
```

Or any server that speaks the OpenAI API:

```ts
providers: [
  {
    providerLabel: "My server",
    baseUrl: process.env.OPENAI_BASE_URL!,
    apiKey: process.env.OPENAI_API_KEY,
  },
],
```

Codex cannot switch all its tools off, so `chat` refuses it.

## Where things are

- `server.ts` names the provider and the folder.
- `maxPermissionMode` in `server.ts` is the most the menu in the page
  may choose. Take it out and the agent always asks first.
- `src/App.tsx` is the page.
- `src/styles.css` loads the colours. Change them by setting the same
  variables after the imports.
- `.dranz/` holds the threads. It keeps itself out of git. Delete it
  to start again.
