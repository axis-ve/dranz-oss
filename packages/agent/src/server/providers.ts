import type { ProviderAdapter, ProviderStatus } from "@dranz-oss/protocol";
import {
  AcpAdapter,
  BUILT_IN_ADAPTERS,
  CodexAppServerAdapter,
  OpenAiCompatibleAdapter,
  ProviderRegistry,
  type AcpAdapterOptions,
  type OpenAiCompatibleAdapterOptions,
} from "@dranz-oss/providers";

export type ProviderName = keyof typeof BUILT_IN_ADAPTERS;

/** These read files without asking and have no switch for it, so a chat cannot promise to leave files alone. */
const ALWAYS_HAS_TOOLS: Partial<Record<ProviderName, string>> = { codex: "Codex", antigravity: "Antigravity", grok: "Grok Build" };

/** A provider by name, any OpenAI-compatible server by address, any ACP agent by command, or an adapter you built yourself. */
export type ProviderChoice = ProviderName | OpenAiCompatibleAdapterOptions | AcpAdapterOptions | ProviderAdapter;

/** Which tools an app gives its agent: everything, only its own, or none. */
export type ToolSet = "all" | "own" | "none";

function toAdapter(choice: ProviderChoice, tools: ToolSet): ProviderAdapter {
  if (typeof choice === "string") {
    if (tools !== "all" && ALWAYS_HAS_TOOLS[choice]) {
      throw new Error(`${ALWAYS_HAS_TOOLS[choice]} cannot switch its own tools off, so it cannot be used with \`tools: false\` or \`builtInTools: false\`.`);
    }
    const make = BUILT_IN_ADAPTERS[choice];
    if (!make) throw new Error(`Unknown provider "${choice}". Use one of: ${Object.keys(BUILT_IN_ADAPTERS).join(", ")}.`);
    return make();
  }
  if ("runTurn" in choice) {
    if (tools !== "all" && (choice instanceof AcpAdapter || choice instanceof CodexAppServerAdapter)) {
      throw new Error(`${choice.label} cannot switch its own tools off, so it cannot be used with \`tools: false\` or \`builtInTools: false\`.`);
    }
    return choice;
  }
  if ("baseUrl" in choice) return new OpenAiCompatibleAdapter(choice);
  if (tools !== "all") throw new Error("An agent reached through ACP keeps its own tools, so it cannot be used with `tools: false` or `builtInTools: false`.");
  return new AcpAdapter(choice);
}

/** The same adapter with its own tools switched off and every request for one refused. */
function chatOnly(adapter: ProviderAdapter): ProviderAdapter {
  return {
    id: adapter.id,
    label: adapter.label,
    capabilities: { ...adapter.capabilities, tools: false },
    probe: (opts) => adapter.probe(opts),
    runTurn: (req, callbacks) =>
      adapter.runTurn(
        { ...req, enableTools: false, permissionMode: "ask", mcpServers: [] },
        { ...callbacks, onPermissionRequest: async () => ({ approved: false, refusedBy: "rules", reason: "This app only chats." }) },
      ),
  };
}

/** The same adapter with only the app's own tools. A question about any other is answered with no. */
function ownOnly(adapter: ProviderAdapter): ProviderAdapter {
  return {
    id: adapter.id,
    label: adapter.label,
    capabilities: adapter.capabilities,
    probe: (opts) => adapter.probe(opts),
    runTurn: (req, callbacks) =>
      adapter.runTurn(
        { ...req, builtInTools: false },
        {
          ...callbacks,
          onPermissionRequest: async (request, opts) =>
            request.toolName.startsWith("mcp__") && callbacks?.onPermissionRequest
              ? callbacks.onPermissionRequest(request, opts)
              : { approved: false, refusedBy: "rules", reason: "This app has no such tool." },
        },
      ),
  };
}

export function createRegistry(choices: ProviderChoice[], tools: ToolSet): ProviderRegistry {
  if (choices.length === 0) throw new Error("Name at least one provider.");
  const registry = new ProviderRegistry();
  for (const adapter of choices.map((choice) => toAdapter(choice, tools))) {
    if (registry.get(adapter.id)) {
      throw new Error(`Two providers use the slot "${adapter.id}". Give one of them another \`id\`.`);
    }
    registry.register(tools === "all" ? adapter : tools === "own" ? ownOnly(adapter) : chatOnly(adapter));
  }
  return registry;
}

/** The browser needs to know what a provider offers, not where it lives on this computer. */
export function publicStatus({ binaryPath: _path, endpoint: _endpoint, ...status }: ProviderStatus): ProviderStatus {
  return status;
}
