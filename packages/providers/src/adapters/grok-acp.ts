import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  ProviderError,
  type ProviderModelInfo,
  type ProviderTurnRequest,
} from "@dranz-oss/protocol";
import { findGrok } from "../discovery.js";
import type { PermissionGate } from "../permission-gate.js";
import { foldersUpFrom } from "../repository-files.js";
import { providerChildEnv } from "../sandbox-env.js";
import { describeHookSources } from "./agy-home.js";
import { AcpAdapter } from "./acp.js";

/** Options for `GrokAcpAdapter`. */
export interface GrokAcpAdapterOptions {
  binaryPath?: string;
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

/** Runs turns with the Grok Build CLI (`grok`) on this computer over standard ACP (`grok agent --no-leader stdio`). */
export class GrokAcpAdapter extends AcpAdapter {
  override readonly id = "grok" as const;
  override readonly label = "Grok Build";

  private readonly repositorySettings: boolean;

  constructor(opts: GrokAcpAdapterOptions = {}) {
    super({
      id: "grok",
      label: "Grok Build",
      binaryPath: opts.binaryPath,
      args: opts.args ?? ["agent", "--no-leader", "stdio"],
      env: opts.env,
      icon: "grok",
      idleTimeoutMs: opts.idleTimeoutMs,
      heartbeatIntervalMs: opts.heartbeatIntervalMs,
      isCustomAcp: false,
    });
    this.repositorySettings = opts.repositorySettings ?? false;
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
