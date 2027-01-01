import { OllamaAdapter } from "dranz/ollama";
import { createAgentServer, serve } from "dranz/server";
import { createWhisperCpp } from "dranz/speech";
import { VeniceAdapter } from "dranz/venice";

const agent = createAgentServer({
  providers: [new OllamaAdapter(), new VeniceAdapter()],
  project: process.env.PROJECT ?? ".", // where it works
  routing: "local_first", // stays here, and asks before anything leaves
  speech: createWhisperCpp(), // talk to it, and the sound stays here
  maxPermissionMode: "full_auto", // what the menu may choose
  page: process.argv.includes("--dev")
    ? "http://127.0.0.1:5173" // Vite, see vite.config.ts
    : undefined,
});

await serve(agent, { web: "dist" });
