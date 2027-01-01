import { createAgentServer, serve } from "dranz/server";

const agent = createAgentServer({
  providers: ["claude-code"],
  project: process.env.PROJECT ?? ".", // where it works
  maxPermissionMode: "full_auto", // what the menu may choose
  maxAgents: 3, // how many may share one job
  page: process.argv.includes("--dev")
    ? "http://127.0.0.1:5173" // Vite, see vite.config.ts
    : undefined,
});

await serve(agent, { web: "dist" });
