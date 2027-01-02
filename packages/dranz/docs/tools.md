# A tool of your own

The model gets it under its own name. `run` returns any JSON, and throws to report a failure.

```ts
import { defineTool, jsonFile, z } from "dranz/server";

interface Table { id: string; name: string; time: string; phone: string }
const book = jsonFile<{ tables: Table[]; log: string[] }>("./data/book.json", { tables: [], log: [] });
const free = (time: string) => !book.read().tables.some((t) => t.time === time);

export const tools = [
  defineTool({
    name: "find_table",
    description: "Finds bookings by name.",
    input: z.object({ name: z.string() }),
    ask: false, // it only reads, so it runs without a question
    run: ({ name }) => book.read().tables.filter((t) => t.name.toLowerCase() === name.toLowerCase()),
    // What the model hears. The page's card still gets everything.
    toModel: (found: Table[]) => found.map(({ phone, ...rest }) => rest),
  }),
  defineTool({
    name: "book_table",
    description: "Books a table. The person confirms it, and may change the time.",
    input: z.object({ name: z.string(), time: z.string() }),
    // Before the question, and again on what the person changed. Throw, and nobody is asked: the model is told why.
    check: ({ time }) => { if (!free(time)) throw new Error(`${time} is taken.`); },
    // After the yes. `changed` says whether the person edited it. The model is told what they made of it.
    run: ({ name, time }) => book.change((data) => {
      const table = { id: crypto.randomUUID(), name, time, phone: "" };
      data.tables.push(table);
      data.log.push(`Booked ${name} ${time}`);
      return table;
    }),
    // After a no. The model hears of it by itself.
    declined: ({ name, time }) => book.change((data) => { data.log.push(`Declined ${name} ${time}`); }),
  }),
];
```

Give them to `createAgentServer({ tools, builtInTools: false, ... })`. A tool without `ask: false` asks first, except in Full access (`"full_auto"`).

## A tool that takes long

The second argument of `run` has a `signal`. It is aborted when the person stops the turn. Pass it on, so that your work stops too:

```ts
import { defineTool, z } from "dranz/server";

export const report = defineTool({
  name: "make_report",
  description: "Makes the report for one month.",
  input: z.object({ month: z.string() }),
  run: async ({ month }, { signal }) => {
    const res = await fetch(`http://127.0.0.1:4100/report?month=${encodeURIComponent(month)}`, { signal });
    return res.json();
  },
});
```

The same argument holds `project`, `thread` and `changed`. With a model reached by an address or a key, a call may take 10 minutes. Claude Code and Codex have limits of their own.

## The question, with something to change

`question.input` holds what the model asked for, and `question.toolName` says which tool. `allowWith` says yes to your version of it. When `check` refuses that, `agent.error` says why and the question stays.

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
    <AskDock
      request={question}
      labels={{ once: "Confirm", deny: "Decline" }}
      allowBranch={false}
      onDecide={(choice) => (choice === "deny" ? agent.answer("deny") : agent.allowWith({ ...question.input, time }))}
    >
      <p>{String(question.input?.name)}</p>
      <Field label="Time"><Input value={time} onChange={(event) => setTime(event.target.value)} /></Field>
      {agent.error ? <p role="alert" className="text-sm text-stop-ink">{agent.error}</p> : null}
    </AskDock>
  );
}
```

The yes button wakes up 0.4 seconds after it appears, so that nobody presses it by accident.

## A card for the result

The key is the tool's name. The card gets what `run` returned. It is still there after a reload, so let what it shows depend on your data.

```tsx
import { api, useData } from "dranz/react";
import { Button, Card, CardContent, Message, type MessageData } from "dranz/ui";

export function Reply({ message }: { message: MessageData }) {
  const { data: tables = [] } = useData<Array<{ id: string }>>("/tables"); // a route of yours, see data.md
  return (
    <Message
      message={message}
      cards={{
        book_table: (t) => (
          <Card title={t.name} note={t.time}>
            <CardContent>{tables.some((now) => now.id === t.id) ? <Button onClick={() => void api("/tables/undo", { id: t.id })}>Undo</Button> : "Undone"}</CardContent>
          </Card>
        ),
      }}
    />
  );
}
```

## A tool server that exists

Give an MCP server by command or by address: `mcpServers: [{ name: "tickets", command: "node", args: ["./tools/tickets.js"] }, { name: "docs", url: "http://127.0.0.1:4100/mcp" }]`. With a model reached by an address or a key it has 20 seconds to start, and the reply names one that did not, with the reason. Claude Code, Codex and ACP agents start the servers themselves.
