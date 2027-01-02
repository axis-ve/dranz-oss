import os from "node:os";
import type { ModelEffort, ProviderModelInfo } from "@dranz-oss/protocol";
import { onJsonLine } from "./jsonl.js";
import { startProgram, terminateProcessGroup } from "./process.js";
import { providerChildEnv } from "./sandbox-env.js";
import { TtlCache } from "./ttl-cache.js";

/** Sizes handoff packets for providers that do not report a context length. Never shown as a model's own. */
export const ASSUMED_CONTEXT_TOKENS = 128_000;

const LIST_TTL_MS = 10 * 60_000;

/** The models a provider listed, or why it could not. */
export interface ModelListResult {
  models: ProviderModelInfo[];
  /** A plain reason for people. Set only when the list could not be read. */
  modelsError?: string;
  updatedAt?: string;
}

/** One provider's live list, kept for a few minutes. A failed read is reported, never covered by an older list. */
export class LiveModelList {
  private readonly cache = new TtlCache<ModelListResult>(LIST_TTL_MS);
  private inFlight?: Promise<ModelListResult>;

  constructor(private readonly read: () => Promise<ProviderModelInfo[]>) {}

  async get(forceRefresh = false): Promise<ModelListResult> {
    const fresh = !forceRefresh ? this.cache.get() : undefined;
    if (fresh) return fresh;
    this.inFlight ??= this.refresh().finally(() => {
      this.inFlight = undefined;
    });
    return this.inFlight;
  }

  private async refresh(): Promise<ModelListResult> {
    this.cache.clear();
    try {
      return this.cache.set({ models: await this.read(), updatedAt: new Date().toISOString() });
    } catch (err) {
      return { models: [], modelsError: err instanceof Error ? err.message : String(err) };
    }
  }
}

/** Effort levels for providers that send ids without a name. */
export function namedEfforts(ids: readonly string[]): ModelEffort[] {
  return ids.map((id) => ({
    id,
    label: id === "xhigh" ? "Extra high" : id.charAt(0).toUpperCase() + id.slice(1),
  }));
}

/** Drops fields the provider said nothing about. */
export function withoutUnset(row: ProviderModelInfo): ProviderModelInfo {
  return Object.fromEntries(Object.entries(row).filter(([, v]) => v !== undefined && v !== null)) as unknown as ProviderModelInfo;
}

export class HttpStatusError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

/** Options for `readJson`. */
export interface ReadJsonOptions {
  /** Who we are talking to, for error messages. */
  label: string;
  headers?: Record<string, string>;
  /** Sent as JSON with POST. */
  body?: unknown;
  timeoutMs?: number;
  maxBytes?: number;
}

/**
 * Reads JSON from a provider. Redirects are not followed, because the headers may carry a key.
 * Errors are our own words: fetch errors can quote the headers they were given.
 */
export async function readJson(url: string, opts: ReadJsonOptions): Promise<unknown> {
  const { label, headers, body, timeoutMs = 5_000, maxBytes = 8 * 1024 * 1024 } = opts;
  let res: Response;
  try {
    res = await fetch(url, {
      headers: { ...headers, ...(body ? { "Content-Type": "application/json" } : {}) },
      ...(body ? { method: "POST", body: JSON.stringify(body) } : {}),
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    throw new Error(
      err instanceof Error && err.name === "TimeoutError"
        ? `${label} did not answer within ${Math.round(timeoutMs / 1000)} seconds.`
        : `Could not reach ${label}.`,
    );
  }
  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    if (res.status >= 300 && res.status < 400) {
      throw new HttpStatusError(`${label} redirects to another address. Enter that address instead.`, res.status);
    }
    if (res.status === 401 || res.status === 403) {
      throw new HttpStatusError(
        headers?.Authorization ? `${label} rejected the API key.` : `${label} needs an API key.`,
        res.status,
      );
    }
    throw new HttpStatusError(`${label} answered with HTTP ${res.status}.`, res.status);
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for await (const chunk of res.body ?? []) {
      size += chunk.byteLength;
      if (size > maxBytes) break;
      chunks.push(chunk);
    }
  } catch {
    throw new Error(`${label} stopped answering part-way.`);
  }
  if (size > maxBytes) throw new Error(`${label} sent a list that is too large to read.`);
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new Error(`${label} did not answer with a model list.`);
  }
}

type JsonMessage = Record<string, unknown>;

export interface AskCliOptions<T> {
  label: string;
  first: JsonMessage;
  /** Returns the answer once it has it, and may send follow-up messages until then. */
  onMessage: (msg: JsonMessage, send: (msg: JsonMessage) => void) => T | undefined;
  timeoutMs?: number;
  /** What the CLI signs in with is in here. Without it, the CLI gets no secrets. */
  env?: NodeJS.ProcessEnv;
}

/** Asks a CLI that speaks one JSON message per line a question, without starting a turn. */
export function askCli<T>(binPath: string, args: string[], opts: AskCliOptions<T>): Promise<T> {
  const { label, first, onMessage, timeoutMs = 10_000 } = opts;
  return new Promise<T>((resolve, reject) => {
    const child = startProgram(binPath, args, {
      cwd: os.tmpdir(),
      env: opts.env ?? providerChildEnv(),
      stdio: ["pipe", "pipe", "ignore"],
    });
    const finish = (settle: () => void) => {
      clearTimeout(timer);
      void terminateProcessGroup(child, 2_000);
      settle();
    };
    const fail = (message: string) => finish(() => reject(new Error(message)));
    const timer = setTimeout(
      () => fail(`${label} did not list its models within ${Math.round(timeoutMs / 1000)} seconds.`),
      timeoutMs,
    );
    const send = (msg: JsonMessage) => {
      if (child.stdin.writable) child.stdin.write(`${JSON.stringify(msg)}\n`);
    };
    child.stdin.on("error", () => {});
    child.on("error", () => fail(`${label} could not be started.`));
    child.on("close", () => fail(`${label} stopped before listing its models.`));

    onJsonLine(child.stdout, (msg) => {
      try {
        const answer = onMessage(msg, send);
        if (answer !== undefined) finish(() => resolve(answer));
      } catch (err) {
        fail(err instanceof Error ? err.message : String(err));
      }
    });
    send(first);
  });
}
