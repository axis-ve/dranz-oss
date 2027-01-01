import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { VERSION } from "@dranz-oss/protocol";
import { expect, it } from "vitest";
import { McpToolBridge } from "../src/index.js";

it("finds every tool of a server that lists them in pages", async () => {
  const bridge = await McpToolBridge.connect([{ name: "paged", command: process.execPath, args: [fileURLToPath(new URL("./fixtures/paged-mcp-server.mjs", import.meta.url))] }]);
  try {
    expect(bridge.listOpenAiTools().map((t) => t.function.name)).toEqual(["mcp__paged__one", "mcp__paged__two", "mcp__paged__three"]);
    expect(await bridge.callTool("mcp__paged__three", {})).toMatchObject({ ok: true, output: "three" });
  } finally {
    await bridge.close();
  }
});

it("reports the version the packages are released with", () => {
  for (const pkg of ["protocol", "handoff", "providers", "mcp"]) {
    expect(JSON.parse(fs.readFileSync(new URL(`../../${pkg}/package.json`, import.meta.url), "utf8")).version).toBe(VERSION);
  }
});
