import realPath from "node:path";
import { describe, expect, it, vi } from "vitest";
import { codexItemResult } from "../src/adapters/codex-items.js";
import { pathInProject } from "../src/copy-paths.js";
import { PermissionGate } from "../src/permission-gate.js";

// Paths as Windows has them, also when this runs on another system.
vi.mock("node:path", async (original) => {
  const { win32 } = (await original<{ default: typeof realPath }>()).default;
  return { ...win32, default: win32 };
});

const project = "C:\\work\\app";

describe("paths on Windows that are shown or go into a diff", () => {
  it("are written from the project on, with the slashes that Git uses", () => {
    expect(pathInProject("C:\\work\\app\\src\\a.ts", project)).toBe("src/a.ts");
    expect(pathInProject("c:/work/app/src/a.ts", project)).toBe("src/a.ts");
    for (const outside of ["C:\\work\\app-2\\a.ts", "D:\\a.ts", "\\\\server\\share\\a.ts"]) expect(pathInProject(outside, project)).toBe(outside);
  });

  it("make a diff that a program can read", () => {
    const changes = [
      { path: "C:\\work\\app\\src\\a.ts", kind: { type: "update" }, diff: "@@ -1 +1 @@\n-old\n+new" },
      { path: "C:\\work\\app\\src\\new.ts", kind: { type: "add" }, diff: "one\n" },
    ];
    expect(codexItemResult({ type: "fileChange", status: "completed", changes }, project).output.split("\n")).toEqual([
      "--- a/src/a.ts", "+++ b/src/a.ts", "@@ -1 +1 @@", "-old", "+new", "--- /dev/null", "+++ b/src/new.ts", "@@ -0,0 +1,1 @@", "+one",
    ]);
  });

  it("read the same in the title and the target of a question", async () => {
    const asked: Array<{ title: string; target?: string }> = [];
    await new PermissionGate({
      threadId: "t", projectPath: project, branch: "main", provider: "codex", permissionMode: "ask",
      callbacks: { onPermissionRequest: async ({ title, target }) => (asked.push({ title, target }), { approved: false }) },
    }).authorize({ toolName: "edit_file", targetPaths: ["C:\\work\\app\\src\\a.ts"], title: `Edit ${pathInProject("C:\\work\\app\\src\\a.ts", project)}` });
    expect(asked).toEqual([{ title: "Edit src/a.ts", target: "src/a.ts" }]);
  });
});
