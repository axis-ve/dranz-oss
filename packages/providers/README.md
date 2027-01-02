# dranz/providers

Run Claude Code, Codex, Antigravity, Grok Build, Ollama, LM Studio, Venice or any OpenAI-compatible model behind one interface. Use one of them alone, or let a thread move between them.

This folder is part of the `dranz` package:

```bash
npm install dranz @anthropic-ai/claude-agent-sdk
```

The second package is for Claude Code. Without Claude Code, leave it out. Claude Code, Codex, Antigravity and Grok Build run through their own command line tools, with the sign-in you already have there.

## One provider

This loads the Claude Code adapter and nothing of the others:

```ts
import { ClaudeCodeAdapter } from "dranz/claude";
import { createModelPin, pickDefaultModel } from "dranz/types";

const claude = new ClaudeCodeAdapter();
const { models, modelsError } = await claude.probe();
const model = pickDefaultModel(models);
if (!model) throw new Error(modelsError ?? "No models listed");

const result = await claude.runTurn(
  {
    threadId: "t1",
    projectId: "p1",
    projectPath: process.cwd(),
    branch: "main",
    pin: createModelPin("claude", model.id),
    prompt: "Say hello in five words or fewer.",
    permissionMode: "ask",
  },
  {
    onDelta: (text) => process.stdout.write(text),
    // Without this, every action that needs approval is refused.
    onPermissionRequest: async (request) => {
      console.log(`Wants to: ${request.toolName}. ${request.reason}`);
      return { approved: false };
    },
  },
);
console.log(`\n${result.outputTokens} tokens, session ${result.sessionId}`);
```

To continue the conversation, pass `sessionId: result.sessionId` in the next request.

## A thread that moves between providers

The store comes from `dranz/handoff`. The orchestrator keeps the history, decisions, usage and notes, and tells each agent what it has not seen, once. An agent that comes back to a session it had before gets only what happened since. After a handoff the thread keeps the goal it began with, and the `goal` you pass goes along as what to do now.

```ts
import { ClaudeCodeAdapter } from "dranz/claude";
import { CodexAppServerAdapter } from "dranz/codex";
import { DranzStore } from "dranz/handoff";
import { ProviderRegistry, TeamOrchestrator } from "dranz/providers/orchestrator";
import { pickDefaultModel } from "dranz/types";

const registry = new ProviderRegistry();
registry.register(new ClaudeCodeAdapter());
registry.register(new CodexAppServerAdapter());
const [claude, codex] = (await registry.probeAll()).map((status) => pickDefaultModel(status.models));
if (!claude || !codex) throw new Error("Sign in to Claude Code and Codex first");

const store = new DranzStore(":memory:"); // or a file name
const team = new TeamOrchestrator({ store, registry });
const project = store.createProject({ name: "demo", path: process.cwd() });
const thread = store.createThread({ projectId: project.id, title: "Colours", activeProvider: "claude", activeModel: claude.id });

await team.sendMessage({ threadId: thread.id, text: "My favourite colour is teal. Reply with OK." });
await team.handoff({ threadId: thread.id, targetProvider: "codex", targetModel: codex.id, goal: "Answer questions about the user's colours." });
const { result } = await team.sendMessage({ threadId: thread.id, text: "What is my favourite colour? One word." });
console.log(result.provider, result.text);
store.close();
```

## Entries

| Import | What you get |
| --- | --- |
| `dranz/claude` | `ClaudeCodeAdapter` |
| `dranz/codex` | `CodexAppServerAdapter` |
| `dranz/antigravity` | `AntigravityAcpAdapter` |
| `dranz/grok` | `GrokAcpAdapter` |
| `dranz/acp` | `AcpAdapter`, for any other agent that speaks the Agent Client Protocol |
| `dranz/ollama` | `OllamaAdapter` |
| `dranz/lmstudio` | `LmStudioAdapter` |
| `dranz/venice` | `VeniceAdapter` |
| `dranz/openai-compatible` | `OpenAiCompatibleAdapter` |
| `dranz/providers/orchestrator` | `TeamOrchestrator`, `ProviderRegistry`, `SwarmHost`. Loads no adapter |
| `dranz/providers/kit` | The gate, tool loop and helpers for writing your own adapter |
| `dranz/providers/discovery` | Which agents and model servers are on this computer |
| `dranz/providers/computer` | Where commands run: here, in a sandbox, a container or a codespace |
| `dranz/providers` | All of the above |

Of the adapters, only the ones for Ollama, LM Studio, Venice and OpenAI-compatible servers load the AI SDK (`ai`). The one for Claude Code loads `@anthropic-ai/claude-agent-sdk` when it is first used.

## Good to know

- **Model lists are live.** They come from the provider, with its names, efforts and prices. When a list cannot be read, `models` is empty and `modelsError` says why. A pinned model is never swapped for another.
- **One gate for every adapter.** Each action is checked against the mode, the privacy setting, the repository's policy and the user's grants, and then asked about through `onPermissionRequest`. [What the gate cannot see](https://github.com/axis-ve/dranz-oss/tree/main/packages/handoff#what-the-permission-gate-can-and-cannot-see).
- **A swarm makes up no work.** When a goal does not split, or the plan fails, the thread's agent answers it as a normal message. `swarm_skipped` says so, and what it writes comes through `onAlone`. One that was stopped or failed goes on with `runSwarm({ threadId, goal: "", resume: swarmId })`: only what was not finished runs again.
- **A council only reads.** `runCouncil` asks each member once, has each read the others' answers, and lets the thread's agent write the result: twice the members and one turn. A member whose turn ends because something was refused is asked once more. Every question is answered with no, and what was allowed before does not count. The idea of a council came from Theo and [T3 Code](https://github.com/pingdotgg/t3code).
- **A swarm asks as its thread.** Its tasks work in temporary copies of the repository. Questions name the thread's branch and files as they are called in the project, and what the user allows there also holds for the thread and for later tasks.
- **MCP servers are the ones you pass.** Claude Code, Codex and Antigravity start only the servers in a turn's `mcpServers`, and Claude Code and Codex start none when `enableTools` is `false`. To add the ones the person has set up in those tools, create the adapter with `{ personalMcpServers: true }`. In Ask first and Auto every call is asked about. Full access runs it, unless the repository's policy says otherwise: `denyPatterns: ["mcp__linear__*"]` works in every mode. Codex plugins and ChatGPT apps are always off.
- **A repository cannot let itself in.** Hooks and allow rules in `.claude`, `.codex` and `.agents` can run commands without a question, so they do not load. To load them, create the adapter with `{ repositorySettings: true }`.
  - Claude Code leaves out the repository's settings, skills, commands and subagents. `CLAUDE.md` and the deny and ask rules still apply.
  - Codex leaves out the `.codex` folder. `AGENTS.md` still applies.
  - Antigravity cannot leave out hooks or plugins in `.agents`, `.agent`, `_agents` or `_agent`. If there are any, `onPermissionRequest` is asked before the turn starts, and a no means it does not start. Full access starts it without asking.
- **Antigravity runs in a private folder.** Its own settings can let it act without asking, and its `--settings` option does not change that. So each turn gets a temporary folder in place of `~/.gemini`, where it asks about everything. In Auto its own sandbox is on there, with our rules, so most commands need no question. Its global skills, plugins and rules are not there. The sign-in comes from the system's keychain. If yours is in `~/.gemini` instead, turns fail with a sign-in error: create the adapter with `{ personalSettings: true }`, and what those settings allow then runs without a question.
- **An agent gets the variables it signs in with, and no other secrets.** Claude Code gets the AWS, Google Cloud or Azure ones when it is set to use that cloud. Codex gets the ones that your `~/.codex/config.toml` names, for example with `env_key`. Gemini CLI gets `GEMINI_API_KEY` and the Google ones. For another agent over ACP, pass its key in `env`.
- **Name the shell of another agent on Windows.** ACP does not say where a command runs, and the same line can read a file in one shell and delete it in another. Pass `shell: "posix"` for Git Bash, `"cmd"` or `"powershell"`. Without it, a line runs without a question only when all three read it as a read.
- **Without a sandbox, each tool server asks before it starts.** That is so on Windows, on every turn. Full access starts it without asking.
- **What still gets past the gate.** `probe()` lists it in `gateLimits`, in words you can show. Commands the person has allowed in Codex's own rules (`~/.codex/rules`) run without a question, and Codex has no way to turn that off here. Not listed: hooks the person has set up for themselves in Claude Code or Codex keep running, and so do an organisation's managed settings. Hooks an agent writes into `.agents` during a turn are only noticed at the next one.
- **A tool server that does not start is named.** This is for Ollama, LM Studio, Venice and OpenAI-compatible servers: a tool server has 20 seconds to start and a call 10 minutes, and the reply names one that did not start, with the reason. Claude Code, Codex and ACP agents start the servers themselves and have limits of their own.
- **Errors have a code.** When a provider fails a turn, `ProviderError.code` says whether to sign in, wait, or pick another model, and `retryable` whether the same message can work a moment later. For Codex the code comes from its own name for the error, never from its words.

MIT
