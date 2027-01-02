import { realpathSync } from "node:fs";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// This folder, as Vite's patterns want it. Vite uses its real name, and a folder can be opened by another: C:\Users\ANNA~1.
const here = [
  import.meta.dirname,
  realpathSync.native(import.meta.dirname),
].map((folder) =>
  folder.replaceAll("\\", "/").replace(/[^\w/:.-]/g, "?"),
);

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    host: "127.0.0.1",
    port: 5173, // server.ts names it in the link it prints
    strictPort: true,
    proxy: { "/api": `http://127.0.0.1:${process.env.PORT ?? 4321}` },
    // Vite gives every file in this folder to any program that asks. What the app saves is only for those with the key, so
    // it goes through the server alone. When you save somewhere else, name that place here too.
    cors: false,
    fs: {
      deny: [
        ".env",
        ".env.*",
        "*.{crt,pem}",
        "**/.git/**",
        "**/.dranz/**",
        ...here.map((folder) => `${folder}/data/**`),
        "*.{db,db-wal,db-shm}",
      ],
    },
  },
});
