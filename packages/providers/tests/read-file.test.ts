import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { executeLocalTool, type ToolExecutionContext } from "../src/index.js";

let projectPath: string;
const LINES = 60_000;
beforeAll(() => {
  projectPath = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "dranz-read-")));
  fs.writeFileSync(path.join(projectPath, "app.log"), Array.from({ length: LINES }, (_, i) => `${i + 1} ${"é".repeat(40)}`).join("\n"));
  fs.writeFileSync(path.join(projectPath, "small.txt"), "one\r\ntwo\r\n");
  fs.writeFileSync(path.join(projectPath, "one-line.js"), `${"é".repeat(40_000)}\nlast`);
});
afterAll(() => fs.rmSync(projectPath, { recursive: true, force: true }));

const read = async (args: Record<string, unknown>, more: Partial<ToolExecutionContext> = {}) => {
  const ctx: ToolExecutionContext = { threadId: "t", projectPath, branch: "main", provider: "venice", permissionMode: "scoped_auto", ...more };
  return JSON.parse((await executeLocalTool(ctx, "c", "read_file", args)).output) as Record<string, unknown> & { content: string };
};

describe("read_file", () => {
  it("reads a part of a file of several megabytes by its line numbers", async () => {
    expect(fs.statSync(path.join(projectPath, "app.log")).size).toBeGreaterThan(4 * 1024 * 1024);
    const middle = await read({ path: "app.log", startLine: 40_000, endLine: 40_002 });
    expect(middle).toMatchObject({ ok: true, startLine: 40_000, endLine: 40_002, totalLines: LINES, truncated: true });
    expect(middle.content.split("\n").map((line) => line.split(" ")[0])).toEqual(["40000", "40001", "40002"]);
    expect(await read({ path: "app.log", startLine: LINES - 1 })).toMatchObject({ endLine: LINES, truncated: false, content: expect.stringMatching(new RegExp(`^${LINES - 1} é+\\n${LINES} é{40}$`)) });
    expect(await read({ path: "app.log", startLine: LINES + 5 })).toMatchObject({ ok: true, content: "", totalLines: LINES });
    // Without line numbers it is the first page. The next one starts where this one stopped.
    const first = await read({ path: "app.log" });
    expect(first).toMatchObject({ startLine: 1, truncated: true });
    expect(first.content.split("\n")).toHaveLength(first.endLine as number);
    // The same for a file that a person was asked about.
    const asked = await read({ path: "app.log", startLine: 3, endLine: 3 }, { permissionMode: "ask", callbacks: { onPermissionRequest: async () => ({ decision: "allow" }) } });
    expect(asked.content).toMatch(/^3 é+$/);
  });

  it("still reads small files as they are", async () => {
    expect(await read({ path: "small.txt" })).toMatchObject({ startLine: 1, endLine: 3, totalLines: 3, truncated: false, content: "one\ntwo\n" });
    expect(await read({ path: "small.txt", startLine: 2, endLine: 2 })).toMatchObject({ endLine: 2, truncated: true, content: "two" });
    const long = await read({ path: "one-line.js" });
    expect(long).toMatchObject({ endLine: 1, totalLines: 2, truncated: true, content: expect.stringMatching(/^é+$/) });
  });

  // Windows would write the empty part out.
  it.skipIf(process.platform === "win32")("does not load a file of gigabytes to show three lines of it", async () => {
    const file = path.join(projectPath, "huge.log");
    fs.writeFileSync(file, "one\ntwo\nthree\nfour\n");
    fs.truncateSync(file, 5 * 1024 ** 3);
    const before = process.memoryUsage().rss;
    expect(await read({ path: "huge.log", startLine: 1, endLine: 3 })).toMatchObject({ ok: true, content: "one\ntwo\nthree", truncated: true });
    expect(process.memoryUsage().rss - before).toBeLessThan(200 * 1024 * 1024);
  });
});

describe("search_files", () => {
  const search = async (dir: string, args: Record<string, unknown>) =>
    JSON.parse((await executeLocalTool({ threadId: "t", projectPath: dir, branch: "main", provider: "venice", permissionMode: "scoped_auto" }, "c", "search_files", args)).output) as Record<string, unknown> & { matches: unknown[] };

  it("says when there is more than it shows, and how many files were too large to look in", async () => {
    const dir = path.join(projectPath, "search");
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, "a.ts"), Array.from({ length: 40 }, (_, i) => `oldName(${i})`).join("\n"));
    expect(await search(dir, { query: "oldName" })).toMatchObject({ count: 40, truncated: false, skippedFiles: 0 });
    fs.writeFileSync(path.join(dir, "b.ts"), "oldName(40)\n");
    expect(await search(dir, { query: "oldName" })).toMatchObject({ count: 40, truncated: true });
    fs.writeFileSync(path.join(dir, "data.json"), `${" ".repeat(600 * 1024)}newName`);
    // A picture of that size has nothing to find.
    fs.writeFileSync(path.join(dir, "photo.png"), Buffer.alloc(600 * 1024));
    expect(await search(dir, { query: "newName" })).toMatchObject({ count: 0, truncated: false, skippedFiles: 1, skippedBecause: expect.stringContaining("512 KB") });
  });
});
