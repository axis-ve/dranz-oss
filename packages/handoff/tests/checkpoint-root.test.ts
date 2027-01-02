import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { createGitCheckpoint, revertGitCheckpoint } from "../src/checkpoints.js";

// Git for Windows gives the folder as `C:/work/app`, and Node as `C:\work\app`. Here it is another spelling of the same kind.
vi.mock("../src/safe-git.js", async (original) => {
  const real = await original<typeof import("../src/safe-git.js")>();
  const respell = (text: string) => (process.platform === "win32" ? text : text.replace("/", "/./"));
  return {
    ...real,
    safeGit: async (...call: Parameters<typeof real.safeGit>) => {
      const res = await real.safeGit(...call);
      return call[1].includes("--show-toplevel") ? { ...res, stdout: respell(res.stdout) } : res;
    },
  };
});

let repo: string;
afterEach(() => fs.rmSync(repo, { recursive: true, force: true }));

it("takes back a new file at the top of the project, however Git spells the folder", async () => {
  repo = fs.mkdtempSync(path.join(os.tmpdir(), "dranz-root-"));
  execFileSync("git", ["init", "-q"], { cwd: repo });
  fs.writeFileSync(path.join(repo, "a.txt"), "before\n");
  const checkpoint = await createGitCheckpoint(repo, "before");
  fs.writeFileSync(path.join(repo, "a.txt"), "after\n");
  fs.writeFileSync(path.join(repo, "new.txt"), "new\n");
  expect(await revertGitCheckpoint(repo, checkpoint!)).toEqual({ ok: true, revertedFiles: 1, removedFiles: 1 });
  expect(fs.readFileSync(path.join(repo, "a.txt"), "utf8")).toBe("before\n");
  expect(fs.existsSync(path.join(repo, "new.txt"))).toBe(false);
});
