# Everything you can import

Import only what you need. Bundlers tree-shake unused subpaths and keep server code out of browser builds.

| Import | What it exports |
| --- | --- |
| `dranz` | `createAgentServer`, `serve`, and shared protocol types/schemas |
| `dranz/server` | `createAgentServer`, `defineTool`, `serve` |
| `dranz/react` | `useAgent`, `useModels`, `useThreads`, `useGrants` |
| `dranz/ui` | React 19 UI components (`Composer`, `Message`, `MessageList`, `AskDock`, `DiffView`, `ModelPicker`, `Swarm`, `DelegationTree`, `MergeStream`, and more) |
| `dranz/ui/blocks` | Whole screens (`IncidentRoom`, `ComplianceReview`, `SpendAndUsage`) |
| `dranz/ui/terminal` | `Terminal` (requires optional `@xterm/xterm` + `@xterm/addon-fit`) |
| `dranz/ui/theme.css` | Tokens, Lit & Classic looks, Tailwind v4 `@theme inline`, and component rules |
| `dranz/ui/tokens.css`, `classic.css`, `styles.css` | Individual stylesheets |
| `dranz/claude` | `ClaudeCodeAdapter` |
| `dranz/codex` | `CodexAppServerAdapter` |
| `dranz/antigravity` | `AntigravityAcpAdapter` |
| `dranz/grok` | `GrokAcpAdapter` |
| `dranz/acp` | `AcpAdapter`, `createAcpAdapter` (connect any ACP-compatible CLI agent by name) |
| `dranz/ollama` | `OllamaAdapter` |
| `dranz/lmstudio` | `LmStudioAdapter` |
| `dranz/venice` | `VeniceAdapter` |
| `dranz/openai-compatible` | `OpenAiCompatibleAdapter`, `readOpenAiModels` |
| `dranz/providers` | All providers, `ProviderRegistry`, `TeamOrchestrator`, discovery, and Bot Computers |
| `dranz/handoff` | `DranzStore`, `HandoffCompiler`, `ArtifactStore`, `AgentMemory`, `AuditChain`, `auditSkillContent` |
| `dranz/permissions` | `evaluatePermission`, the reader of commands, `gateReady`, policy files |
| `dranz/mcp` | `createDranzMcpServer`, `startLoopbackMcpBridge` (`dranz-mcp` CLI binary) |
| `dranz/types` | Shared TypeScript types and Zod schemas (`HandoffPacketV1`, `createModelPin`, `ProviderError`) |

## Packages you add yourself

These are not installed by themselves. Install the ones you use:

- **Claude Code (`"claude-code"`, `dranz/claude`):** `npm install @anthropic-ai/claude-agent-sdk`. Without it the model list is empty and says so.
- **UI components (`dranz/ui`):** `react`, `react-dom`, `tailwindcss`
- **Built-in terminal (`dranz/ui/terminal`):** `npm install @xterm/xterm @xterm/addon-fit`
