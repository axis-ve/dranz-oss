import type {
  ProviderAdapter,
  ProviderId,
  ProviderTurnCallbacks,
  ProviderTurnRequest,
} from "@dranz-oss/protocol";
import { PermissionGate } from "@dranz-oss/providers";

export type Script = (tools: {
  req: ProviderTurnRequest;
  say: (text: string) => void;
  /** Goes through the real permission gate, like every adapter does. */
  act: (action: { name: string; input: Record<string, unknown>; run?: () => unknown }) => Promise<boolean>;
}) => Promise<void>;

/** A provider that does what a test tells it to. */
export function fakeProvider(id: ProviderId = "claude", sessions = true) {
  const requests: ProviderTurnRequest[] = [];
  let script: Script = async ({ say }) => say("Hello.");
  const capabilities = {
    streaming: true,
    vision: false,
    tools: true,
    mcp: true,
    sessions,
    maxContextTokens: 100_000,
    billingKind: "subscription" as const,
  };
  const adapter: ProviderAdapter = {
    id,
    label: id,
    capabilities,
    probe: async () => ({
      id,
      label: id,
      available: true,
      billingKind: "subscription",
      binaryPath: "/home/someone/bin/fake",
      endpoint: "http://10.0.0.1/secret",
      capabilities,
      models: [
        { id: `${id}-small`, label: "Small" },
        { id: `${id}-big`, label: "Big", isDefault: true },
      ],
    }),
    async runTurn(req: ProviderTurnRequest, callbacks: ProviderTurnCallbacks = {}) {
      requests.push(req);
      let text = "";
      let calls = 0;
      const gate = new PermissionGate({ ...req, provider: id, callbacks });
      const aborted = new Promise<never>((_, reject) =>
        req.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true }),
      );
      aborted.catch(() => {});
      callbacks.onSessionId?.(`${id}-session`);
      const work = script({
        req,
        say: (delta) => {
          text += delta;
          callbacks.onDelta?.(delta);
        },
        act: async ({ name, input, run }) => {
          const call = `call_${requests.length}_${++calls}`;
          callbacks.onToolCall?.({ id: call, name, input });
          const { allowed, reason } = await gate.authorize({
            toolName: name,
            command: typeof input.command === "string" ? input.command : undefined,
            targetPaths: typeof input.file_path === "string" ? [input.file_path] : [],
          });
          const came = allowed ? await run?.() : undefined;
          const output = typeof came === "string" ? came : allowed ? "ok" : (reason ?? "denied");
          callbacks.onToolResult?.({ id: call, name, output, isError: !allowed || output.startsWith("Error") });
          return allowed;
        },
      });
      await Promise.race([work, aborted]);
      return { provider: id, model: req.pin.model, text, inputTokens: 1, outputTokens: 1, cachedInputTokens: 0, durationMs: 1 };
    },
  };
  return {
    adapter,
    requests,
    does: (next: Script) => {
      script = next;
    },
  };
}

/** Resolves when `check` first returns something. */
export async function until<T>(check: () => T | undefined | false | null, what = "condition"): Promise<T> {
  const deadline = Date.now() + (process.platform === "win32" ? 90_000 : 15_000); // See `testTimeout` in vitest.config.ts.
  while (Date.now() < deadline) {
    const value = check();
    if (value) return value;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error(`Timed out waiting for ${what}`);
}
