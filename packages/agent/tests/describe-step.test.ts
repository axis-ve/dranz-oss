import { expect, it } from "vitest";
import { describeStep } from "../src/server/describe-step.js";

it.each([
  ["Bash", { command: "npm test\nnpm run build" }, "npm test npm run build"],
  ["edit_file", { changes: [{ path: "/work/src/a.ts" }, { path: "/work/b.ts" }] }, "src/a.ts, b.ts"],
  ["Read", { file_path: "/work/src/a.ts" }, "src/a.ts"],
  ["Read", { file_path: "/etc/hosts" }, "/etc/hosts"],
  ["Grep", { pattern: "TODO", path: "/work" }, "TODO"],
  ["mcp__linear__list", {}, undefined],
])("%s", (name, input, detail) => {
  expect(describeStep(name, input, "/work")).toEqual({ name, ...(detail ? { detail } : {}) });
});
