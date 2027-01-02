import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { stoppedAtFile } from "../src/computer.js";

const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "dranz-stopped-")));
const project = path.join(base, "project"), other = path.join(base, "other");
for (const dir of [project, other]) fs.mkdirSync(dir);
afterAll(() => fs.rmSync(base, { recursive: true, force: true }));

describe.skipIf(process.platform === "win32")("whether the sandbox stopped a command at a file", () => {
  it("knows it on Linux too, where a folder outside the project is not there", () => {
    for (const said of [`Error: ENOENT: no such file or directory, open '${other}/a.txt'`, `/bin/bash: line 1: ${other}/a.txt: No such file or directory`, "touch: cannot touch 'x': Read-only file system"])
      expect(stoppedAtFile(said, "bwrap", project), said).toBe(true);
  });

  it("does not take a wrong name for it", () => {
    for (const said of [`cat: ${project}/nope.txt: No such file or directory`, `cat: ${base}/nowhere/a.txt: No such file or directory`, "cat: nope.txt: No such file or directory", "cat: /usr/nope: No such file or directory", "cat: /tmp/nope: No such file or directory"])
      expect(stoppedAtFile(said, "bwrap", project), said).toBe(false);
    expect(stoppedAtFile(`cat: ${other}/a.txt: No such file or directory`, "seatbelt", project)).toBe(false);
  });
});
