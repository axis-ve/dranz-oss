# dranz/mcp

An MCP server that lets agents hand work to each other and share decisions, files and memory. Use it from Claude Code, Codex, Cursor or any other MCP client.

This folder is part of the `dranz` package, and `dranz-mcp` is the program in it.

## Start it from an MCP client

```json
{
  "mcpServers": {
    "dranz": { "command": "npx", "args": ["-y", "--package", "dranz", "dranz-mcp"] }
  }
}
```

To let agents give work to Claude Code, add `"--package", "@anthropic-ai/claude-agent-sdk"` before `"dranz-mcp"`.

It keeps its data in `~/.dranz-oss`. Set `DRANZ_DATA_DIR` to use another folder. Without a `threadId` the tools work in a thread of the server's own, one for each project folder, which it starts on first use. Agents may edit files of the project there. Nobody can answer a question, so everything that needs a person is refused with words that say what to do. A thread that a person set to ask first stays that way.

Start it in a project's folder, or name that folder in `DRANZ_MCP_CWD`. It opens the threads of that folder only. Started in your home folder or in `/`, where every project is, it opens no thread but its own.

## Serve it from your own app

```bash
npm install dranz
```

```ts
import { ArtifactStore, DranzStore } from "dranz/handoff";
import { createDranzMcpServer, startLoopbackMcpBridge } from "dranz/mcp";
import { ProviderRegistry, TeamOrchestrator } from "dranz/providers/orchestrator";

const store = new DranzStore("./dranz-data/dranz.db");
const artifacts = new ArtifactStore("./dranz-data");
const orchestrator = new TeamOrchestrator({ store, registry: new ProviderRegistry() });

// It listens on 127.0.0.1 only, and every request needs the token.
const bridge = await startLoopbackMcpBridge(() => createDranzMcpServer({ store, artifacts, orchestrator }));
console.log(bridge.url, `Authorization: Bearer ${bridge.token}`);

await bridge.close();
store.close();
```

Register adapters on the `ProviderRegistry` to let agents delegate and hand over.

Two options of `createDranzMcpServer` are about notes. `reader` says which model is behind the client. Without it, notes that stay on this computer are left out. `askAboutRule` puts a rule that an agent wants to save to the person. Without it, the rule is saved as a suggestion.

`kitGuide` takes a text and adds one more tool, `dranz_kit_guide`, that returns it.

## Tools

| Tool | What it does |
| --- | --- |
| `dranz_delegate` | Give another agent a task and get its answer |
| `dranz_handoff` | Move the thread to another agent |
| `dranz_attach_artifact` | Add a file. It goes through the permission gate |
| `dranz_record_decision` | Pin something the thread has settled |
| `dranz_read_ledger` | Read the thread's record and the state of its checkout |
| `dranz_search_conversation` | Find what was said earlier in the thread, word for word |
| `dranz_quarantine_turn` | Set a mistaken turn aside, so that later turns and handoffs leave it out |
| `dranz_remember_preference` | Save a note |
| `dranz_recall_memory` | Find notes |
| `dranz_list_memories` | List notes |
| `dranz_forget_memory` | Remove a note. Rules the user set or said yes to stay |
| `dranz_memory_graph` | Read a note with its links to other notes |
| `dranz_memory_health` | Counts of notes in use, set aside and out of date |

MIT
