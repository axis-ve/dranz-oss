import {
  createAgentServer,
  jsonFile,
  serve,
  streamText,
} from "dranz/server";

interface Note {
  id: string;
  text: string;
}
const folder = process.env.DATA_DIR ?? "data";
const file = jsonFile<{ notes: Note[] }>(`${folder}/notes.json`, {
  notes: [],
});

const agent = createAgentServer({
  providers: ["claude-code"],
  tools: false, // no files, no commands
  watch: [file.path], // another program may change it too
  routes: (app) => {
    app.get("/notes", (c) => c.json(file.read().notes));
    app.post("/notes", async (c) => {
      const { text } = await c.req.json<{ text: string }>();
      if (!text.trim()) throw new Error("Write something first.");
      const note = { id: crypto.randomUUID(), text: text.trim() };
      file.change((data) => {
        data.notes.push(note);
      });
      return c.json(note);
    });
    app.delete("/notes/:id", (c) => {
      const id = c.req.param("id");
      file.change((data) => {
        data.notes = data.notes.filter((n) => n.id !== id);
      });
      return c.json({});
    });
    app.post("/summary", () =>
      streamText((write, signal) =>
        agent.ask(JSON.stringify(file.read().notes), {
          instructions: "Sum up these notes in two sentences.",
          onText: write,
          signal,
        }),
      ),
    );
  },
  page: process.argv.includes("--dev")
    ? "http://127.0.0.1:5173" // Vite, see vite.config.ts
    : undefined,
});

await serve(agent, { web: "dist" });
