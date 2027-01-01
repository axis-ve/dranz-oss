// back.mjs <session.json>: an MCP server with one tool, the kit's own searchConversation, on a store that holds this session.
import fs from "node:fs"; import path from "node:path"; import { createRequire } from "node:module"; import { pathToFileURL } from "node:url";
const K = path.join(import.meta.dirname, "../.."); const req = createRequire(path.join(K, "packages/mcp/package.json")); const load = (n) => import(pathToFileURL(req.resolve(n)));
const { McpServer } = await load("@modelcontextprotocol/sdk/server/mcp.js"); const { StdioServerTransport } = await load("@modelcontextprotocol/sdk/server/stdio.js"); const { z } = await load("zod");
const h = await import(pathToFileURL(path.join(K, "packages/handoff/dist/index.js")));
const s = JSON.parse(fs.readFileSync(process.argv[2], "utf8")); const store = new h.DranzStore(":memory:"); const project = store.createProject({ name: "p", path: process.env.EMPTY }); const thread = store.createThread({ projectId: project.id, title: s.id, activeProvider: "claude", activeModel: "opus" });
for (const t of s.turns) store.appendEvent({ threadId: thread.id, type: t.role === "user" ? "user_message" : "assistant_message", ...(t.role === "user" ? {} : { provider: "claude", model: "opus" }), payload: { text: t.content } });
if (process.argv[3]) { console.log(JSON.stringify(h.searchConversation(store, thread.id, { query: process.argv[3] }), null, 1).slice(0, 3000)); process.exit(0); }
const server = new McpServer({ name: "back", version: "1.0.0" });
server.registerTool("search_conversation", { description: "Look up what was said earlier in this conversation, word for word. Use it when something you need was left out.", inputSchema: { query: z.string().describe("Words that were used, a file or a name."), limit: z.number().int().min(1).max(10).optional() } }, async (i) => { const m = h.searchConversation(store, thread.id, i); if (process.env.LOG) fs.appendFileSync(process.env.LOG, `${s.id}\t${i.query}\t${m.length}\n`); return { content: [{ type: "text", text: JSON.stringify({ count: m.length, matches: m }) }] }; });
await server.connect(new StdioServerTransport());
