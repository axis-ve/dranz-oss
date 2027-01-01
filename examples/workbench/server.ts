import { createAgentServer, serve } from "dranz/server";

const agent = createAgentServer({
  providers: ["claude-code", "codex", "ollama", "lmstudio"],
  project: process.env.PROJECT ?? ".", // where they work
  maxPermissionMode: "full_auto", // what the menu may choose
  page: process.argv.includes("--dev")
    ? "http://127.0.0.1:5173" // Vite, see vite.config.ts
    : undefined,
});

await serve(agent, { web: "dist" });
