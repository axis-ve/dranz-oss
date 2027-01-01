import { expect, it } from "vitest";
import { stepTarget } from "@dranz-oss/protocol";

it.each([
  [{ command: "npm\n  test" }, "npm test"],
  [{ command: ["git", "status"] }, "git status"],
  [{ file_path: "/work/src/a.ts" }, "src/a.ts"],
  [{ path: "/work-2/a.ts" }, "/work-2/a.ts"],
  [{ path: "/work/../etc/hosts" }, "/work/../etc/hosts"],
  [{ pattern: "TODO", path: "/work/src" }, "TODO"],
  [{ changes: [{ path: "/work/a.ts" }, { path: "/work/b.ts" }] }, "a.ts, b.ts"],
  [{ other: 1 }, undefined],
  ["text", undefined],
])("says what %j worked on", (input, target) => {
  expect(stepTarget(input, "/work")).toBe(target);
});
