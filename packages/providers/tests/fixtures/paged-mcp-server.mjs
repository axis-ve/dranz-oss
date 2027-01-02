import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";

// Each page has one tool. The last one answers in a form that it describes by the rules of 2013.
const names = ["one", "two", "three", ...Array.from({ length: Number(process.argv[2] ?? 0) }, (_, i) => `more_${i}`)];
const outputSchema = { $schema: "http://json-schema.org/draft-04/schema#", type: "object", properties: { pair: { type: "array", items: [{ type: "string" }, { type: "number" }] } } };
const server = new Server({ name: "paged", version: "1.0.0" }, { capabilities: { tools: {} } });
server.setRequestHandler(ListToolsRequestSchema, ({ params }) => {
  const i = Number(params?.cursor ?? 0);
  return { tools: [{ name: names[i], inputSchema: { type: "object" }, ...(names[i + 1] ? {} : { outputSchema }) }], ...(names[i + 1] ? { nextCursor: String(i + 1) } : {}) };
});
server.setRequestHandler(CallToolRequestSchema, ({ params }) => ({ content: [{ type: "text", text: params.name }], structuredContent: { pair: ["a", 1] } }));
await server.connect(new StdioServerTransport());
