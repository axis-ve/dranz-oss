// A server as people have them: made with the first MCP SDK. `stdio`, or `http` with a session for each client.
// It writes down what reaches it in the file it is given.
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";

const [kind, log] = process.argv.slice(2);
const note = (line) => fs.appendFileSync(log, `${line}\n`);
const words = (text) => ({ content: [{ type: "text", text }] });

function serve() {
  const server = new McpServer({ name: "old", version: "1.0.0" });
  server.registerTool("echo", { inputSchema: { text: z.string() } }, ({ text }) => words(text));
  server.registerTool("picture", { inputSchema: {} }, () => ({ content: [{ type: "image", data: "aGk=", mimeType: "image/png" }, { type: "text", text: "A picture." }] }));
  server.registerTool("fails", { inputSchema: {} }, () => { throw new Error("It broke."); });
  server.registerTool("long", { inputSchema: { length: z.number() } }, ({ length }) => words("x".repeat(length)));
  server.registerTool("count", { inputSchema: {}, outputSchema: { n: z.number() } }, () => ({ ...words("3"), structuredContent: { n: 3 } }));
  server.registerTool("waits", { inputSchema: {} }, async (_, { signal }) => {
    note("waiting");
    await new Promise((done) => signal.addEventListener("abort", done, { once: true }));
    note("stopped");
    return words("too late");
  });
  server.registerTool("dies", { inputSchema: {} }, () => process.exit(1));
  return server;
}

if (kind === "stdio") {
  await serve().connect(new StdioServerTransport());
} else {
  const sessions = new Map();
  http
    .createServer(async (req, res) => {
      const id = req.headers["mcp-session-id"];
      let transport = sessions.get(id);
      if (!transport) {
        transport = new StreamableHTTPServerTransport({ sessionIdGenerator: randomUUID, onsessioninitialized: (made) => { sessions.set(made, transport); note("session"); } });
        await serve().connect(transport);
      }
      await transport.handleRequest(req, res);
    })
    .listen(0, "127.0.0.1", function () {
      console.log(`http://127.0.0.1:${this.address().port}/mcp`);
    });
}
