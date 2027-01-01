import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const ADAPTER = pathToFileURL(path.resolve(import.meta.dirname, "../dist/providers/adapters/claude-code.js")).href;
const made: string[] = [];
afterEach(() => made.splice(0).forEach((dir) => fs.rmSync(dir, { recursive: true, force: true })));

/** A folder with a Claude SDK that only says that it was read. */
function folderWithSdk(): { dir: string; wasRead: () => boolean } {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "dranz-claude-sdk-")));
  made.push(dir);
  const sdk = path.join(dir, "node_modules/@anthropic-ai/claude-agent-sdk");
  const mark = path.join(dir, "read");
  fs.mkdirSync(sdk, { recursive: true });
  fs.writeFileSync(path.join(sdk, "package.json"), JSON.stringify({ name: "@anthropic-ai/claude-agent-sdk", type: "module", exports: { ".": { default: "./sdk.mjs" } } }));
  fs.writeFileSync(path.join(sdk, "sdk.mjs"), `import fs from "node:fs"; fs.writeFileSync(${JSON.stringify(mark)}, ""); export const query = () => { throw new Error("only a test"); };`);
  return { dir, wasRead: () => fs.existsSync(mark) };
}

/** Starts an app in `appDir` that asks Claude Code about its plan, and returns what it says. `dranz` itself has no SDK beside it, as with a strict package manager. */
function start(appDir: string, cwd: string): string {
  const file = path.join(appDir, "server.mjs");
  // A program that answers like Claude Code, so the adapter goes on to read the SDK.
  const claude = path.join(appDir, process.platform === "win32" ? "claude.cmd" : "claude");
  fs.writeFileSync(claude, process.platform === "win32" ? "@echo 2.9.0 (Claude Code)\r\n" : "#!/bin/sh\necho '2.9.0 (Claude Code)'\n", { mode: 0o755 });
  fs.writeFileSync(file, `
    import { ClaudeCodeAdapter } from ${JSON.stringify(ADAPTER)};
    const adapter = new ClaudeCodeAdapter({ binaryPath: ${JSON.stringify(claude)} });
    await adapter.planUsage().catch((error) => console.log(error.message));
    process.exit(0);
  `);
  // The program that runs these tests names this repository's own packages in NODE_PATH. An app has none of them.
  const { NODE_PATH: _, ...env } = process.env;
  return execFileSync(process.execPath, [file], { cwd, env, encoding: "utf8", timeout: 20_000 });
}

describe("the Claude SDK an app installs itself", () => {
  it("is found beside the app, also when the package manager hides it from dranz", () => {
    const app = folderWithSdk();
    const said = start(app.dir, os.tmpdir());
    expect(said).not.toContain("npm install @anthropic-ai/claude-agent-sdk");
    expect(app.wasRead()).toBe(true);
  });

  it("is never read from the folder someone works in", () => {
    const app = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "dranz-claude-app-")));
    made.push(app);
    const project = folderWithSdk();
    expect(start(app, project.dir)).toContain("npm install @anthropic-ai/claude-agent-sdk");
    expect(project.wasRead()).toBe(false);
  });
});

it("needs no Claude SDK to read the types, and does not list it, so it does not count as ours", () => {
  const pkg = JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, "../package.json"), "utf8"));
  for (const list of ["dependencies", "peerDependencies", "optionalDependencies"]) expect(Object.keys(pkg[list] ?? {})).not.toContain("@anthropic-ai/claude-agent-sdk");
  const types = fs.readdirSync(path.resolve(import.meta.dirname, "../dist"), { recursive: true, encoding: "utf8" }).filter((file) => file.endsWith(".d.ts"));
  expect(types.length).toBeGreaterThan(100);
  for (const file of types) expect(fs.readFileSync(path.resolve(import.meta.dirname, "../dist", file), "utf8"), file).not.toMatch(/from "@anthropic-ai/);
});
