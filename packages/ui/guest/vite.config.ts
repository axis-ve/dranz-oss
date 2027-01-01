import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

/** A site that is not ours, without the kit and with it. `pnpm --filter @dranz-oss/ui guest`. */
export default defineConfig({
  root: import.meta.dirname,
  plugins: [react(), tailwindcss()],
  server: { port: 49210, strictPort: true, host: "127.0.0.1" },
});
