import type { ChildProcessWithoutNullStreams } from "node:child_process";
import {
  ProviderError,
  type ProviderAdapter,
  type ProviderId,
  type ProviderPrivacyContext,
  type ProviderStatus,
  type ProviderTurnCallbacks,
  type ProviderTurnRequest,
} from "@dranz-oss/protocol";
import { PermissionGate } from "./permission-gate.js";
import { terminateProcessGroup, trackChildProcess } from "./process.js";
import { ReplyText } from "./reply-text.js";
import { ActiveToolTracker, IdleWatchdog } from "./watchdog.js";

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
  const killChild = () => { if (trackedChild) terminateProcessGroup(trackedChild); };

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
    dispose() {
      req.signal?.removeEventListener("abort", onAbort);
      turnOver.abort();
      activeTools.clear();
      watchdog.clear();
      if (terminateOnDispose) killChild();
    },
  };
}
