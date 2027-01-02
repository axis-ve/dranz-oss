# An agent that edits files and runs commands

```ts
import { createAgentServer, serve } from "dranz/server";

const agent = createAgentServer({
  providers: ["claude-code", "codex", "ollama"], // side by side, by name
  project: "./my-project", // where it reads, writes and runs commands
  permissionMode: "ask", // or "scoped_auto" (Auto), "full_auto" (Full access)
  maxPermissionMode: "full_auto", // the most that the page's menu may choose
  sandbox: true, // macOS, and Linux with bubblewrap: commands see little more than the project, without keys
});

await serve(agent, { web: "dist" });
```

- `"ask"` asks before every edit, and every command that does more than read. `askEveryCommand: true` asks before commands such as `ls` too, in this mode and the next.
- `"scoped_auto"` edits by itself, and runs commands by itself in a sandbox. It asks before it deletes work, publishes, pushes or reads keys. Without a sandbox, commands ask.
- `"full_auto"` asks nothing, also outside the folder and without a sandbox. Only what `.dranzpolicy.json` denies or wants a yes for, and deleting the whole project, the home folder or a disk, still stop it. Offer it only for projects the person trusts.

```tsx
import { useAgent } from "dranz/react";
import { DiffView, Message, type MessageData } from "dranz/ui";

export function Replies() {
  const agent = useAgent();
  return agent.messages.map((message) => (
    <Message key={message.id} message={message as MessageData} extra={message.changes ? <DiffView title="Changes" files={message.changes} /> : null} />
  ));
}
```

- `message.changes` holds the diffs of everything a reply changed, by a tool or a command, with or without Git. Files that hold secrets are left out.
- The model's tools are `read_file` (`path`), `list_files`, `search_files` (`query`), `write_file` (`path`, `content`), `edit_file` (`path`, `target`, `replacement`) and `run_shell` (`command`).
- Reading a secret, such as `.env` or a key, asks first, and searches skip them. A yes lets it read that file once. With `"full_auto"` it reads them without asking.
- Before a change the person sees what it replaces. A reply that was stopped or failed still shows what it had changed.
- The keys you give to `providers` are left out of the environment of commands.
- `AskDock` shows "Allow once", "Allow on main" and "Deny". `useGrants()` lists what was allowed for good (`grants`) and takes it back (`revoke(id)`).
- `npm run try` starts a new app with a pretend model from `try.ts`. Type `change`, `run`, `secret` or anything else.
