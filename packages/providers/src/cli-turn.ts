import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { effectiveMode } from "@dranz-oss/handoff/permissions";
import {
  ProviderError,
  type DranzPolicyFile,
  type McpServerSpec,
  type ProviderAdapter,
  type ProviderId,
  type ProviderPrivacyContext,
  type ProviderStatus,
  type ProviderTurnCallbacks,
  type ProviderTurnRequest,
} from "@dranz-oss/protocol";
import { PermissionGate } from "./permission-gate.js";
import { terminateProcessGroup, trackChildProcess } from "./process.js";
import { filterMcpServersForPrivacy } from "./mcp-privacy.js";
import { ReplyText, type MissingServer } from "./reply-text.js";
import { wallRulesFromPolicy, wrapMcpSpecsWithWall } from "./wall.js";
import { ActiveToolTracker, IdleWatchdog, orStopped } from "./watchdog.js";

/** Builds a `ProviderStatus` for a CLI-backed adapter with shared defaults. */
export function cliProbeStatus(
  adapter: Pick<ProviderAdapter, "id" | "label" | "capabilities">,
  opts: Omit<Partial<ProviderStatus>, "id" | "label" | "capabilities" | "billingKind"> & { available: boolean },
): ProviderStatus {
  const { gateLimits, ...rest } = opts;
  return {
    id: adapter.id,
    label: adapter.label,
    billingKind: adapter.capabilities.billingKind,
    capabilities: adapter.capabilities,
    models: [],
    ...rest,
    ...(gateLimits && gateLimits.length > 0 ? { gateLimits } : {}),
  };
}

export interface CliTurnHarnessOptions {
  provider: ProviderId;
  providerPrivacyCtx?: ProviderPrivacyContext;
  label: string;
  req: ProviderTurnRequest;
  callbacks: ProviderTurnCallbacks;
  idleTimeoutMs: number;
  heartbeatIntervalMs: number;
  onAbort?: (err: ProviderError) => void;
  onTimeout?: (err: ProviderError) => void;
  /** True ONLY when an OS sandbox wall enforces project containment, credentials, control files, and denyPaths. */
  wallEnforced?: boolean;
  /** Terminate any attached child process on `dispose()` (defaults to `true`). */
  terminateOnDispose?: boolean;
}

/** Sets up the shared watchdog, tool heartbeat tracker, permission gate, reply buffer, and abort teardown for a CLI turn. */
export function createCliTurnHarness(opts: CliTurnHarnessOptions) {
  const { provider, label, req, callbacks, idleTimeoutMs, heartbeatIntervalMs, terminateOnDispose = true } = opts;
  const start = Date.now();
  const abortedError = () => new ProviderError(`${label} turn aborted`, { code: "aborted", provider, retryable: false });
  const timeoutError = (cause?: unknown) =>
    new ProviderError(`${label} said nothing for ${Math.max(1, Math.round(idleTimeoutMs / 60_000))} minutes, so it was stopped. Its work so far is kept. Send a message to go on.`, {
      code: "network_error",
      provider,
      retryable: true,
      ...(cause !== undefined ? { cause } : {}),
    });

  if (req.signal?.aborted) throw abortedError();

  let trackedChild: ChildProcessWithoutNullStreams | undefined;
  let stderrBuf = "";
  let ended: Promise<unknown> = Promise.resolve();
  const killChild = () => { if (trackedChild) ended = Promise.all([ended, terminateProcessGroup(trackedChild)]); };

  const turnOver = new AbortController();
  const watchdog = new IdleWatchdog(idleTimeoutMs, () => {
    turnOver.abort();
    killChild();
    opts.onTimeout?.(timeoutError());
  });
  watchdog.touch();

  const activeTools = new ActiveToolTracker({ watchdog, intervalMs: heartbeatIntervalMs, onProgress: callbacks.onToolProgress });
  const gate = new PermissionGate({
    ...req,
    provider,
    ...(opts.providerPrivacyCtx ? { providerPrivacyCtx: opts.providerPrivacyCtx } : {}),
    ...(opts.wallEnforced !== undefined ? { wallEnforced: opts.wallEnforced } : {}),
    idleWatchdog: watchdog,
    activeTools,
    signal: turnOver.signal,
    callbacks,
  });
  const reply = new ReplyText(callbacks.onDelta);

  const missing: MissingServer[] = [];
  let endServers: (() => Promise<void>) | undefined;

  const onAbort = () => {
    turnOver.abort();
    killChild();
    opts.onAbort?.(abortedError());
  };
  req.signal?.addEventListener("abort", onAbort, { once: true });

  return {
    turnOver,
    watchdog,
    activeTools,
    gate,
    reply,
    get stderr() { return stderrBuf; },
    elapsedMs: () => Date.now() - start,
    abortedError,
    timeoutError,
    attachChild(child: ChildProcessWithoutNullStreams, info: { command: string; args?: string[]; cwd?: string }, { captureStderr = false } = {}) {
      trackedChild = child;
      trackChildProcess(child, info);
      child.stdout.on("data", () => watchdog.touch());
      child.stderr.on("data", (chunk: Buffer) => {
        watchdog.touch();
        if (captureStderr && stderrBuf.length < 4096) stderrBuf += chunk.toString("utf8");
      });
    },
    killChild,
    /** The turn's tool servers, each in the sandbox, for an agent that starts them itself. None once Stop is pressed. */
    async toolServers(policy: DranzPolicyFile | null): Promise<McpServerSpec[]> {
      const allowed = req.enableTools === false ? [] : filterMcpServersForPrivacy(req.mcpServers, req.privacyTier);
      if (allowed.length === 0) return [];
      const mode = effectiveMode(req.permissionMode, policy);
      const wrapping = wrapMcpSpecsWithWall(allowed, {
        projectPath: req.projectPath,
        policy: {
          ...wallRulesFromPolicy(policy),
          network: req.privacyTier === "strict_local" ? "none" : mode === "full_auto" ? "full" : "ask",
          allowedHosts: gate.approvedHosts,
          onNetworkRequest: (r) => gate.authorizeNetworkHostDecision(r),
        },
        onUnsandboxedFallback: async ({ name, command, reason }) => {
          const auth = await gate.authorize({
            toolName: "mcp_server",
            title: `Start tool server ${name ?? command} without OS sandbox`,
            detail: `${command}\n\n${reason}`,
            unsandboxed: true,
            mustAsk: `No OS sandbox is available to isolate tool server ${name ?? command}. ${reason}`,
          });
          return auth.allowed;
        },
      });
      endServers = async () => (await wrapping).cleanup();
      const { specs, failed } = await orStopped(wrapping, turnOver.signal, abortedError).catch(() => ({ specs: [], failed: [] }));
      missing.push(...failed);
      return specs;
    },
    /** For a server that the agent itself could not start. */
    serverFailed(name: string, reason: string): void {
      if (!missing.some((one) => one.name === name)) missing.push({ name, reason });
    },
    /** Call when the agent is done, with its reason for it. */
    endReply: (stopReason?: string) => reply.end([stopReason], missing),
    /** Waits, on Windows, until the program is gone. Then the folder it worked in is free again. */
    async dispose(): Promise<void> {
      req.signal?.removeEventListener("abort", onAbort);
      turnOver.abort();
      activeTools.clear();
      watchdog.clear();
      if (terminateOnDispose) killChild();
      await ended;
      const tidied = endServers?.().catch(() => {});
      // Stop can come while they are still being set up, and nobody waits for that.
      if (!req.signal?.aborted) await tidied;
    },
  };
}
