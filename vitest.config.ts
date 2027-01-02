import os from "node:os";
import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    setupFiles: ["packages/handoff/tests/setup.ts"],
    include: ["packages/*/tests/**/*.test.ts", "packages/*/tests/**/*.test.tsx", "examples/tests/**/*.test.ts"],
    // Windows takes about a tenth of a second to start Git, fifteen times as long as a Mac, and some tests start it 400 times.
    testTimeout: process.platform === "win32" ? 120_000 : 20_000,
    ...(process.platform === "win32" ? { hookTimeout: 60_000 } : {}),
    // What the kit keeps in the home folder goes to the temporary folder, so tests leave nothing behind.
    env: { DRANZ_HOME: path.join(os.tmpdir(), "dranz-tests-home"), DRANZ_CACHE_DIR: path.join(os.tmpdir(), "dranz-tests-cache") },
  },
});
