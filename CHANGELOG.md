# Changelog

All packages share one version. The format follows [Keep a Changelog](https://keepachangelog.com).

## 0.2.0

The first public version.

- **Start an app** with `npm create dranz@latest`. Six starters: `chat`, `records`, `coding-agent`, `team`, `local-venice` and `workbench`.
- **One package**, `dranz`, with the server, React hooks, components, providers, handoff, permissions, memory and MCP. Every component is also in a shadcn registry.
- **Agents:** Claude Code, Codex, Antigravity, Grok Build, Gemini CLI and other agents over the Agent Client Protocol, Ollama, LM Studio, Venice and any OpenAI-compatible service. Model lists come from the provider.
- **Handoff:** a conversation moves from one agent to another with its goal, your rules, what was tried and what failed.
- **Memory:** a rule you say yes to applies on every turn. Other notes show up when they fit. A note from a chat that stays on your computer stays there too.
- **Permissions:** three modes, a sandbox on macOS and Linux, and project rules in `.dranzpolicy.json`.
- **Teams:** several agents at once, each in its own Git worktree, joined at the end.
