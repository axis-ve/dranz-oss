# Changelog

All packages share one version. The format follows [Keep a Changelog](https://keepachangelog.com).

## 0.2.1

- **Works on Node 22.18, as the README says.** In 0.2.0 every message failed there with "column index out of range". Node 24 was not affected.
- **Grok Build asks.** With `always-approve` in a person's own Grok settings it changed files and ran commands without a question, in every mode. Now what it does comes to the permission gate, also a search for hidden files and what its helpers run. Its steps and questions use the same words as those of the other agents.
- A step you said no to says "Not allowed", also when an agent asks about several at once. It said "Failed".
- The page in the README works in a new Vite app as it is, shows what went wrong, and says how to start.
- The README names the two packages `dranz/ui/terminal` needs.
- `serve` says so when the page is not built yet.
- `LivingGround` draws its ring in the margins again. In 0.2.0 it found no margin and stayed dark.
- The companion blinks every time again, breathes in small steps, and new colours rise smoothly to the last lamp.
- An app's own check can repeat only the step that failed, and says how.
- The Claude SDK is no longer listed as an optional peer. Apps that use Claude install it as before, and it is found beside the app, also with a strict package manager.

## 0.2.0

The first public version.

- **Start an app** with `npm create dranz@latest`. Six starters: `chat`, `records`, `coding-agent`, `team`, `local-venice` and `workbench`.
- **One package**, `dranz`, with the server, React hooks, components, providers, handoff, permissions, memory and MCP. Every component is also in a shadcn registry.
- **Agents:** Claude Code, Codex, Antigravity, Grok Build, Gemini CLI and other agents over the Agent Client Protocol, Ollama, LM Studio, Venice and any OpenAI-compatible service. Model lists come from the provider.
- **Handoff:** a conversation moves from one agent to another with its goal, your rules, what was tried and what failed.
- **Memory:** a rule you say yes to applies on every turn. Other notes show up when they fit. A note from a chat that stays on your computer stays there too.
- **Permissions:** three modes, a sandbox on macOS and Linux, and project rules in `.dranzpolicy.json`.
- **Teams:** several agents at once, each in its own Git worktree, joined at the end.
