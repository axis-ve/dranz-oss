import dns from "node:dns/promises";
import net from "node:net";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import { isLoopbackUrl, VERSION, type McpServerSpec } from "@dranz-oss/protocol";
import { withoutModelKeys } from "./model-keys.js";
import { endWindowsTree } from "./process.js";
import { withoutSecrets } from "./sandbox-env.js";
import type { OpenAiToolDefinition } from "./tool-definitions.js";
import { wrapProgramWithWall, type WallPolicyOptions } from "./wall.js";
import { isPrivateIp } from "./wall-proxy.js";

/** The first `npx -y some-server` downloads it. */
const MCP_CONNECT_TIMEOUT_MS = 20_000;
/** A build or an import can take minutes. Stop ends it sooner. */
const MCP_CALL_TIMEOUT_MS = 10 * 60_000;
const MAX_TOOLS_PER_SERVER = 1_000;

interface RemoteToolEntry {
  client: Client;
  remoteName: string;
  publicName: string;
  plainName?: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface McpConnectOptions {
  /** How long a server may take to start and to list its tools. */
  startTimeoutMs?: number;
  /** When set, every stdio MCP server is launched inside the OS sandbox wall for `projectPath`. */
  wall?: {
    projectPath: string;
    policy?: WallPolicyOptions;
    allowUnsandboxedFallback?: boolean;
    onUnsandboxedFallback?: (info: { name?: string; command: string; reason: string }) => Promise<boolean>;
  };
}

function sanitizeSegment(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_]/g, "_").replace(/_+/g, "_").replace(/^_|_$/g, "") || "srv";
}

function buildCleanEnv(extra?: Record<string, string>): Record<string, string> {
  const cleanEnv: Record<string, string> = {};
  for (const [k, v] of Object.entries({ ...withoutModelKeys(withoutSecrets(process.env)), ...(extra ?? {}) })) {
    if (typeof v === "string") cleanEnv[k] = v;
  }
  return cleanEnv;
}

/** Follows a redirect ONLY while it stays on the exact same loopback origin (blocks cross-port auth forwarding). */
const fetchHere: typeof fetch = async (input, init) => {
  let url = String(input instanceof Request ? input.url : input);
  const startOrigin = new URL(url).origin;
  for (let hops = 0; hops < 5; hops++) {
    const res = await fetch(url, { ...init, redirect: "manual" });
    const next = [301, 302, 303, 307, 308].includes(res.status) ? res.headers.get("location") : null;
    if (!next) return res;
    const resolved = new URL(next, url);
    if (!isLoopbackUrl(resolved.href) || resolved.origin !== startOrigin) break;
    url = resolved.href;
  }
  throw new Error("A tool server on this computer tried to redirect to another origin.");
};

/** Safe remote MCP fetch: rejects redirects into loopback/private IPs and strips auth/custom headers cross-origin. */
/** Where a computer in the cloud hands out its own keys, and the rest of that range. No tool server lives there. */
const HANDS_OUT_KEYS = new net.BlockList();
HANDS_OUT_KEYS.addSubnet("169.254.0.0", 16, "ipv4");
HANDS_OUT_KEYS.addAddress("100.100.100.200", "ipv4");
HANDS_OUT_KEYS.addSubnet("fe80::", 10, "ipv6");
HANDS_OUT_KEYS.addAddress("fd00:ec2::254", "ipv6");

/** The address itself comes from the person, so one in their own network is fine. A redirect is held to more, below. */
async function refuseKeyService(url: string): Promise<void> {
  const host = new URL(url).hostname.replace(/^\[|\]$/g, "");
  const addresses = net.isIP(host) ? [host] : (await dns.lookup(host, { all: true, verbatim: true }).catch(() => [])).map((r) => r.address);
  if (addresses.some((ip) => HANDS_OUT_KEYS.check(ip, net.isIPv6(ip) ? "ipv6" : "ipv4"))) {
    throw new Error("This address belongs to the computer's own key service, not to a tool server.");
  }
}

export function makeSafeRemoteFetch(customHeaders?: Record<string, string>): typeof fetch {
  const sensitiveHeaderKeys = new Set<string>(["authorization", "cookie", "proxy-authorization"]);
  for (const key of Object.keys(customHeaders ?? {})) sensitiveHeaderKeys.add(key.toLowerCase());
  return async (input, init) => {
    let url = String(input instanceof Request ? input.url : input);
    const startOrigin = new URL(url).origin;
    let curInit: RequestInit = { ...init, redirect: "manual" };
    await refuseKeyService(url);
    for (let hops = 0; hops < 5; hops++) {
      const res = await fetch(url, curInit);
      const next = [301, 302, 303, 307, 308].includes(res.status) ? res.headers.get("location") : null;
      if (!next) return res;
      const resolved = new URL(next, url);
      if (resolved.protocol !== "http:" && resolved.protocol !== "https:") {
        throw new Error(`Remote MCP server redirected to unsupported protocol: ${resolved.protocol}`);
      }
      const host = resolved.hostname.trim().toLowerCase().replace(/^\[|\]$/g, "").replace(/\.+$/, "");
      if (isLoopbackUrl(resolved.href) || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local")) {
        throw new Error("Remote MCP server tried to redirect to loopback or local address.");
      }
      if (net.isIP(host) !== 0) {
        if (isPrivateIp(host)) throw new Error("Remote MCP server tried to redirect to a private IP address.");
      } else {
        const records = await dns.lookup(host, { all: true, verbatim: true }).catch(() => []);
        if (records.length === 0 || records.some((r) => isPrivateIp(r.address))) {
          throw new Error("Remote MCP server redirected to an unresolvable or private host.");
        }
      }
      if (resolved.origin !== startOrigin) {
        const cleaned = new Headers(curInit.headers);
        for (const key of [...cleaned.keys()]) {
          if (sensitiveHeaderKeys.has(key.toLowerCase())) cleaned.delete(key);
        }
        curInit = { ...curInit, headers: cleaned };
      }
      if (res.status === 303) {
        curInit = { ...curInit, method: "GET", body: undefined };
      }
      url = resolved.href;
    }
    throw new Error("Remote MCP server exceeded maximum redirects.");
  };
}

async function closeClient(client: Client): Promise<void> {
  const pid = client.transport instanceof StdioClientTransport ? client.transport.pid : null;
  const timer = process.platform === "win32" && pid !== null ? setTimeout(() => endWindowsTree(pid), 1_500) : undefined;
  await client.close().catch(() => {});
  clearTimeout(timer);
}

/**
 * Official `@modelcontextprotocol/sdk` client bridge (Streamable HTTP + stdio).
 * Launches stdio MCP servers inside the OS sandbox wall when `opts.wall` is provided.
 */
export class McpToolBridge {
  private readonly tools = new Map<string, RemoteToolEntry>();
  private readonly clients: Client[] = [];
  private readonly cleanups: Array<() => Promise<void>> = [];
  /** The servers that did not start, and why. */
  readonly failed: Array<{ name: string; reason: string }> = [];

  static async connect(specs: McpServerSpec[] = [], opts: McpConnectOptions = {}): Promise<McpToolBridge> {
    const bridge = new McpToolBridge();
    await Promise.all(
      specs.map(async (spec) => {
        if (!spec.url && !spec.command) return;
        try {
          await bridge.attach(spec, opts);
        } catch (err) {
          bridge.failed.push({ name: spec.name, reason: err instanceof Error ? err.message : String(err) });
        }
      }),
    );
    return bridge;
  }

  private async attach(spec: McpServerSpec, opts: McpConnectOptions): Promise<void> {
    const client = new Client({ name: "dranz-oss", version: VERSION });
    const isLoopback = Boolean(spec.url && isLoopbackUrl(spec.url));
    let wallCleanup: (() => Promise<void>) | undefined;
    let transport: StreamableHTTPClientTransport | StdioClientTransport;

    if (spec.url) {
      transport = new StreamableHTTPClientTransport(new URL(spec.url), {
        requestInit: { ...(spec.headers ? { headers: spec.headers } : {}) },
        fetch: isLoopback ? fetchHere : makeSafeRemoteFetch(spec.headers),
      });
    } else if (opts.wall) {
      const wrapped = await wrapProgramWithWall({
        name: spec.name,
        projectPath: opts.wall.projectPath,
        command: spec.command!,
        args: spec.args ?? [],
        env: spec.env,
        policy: opts.wall.policy,
        allowUnsandboxedFallback: opts.wall.allowUnsandboxedFallback,
        onUnsandboxedFallback: opts.wall.onUnsandboxedFallback,
      });
      if ("error" in wrapped) throw new Error(wrapped.error);
      wallCleanup = wrapped.cleanup;
      transport = new StdioClientTransport({ command: wrapped.command, args: wrapped.args, env: wrapped.env, stderr: "ignore" });
    } else {
      transport = new StdioClientTransport({ command: spec.command!, args: spec.args ?? [], env: buildCleanEnv(spec.env), stderr: "ignore" });
    }

    try {
      await client.connect(transport, { timeout: opts.startTimeoutMs ?? MCP_CONNECT_TIMEOUT_MS });
      const tools: Tool[] = [];
      let cursor: string | undefined;
      do {
        const page = await client.listTools({ cursor }, { timeout: opts.startTimeoutMs ?? MCP_CONNECT_TIMEOUT_MS });
        tools.push(...page.tools);
        cursor = page.nextCursor;
      } while (cursor && tools.length < MAX_TOOLS_PER_SERVER);
      this.clients.push(client);
      if (wallCleanup) this.cleanups.push(wallCleanup);
      const srv = sanitizeSegment(spec.name);
      for (const tool of tools) {
        const publicName = `mcp__${srv}__${sanitizeSegment(tool.name)}`;
        this.tools.set(publicName, {
          client,
          remoteName: tool.name,
          publicName,
          ...(spec.plainNames ? { plainName: sanitizeSegment(tool.name) } : {}),
          description: tool.description ?? `MCP tool ${tool.name} from ${spec.name}`,
          parameters: (tool.inputSchema as Record<string, unknown> | undefined) ?? { type: "object", properties: {} },
        });
      }
    } catch (err) {
      await closeClient(client);
      await wallCleanup?.().catch(() => {});
      throw err;
    }
  }

  listOpenAiTools(): OpenAiToolDefinition[] {
    return Array.from(this.tools.values()).map((t) => ({
      type: "function" as const,
      function: { name: t.publicName, description: t.description, parameters: t.parameters },
    }));
  }

  plainNameOf(name: string): string | undefined { return this.tools.get(name)?.plainName; }
  hasTool(name: string): boolean { return this.tools.has(name); }

  async callTool(name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<{ ok: boolean; output: string; isError: boolean }> {
    const entry = this.tools.get(name);
    if (!entry) return { ok: false, isError: true, output: JSON.stringify({ ok: false, error: `Unknown MCP tool: ${name}` }) };
    try {
      const res = await entry.client.callTool({ name: entry.remoteName, arguments: args }, undefined, { timeout: MCP_CALL_TIMEOUT_MS, resetTimeoutOnProgress: true, ...(signal ? { signal } : {}) });
      const isError = Boolean((res as { isError?: boolean }).isError);
      const content = (res as { content?: unknown }).content;
      const text = Array.isArray(content)
        ? content.map((c) => { const item = c as { type?: string; text?: string }; return typeof item.text === "string" ? item.text : JSON.stringify(item); }).join("\n")
        : JSON.stringify(res ?? {});
      return { ok: !isError, isError, output: text };
    } catch (err) {
      return { ok: false, isError: true, output: JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }) };
    }
  }

  async close(): Promise<void> {
    await Promise.all(this.clients.map(closeClient));
    await Promise.allSettled(this.cleanups.map((fn) => fn()));
    this.clients.length = 0;
    this.cleanups.length = 0;
    this.tools.clear();
  }
}
