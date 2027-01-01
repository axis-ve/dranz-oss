import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, it } from "vitest";

const require = createRequire(import.meta.url);
/** The esbuild that vitest's own vite brings. */
const { build } = createRequire(createRequire(require.resolve("vitest/package.json")).resolve("vite"))("esbuild") as typeof import("esbuild");
const dir = mkdtempSync(join(tmpdir(), "dranz-one-file-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** Desktop apps pack their server into one file. A package that looks up its own files while it runs then stops the app at its first line. */
it("starts when an app packs the server into one file", async () => {
  const outfile = join(dir, "server.mjs");
  await build({
    stdin: {
      contents: 'import { createAgentServer } from "dranz/server"; import * as handoff from "dranz/handoff"; import * as providers from "dranz/providers"; console.log(typeof createAgentServer, Object.keys(handoff).length > 0, Object.keys(providers).length > 0);',
      resolveDir: join(import.meta.dirname, ".."),
    },
    outfile, bundle: true, platform: "node", format: "esm", target: "node22", logLevel: "silent",
    // What an app keeps beside the file: programs for the machine, and what it does not use.
    external: ["node:*", "node-pty", "electron", "@anthropic-ai/claude-agent-sdk"],
    banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
  });
  expect(execFileSync(process.execPath, [outfile], { cwd: dir, encoding: "utf8" }).trim()).toBe("function true true");
}, 30_000);
