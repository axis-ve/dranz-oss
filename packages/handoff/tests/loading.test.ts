import { execFileSync } from "node:child_process";
import path from "node:path";
import { build } from "esbuild";
import { expect, it } from "vitest";

const entry = path.join(import.meta.dirname, "../dist/entries/permissions.js");
const use = `gate.gateReady.then((ready) => {
  const ask = (command) => gate.evaluatePermission({ mode: "ask", privacyTier: "any_cloud", projectPath: "/tmp", branch: "main", toolName: "Bash", shell: "posix", grants: [], repoPolicy: null, command }).decision;
  console.log(ready, ask("git status"), ask("ls . ; rm -rf src"));
});`;
const node = (code: string) => execFileSync(process.execPath, ["--input-type=commonjs", "-e", code], { encoding: "utf8" }).trim();

it("loads with require()", () => {
  expect(node(`const gate = require(${JSON.stringify(entry)}); ${use}`)).toBe("true allow ask");
});

it("works inside a CommonJS bundle", async () => {
  const { outputFiles } = await build({ stdin: { contents: `import * as gate from ${JSON.stringify(entry)}; ${use}`, resolveDir: import.meta.dirname }, bundle: true, platform: "node", format: "cjs", write: false, logLevel: "silent" });
  expect(execFileSync(process.execPath, ["-"], { input: outputFiles[0]!.text, encoding: "utf8" }).trim()).toBe("true allow ask");
});
