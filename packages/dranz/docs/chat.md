# A chat

## The server

```ts
// server.ts
import { createAgentServer, serve } from "dranz/server";

const agent = createAgentServer({
  providers: [
    // Any server with OpenAI's Chat Completions. The page never sees the key.
    { baseUrl: process.env.OPENAI_BASE_URL!, apiKey: process.env.OPENAI_API_KEY, providerLabel: "My models" },
  ],
  instructions: "You help the people of a small shop.",
  tools: [], // your own tools, see tools.md. `false` for none at all.
  builtInTools: false, // no files, no commands
  store: "./data/agent.db", // threads and answers, for example in your DATA_DIR. Default: .dranz/agent.db
});

await serve(agent, {
  web: "dist", // the built page
  port: Number(process.env.PORT ?? 4321), // this is the default. Only this computer can reach it.
  onReady: (link) => console.log(`Open ${link}`), // the address to open, with its key. This is the default too.
});
```

Without a model named, the first one in the provider's list answers. Other options: `routes`, `watch` (data.md), `maxAsks` (model.md), `project`, `permissionMode`, `sandbox` (coding.md), `memory: false`, `maxAgents`, `mcpServers`, `speech`.

## The page

```tsx
import { useAgent, useThreads } from "dranz/react";
import { AskDock, Button, Composer, Message, MessageList } from "dranz/ui";

export function App() {
  const agent = useAgent();
  const threads = useThreads();
  const question = agent.approvals[0];
  return (
    <main className="flex h-dvh">
      <nav className="flex w-60 flex-col gap-1 overflow-y-auto border-r p-3 max-md:hidden">
        <Button variant="outline" sign="plus" onClick={threads.onNewThread}>New thread</Button>
        {threads.items.map((t) => (
          <Button key={t.id} variant="ghost" aria-pressed={t.id === threads.value} className="justify-start" onClick={() => threads.onValueChange(t.id)}>
            <span className="truncate">{t.title}</span>
          </Button>
        ))}
      </nav>
      <div className="flex min-w-0 flex-1 flex-col">
        <MessageList className="min-h-0 flex-1" key={agent.thread?.id} items={agent.messages} announcement={agent.announcement} empty="Ask something.">
          {(message) => <Message message={message} />}
        </MessageList>
        <footer className="mx-auto w-full max-w-3xl space-y-2 p-4 pt-0">
          {agent.error ? <p role="alert" className="text-sm text-stop-ink">{agent.error}</p> : null}
          {question ? <AskDock key={question.id} request={question} onDecide={agent.answer} allowBranch={false} /> : null}
          <Composer {...agent.composer} placeholder="Write a message" />
        </footer>
      </div>
    </main>
  );
}
```

A thread's title is its first message. `MessageList` needs a parent with a height. On a phone, show `<ThreadSwitcher {...threads} />` in place of the list: a menu with "New thread" in it.

| Hook | Gives you |
| --- | --- |
| `useAgent()` | `messages`, `approvals`, `answer("once" \| "deny")`, `allowWith(input)`, `send(text)`, `stop()`, `status`, `busy`, `error`, `thread`, `download()`, and `composer` to spread on `Composer` |
| `useThreads()` | `items` (`id`, `title`), `value`, `onValueChange(id)`, `onNewThread()` |
| `useModels()` | Spread it on `ModelPicker`, and that on `Composer` as `modelSlot`. Leave it out when there is one model. |

`Composer` sends with Enter and turns Send into Stop while an answer is on its way.
