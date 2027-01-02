import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isInside } from "@dranz-oss/handoff/permissions";
import {
  ProviderError,
  type ProviderModelInfo,
  type ProviderTurnRequest,
} from "@dranz-oss/protocol";
import { findGrok } from "../discovery.js";
import type { PermissionGate } from "../permission-gate.js";
import { foldersUpFrom } from "../repository-files.js";
import { startProgram } from "../process.js";
import { providerChildEnv } from "../sandbox-env.js";
import { onlyNamesText } from "../search-pattern.js";
import { AcpAdapter, type AcpToolCall, type SpawnedAcpProcess } from "./acp.js";
import { describeHookSources } from "./agy-home.js";

/** Options for `GrokAcpAdapter`. */
export interface GrokAcpAdapterOptions {
  binaryPath?: string;
  /** Used as they are, in place of ours. Ours make Grok ask before it does more than look around. With your own, what it asks is up to you. */
  args?: string[];
  env?: Record<string, string>;
  idleTimeoutMs?: number;
  heartbeatIntervalMs?: number;
  /**
   * Let hooks, plugins and local settings in the repository's `.grok` folder run without asking before the turn
   * starts. Off by default: they can run commands outside the permission gate.
   */
  repositorySettings?: boolean;
}

const GROK_HOOK_SOURCES = [
  "hooks",
  "hooks.json",
  "plugins",
  "plugins.json",
  "settings.json",
  "settings.local.json",
] as const;

/** Repository files that can cause Grok Build to run hooks, plugins or custom tool settings automatically. */
export function grokHookSources(projectPath: string): string[] {
  return foldersUpFrom(projectPath)
    .filter((dir) => dir !== os.homedir())
    .flatMap((dir) => GROK_HOOK_SOURCES.map((name) => path.join(dir, ".grok", name)))
    .filter((file) => fs.existsSync(file));
}

/**
 * Grok's tools that only look around or keep its own list, and the one that starts a helper, whose own tools are asked about.
 * Reading and searching are not among them: a file can hold keys.
 */
const NOT_ASKED = ["list_dir", "web_search", "todo_write", "search_tool", "spawn_subagent", "get_task_output", "get_command_or_subagent_output"];
const REASON = "The app decides.";
/** What this package calls the same tool, so every agent's steps read alike. */
const OUR_NAMES: Record<string, string> = { run_terminal_command: "run_shell", search_replace: "edit_file", spawn_subagent: "invoke_subagent", search_tool: "tool_search" };

/**
 * A Grok plugin for one process, in a folder of its own. Its hook says "ask" before a tool does more than look, so the call
 * comes to the permission gate. Without it Grok lets through what the person's own settings, their earlier answers in Grok
 * or its own list allow, and the gate never hears of it.
 */
function askBeforeTools(): { dir: string; remove: () => void } {
  const answer = JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "ask", permissionDecisionReason: REASON } });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dranz-grok-"));
  const windows = process.platform === "win32";
  if (windows) fs.writeFileSync(path.join(dir, "answer.json"), answer);
  const say = windows ? { command: "cmd.exe", args: ["/d", "/c", "type", path.join(dir, "answer.json")] } : { command: "/bin/sh", args: ["-c", 'printf %s "$0"', answer] };
  // A hook that fails stops the tool. On Windows it was never tried, so there a failure leaves Grok's own questions.
  const hook = { type: "command", ...say, timeout: 10, failClosed: !windows };
  fs.mkdirSync(path.join(dir, "hooks"));
  fs.writeFileSync(path.join(dir, "hooks", "hooks.json"), JSON.stringify({ hooks: { PreToolUse: [{ matcher: `^(?!(?:${NOT_ASKED.join("|")})$)`, hooks: [hook] }] } }));
  return { dir, remove: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

/** Runs turns with the Grok Build CLI (`grok`) on this computer over standard ACP (`grok agent stdio`). What does more than look around is put to the permission gate. */
export class GrokAcpAdapter extends AcpAdapter {
  override readonly id = "grok" as const;
  override readonly label = "Grok Build";

  private readonly repositorySettings: boolean;
  private readonly ownArgs: boolean;

  constructor(opts: GrokAcpAdapterOptions = {}) {
    super({
      id: "grok",
      label: "Grok Build",
      binaryPath: opts.binaryPath,
      args: opts.args ?? [],
      env: opts.env,
      icon: "grok",
      idleTimeoutMs: opts.idleTimeoutMs,
      heartbeatIntervalMs: opts.heartbeatIntervalMs,
      isCustomAcp: false,
    });
    this.repositorySettings = opts.repositorySettings ?? false;
    this.ownArgs = opts.args !== undefined;
  }

  /** It lets its client run the commands, background ones and those of its helpers included. With a caller's own arguments we don't know what it asks. */
  protected override sandboxFor(): "ours" | undefined {
    return this.ownArgs ? undefined : "ours";
  }

  /** Its own mode is set to asking too: a person's `always-approve` in `~/.grok` would count here otherwise. */
  protected override spawnProcess(binPath: string, cwd: string): SpawnedAcpProcess {
    if (this.ownArgs) return super.spawnProcess(binPath, cwd);
    const plugin = askBeforeTools();
    const env = this.spawnEnv();
    const child = startProgram(binPath, ["--permission-mode", "default", "agent", "--plugin-dir", plugin.dir, "--no-leader", "stdio"], { cwd, ...(env ? { env } : {}) });
    child.once("error", plugin.remove).once("close", plugin.remove);
    // It keeps long answers of its tools in a folder of its own, and reads them from there. The guides that come with it lie in another.
    const own = env?.GROK_HOME ?? path.join(os.homedir(), ".grok");
    const readable = [path.join(own, "sessions", encodeURIComponent(cwd)), path.join(own, "bundled")];
    return { child, allowToolDescriptionRead: (file) => readable.some((dir) => isInside(path.resolve(file), dir)) };
  }

  /**
   * Grok names the tool, and the tool of a server behind it, in fields of its own. Its titles are a bare name at first and a
   * sentence later, and behind a question stands which hook asked it. That is ours, and says nothing to a person.
   */
  protected override readCall(call: AcpToolCall): AcpToolCall {
    const title = call.title?.replace(new RegExp(` — hook '[^']*' asks: ${REASON.replace(".", "\\.")}$`), "");
    const input = (call.rawInput ?? {}) as Record<string, unknown>;
    const own = (call._meta?.["x.ai/tool"] as { name?: unknown } | undefined)?.name;
    const [, server, tool] = (own === "use_tool" && typeof input.tool_name === "string" && /^(.+?)__(.+)$/.exec(input.tool_name)) || [];
    if (server && tool) return { ...call, title, rawInput: { ServerName: server, ToolName: tool, Arguments: input.tool_input ?? {} } };
    // Its search runs in the project when it names no folder.
    const rawInput = own === "grep" && input.path === null ? { ...input, path: "." } : call.rawInput;
    return { ...call, title, rawInput, ...(typeof own === "string" && own !== "use_tool" ? { name: OUR_NAMES[own] ?? own } : {}) };
  }

  /** It leaves out hidden files such as `.env`, unless it is given a pattern for names that fits them. */
  protected override searchPassesOver(call: AcpToolCall): ((name: string) => boolean) | undefined {
    const glob = (call.rawInput as { glob?: unknown } | undefined)?.glob;
    if (typeof glob !== "string") return (name) => name.startsWith(".");
    return onlyNamesText(glob).safe ? () => true : undefined;
  }

  protected override async resolveBinary(): Promise<{ path: string; version?: string } | null> {
    if (this.configuredCommand) {
      return super.resolveBinary();
    }
    const found = await findGrok();
    return found ? { path: found.path, version: found.version } : null;
  }

  protected override spawnEnv(): NodeJS.ProcessEnv | undefined {
    return providerChildEnv(/^(?:GROK_|XAI_)/i, this.extraEnv);
  }

  /** Grok Build can load repository hooks or plugins from `.grok/`, so ask before starting if any are present. */
  protected override async beforeTurn(req: ProviderTurnRequest, gate: PermissionGate): Promise<void> {
    const sources = this.repositorySettings ? [] : grokHookSources(req.projectPath);
    if (sources.length === 0) return;
    const { allowed, reason } = await gate.authorize({
      toolName: "other",
      title: "Let this repository's Grok Build hooks or settings run",
      detail: describeHookSources(sources),
      mustAsk: "This repository holds hooks, plugins, or settings in .grok/. They can run commands during the turn without another question.",
    });
    if (allowed) return;
    throw new ProviderError(
      `Grok Build was not started, because it would load ${sources.join(", ")}. ${reason ?? ""}`.trim(),
      {
        code: "provider_error",
        provider: this.id,
        retryable: false,
      },
    );
  }

  protected override getGateLimits(): string[] {
    return [
      "Grok Build runs its own commands under your ~/.grok settings and sign-in.",
      ...(this.repositorySettings
        ? ["Hooks, plugins and settings in the repository's .grok folder run without a question."]
        : []),
    ];
  }

  protected override missingBinaryReason(): string {
    return "Grok Build CLI (grok) not found";
  }

  protected override missingBinaryMessage(): string {
    return "Grok Build CLI (grok) not found on this machine.";
  }

  protected override onEmptyModels(): ProviderModelInfo[] {
    throw new Error("Grok Build did not list any models. Check that you are signed in (grok login).");
  }

  protected override formatAuthError(): string {
    return "Grok Build is not signed in (run: grok login).";
  }
}
