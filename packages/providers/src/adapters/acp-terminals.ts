import path from "node:path";
import * as acp from "@agentclientprotocol/sdk";
import { quoteFor } from "@dranz-oss/handoff/permissions";
import type { ComputerKind } from "@dranz-oss/protocol";
import { executeInComputer, NEEDED_NETWORK, stoppedAtFile } from "../computer.js";
import type { PermissionGate } from "../permission-gate.js";
import type { WallPolicyOptions } from "../wall.js";
import { readShellCall } from "./codex-items.js";

const MAX_OUTPUT_CHARS = 1024 * 1024;
const TRY_AGAIN = "\nThis ran in a sandbox, and that may be why it failed. If it has to run outside of it, run exactly the same command again, and the person is asked.\n";

interface Terminal {
  output: string;
  truncated: boolean;
  exit?: { exitCode: number | null; signal?: string | null };
  ended: Promise<void>;
  stop: AbortController;
}

interface Allowed {
  callId: string;
  /** False when the person said yes to it, so it runs as they saw it. */
  inWall: boolean;
}

/**
 * The commands of an ACP agent that hands them to its client, as the protocol has it with `terminal/*`. What runs without a
 * question runs in the sandbox. What a person said yes to runs on this computer, as it does for an agent that runs its own.
 */
export class AcpTerminals {
  private readonly terminals = new Map<string, Terminal>();
  private readonly allowed = new Map<string, Allowed[]>();
  private readonly tripped = new Set<string>();

  constructor(private readonly opts: { projectPath: string; backend: ComputerKind; rules: Pick<WallPolicyOptions, "denyReadWrite" | "denyWrite">; gate: PermissionGate }) {}

  /** Whether the sandbox has stopped this very command before, so now a person decides. */
  wantsOut(command: string | undefined): boolean {
    return command !== undefined && this.tripped.has(command);
  }

  allow(command: string, how: Allowed): void {
    this.allowed.set(command, [...(this.allowed.get(command) ?? []), how]);
  }

  /** Whether a command that was let through for the sandbox never came here. Then the agent ran it in some other way. */
  neverCame(callId: string): boolean {
    return [...this.allowed.values()].flat().some((one) => one.callId === callId && one.inWall);
  }

  async create({ command, args, env, cwd, outputByteLimit }: acp.CreateTerminalRequest): Promise<acp.CreateTerminalResponse> {
    const { projectPath, backend, rules, gate } = this.opts;
    const line = args?.length ? [command, ...args].map((word) => quoteFor(word, "posix")).join(" ") : command;
    const script = readShellCall(line).command;
    let how = this.allowed.get(script)?.shift();
    if (!how) {
      const action = { toolName: "execute", command: script, shell: "posix" as const, inWall: true, ...(cwd ? { cwd } : {}) };
      const outcome = await gate.authorize(action);
      if (!outcome.allowed) throw acp.RequestError.invalidParams(undefined, outcome.reason ?? "Not allowed.");
      how = { callId: "", inWall: !gate.saidYes(action, outcome) };
    }
    const stop = new AbortController();
    const terminal: Terminal = { output: "", truncated: false, ended: Promise.resolve(), stop };
    const limit = Math.min(outputByteLimit ?? MAX_OUTPUT_CHARS, MAX_OUTPUT_CHARS);
    const show = (text: string) => {
      terminal.truncated ||= text.length > limit;
      terminal.output = text.slice(-limit);
    };
    const { inWall } = how;
    // A login shell reads the person's own start-up files, which the sandbox keeps shut. It would say so after every command.
    const run = inWall && script !== line ? line.replace(/^(\S+ )(['"]?)-lc\2(?=\s)/, "$1-c") : line;
    terminal.ended = executeInComputer({
      computer: { kind: inWall ? backend : "host" },
      projectPath,
      command: cwd && path.resolve(cwd) !== path.resolve(projectPath) ? `cd ${quoteFor(cwd, "posix")} && ${run}` : run,
      env: Object.fromEntries((env ?? []).map(({ name, value }) => [name, value])),
      maxOutputBytes: MAX_OUTPUT_CHARS,
      signal: stop.signal,
      onOutput: (text) => show(terminal.output + text),
      ...(inWall ? { wall: { ...rules, network: "ask", allowedHosts: gate.approvedHosts, onNetworkRequest: (r) => gate.authorizeNetworkHostDecision(r) } } : {}),
    }).then((res) => {
      const said = `${res.stdout}${res.stdout && res.stderr && !res.stdout.endsWith("\n") ? "\n" : ""}${res.stderr}${res.error ? `\n${res.error}` : ""}`;
      const stopped = inWall && !res.ok && !res.aborted && (Boolean(res.blockedHosts?.length) || stoppedAtFile(said, backend, projectPath) || NEEDED_NETWORK.test(said));
      if (stopped) this.tripped.add(script);
      show(stopped ? said + TRY_AGAIN : said);
      terminal.exit = { exitCode: res.exitCode ?? (res.aborted ? null : 1), ...(res.aborted ? { signal: "SIGTERM" } : {}) };
    });
    const terminalId = `term_${this.terminals.size + 1}`;
    this.terminals.set(terminalId, terminal);
    return { terminalId };
  }

  private find(id: string): Terminal {
    const terminal = this.terminals.get(id);
    if (!terminal) throw acp.RequestError.invalidParams(undefined, `There is no terminal ${id}.`);
    return terminal;
  }

  output({ terminalId }: acp.TerminalOutputRequest): acp.TerminalOutputResponse {
    const { output, truncated, exit } = this.find(terminalId);
    return { output, truncated, ...(exit ? { exitStatus: exit } : {}) };
  }

  async waitForExit({ terminalId }: acp.WaitForTerminalExitRequest): Promise<acp.WaitForTerminalExitResponse> {
    const terminal = this.find(terminalId);
    await terminal.ended;
    return terminal.exit!;
  }

  kill({ terminalId }: { terminalId: string }): void {
    this.find(terminalId).stop.abort();
  }

  /** Ends whatever still runs, such as a server it started. Nobody waits for that. */
  close(): void {
    for (const { stop } of this.terminals.values()) stop.abort();
  }
}
