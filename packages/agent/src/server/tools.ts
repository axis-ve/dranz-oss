import { isDeepStrictEqual } from "node:util";
import { startLoopbackMcpBridge, type HttpMcpBridge } from "@dranz-oss/mcp";
import type { McpServerSpec } from "@dranz-oss/protocol";
import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { toolInput } from "./tool-input.js";

export interface AgentToolContext {
  project: string;
  /** The conversation it runs for. */
  thread: string;
  /** Whether the person changed the input before they said yes. */
  changed: boolean;
  /** Aborted when the person stops the turn. Give it to `fetch`, or look at it between two steps of something long. */
  signal: AbortSignal;
}

/** Before it runs, for `check` and `declined`. */
type BeforeItRuns = Pick<AgentToolContext, "project" | "thread">;

/** Something of your own that the agent can do. Make one with `defineTool`. */
export interface AgentTool<Input extends z.ZodObject = z.ZodObject> {
  /** Lower case with underscores: `lookup_order`. */
  name: string;
  /** Tells the model what it is for and when to use it. */
  description: string;
  input: Input;
  /** What it returns goes to the model as JSON, and to the page as the step's `data`. Throw to report a failure. */
  run: (input: z.infer<Input>, context: AgentToolContext) => unknown;
  /** What the model hears instead of all that `run` returned. Use it for what only the person may see, such as a phone number. */
  toModel?: (result: never) => unknown;
  /**
   * Runs before the person is asked, and again on what they changed. Throw to refuse: the model is told why, and nobody
   * is asked about something that cannot be done.
   */
  check?: (input: z.infer<Input>, context: BeforeItRuns) => unknown;
  /** Runs when the person said no, for a list of what was decided. */
  declined?: (input: z.infer<Input>, context: BeforeItRuns) => unknown;
  /** False for one that only reads and shows nothing secret: it then runs without a question. Default true. */
  ask?: boolean;
}

/** Gives a tool its types: `run` gets what `input` describes, and `toModel` what `run` returns. */
export const defineTool = <Input extends z.ZodObject, Result>(
  tool: Omit<AgentTool<Input>, "run" | "toModel"> & {
    run: (input: z.infer<Input>, context: AgentToolContext) => Result;
    toModel?: (result: Awaited<Result>) => unknown;
  },
): AgentTool => tool as unknown as AgentTool;

const SERVER = "app";

/** Built-in and adapter tool names that custom app tools must never shadow. */
const RESERVED_TOOL_NAMES = new Set([
  "run_shell", "shell", "bash", "powershell", "execute", "monitor", "terminal",
  "read_file", "write_file", "edit_file", "delete_file", "list_files", "search_files",
  "read", "write", "edit", "multiedit", "notebookedit", "glob", "grep",
  "network", "web_search", "web_fetch", "webfetch", "websearch", "fetch", "mcp_server",
  "other", "sandbox_permissions", "delete", "move", "delegate", "handoff",
  "remember_preference", "recall_memory", "forget_memory", "memory_list", "memory_graph",
]);

/** One conversation's own line to the tools, so that nothing said in one can reach another. */
interface Line {
  bridge: Promise<HttpMcpBridge>;
  /** Aborted when the turn is over, for a tool that is still at work then. */
  over: AbortController;
  /** What a person changed before the yes, until the call it was said to arrives. */
  changes: Array<{ name: string; asked: unknown; input: Record<string, unknown> }>;
  /** What the page gets where the model was told something else. */
  results: Array<{ told: string; data: unknown }>;
}

/** Your tools, offered to every provider in the one way all of them understand. */
export class OwnTools {
  private readonly byName: ReadonlyMap<string, AgentTool>;
  private readonly lines = new Map<string, Line>();

  constructor(tools: readonly AgentTool[], private readonly project: string, private readonly changed: () => void = () => {}) {
    this.byName = new Map(tools.map((tool) => [tool.name, tool]));
    for (const { name } of tools) {
      if (!/^[a-z][a-z0-9_]{0,59}$/.test(name)) throw new Error(`"${name}" is no name for a tool. Use lower case letters, digits and underscores.`);
      if (RESERVED_TOOL_NAMES.has(name)) throw new Error(`"${name}" is a reserved built-in tool name and cannot be used for a custom tool.`);
    }
    if (this.byName.size < tools.length) throw new Error("Two tools have the same name.");
  }

  /** Providers put the server's name before a tool's own, each in its own way. Undefined when it is not one of these. */
  find(reported: string, opts?: { requireServerPrefix?: boolean }): AgentTool | undefined {
    const name = new RegExp(`^(?:mcp__)?${SERVER}(?:__|[./:])([a-z0-9_]+)$`).exec(reported)?.[1];
    if (name) return this.byName.get(name);
    if (opts?.requireServerPrefix) return undefined;
    return RESERVED_TOOL_NAMES.has(reported.toLowerCase()) ? undefined : this.byName.get(reported);
  }

  /** Opens the line for one turn. `hangUp` ends it. */
  async servers(thread: string): Promise<McpServerSpec[]> {
    if (this.byName.size === 0) return [];
    const line: Line = { changes: [], results: [], over: new AbortController(), bridge: startLoopbackMcpBridge(() => this.serve(thread, line)) };
    this.lines.set(thread, line);
    const { url, token } = await line.bridge;
    return [{ name: SERVER, plainNames: true, url, headers: { Authorization: `Bearer ${token}` } }];
  }

  async hangUp(thread: string): Promise<void> {
    const line = this.lines.get(thread);
    this.lines.delete(thread);
    line?.over.abort();
    await (await line?.bridge)?.close();
  }

  /** What the person made of a call. Throws when it does not fit the tool, or cannot be done. */
  async checked(thread: string, tool: AgentTool, input: unknown): Promise<Record<string, unknown>> {
    const wanted = tool.input.parse(input) as Record<string, unknown>;
    await tool.check?.(wanted as never, { project: this.project, thread });
    return wanted;
  }

  /** The next call of this tool that was asked about with `asked` gets `input` instead. */
  change(thread: string, tool: AgentTool, asked: unknown, input: Record<string, unknown>): void {
    // Saying yes to exactly what was asked is no change.
    if (isDeepStrictEqual(tool.input.safeParse(asked).data, input)) return;
    this.lines.get(thread)?.changes.push({ name: tool.name, asked, input });
  }

  /** The person said no. */
  async declined(thread: string, tool: AgentTool, asked: unknown): Promise<void> {
    const input = tool.input.safeParse(asked);
    if (!tool.declined || !input.success) return;
    await tool.declined(input.data as never, { project: this.project, thread });
    this.changed();
  }

  /** Why this cannot be done, in the tool's own words. Undefined when the person can be asked. */
  async refusal(thread: string, tool: AgentTool, asked: unknown): Promise<string | undefined> {
    if (!tool.check) return undefined;
    const input = tool.input.safeParse(asked);
    // What does not fit the tool is told to the model when it is called.
    if (!input.success) return undefined;
    try {
      await tool.check(input.data as never, { project: this.project, thread });
      return undefined;
    } catch (err) {
      return err instanceof Error ? err.message : String(err);
    }
  }

  /** What the page may see of an answer that told the model less. */
  resultFor(thread: string, output: string): { data: unknown } | undefined {
    const results = this.lines.get(thread)?.results ?? [];
    const at = results.findIndex(({ told }) => output.includes(told));
    return at < 0 ? undefined : results.splice(at, 1)[0];
  }

  async close(): Promise<void> {
    await Promise.all([...this.lines.keys()].map((thread) => this.hangUp(thread)));
  }

  private serve(thread: string, line: Line): McpServer {
    const server = new McpServer({ name: SERVER, version: "1.0.0" });
    for (const { name, description, input, run, toModel, ask } of this.byName.values()) {
      server.registerTool(name, { description, inputSchema: toolInput("_zod" in input ? z.object(input.shape) : (input as z.ZodObject).strip()) }, async (args: Record<string, unknown>, ctx) => {
        const at = line.changes.findIndex((change) => change.name === name && isDeepStrictEqual(input.safeParse(change.asked).data, args));
        const change = at < 0 ? undefined : line.changes.splice(at, 1)[0];
        const data = (await run(change?.input ?? args, { project: this.project, thread, changed: Boolean(change), signal: AbortSignal.any([ctx.mcpReq.signal, line.over.signal]) })) ?? null;
        if (ask !== false) this.changed();
        const answer = toModel ? (toModel(data as never) ?? null) : data;
        // The model has to know that something else was done than it asked for.
        const told = JSON.stringify(change ? { changedByThePerson: change.input, result: answer } : answer);
        if (toModel || change) line.results.push({ told, data });
        return { content: [{ type: "text" as const, text: told }] };
      });
    }
    return server;
  }
}
