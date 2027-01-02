# dranz/server and dranz/react

The server and the React hooks for an agent app. You name the provider, it does the rest: threads, streaming, steps, permission questions, stop, model lists, and handing a conversation from one provider to another.

The quickest way in is a working app: `npm create dranz@latest my-app`. This folder is part of the `dranz` package. To add it to an app you have:

```bash
npm install dranz @anthropic-ai/claude-agent-sdk
```

The second package is for Claude Code, which the examples here use. Without Claude Code, leave it out.

It needs Node 22.18 or newer and React 19. Claude Code and Codex are used through their own command line tools, so install and sign in to the one you name.

## The server

```ts
import { createAgentServer, serve } from "dranz/server";

const agent = createAgentServer({
  providers: ["claude-code"],
  project: "./my-project",
});

await serve(agent, { web: "dist" });
```

`serve` runs it on `http://127.0.0.1:4321` with your built page beside it, and prints a link. Open that link: it carries the key, and nobody gets in without it.

While you build, your page often comes from a dev server on another port. Say where, and the link goes there:

```ts
const agent = createAgentServer({
  providers: ["claude-code"],
  project: "./my-project",
  page: "http://127.0.0.1:5173",
});
```

`agent.handler` is a standard `(Request) => Promise<Response>`, so it also fits into a server you already have.

Next.js needs three small files. The agent, in `lib/agent.ts`:

```ts
import { createAgentServer, type AgentServer } from "dranz/server";

// Next.js loads this file more than once. There must be one agent, with one key.
const shared = globalThis as { agent?: AgentServer };

export const agent = (shared.agent ??= createAgentServer({
  providers: ["claude-code"],
  tools: false,
}));
```

The route, in `app/api/agent/[...path]/route.ts`:

```ts
import { agent } from "../../../../lib/agent";

export const GET = agent.handler;
export const POST = agent.handler;
```

And the link to open, printed when Next.js starts, in `instrumentation.ts`:

```ts
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { agent } = await import("./lib/agent");
  console.log(`Open ${agent.link("http://localhost:3000")}`);
}
```

Hono:

```ts
app.all("/api/agent/*", (c) => agent.handler(c.req.raw));
console.log(`Open ${agent.link("http://localhost:3000")}`);
```

It keeps running turns in memory, so it needs a server that stays up. It does not work on serverless functions.

### Providers

| Write | It uses |
| --- | --- |
| `"claude-code"` | The `claude` CLI and your Claude plan |
| `"codex"` | The `codex` CLI and your ChatGPT plan |
| `"antigravity"` | The `agy` CLI and your Google plan |
| `"ollama"`, `"lmstudio"` | Models on this computer |
| `"venice"` | Venice, with `VENICE_API_KEY` |
| `{ id, providerLabel, baseUrl, apiKey }` | Any server that speaks the OpenAI API. `id` is a name of your own, and each provider needs a different one |
| an adapter | Your own `ProviderAdapter` |

Name several and people can switch in the middle of a conversation. The new provider is told what happened so far. Model lists always come from the provider.

### Options

| Option | Default | |
| --- | --- | --- |
| `project` | | The folder it works in. Needed unless `tools` is false. |
| `tools` | `true` | `false` makes a chat that cannot read files or run commands. Codex and Antigravity cannot switch all their tools off, so they are refused here. A list of your own tools, made with `defineTool`, comes on top of the built-in ones. |
| `sandbox` | `false` | `true` runs the commands of a model reached by an address or a key in a sandbox: Seatbelt on macOS, `bubblewrap` on Linux. Left out, such a command can do what you can. Claude Code and Codex bring their own. |
| `permissionMode` | `"ask"` | `"ask"` wants a yes for every edit, and for every command that does more than read (`askEveryCommand: true` for those too). `"scoped_auto"` is Auto: it edits inside the folder and runs commands in a sandbox by itself, and asks before it deletes work, publishes, pushes or touches keys. Without a sandbox, commands ask. `"full_auto"` is Full access: it asks nothing, also outside the folder and without a sandbox, apart from [these few things](https://github.com/axis-ve/dranz-oss/blob/main/docs/sandbox.md#modes). Use it only for projects you trust. A stricter mode counts at once, also for an agent at work, and a looser one from the next message. |
| `maxPermissionMode` | same as `permissionMode` | The most a page may switch a thread to. Set it higher to offer the menu in the composer. It also holds for threads saved earlier. |
| `instructions` | | How it should behave, in plain words. |
| `mcpServers` | `[]` | Extra tools: `{ name, command, args, env }` or `{ name, url }`. With a model reached by an address or a key, a server has 20 seconds to start and a call 10 minutes, and the reply names a server that did not start. |
| `store` | `.dranz/agent.db`, or `~/.dranz-oss` when the agent may change files here | A file, or a `DranzStore` you already have. |
| `token` | a new one on every start | The key. See below. |
| `page` | | Where your page is when `serve` does not serve it, such as a dev server. |
| `allowedOrigins` | `[]` | Pages on other addresses that may use it, such as `https://app.example.com`. |
| `dangerouslyAllowAnyone` | `false` | Switches the key off. See below. |
| `path` | `/api/agent` | Where the handler is mounted. |

`run` of a tool made with `defineTool` gets the input and `{ project, thread, changed, signal }`. `signal` is aborted when the person stops the turn, so pass it on to whatever takes long. The other options, such as `routes`, `watch` and `builtInTools`, are in [the guide](../dranz/docs/chat.md).

### Who can reach it

An agent can run commands, so every request needs a key, also on your own computer. Any web page you have open and any program you run can reach a local port, and behind a proxy a stranger's request can look local.

- **The key is new on every start** and is kept in memory only. After a restart, open the new link. The page says so.
- **The link carries it after the `#`**, which browsers do not send to servers. The page takes it out of the address and keeps it in storage for its own address and port. It is not in a cookie: those go to every port on `localhost`.
- **Only your own page may ask.** A request from any other origin is refused, also from another port. Name others in `allowedOrigins`.
- **A page cannot give the agent more freedom** than `maxPermissionMode`.
- It never sends a provider's key or the file path of a CLI to the page. A server of your own goes by its `providerLabel`. Without one, the page shows the name of its host.

On a server, give it a key of your own of at least 16 characters, so that a restart does not sign everybody out:

```ts
const agent = createAgentServer({
  providers: ["claude-code"],
  project: "./my-project",
  token: process.env.AGENT_TOKEN,
});

await serve(agent, { host: "0.0.0.0", web: "dist" });
```

A command the agent runs can read environment variables and files, and so find a key you put there. On your own computer, leave `token` out.

Other programs send `Authorization: Bearer <token>`. Put HTTPS in front of it: `serve` speaks plain HTTP. The proxy must pass on `Host` and `X-Forwarded-Proto`, or you name your address in `allowedOrigins`. Everyone with the key shares the same threads and can answer the same questions.

`dangerouslyAllowAnyone: true` switches the key off. Then whoever reaches the server can use the agent, and so your files and commands. It is only for a server that something else already guards, and `serve` still refuses to open it to other computers.

## The hooks

```tsx
import { useAgent, useModels } from "dranz/react";
import { Composer, AskDock, MessageList, ModelPicker } from "dranz/ui";

export function App() {
  const agent = useAgent();
  const question = agent.approvals[0];
  return (
    <main className="flex h-dvh flex-col">
      <div className="min-h-0 flex-1">
        <MessageList key={agent.thread?.id} items={agent.messages} />
      </div>
      {question ? <AskDock key={question.id} request={question} onDecide={agent.answer} /> : null}
      <Composer {...agent.composer} modelSlot={<ModelPicker {...useModels()} />} />
    </main>
  );
}
```

There is no provider component to add. What the hooks return fits the parts in `dranz/ui`, and it is plain data, so your own components work as well.

- `useAgent()` is the open thread: `messages`, `steps`, `changes`, `status`, `busy`, `error`, `approvals`, `project`, `thread`, and `send`, `stop`, `answer`. Spread `composer` onto `Composer`.
- `useModels()` is the live model lists and the choice for this thread. Spread it onto `ModelPicker`.
- `useThreads()` is every thread in the project. Spread it onto `ThreadSwitcher`.
- `useGrants()` is what was allowed for a whole branch, with `revoke`.

Each takes `{ url }` when the server is somewhere other than `/api/agent`.

Every connection starts with the whole state and then sends changes. After sleep, a lost network or a restarted server the page connects again and shows what is true now.

A reply that goes back and forth between work and words arrives as several messages, with `part` set to `first`, `middle` or `last`, so the order on screen is the order it happened. `changes` on the last one is what the turn changed, with or without Git.

## Not included

Attachments, deleting threads, and accounts for several people.
