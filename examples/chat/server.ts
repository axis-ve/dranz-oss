import { createAgentServer, serve } from "dranz/server";

const agent = createAgentServer({
  providers: ["claude-code"],
  tools: false, // no files, no commands
  page: process.argv.includes("--dev")
    ? "http://127.0.0.1:5173" // Vite, see vite.config.ts
    : undefined,
});

await serve(agent, { web: "dist" });
