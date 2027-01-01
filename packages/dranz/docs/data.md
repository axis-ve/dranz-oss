# Your own data

## Keep it, and give the page an address to read it

```ts
// server.ts
import { createAgentServer, jsonFile, serve } from "dranz/server";

interface Item { id: string; name: string; day: string; done: boolean }
const list = jsonFile<{ items: Item[] }>("./data/list.json", { items: [] }); // the second is what it holds at first

const agent = createAgentServer({
  providers: [{ baseUrl: process.env.OPENAI_BASE_URL!, apiKey: process.env.OPENAI_API_KEY, providerLabel: "My models" }],
  tools: false,
  watch: [list.path], // other programs may change this file too
  routes: (app) => {
    app.get("/items", (c) => c.json(list.read().items.filter((i) => i.day === c.req.query("day"))));
    app.post("/items", async (c) => {
      const { name, day } = await c.req.json<{ name: string; day: string }>();
      if (!name.trim()) throw new Error("Give it a name."); // the page gets these words
      const item = { id: crypto.randomUUID(), name, day, done: false };
      list.change((data) => { data.items.push(item); });
      return c.json(item);
    });
  },
});

await serve(agent, { web: "dist" });
```

- `routes` gets a [Hono](https://hono.dev) app. The key is checked before your code runs, so add no check of your own. A body may be up to 32 MB.
- Folders are made when they are missing. `list.read()` reads the file each time. `list.change(edit)` starts from what the file holds at that moment and writes it in one go: fields you do not know stay. Throw inside it, and nothing is saved.
- After every POST, PUT, PATCH or DELETE, after every tool that asks, and after a change to a file in `watch`, each `useData` on the page reads again. For work in the background, call `agent.changed()`.

## Show it

```tsx
import { useState } from "react";
import { api, useData } from "dranz/react";
import { Button, Input } from "dranz/ui";

export function Items({ day }: { day: string }) {
  const { data: items, error } = useData<Array<{ id: string; name: string }>>(`/items?day=${day}`);
  const [name, setName] = useState("");
  const [problem, setProblem] = useState("");
  const add = () => api("/items", { name, day }).then(() => { setName(""); setProblem(""); }, (err: Error) => setProblem(err.message));
  if (!items) return <p>{error ?? "Loading"}</p>;
  return (
    <section className="space-y-2">
      <ul>{items.map((item) => <li key={item.id}>{item.name}</li>)}</ul>
      <form className="flex gap-2" onSubmit={(event) => { event.preventDefault(); void add(); }}>
        <Input aria-label="Name" value={name} onChange={(event) => setName(event.target.value)} />
        <Button type="submit" size="lg">Add</Button>
      </form>
      {problem ? <p role="alert" className="text-sm text-stop-ink">{problem}</p> : null}
    </section>
  );
}
```

`api(path)` reads, `api(path, body)` sends with POST, and `{ method: "DELETE" }` as the third argument changes that. `useData(null)` reads nothing. `data` stays while a newer answer is on its way, so nothing flickers.

A text that is saved while someone types: keep it in `useState`, send it with `api` in `onChange`, and do not write what `useData` brings back into the field.

## A file from the person, and one for them

```tsx
import { useRef } from "react";
import { api, download, fromCsv, toCsv } from "dranz/react";
import { Button } from "dranz/ui";

export function InAndOut({ rows }: { rows: Array<{ id: string; text: string }> }) {
  const picker = useRef<HTMLInputElement>(null);
  const take = async (file: File) => {
    const read = fromCsv(await file.text()); // [{ id: "1", text: "…" }], by the names in the first line
    if (!read[0] || !("id" in read[0])) throw new Error("This file has no such list.");
    await api("/import", read);
  };
  return (
    <>
      <input ref={picker} type="file" accept=".csv" hidden onChange={(event) => { const [file] = event.target.files ?? []; if (file) void take(file); event.target.value = ""; }} />
      <Button variant="outline" onClick={() => picker.current?.click()}>Import</Button>
      <Button variant="outline" sign="download" onClick={() => download("list.csv", toCsv(rows, ["id", "text"]), "text/csv")}>Download</Button>
    </>
  );
}
```

`fromCsv` and `toCsv` are in `dranz/server` too. They handle quotes, commas, semicolons and line breaks inside a field. A file that is no list gives no rows, or rows with other names: check for the ones you need.

## Who gets in

The link carries the key. The page keeps it and sends it with every `api`, `useData` and chat request. Without it, every address answers 401, and another website gets 403. The page itself holds no data, so it may be seen.

`npm run dev` starts Vite beside your server, and Vite gives the files of your app's folder to any program on this computer that asks for them, without the key. The starters keep `data/`, `.dranz/`, `.env` and databases out of that, in `fs.deny` of `vite.config.ts`. When you save somewhere else in the folder, add that place there. `npm start` runs without Vite.
