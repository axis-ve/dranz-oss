import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const read = (pkg: string) => JSON.parse(fs.readFileSync(new URL(`../../${pkg}/package.json`, import.meta.url), "utf8")) as { exports: Record<string, unknown> };
const entries = ["protocol", "handoff", "providers", "mcp"].flatMap((pkg) =>
  Object.keys(read(pkg).exports).filter((e) => !e.endsWith(".json")).map((e) => `@dranz-oss/${pkg}${e.slice(1)}`),
);

/** Every module Node loads for one import, and what it prints meanwhile. */
function load(entry: string) {
  const script = `
    import { registerHooks } from "node:module";
    const seen = [];
    registerHooks({ load(url, ctx, next) { seen.push(url); return next(url, ctx); } });
    const names = Object.keys(await import(${JSON.stringify(entry)}));
    console.log(JSON.stringify({ seen, names }));`;
  const out = execFileSync(process.execPath, ["--input-type=module", "-e", script], { cwd: fileURLToPath(new URL("../../mcp", import.meta.url)), encoding: "utf8" });
  return JSON.parse(out) as { seen: string[]; names: string[] };
}

const ADAPTERS: Record<string, { file: string; name: string; uses?: string }> = {
  "claude-code": { file: "claude-code", name: "ClaudeCodeAdapter" },
  codex: { file: "codex-app-server", name: "CodexAppServerAdapter" },
  antigravity: { file: "agy-acp", name: "AntigravityAcpAdapter", uses: "@agentclientprotocol" },
  acp: { file: "acp", name: "AcpAdapter", uses: "@agentclientprotocol" },
  ollama: { file: "ollama", name: "OllamaAdapter", uses: "@ai-sdk" },
  lmstudio: { file: "lmstudio", name: "LmStudioAdapter", uses: "@ai-sdk" },
  venice: { file: "venice", name: "VeniceAdapter", uses: "@ai-sdk" },
  "openai-compatible": { file: "openai-compat", name: "OpenAiCompatibleAdapter", uses: "@ai-sdk" },
};

describe("package entries", () => {
  it.each(entries)("%s loads and exports something", (entry) => expect(load(entry).names.length).toBeGreaterThan(0));

  it.each(Object.entries(ADAPTERS))("%s loads itself and nothing of the others", (entry, { file, name, uses }) => {
    const { seen, names } = load(`@dranz-oss/providers/${entry}`);
    expect(names).toContain(name);
    const known = new Set(Object.values(ADAPTERS).map((a) => a.file));
    const adapters = seen.flatMap((url) => /\/dist\/adapters\/([\w-]+)\.js$/.exec(url)?.[1] ?? []).filter((a) => known.has(a));
    // LM Studio and Venice are built on the OpenAI-compatible one; Antigravity is built on the shared ACP one.
    const sharedBases = new Set(["openai-compat", "acp"]);
    expect(adapters.filter((a) => !sharedBases.has(a))).toEqual(sharedBases.has(file) ? [] : [file]);
    for (const sdk of ["@ai-sdk", "@agentclientprotocol", "@modelcontextprotocol"]) {
      expect(seen.some((url) => url.includes(`/node_modules/${sdk}/`)), sdk).toBe(sdk === uses);
    }
    expect(seen.some((url) => url.includes("/node_modules/openai/"))).toBe(false);
    expect(seen).not.toContain("node:sqlite");
  });

  it("the orchestrator loads no adapter and no provider SDK", () => {
    const { seen } = load("@dranz-oss/providers/orchestrator");
    expect(seen.filter((url) => /\/adapters\/|node_modules\/(openai|ai|@ai-sdk|@agentclientprotocol|@modelcontextprotocol)\//.test(url))).toEqual([]);
  });

  it("the gate loads no database", () => expect(load("@dranz-oss/handoff/permissions").seen).not.toContain("node:sqlite"));
});
