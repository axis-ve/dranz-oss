import realFs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { readPolicyFile } from "../../handoff/src/policy-file.js";
import { readImageFileSafe } from "../src/copy-paths.js";

// Windows cannot be asked to open a file only when it is no link, so there is no `O_NOFOLLOW`.
vi.mock("node:fs", async (original) => {
  const { default: fs } = await original<{ default: typeof realFs }>();
  const { O_NOFOLLOW: _, O_NONBLOCK: __, ...constants } = fs.constants;
  const windows = { ...fs, constants };
  return { ...windows, default: windows };
});

let dir: string;
beforeEach(() => { dir = realFs.mkdtempSync(path.join(os.tmpdir(), "links-")); });
afterEach(() => realFs.rmSync(dir, { recursive: true, force: true }));

it("does not read a picture through a link", () => {
  realFs.writeFileSync(path.join(dir, "real.png"), "a picture");
  realFs.symlinkSync(path.join(dir, "real.png"), path.join(dir, "link.png"));
  expect(readImageFileSafe(path.join(dir, "real.png")).toString()).toBe("a picture");
  expect(() => readImageFileSafe(path.join(dir, "link.png"))).toThrow(/link/);
});

it("gives the same reason for a linked policy file as elsewhere", () => {
  realFs.writeFileSync(path.join(dir, "rules.json"), "{}");
  realFs.symlinkSync("rules.json", path.join(dir, ".dranzpolicy.json"));
  expect(() => readPolicyFile(dir)).toThrow(/symbolic links are not allowed/);
});
