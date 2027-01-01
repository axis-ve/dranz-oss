# Building with dranz

For coding agents. Read this page once, then write. Nothing in `dist` is worth opening.

## Start from a working app

Do not write the server, the stream, the questions or the chat yourself. Start with this, in the folder the app belongs in:

```bash
npm create dranz@latest . -- --template chat --provider openai-compatible --name "Shop mail" --yes
npm install
```

| Template | Choose it for |
| --- | --- |
| `chat` | A chat about your own data, with tools of your own. No files, no commands. |
| `records` | An app without a chat: your own data on a page, and a model that works on it. |
| `coding-agent` | An agent that works in one folder, asks before each change and shows diffs. |
| `team`, `workbench`, `local-venice` | Several agents, several providers, or a local model first. |

Providers: `openai-compatible`, `claude-code`, `codex`, `antigravity`, `grok`, `ollama`, `lmstudio`, `venice`. You write three files, each in one go: `server.ts`, `src/App.tsx` and `check.ts`. Then `npm run check` builds the app and uses it like a person. `npm start` runs it.

**Already done, so do not build it again:** the server, streaming, Stop, threads that survive a reload and a restart, the question before a tool acts and telling the model about a no, plain words when the model cannot be reached, a page that reads your data again after every change, and a key in the link that keeps other people and other websites out, also from your own routes.

## In a site that exists, look before you install

Study every page blind, map what is there, list what is wrong, show the person what stays, and install after a yes. The first page in the list at the end has all seven steps.

## The server

```ts
// server.ts
import { createAgentServer, defineTool, jsonFile, serve, z } from "dranz/server";

const KINDS = ["Order", "Complaint", "Other"] as const;
interface Mail { id: string; text: string; kind?: (typeof KINDS)[number] }

const folder = process.env.DATA_DIR ?? "./data";
const box = jsonFile<{ mails: Mail[] }>(`${folder}/mails.json`, { mails: [] }); // the second is what it holds at first

const agent = createAgentServer({
  // Any server with OpenAI's Chat Completions. The page never sees the key. Others go by name: "claude-code", "ollama".
  providers: [{ baseUrl: process.env.OPENAI_BASE_URL!, apiKey: process.env.OPENAI_API_KEY, providerLabel: "My models" }],
  instructions: "You help a small shop with its mail.",
  store: `${folder}/agent.db`, // threads and answers
  watch: [box.path], // other programs may change this file too
  builtInTools: false, // no files, no commands
  tools: [
    defineTool({
      name: "find_mails",
      description: "Finds mails that contain a word.",
      input: z.object({ word: z.string() }),
      ask: false, // it only reads, so it runs without a question
      run: ({ word }) => box.read().mails.filter((m) => m.text.toLowerCase().includes(word.toLowerCase())), // any JSON
    }),
    defineTool({
      name: "delete_mail",
      description: "Deletes one mail by its id. The person confirms it.",
      input: z.object({ id: z.string() }),
      // Before the question. Throw, and nobody is asked: the model is told why.
      check: ({ id }) => { if (!box.read().mails.some((m) => m.id === id)) throw new Error("There is no such mail."); },
      run: ({ id }) => box.change((data) => { data.mails = data.mails.filter((m) => m.id !== id); return "Deleted."; }),
    }),
  ],
  // Addresses of your own. A Hono app, and the key is checked before your code runs.
  routes: (app) => {
    app.get("/mails", (c) => c.json(box.read().mails));
    app.post("/mails", async (c) => {
      const { text } = await c.req.json<{ text: string }>();
      if (!text.trim()) throw new Error("Write something first."); // the page gets these words
      box.change((data) => { data.mails.push({ id: crypto.randomUUID(), text: text.trim() }); });
      return c.json({});
    });
    // The model without a chat: an answer in a form, for each mail. Three run at a time, the others wait.
    app.post("/sort", async (c) => {
      await Promise.all(box.read().mails.filter((m) => !m.kind).map(async ({ id, text }) => {
        const { kind } = await agent.ask(text, {
          instructions: "Say what kind of mail this is.",
          as: { name: "sort_mail", input: z.object({ kind: z.enum(KINDS) }) },
        });
        box.change((data) => { Object.assign(data.mails.find((m) => m.id === id) ?? {}, { kind }); });
        agent.changed(); // the page reads again, so each label appears when it is there
      }));
      return c.json({});
    });
  },
});

await serve(agent, { web: "dist" }); // prints the link. PORT changes the port.
```

`box.change` starts from what the file holds at that moment and writes it in one go. Throw inside it, and nothing is saved.

What it does by itself:

- **The model:** the first in the provider's list, or your `model`.
- **`agent.ask` remembers nothing.** For a question that builds on earlier ones, give it `history`: `[{ role: "user", content }, { role: "assistant", content }]`.
- **An answer that does not fit the form** rejects with an `AnswerError`. Any other error: no model could be reached, in words you can show.
- **`watch`** looks every 0.7 seconds, and the page follows.
- **`fromCsv`** reads quotes, commas and line breaks inside a field. One object a row, by the names in the first line. Throws on a broken file.
- **`npm start`** prints `Open http://127.0.0.1:…/#agent-key=…`. That link is the key. Your own routes answer under `/api/agent/app`, and `api("/mails")` adds that and the key.
- **`Composer`** has "Send" and "Stop".

## The page

Use `Picks` for tabs, `SelectMenu` for a menu and `Badge` for a label, not a `<select>` or your own, so that the app looks like one piece.

```tsx
// src/App.tsx
import { useState } from "react";
import { api, useAgent, useData, useThreads } from "dranz/react";
import { AskDock, Badge, Button, Composer, EmptyState, Input, Message, MessageList, Picks, SelectMenu, ThreadSwitcher } from "dranz/ui";

interface Mail { id: string; text: string; kind?: string }
const KINDS = ["Order", "Complaint", "Other"].map((kind) => ({ value: kind, label: kind }));

export function App() {
  const [tab, setTab] = useState<"mail" | "chat">("mail");
  return (
    <main className="flex h-dvh flex-col">
      <header className="flex items-center gap-2 border-b px-4 py-2">
        <h1 className="min-w-0 flex-1 truncate text-sm font-medium">Shop mail</h1>
        <Picks aria-label="View" items={[{ value: "mail", label: "Mail" }, { value: "chat", label: "Chat" }]} value={tab} onValueChange={setTab} />
      </header>
      {tab === "mail" ? <Mails /> : <Chat />}
    </main>
  );
}

function Mails() {
  const { data: mails, error } = useData<Mail[]>("/mails"); // reads again by itself
  const [kind, setKind] = useState("");
  const [text, setText] = useState("");
  const [sorting, setSorting] = useState(false);
  const [problem, setProblem] = useState("");
  const send = (path: string, body: object) => api(path, body).then(() => setProblem(""), (err: Error) => setProblem(err.message));
  const shown = mails?.filter((mail) => !kind || mail.kind === kind) ?? [];
  return (
    <section className="mx-auto min-h-0 w-full max-w-3xl flex-1 space-y-3 overflow-y-auto p-4">
      <form className="flex gap-2" onSubmit={(event) => { event.preventDefault(); void send("/mails", { text }); setText(""); }}>
        <Input aria-label="New mail" placeholder="Paste a mail" className="flex-1" value={text} onChange={(event) => setText(event.target.value)} />
        <Button type="submit" size="lg">Add</Button>
      </form>
      <div className="flex flex-wrap items-center gap-2">
        <SelectMenu aria-label="Kind" items={[{ value: "", label: "All kinds" }, ...KINDS]} value={kind} onValueChange={setKind} />
        <Button variant="outline" disabled={sorting} onClick={() => { setSorting(true); void send("/sort", {}).then(() => setSorting(false)); }}>{sorting ? "Sorting…" : "Sort"}</Button>
      </div>
      {problem || error ? <p role="alert" className="text-sm text-stop-ink">{problem || error}</p> : null}
      {shown.length === 0 ? <EmptyState>{mails ? "No mail here." : "Loading"}</EmptyState> : (
        <ul className="divide-y rounded-lg border">
          {shown.map((mail) => (
            <li key={mail.id} className="flex items-center gap-3 px-3 py-2 text-sm">
              <span className="min-w-0 flex-1 wrap-anywhere">{mail.text}</span>
              {mail.kind ? <Badge variant={mail.kind === "Complaint" ? "wait" : "outline"}>{mail.kind}</Badge> : null}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function Chat() {
  const agent = useAgent();
  const threads = useThreads();
  const { data: mails = [] } = useData<Mail[]>("/mails");
  const question = agent.approvals[0];
  return (
    <>
      <div className="mx-auto w-full max-w-3xl px-4 pt-2"><ThreadSwitcher {...threads} /></div>
      <MessageList className="min-h-0 flex-1" key={agent.thread?.id} items={agent.messages} announcement={agent.announcement} empty="Ask about the mail.">
        {(message) => (
          // What a tool returned, as a card of your own. The key is the tool's name.
          <Message message={message} cards={{ find_mails: (found: Mail[]) => <ul className="text-sm">{found.map((mail) => <li key={mail.id}>{mail.text}</li>)}</ul> }} />
        )}
      </MessageList>
      <footer className="mx-auto w-full max-w-3xl space-y-2 p-4 pt-0">
        {agent.error ? <p role="alert" className="text-sm text-stop-ink">{agent.error}</p> : null}
        {question ? (
          // In the person's words: which mail, and not its id.
          <AskDock key={question.id} request={{ ...question, title: "Delete this mail?" }} onDecide={agent.answer} labels={{ once: "Delete", deny: "Keep" }} allowBranch={false}>
            <p className="text-sm">{mails.find((mail) => mail.id === question.input?.id)?.text}</p>
          </AskDock>
        ) : null}
        <Composer {...agent.composer} placeholder="Write a message" />
      </footer>
    </>
  );
}
```

| From `dranz/react` | Gives you |
| --- | --- |
| `useAgent()` | `messages`, `approvals`, `answer("once" \| "deny")`, `allowWith(input)`, `send(text)`, `stop()`, `busy`, `error`, `thread`, `download()`, and `composer` to spread on `Composer` |
| `useThreads()` | `items` (`id`, `title`), `value`, `onValueChange(id)`, `onNewThread()`. Spread it on `ThreadSwitcher`. |
| `useModels()` | `modelSlot={<ModelPicker {...models} side="top" />}` on `Composer`. Leave it out when there is one model. |
| `useData(path)`, `api(path, body?, { method }?)` | Read and send. `download(name, text)`, `fromCsv(text)` and `toCsv(rows, columns)` for files. |

## Check it

```ts
// check.ts
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { tryApp } from "dranz/testing";

const app = await tryApp({
  env: (model) => ({ OPENAI_BASE_URL: model.url, DATA_DIR: mkdtempSync(join(tmpdir(), "check-")) }), // what server.ts reads
  // The pretend model: no key, no cost.
  reply: ({ said, results, tools }) => {
    if (tools.includes("sort_mail")) return { tool: "sort_mail", input: { kind: said.includes("broken") ? "Complaint" : "Order" } };
    if (results.length) return `The tool said: ${results.at(-1)}`;
    return { tool: "find_mails", input: { word: said } };
  },
});

await app.step("sorts the mail", async () => {
  await app.fill("New mail", "It came broken", { enter: true });
  await app.click("Sort");
  await app.see("Complaint");
});
await app.step("shows one kind", async () => {
  await app.choose("Kind", "Order");
  await app.see("No mail here.");
});
await app.step("answers from the mail", async () => {
  await app.click("Chat");
  await app.say("broken"); // waits until the reply ends or asks something
  await app.see("The tool said");
});
await app.done(); // also: the start and its link, nobody without the key or from another website, and a phone
```

`npm run check` prints one line for each step, and a failed one lists what could be pressed. When every step says `ok`, you are done: no second script, no other server. Without a browser: `npx playwright install chromium`.

## Parts

All from `dranz/ui`. They take `className` and the usual attributes of their element.

| Part | Props worth knowing |
| --- | --- |
| `Button` | `variant` (`default`, `outline`, `ghost`, `destructive`), `size="lg"` beside an `Input`, `sign` (`plus`, `download`, `close`, `search`, `folder`, `settings`, `talk`, `undo`), `iconOnly` with an `aria-label` |
| `SelectMenu`, `Picks` | `items` (`{ value, label }[]`), `value`, `onValueChange`. A menu, and tabs or a few choices in view. |
| `Badge` | `variant` (`outline`, `ok`, `wait`, `destructive`) |
| `Card` | `title`, `note`, `actions`. Text goes in a `CardContent`, buttons in a `CardFooter`. |
| `Field` | `label`, `hint`, `error`, around one `Input`, `Textarea`, `SelectMenu` or `Picks` |
| `Switch` | `label`, `checked`, `onCheckedChange` |
| `Dialog`, `ConfirmDialog` | `title`, `open` with `onOpenChange` or `trigger`. The second: `description`, `confirmLabel`, `destructive`, `onConfirm`. |
| `Notice` | `tone` (`info`, `wait`, `stop`), `action`, `onDismiss` |
| `Meter` | `label`, `valueText`, `ratio` from 0 to 1 |
| `Markdown` | `content`. Safe for what a model wrote. |
| `Toaster`, `toast("Saved")` | Once in the app |

Colours have shadcn/ui's names in Tailwind CSS v4: `bg-background`, `bg-card`, `text-muted-foreground`, `border`, and `text-stop-ink` for a problem. Fonts, light and dark, and one height for controls are set. Leave the look as it is. Only when the person names a colour of their own: `--colour "#…"`, or the end of `src/styles.css`.

## Two things that many apps need

**Words on the page while the model writes them, without a chat:**

```ts
import { createAgentServer, streamText } from "dranz/server";

const agent = createAgentServer({
  providers: ["ollama"],
  tools: false,
  routes: (app) => {
    app.post("/summary", () => streamText((write, signal) => agent.ask("Three tips for a small shop.", { instructions: "Two sentences.", onText: write, signal })));
  },
});
```

On the page: `api("/summary", {}, { onText: (text) => setSummary((was) => was + text) })`.

**A yes that changes something.** `allowWith` says yes to the person's version of `question.input`:

```tsx
import { useState } from "react";
import { useAgent } from "dranz/react";
import { AskDock, Field, Input } from "dranz/ui";

/** Give it `key={question.id}`, so that the next question starts afresh. */
export function BookingQuestion() {
  const agent = useAgent();
  const question = agent.approvals[0]!;
  const [time, setTime] = useState(String(question.input?.time));
  return (
    <AskDock request={question} labels={{ once: "Confirm", deny: "Decline" }} allowBranch={false} onDecide={(choice) => (choice === "deny" ? agent.answer("deny") : agent.allowWith({ ...question.input, time }))}>
      <Field label="Time"><Input value={time} onChange={(event) => setTime(event.target.value)} /></Field>
    </AskDock>
  );
}
```

## Only if this page does not answer it

In `node_modules/dranz/docs/`, one topic each:

- `existing.md`: the seven steps, and the server beside a site, in Next.js and in Hono
- `chat.md`: a list of threads beside the chat, and every option of the server
- `tools.md`: what the model may not see (`toModel`), what happens after a no (`declined`), a card with an Undo
- `data.md`: files from the person, CSV, and who gets in
- `model.md`: many items with progress and Stop, and what happens when an answer does not fit
- `parts.md`: more parts, and two sides that also fit a phone
- `check.md`: every word for `check.ts`, files, restarts, and a model that is down
- `coding.md`: an agent that edits files and runs commands
