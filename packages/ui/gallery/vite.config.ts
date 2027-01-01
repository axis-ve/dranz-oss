import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

/** Every component in every state, from src, for looking and for the accessibility check. `pnpm gallery`. */
export default defineConfig({
  root: import.meta.dirname,
  plugins: [react(), tailwindcss()],
  server: { port: 49200, strictPort: true, host: "127.0.0.1" },
});
