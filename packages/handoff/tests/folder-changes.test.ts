import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { watchFolder } from "../src/folder-changes.js";

let folder: string;
const write = (name: string, text: string) => {
  fs.mkdirSync(path.dirname(path.join(folder, name)), { recursive: true });
  fs.writeFileSync(path.join(folder, name), text);
};
const copies = () => fs.readdirSync(os.tmpdir()).filter((name) => name.startsWith("dranz-changes-"));

beforeEach(() => { folder = fs.mkdtempSync(path.join(os.tmpdir(), "plain-folder-")); });
afterEach(() => fs.rmSync(folder, { recursive: true, force: true }));

describe("changes in a folder without Git", () => {
  it("shows what was changed, added and deleted, and adds nothing to the folder", async () => {
    write("notes.txt", "red fox\n");
    write("old.txt", "gone soon\n");
    const watched = (await watchFolder(folder))!;
    write("notes.txt", "blue whale\n");
    write("deep/new file.txt", "hello\n");
    fs.rmSync(path.join(folder, "old.txt"));
    const { files } = await watched.changes();
    expect(files.map((f) => [f.path, f.status]).sort()).toEqual([["deep/new file.txt", "added"], ["notes.txt", "modified"], ["old.txt", "deleted"]]);
    expect(files.find((f) => f.path === "notes.txt")!.patch).toMatch(/-red fox[\s\S]*\+blue whale/);
    watched.close();
    expect(fs.readdirSync(folder).sort()).toEqual(["deep", "notes.txt"]);
  });

  it("never copies or shows a file that holds secrets", async () => {
    write(".env", "KEY=one\n");
    const watched = (await watchFolder(folder))!;
    write(".env", "KEY=two\n");
    write("sub/.env.local", "KEY=three\n");
    write("server.key", "private\n");
    expect((await watched.changes()).files).toEqual([]);
    watched.close();
  });

  it("deletes its copy", async () => {
    // A place of its own: other tests use the shared one at the same time.
    const own = fs.mkdtempSync(path.join(os.tmpdir(), "own-tmp-"));
    vi.stubEnv("TMPDIR", own).stubEnv("TEMP", own);
    try {
      const watched = (await watchFolder(folder))!;
      expect(copies()).toHaveLength(1);
      watched.close();
      expect(copies()).toEqual([]);
    } finally {
      vi.unstubAllEnvs();
      fs.rmSync(own, { recursive: true, force: true });
    }
  });

  it("leaves a very large folder alone", async () => {
    for (let i = 0; i < 5_001; i++) fs.writeFileSync(path.join(folder, `${i}.txt`), "");
    expect(await watchFolder(folder)).toBeNull();
  });
});
