# The model without a chat

`agent.ask` sends one question and waits for the answer. At most three run at the same time, the others wait. `maxAsks` in the options changes that.

With `routing` in the options, only a model on this computer answers. When nobody chose one that is ready, `agent.ask` says so and sends nothing. `mayLeave: true` allows a cloud model for one question, for example after someone pressed a button that says so. With `routing: "local_only"` nothing leaves, whatever a question allows.

```ts
// server.ts
import { AnswerError, createAgentServer, jsonFile, serve, streamText, z } from "dranz/server";

interface Mail { id: string; text: string; kind?: string; failed?: boolean }
const box = jsonFile<{ mails: Mail[] }>("./data/mails.json", { mails: [] });

let job: { stop: AbortController; done: number; total: number } | undefined;
let trouble = "";

const agent = createAgentServer({
  providers: [{ baseUrl: process.env.OPENAI_BASE_URL!, apiKey: process.env.OPENAI_API_KEY, providerLabel: "My models" }],
  tools: false,
  routes: (app) => {
    // Words, on the page while they are written.
    app.post("/question", async (c) => {
      const { question, before } = await c.req.json<{ question: string; before: Array<{ role: "user" | "assistant"; content: string }> }>();
      return streamText(async (write, signal) => {
        const answer = await agent.ask(question, {
          instructions: `Answer from these mails:\n${JSON.stringify(box.read().mails)}`,
          history: before, // what was said before, oldest first
          onText: write,
          signal, // ends when the page stops listening
        });
        console.log(answer.length); // the whole answer, to keep it
      });
    });
    app.get("/job", (c) => c.json({ running: Boolean(job), done: job?.done ?? 0, total: job?.total ?? 0, trouble }));
    app.post("/job", (c) => { void sortAll(); return c.json({}); });
    app.delete("/job", (c) => { job?.stop.abort(); return c.json({}); });
  },
});

// An answer in a form, for many items. The page follows it with useData("/job") and useData("/mails").
async function sortAll(): Promise<void> {
  const todo = box.read().mails.filter((m) => !m.kind);
  if (job || !todo.length) return;
  const mine = (job = { stop: new AbortController(), done: 0, total: todo.length });
  trouble = "";
  await Promise.all(todo.map(async (mail) => {
    let made: Partial<Mail>;
    try {
      made = await agent.ask(mail.text, {
        instructions: "Say what kind of mail this is.",
        as: { name: "sort_mail", input: z.object({ kind: z.enum(["Order", "Complaint", "Other"]) }) }, // the model calls this as a tool
        signal: mine.stop.signal,
      });
    } catch (err) {
      if (mine.stop.signal.aborted) return; // stopped by the person: this one is still to do
      if (!(err instanceof AnswerError)) { trouble = (err as Error).message; return mine.stop.abort(); } // no model: the rest would fail too
      made = { failed: true }; // an answer that does not fit the form
    }
    box.change((data) => { Object.assign(data.mails.find((m) => m.id === mail.id) ?? {}, { failed: false }, made); });
    mine.done++;
    agent.changed(); // the page reads again
  }));
  job = undefined;
  agent.changed();
}

await serve(agent, { web: "dist" });
```

## Good to know

- The first model in the provider's list (`GET /models`) answers, unless you name one with `model`.
- One `ask` is one request, also with a form. It never tries again by itself.
- An answer that does not fit the form rejects with an `AnswerError`. When the model cannot be reached, it rejects with words for people: "Could not reach My models. Check that it is running, then try again." The next `ask` works as soon as it is back.
- The limit of three counts every `ask` together. The turns of a chat are not part of it.
- What looks like a key or a password is blanked out before it goes to a model on another computer. Everything else arrives as you wrote it.

## On the page

```tsx
import { useState } from "react";
import { api, useData } from "dranz/react";
import { Button, Input, Markdown } from "dranz/ui";

export function Question() {
  const [question, setQuestion] = useState("");
  const [answer, setAnswer] = useState("");
  const [problem, setProblem] = useState("");
  const { data: job } = useData<{ running: boolean; done: number; total: number }>("/job");
  const ask = async () => {
    setAnswer("");
    setProblem("");
    try {
      await api("/question", { question, before: [] }, { onText: (text) => setAnswer((was) => was + text) });
    } catch (err) {
      setProblem((err as Error).message);
    }
  };
  return (
    <section className="space-y-2">
      <form onSubmit={(event) => { event.preventDefault(); void ask(); }}>
        <Input aria-label="Question" value={question} onChange={(event) => setQuestion(event.target.value)} />
      </form>
      <Markdown content={answer} />
      {problem ? <p role="alert" className="text-sm text-stop-ink">{problem}</p> : null}
      {job?.running ? <Button onClick={() => void api("/job", undefined, { method: "DELETE" })}>Stop</Button> : <Button onClick={() => void api("/job", {})}>Sort</Button>}
      {job?.running ? <p>{job.done} of {job.total}</p> : null}
    </section>
  );
}
```
