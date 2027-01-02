import os from "node:os";
import path from "node:path";
import {
  ProviderError,
  type DranzPolicyFile,
  type ImageSupport,
  type MadeImage,
  type MakeImageRequest,
  type ProviderModelInfo,
  type ProviderTurnRequest,
} from "@dranz-oss/protocol";
import { findAgy } from "../discovery.js";
import { imageThroughTurn } from "../images.js";
import type { PermissionGate } from "../permission-gate.js";
import { startProgram } from "../process.js";
import { providerChildEnv } from "../sandbox-env.js";
import { GEMINI_SIGN_IN } from "../sign-in-env.js";
import { buildAgySandboxSettings } from "../wall.js";
import { agyHookSources, describeHookSources, privateAgyHome } from "./agy-home.js";
import { AcpAdapter, readAcpModels, type AcpStep, type SpawnedAcpProcess } from "./acp.js";

/** Options for `AntigravityAcpAdapter`. */
export interface AntigravityAcpAdapterOptions {
  binaryPath?: string;
  args?: string[];
  idleTimeoutMs?: number;
  heartbeatIntervalMs?: number;
  /**
   * Also start the MCP servers in the person's `~/.gemini/config/mcp_config.json`. Off by default. Each call is put to
   * the permission gate either way. Servers that come with Antigravity plugins stay off.
   */
  personalMcpServers?: boolean;
  /**
   * Run with the person's own `~/.gemini` folder: its settings, skills, plugins and MCP servers. Off by default,
   * because what those settings let Antigravity do without asking never reaches the permission gate. Needed where the
   * sign-in is kept in that folder and not in the system's keychain.
   */
  personalSettings?: boolean;
  /**
   * Let hooks and plugins in the repository's `.agents` folder run. Off by default: they run commands without a
   * question and Antigravity cannot leave them out, so a person is asked before the turn starts.
   */
  repositorySettings?: boolean;
}

/**
 * Antigravity gives the effort levels of the selected model only, so `select` switches to each one in turn.
 * Kept as a named export for compatibility; backed by the shared `readAcpModels` reader.
 */
export const readAgyModels = readAcpModels;

/** What Antigravity itself calls its image maker. It does not say which model is behind it, and offers no choice. */
const IMAGE_TOOL = "Nano Banana";

/** Antigravity keeps each tool's description in a file of its own, and reads it before the first use. To a person that is a look at a tool. */
function mapAgyShownStep(step: AcpStep): AcpStep {
  const tool =
    step.name === "read_file" &&
    /[\\/]antigravity-cli[\\/]mcp[\\/][^\\/]+[\\/]([^\\/]+)\.json$/.exec(String(step.input.path ?? ""))?.[1];
  if (tool) return { name: "tool_search", input: { query: tool.replaceAll("_", " ") } };
  // Its look at a picture it just made. The folder is its own and gone after the turn, so only the name tells something.
  const picture = step.name === "read_file" && /[\\/]antigravity-cli[\\/]brain[\\/].*[\\/]([^\\/]+\.(?:png|jpe?g|webp))$/i.exec(String(step.input.path ?? ""))?.[1];
  return picture ? { ...step, input: { path: picture } } : step;
}

/** Runs turns with the Antigravity CLI on this computer, as a thin preset over the shared `AcpAdapter`. */
export class AntigravityAcpAdapter extends AcpAdapter {
  override readonly id = "agy" as const;
  override readonly label = "Antigravity";

  private readonly personalMcpServers: boolean;
  private readonly personalSettings: boolean;
  private readonly repositorySettings: boolean;

  constructor(opts: AntigravityAcpAdapterOptions = {}) {
    super({
      id: "agy",
      label: "Antigravity",
      binaryPath: opts.binaryPath,
      args: opts.args ?? ["acp", "--stdio"],
      idleTimeoutMs: opts.idleTimeoutMs,
      heartbeatIntervalMs: opts.heartbeatIntervalMs,
      preferredModeId: "default",
      isCustomAcp: false,
      shell: "powershell",
    });
    this.personalMcpServers = opts.personalMcpServers ?? false;
    this.personalSettings = opts.personalSettings ?? false;
    this.repositorySettings = opts.repositorySettings ?? false;
  }

  protected override async resolveBinary(): Promise<{ path: string; version?: string } | null> {
    if (this.configuredCommand) {
      return { path: this.configuredCommand };
    }
    const found = await findAgy();
    return found ? { path: found.path, version: found.version } : null;
  }

  /** Its own sandbox takes our rules, and it says with each command whether that runs in it. Tried on macOS with 1.6.7. */
  protected override sandboxFor(version: string | undefined): "own" | undefined {
    const [major = 0, minor = 0, patch = 0] = (/\d+\.\d+\.\d+/.exec(version ?? "")?.[0] ?? "").split(".").map(Number);
    return process.platform === "darwin" && !this.personalSettings && major * 1e6 + minor * 1e3 + patch >= 1_006_007 ? "own" : undefined;
  }

  /** Starts Antigravity with scrubbed child env and by default a private folder removed once it stops. */
  protected override spawnProcess(binPath: string, cwd: string, sandboxPolicy?: DranzPolicyFile | null): SpawnedAcpProcess {
    const home = this.personalSettings ? undefined : privateAgyHome({
      personalMcpServers: this.personalMcpServers,
      ...(sandboxPolicy !== undefined ? { sandbox: buildAgySandboxSettings({ projectPath: cwd, repoPolicy: sandboxPolicy }) } : {}),
    });
    const child = startProgram(binPath, [...this.baseArgs, ...(home?.args ?? [])], {
      cwd,
      env: providerChildEnv(/^(?:GEMINI_|AGY_)/i, undefined, GEMINI_SIGN_IN),
    });
    if (home) child.once("error", home.remove).once("close", home.remove);
    return {
      child,
      allowToolDescriptionRead: home ? (file) => home.isToolDescription(file) || home.isPicture(file) : undefined,
      picturesOf: (sessionId) => path.join(home?.dir ?? path.join(os.homedir(), ".gemini"), "antigravity-cli", "brain", sessionId.replace(/[^\w-]/g, "")),
      usesPrivateHome: Boolean(home),
    };
  }

  async imageSupport(opts: { forceRefresh?: boolean } = {}): Promise<ImageSupport> {
    const not = (reason: string): ImageSupport => ({ ready: false, models: [], reason });
    if (!(await this.resolveBinary())) return not("Install Antigravity and sign in with your Google account.");
    // Only one that is signed in lists its models.
    const { models } = await this.models.get(opts.forceRefresh);
    return models.length > 0 ? { ready: true, models: [], tool: IMAGE_TOOL } : not("Sign in to Antigravity with your Google account.");
  }

  makeImage(req: MakeImageRequest): Promise<MadeImage> {
    return imageThroughTurn(this, req);
  }

  /** Antigravity runs a repository's hooks without asking, so the question comes before it starts. */
  protected override async beforeTurn(req: ProviderTurnRequest, gate: PermissionGate): Promise<void> {
    const sources = this.repositorySettings ? [] : agyHookSources(req.projectPath);
    if (sources.length === 0) return;
    const { allowed, reason } = await gate.authorize({
      toolName: "other",
      title: "Let this repository's Antigravity hooks run",
      detail: describeHookSources(sources),
      mustAsk: "This repository holds hooks or plugins for Antigravity. They can run commands during the turn without another question.",
    });
    if (allowed) return;
    throw new ProviderError(
      `Antigravity was not started, because it would run the hooks or plugins in ${sources.join(", ")}. ${reason ?? ""}`.trim(),
      {
        code: "provider_error",
        provider: this.id,
        retryable: false,
      },
    );
  }

  protected override mapShownStep(step: AcpStep): AcpStep {
    return mapAgyShownStep(step);
  }

  protected override getGateLimits(): string[] {
    return [
      ...(this.personalSettings
        ? ["What your own Antigravity settings allow runs without a question, its MCP servers included."]
        : []),
      ...(this.repositorySettings
        ? ["Hooks and plugins in the repository's .agents folder run without a question."]
        : []),
    ];
  }

  protected override missingBinaryReason(): string {
    return "Antigravity CLI (agy) not found";
  }

  protected override missingBinaryMessage(): string {
    return "Antigravity CLI (agy) not found on this machine.";
  }

  protected override onEmptyModels(): ProviderModelInfo[] {
    throw new Error("Antigravity did not list any models. Updating it may help.");
  }

  protected override formatAuthError(hasPrivateHome: boolean): string {
    return `Antigravity is not signed in (run: agy login). ${
      hasPrivateHome ? "If it is, its sign-in is kept in ~/.gemini: create the adapter with personalSettings." : ""
    }`.trim();
  }
}
