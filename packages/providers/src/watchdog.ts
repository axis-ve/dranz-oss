import type { ProviderTurnCallbacks } from "@dranz-oss/protocol";

/** Building a whole app takes a small model about a hundred. Going in circles is noticed long before this. */
export const DEFAULT_MAX_TOOL_ROUNDS = 200;
/** A model on this computer can take minutes over a long conversation before its first word. */
export const DEFAULT_STREAM_IDLE_TIMEOUT_MS = 10 * 60_000;
/** An agent says nothing while it thinks or writes a long file. One that has ended is noticed at once, whatever this is. */
export const DEFAULT_CLI_IDLE_TIMEOUT_MS = 15 * 60_000;
/** Some agents do their work, write about it, and then never say that they are done, for example while a server they started still runs. */
export const QUIET_AFTER_REPLY_MS = 4 * 60_000;
/** The same for a turn that only writes: it runs nothing, so after its text there is nothing to wait for. */
export const QUIET_AFTER_TEXT_MS = 20_000;
export const DEFAULT_TOOL_HEARTBEAT_MS = 60_000;

/** Formats elapsed running time for live UI heartbeats (e.g. "still running, 4 min"). */
export function formatStillRunning(elapsedMs: number): string {
  const mins = Math.floor(elapsedMs / 60_000);
  if (mins >= 1) return `still running, ${mins} min`;
  const secs = Math.max(1, Math.floor(elapsedMs / 1_000));
  return `still running, ${secs}s`;
}

/** Fires when nothing has happened for a while. Unlike AbortSignal.timeout it starts over on activity, and waits while a person decides or a command runs. */
export class IdleWatchdog {
  private timer?: ReturnType<typeof setTimeout>;
  private pauseDepth = 0;
  private fired = false;
  private touchedAt = Date.now();
  private readonly timeoutMs: number;
  private readonly onTimeout: () => void;

  constructor(timeoutMs: number, onTimeout: () => void) {
    this.timeoutMs = timeoutMs;
    this.onTimeout = onTimeout;
  }

  get didTimeout(): boolean {
    return this.fired;
  }

  /** Milliseconds since the last sign of life. None pass while a person decides or a command runs. */
  get quietMs(): number {
    return this.pauseDepth > 0 ? 0 : Date.now() - this.touchedAt;
  }

  touch(): void {
    this.touchedAt = Date.now();
    if (this.fired || this.pauseDepth > 0 || this.timeoutMs <= 0) return;
    this.clear();
    this.timer = setTimeout(() => {
      this.fired = true;
      this.onTimeout();
    }, this.timeoutMs);
    this.timer.unref?.();
  }

  pause(): void {
    this.pauseDepth++;
    this.clear();
  }

  resume(): void {
    if (this.pauseDepth > 0) this.pauseDepth--;
    if (this.pauseDepth === 0) this.touch();
  }

  clear(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
  }
}

/** Waits for something, but not past Stop. What it waited for goes on by itself, so whoever began it still tidies up after it. */
export function orStopped<T>(work: Promise<T>, signal: AbortSignal | undefined, error: () => Error): Promise<T> {
  return new Promise((resolve, reject) => {
    const stop = () => reject(error());
    if (signal?.aborted) stop();
    signal?.addEventListener("abort", stop, { once: true });
    work.then(resolve, reject).finally(() => signal?.removeEventListener("abort", stop));
  });
}

interface RunningTool {
  name: string;
  startedAt: number;
  timer?: ReturnType<typeof setInterval>;
}

/**
 * Tracks actively executing commands/tools for a turn: pauses the idle watchdog while any tool is running
 * (so quiet builds/tests >3 min are never killed) and emits periodic "still running, N min" progress heartbeats.
 */
export class ActiveToolTracker {
  private readonly running = new Map<string, RunningTool>();
  private readonly watchdog?: IdleWatchdog;
  private readonly intervalMs: number;
  private readonly onProgress?: ProviderTurnCallbacks["onToolProgress"];
  private progressPaused = 0;

  constructor(opts: {
    watchdog?: IdleWatchdog;
    intervalMs?: number;
    onProgress?: ProviderTurnCallbacks["onToolProgress"];
  } = {}) {
    this.watchdog = opts.watchdog;
    this.intervalMs = opts.intervalMs ?? DEFAULT_TOOL_HEARTBEAT_MS;
    this.onProgress = opts.onProgress;
  }

  start(id: string, name: string): void {
    if (!id || this.running.has(id)) return;
    const startedAt = Date.now();
    this.watchdog?.pause();
    let timer: ReturnType<typeof setInterval> | undefined;
    if (this.intervalMs > 0) {
      timer = setInterval(() => {
        if (this.progressPaused > 0) return;
        const elapsedMs = Math.max(0, Date.now() - startedAt);
        this.onProgress?.({ id, name, elapsedMs, message: formatStillRunning(elapsedMs) });
      }, this.intervalMs);
      timer.unref?.();
    }
    this.running.set(id, { name, startedAt, timer });
  }

  finish(id: string): void {
    const entry = this.running.get(id);
    if (!entry) return;
    if (entry.timer) clearInterval(entry.timer);
    this.running.delete(id);
    this.watchdog?.resume();
  }

  /** Suppresses "still running" heartbeats while waiting for a human permission decision. */
  pauseProgress(): void {
    this.progressPaused++;
  }

  resumeProgress(): void {
    if (this.progressPaused > 0) this.progressPaused--;
  }

  clear(): void {
    for (const entry of this.running.values()) {
      if (entry.timer) clearInterval(entry.timer);
    }
    const count = this.running.size;
    this.running.clear();
    for (let i = 0; i < count; i++) this.watchdog?.resume();
  }
}
