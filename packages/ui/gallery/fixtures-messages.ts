import type { MessageData } from "../src/index.js";

const REPLY = `The session check reads the cookie **before** it is verified, so an old token still passes.

## What changes

- \`verify()\` runs first and throws on a bad signature
- The session is read from the *verified* payload
  - Nested point with [a link](https://example.com)
- [x] Tests cover an expired token
- [ ] Docs

\`\`\`ts
/* A comment
   over two lines */
export function session(req: Request): Session {
  const token = verify(req.cookies.get("sid")); // throws
  return { user: token.sub, expires: token.exp * 1000 };
}
\`\`\`

| File | Lines | Why |
| --- | --- | --- |
| \`src/auth/session.ts\` | 12 | Order of checks |
| \`src/auth/session.test.ts\` | 40 | New cases |

> Nothing outside \`src/auth\` changed.
`;

export const MESSAGES: MessageData[] = [
  { id: "1", role: "user", text: "Why does an expired session still work after a restart?\nLook at src/auth first." },
  {
    id: "2",
    role: "assistant",
    provider: "claude",
    model: "demo-model",
    modelLabel: "Demo model",
    note: "$0.02",
    text: REPLY,
    steps: [
      { id: "a", name: "Grep", status: "completed", detail: "verify\\(", output: "src/auth/session.ts:14\nsrc/auth/token.ts:3" },
      { id: "b", name: "Read", status: "completed", detail: "src/auth/session.ts" },
      { id: "c", name: "Bash", status: "failed", detail: "pnpm test auth", output: "FAIL src/auth/session.test.ts\n  expired token is refused\n  expected 401, got 200" },
      { id: "d", name: "Edit", status: "completed", detail: "packages/server/src/authentication/middleware/session-verification.ts" },
      { id: "e", name: "mcp__linear__create_issue", status: "completed", detail: "Expired sessions pass" },
      { id: "f", name: "Bash", status: "completed", detail: "pnpm test auth", output: "14 passed" },
    ],
  },
  {
    id: "3",
    role: "user",
    text: "Here is the screen people see.",
    attachments: [
      { id: "img", label: "login.png", mimeType: "image/svg+xml", url: "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='288' height='160'%3E%3Crect width='100%25' height='100%25' fill='%23888'/%3E%3C/svg%3E" },
      { id: "log", label: "a-very-long-server-log-file-name-from-the-build-machine-2026-12-28.log", mimeType: "text/plain" },
    ],
  },
  { id: "p0", role: "user", text: "Fix it." },
  { id: "p1", role: "assistant", provider: "claude", model: "demo-model", part: "first", text: "I will read the check first." },
  { id: "p2", role: "assistant", provider: "claude", part: "middle", text: "", steps: [{ id: "h", name: "Read", status: "completed", detail: "src/auth/session.ts", output: "export function session() {}" }] },
  { id: "p3", role: "assistant", provider: "claude", part: "middle", text: "It reads the user before it checks the token, so I am swapping the two." },
  { id: "p4", role: "assistant", provider: "claude", part: "middle", text: "", steps: [{ id: "i", name: "Edit", status: "completed", detail: "src/auth/session.ts" }] },
  { id: "p5", role: "assistant", provider: "claude", part: "last", text: "Fixed. An expired session is refused now." },
  { id: "4", role: "assistant", provider: "ollama", model: "demo-local", text: "", status: "failed", error: "Ollama stopped answering. Start it again and send the message once more." },
  { id: "5", role: "assistant", provider: "codex", model: "demo-model", text: "I started on the docs and", status: "stopped" },
  { id: "6", role: "assistant", provider: "venice", model: "demo-model", text: "", status: "running", steps: [{ id: "g", name: "Read", status: "running", detail: "README.md" }] },
];

export const manyMessages = (count: number): MessageData[] =>
  Array.from({ length: count }, (_, i) => ({ ...MESSAGES[i % 3]!, id: `m${i}`, text: i % 3 === 1 ? `**${i}.** ${REPLY}` : `Message ${i}` }));
