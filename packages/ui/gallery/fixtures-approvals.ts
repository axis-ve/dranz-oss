import type { ApprovalRequest } from "@dranz-oss/protocol";

const base = {
  threadId: "t",
  projectPath: "/Users/sam/code/shop",
  branch: "fix/session-order",
  options: [
    { id: "once", label: "Allow once", kind: "allow_once" as const },
    { id: "branch", label: "Allow on branch", kind: "allow_always" as const },
  ],
};
const json = (value: object) => JSON.stringify(value, null, 2);

export const APPROVALS: ApprovalRequest[] = [
  {
    ...base,
    id: "edit",
    provider: "claude",
    toolName: "Edit",
    title: "Edit packages/server/src/authentication/session.ts",
    reason: "Edits files in this folder",
    risk: "low",
    detail: json({
      file_path: "/Users/sam/code/shop/packages/server/src/authentication/middleware/session-verification.ts",
      old_string: "export function session(req: Request) {\n  const user = read(req);\n  verify(req);\n  return user;\n}",
      new_string: "export function session(req: Request) {\n  verify(req);\n  const user = read(req);\n  return user;\n}",
    }),
  },
  { ...base, id: "write", provider: "claude", toolName: "Write", title: "Write notes.md", risk: "medium", detail: `${json({ file_path: "/Users/sam/code/shop/notes.md", content: "# Notes\n\nA line that is long enough to need the sideways scroll on a phone, which is most of them.\n".repeat(12) })}`.slice(0, 900) + "\n[truncated]" },
  { ...base, id: "codex", provider: "codex", toolName: "edit_file", title: "Edit a.ts, new.ts", risk: "medium", detail: "update /Users/sam/code/shop/src/a.ts\n@@ -10,3 +10,3 @@ function a()\n const x = 1;\n-return x;\n+return x + 1;\n }\nadd /Users/sam/code/shop/src/new.ts\nexport const one = 1;\n" },
  { ...base, id: "mcp", provider: "claude", toolName: "mcp__linear__create_issue", title: "mcp__linear__create_issue", risk: "high", options: base.options.slice(0, 1), detail: json({ title: "Expired sessions pass", teamId: "ENG", labels: ["bug", "auth"], description: "The check reads the cookie first.\nThen it verifies it.", urgent: true, parent: { id: 7 } }) },
  { ...base, id: "cmd", provider: "claude", toolName: "Bash", title: "Run git push --force", reason: "This rewrites history on the remote and cannot be undone", risk: "critical", detail: "git push --force origin main" },
];
