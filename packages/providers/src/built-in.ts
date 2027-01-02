import type { ProviderAdapter } from "@dranz-oss/protocol";
import { AntigravityAcpAdapter } from "./adapters/agy-acp.js";
import { ClaudeCodeAdapter } from "./adapters/claude-code.js";
import { CodexAppServerAdapter } from "./adapters/codex-app-server.js";
import { GrokAcpAdapter } from "./adapters/grok-acp.js";
import { LmStudioAdapter } from "./adapters/lmstudio.js";
import { OllamaAdapter } from "./adapters/ollama.js";
import { VeniceAdapter } from "./adapters/venice.js";

/** Every provider that goes by a name here, made with its usual settings. The agent server and `dranz-mcp` offer these. */
export const BUILT_IN_ADAPTERS = {
  "claude-code": () => new ClaudeCodeAdapter(),
  codex: () => new CodexAppServerAdapter(),
  antigravity: () => new AntigravityAcpAdapter(),
  grok: () => new GrokAcpAdapter(),
  ollama: () => new OllamaAdapter(),
  lmstudio: () => new LmStudioAdapter(),
  venice: () => new VeniceAdapter(),
} satisfies Record<string, () => ProviderAdapter>;
