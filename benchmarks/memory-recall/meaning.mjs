// Finds notes by words, then by words and meaning, with a real embedding model in Ollama.
// Run: node benchmarks/memory-recall/meaning.mjs <embedding model>
import fs from "node:fs";
import { createOllamaEmbeddingProvider, DranzStore } from "../../packages/handoff/dist/index.js";

const model = process.argv[2];
if (!model) {
  console.error("Name an embedding model that Ollama has. `ollama list` shows them.");
  process.exit(1);
}
const provider = createOllamaEmbeddingProvider({ model });
const { notes, asked, unrelated } = JSON.parse(fs.readFileSync(new URL("./meaning-cases.json", import.meta.url), "utf8"));

for (const others of [0, 440]) {
  const store = new DranzStore(":memory:");
  const project = store.createProject({ name: "bench", path: "/bench" });
  const save = (key, value) => store.rememberMemory({ projectId: project.id, scope: "project", source: "user", key, value });
  for (let i = 0; i < others; i++) save(`other-${i}`, `Module ${i} exports handler${i} from src/mod${i % 40}/file${i}.ts and its tests run with --shard=${i % 9}.`);
  notes.forEach((value, i) => save(`note-${i}`, value));
  const unread = store.memoriesWithoutEmbedding(model);
  for (let at = 0; at < unread.length; at += 32) {
    const batch = unread.slice(at, at + 32);
    const vectors = await provider.embed(batch.map((m) => `${m.key}: ${m.value}`));
    batch.forEach((m, i) => store.saveMemoryEmbedding(m.id, model, vectors[i]));
  }

  const find = async (query, opts) => {
    const [queryEmbedding] = opts.meaning ? await provider.embed([query]) : [];
    return store.retrieveMemories({ projectId: project.id, query, queryEmbedding, embeddingModel: model, ...opts });
  };
  const count = async (opts) => {
    let found = 0;
    for (const [note, message] of asked) if ((await find(message, opts)).some((h) => h.memory.key === `note-${note}`)) found++;
    return `${found} of ${asked.length}`;
  };
  let extra = 0;
  for (const message of unrelated) extra += (await find(message, { meaning: true, limit: 8, onlyClose: true })).length;
  console.log(`${notes.length + others} notes`);
  console.log(`  words, top five:              ${await count({ limit: 5 })}`);
  console.log(`  words and meaning, top five:  ${await count({ meaning: true, limit: 5 })}`);
  console.log(`  added to a message by itself: ${await count({ meaning: true, limit: 8, onlyClose: true })}`);
  console.log(`  notes added to an unrelated message: ${(extra / unrelated.length).toFixed(1)}`);
  store.close();
}
