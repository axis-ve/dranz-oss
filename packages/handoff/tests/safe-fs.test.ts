import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readRegularFileInside, writeRegularFileInside } from "../src/entries/permissions.js";

let top: string, project: string;
beforeEach(() => {
  top = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "dranz-fs-")));
  project = path.join(top, "project");
  fs.mkdirSync(path.join(project, "docs"), { recursive: true });
  fs.mkdirSync(path.join(top, "other"));
  fs.writeFileSync(path.join(project, "docs", "rules.md"), "RULES");
  fs.writeFileSync(path.join(top, "other", "rules.md"), "PRIVATE");
  fs.writeFileSync(path.join(project, ".env"), "PRIVATE");
});
afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(top, { recursive: true, force: true });
});
const read = (file: string) => readRegularFileInside(project, path.join(project, file)).toString("utf8");

// Windows needs extra rights to link a file.
describe.skipIf(process.platform === "win32")("reading a file of the project", () => {
  it("follows a link that ends inside the project, and no other", () => {
    fs.symlinkSync("docs/rules.md", path.join(project, "AGENTS.md"));
    fs.symlinkSync("AGENTS.md", path.join(project, "CLAUDE.md"));
    fs.symlinkSync("docs", path.join(project, "linked"));
    for (const file of ["AGENTS.md", "CLAUDE.md", "linked/rules.md"]) expect(read(file), file).toBe("RULES");

    fs.symlinkSync("../other/rules.md", path.join(project, "out.md"));
    fs.symlinkSync("../other", path.join(project, "out"));
    fs.symlinkSync(".env", path.join(project, "notes.md"));
    for (const file of ["out.md", "out/rules.md", "notes.md"]) expect(() => read(file), file).toThrow();
    expect(() => writeRegularFileInside(project, path.join(project, "CLAUDE.md"), "x")).toThrow(/link/i);
    expect(read("docs/rules.md")).toBe("RULES");
  });

  it("does not hand over another file when a folder becomes a link just before it is opened", () => {
    const docs = path.join(project, "docs"), aside = path.join(project, "aside");
    const open = fs.openSync;
    vi.spyOn(fs, "openSync").mockImplementation((...args) => {
      fs.renameSync(docs, aside);
      fs.symlinkSync("../other", docs);
      try {
        return open(...args);
      } finally {
        fs.rmSync(docs);
        fs.renameSync(aside, docs);
      }
    });
    expect(() => read("docs/rules.md")).toThrow();
  });
});
