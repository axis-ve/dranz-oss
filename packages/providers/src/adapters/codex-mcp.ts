import type { McpServerSpec } from "@dranz-oss/protocol";

/** The parts of a server in Codex's own config that matter here. The rest can hold secrets and is left alone. */
export type CodexServers = Record<string, { tools?: Record<string, unknown> | null } | null>;

/** Codex cuts a call off after a minute or so. Handing a task to another agent takes longer. */
const TOOL_TIMEOUT_SEC = 600;

/** Codex asks before every call. Its default lets a tool run unasked when the tool says that it only reads. */
const ALWAYS_ASK = { default_tools_approval_mode: "prompt" };

/**
 * Overrides for one thread, so Codex starts the given servers and asks before each call. Servers from the person's or
 * the repository's Codex config are off unless `usePersonal`, and then they ask too. Plugins and ChatGPT apps bring
 * servers of their own, computer control among them, and are always off. `started` maps the name Codex uses for a
 * server to the name it was given, which is the one the project's rules are written for.
 */
export function codexMcpConfig(given: McpServerSpec[], personal: CodexServers, usePersonal: boolean): { config: Record<string, unknown>; started: Map<string, string> } {
  const servers: Record<string, unknown> = {};
  const started = new Map<string, string>();
  for (const [name, server] of Object.entries(personal)) {
    if (usePersonal) {
      const tools = Object.fromEntries(Object.keys(server?.tools ?? {}).map((tool) => [tool, { approval_mode: "prompt" }]));
      servers[name] = { ...ALWAYS_ASK, tools };
      started.set(name, name);
    } else {
      servers[name] = { enabled: false };
    }
  }
  for (const spec of given) {
    // Overrides are merged into what Codex has, so reusing a name would mix two servers.
    let name = spec.name;
    for (let i = 2; name in servers; i++) name = `${spec.name}_${i}`;
    const target = spec.command
      ? { command: spec.command, args: spec.args ?? [], env: spec.env ?? {} }
      : { url: spec.url, http_headers: spec.headers ?? {} };
    servers[name] = { ...target, ...ALWAYS_ASK, tool_timeout_sec: TOOL_TIMEOUT_SEC };
    started.set(name, spec.name);
  }
  return { config: { features: { plugins: false, apps: false }, mcp_servers: servers }, started };
}
