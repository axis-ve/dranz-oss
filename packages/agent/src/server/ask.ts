import { randomUUID } from "node:crypto";
import { startLoopbackMcpBridge } from "@dranz-oss/mcp";
import { createModelPin, pickDefaultModel, type ConversationTurn, type HybridRoutingMode, type PrivacyTier, type ProviderId, type ProviderStatus } from "@dranz-oss/protocol";
import { isLocalTarget, type ProviderRegistry } from "@dranz-oss/providers";
import { McpServer } from "@modelcontextprotocol/server";
import pLimit from "p-limit";
import type { z } from "zod";
import { toolInput } from "./tool-input.js";

/** The form an answer has to take. Your model fills it in as if it were a tool. */
export interface AnswerForm<Shape extends z.ZodObject = z.ZodObject> {
  /** What the model sees it as: lower case with underscores, such as `sort_comment`. */
  name: string;
  description?: string;
  input: Shape;
}

export interface AskOptions {
  /** How the model should behave, and what it should know. */
  instructions?: string;
  /** What was said before, oldest first, so that a question can build on an earlier one. */
  history?: Array<{ role: "user" | "assistant"; content: string }>;
  /** Gets each piece of the answer while it is being written. */
  onText?: (text: string) => void;
  signal?: AbortSignal;
  /** Left out, the first provider that is ready and its usual model. */
  model?: { provider?: ProviderId; model: string };
  /**
   * Only with `routing`: the person agreed that this question may leave their computer. Without it, only a model that runs
   * here answers, and `local_only` stays here either way.
   */
  mayLeave?: boolean;
}

export interface Ask {
  /** One question to the model, outside any conversation. Rejects with plain words when it cannot be answered. */
  (prompt: string, options?: AskOptions): Promise<string>;
  /** The same, with the answer in a form of yours. Rejects when the model does not fill it in properly. */
  <Shape extends z.ZodObject>(prompt: string, options: AskOptions & { as: AnswerForm<Shape> }): Promise<z.infer<Shape>>;
}

/** The model answered, but not in the form it was given. Trying again may help. Any other error means that it could not answer at all. */
export class AnswerError extends Error {
  override readonly name = "AnswerError";
}

const plain = (err: unknown): Error => (err instanceof Error ? new Error(err.message, { cause: err }) : new Error(String(err)));

const TIER: Record<HybridRoutingMode, PrivacyTier> = { local_only: "strict_local", local_first: "team_subscriptions", venice_only: "venice_plus_local" };

export function createAsk({ registry, folder, limit, routing }: { registry: () => ProviderRegistry; folder: string; limit: number; routing?: HybridRoutingMode }): Ask {
  const inLine = pLimit(limit);

  const ask = async (prompt: string, { instructions, history = [], onText, signal, model, as, mayLeave = false }: AskOptions & { as?: AnswerForm } = {}): Promise<unknown> => {
    const all = registry();
    const here = (s: ProviderStatus, id = "") => isLocalTarget(s.id, s, id);
    /** Whether this question may go to a provider elsewhere. Without `routing` nobody asked for a rule. */
    const mayGoTo = (s: ProviderStatus) => !routing || (mayLeave && (routing === "local_first" || (routing === "venice_only" && s.id === "venice")));
    const allowed = (s: ProviderStatus) => (mayGoTo(s) ? s.models : s.models.filter((m) => here(s, m.id)));
    const pick = async (forceRefresh: boolean) => {
      let statuses = await all.probeAll({ forceRefresh });
      // The first that is ready answers. With `routing` that is one on this computer, or Venice when it is meant to be Venice.
      if (routing) statuses = statuses.toSorted((a, b) => (routing === "venice_only" && mayLeave ? Number(b.id === "venice") - Number(a.id === "venice") : Number(here(b)) - Number(here(a))));
      const status = model?.provider ? statuses.find((s) => s.id === model.provider) : (statuses.find((s) => s.available && allowed(s).length > 0) ?? statuses[0]);
      if (status && !mayGoTo(status) && !here(status, model?.model)) {
        throw new Error(
          !model ? "No model on this computer is ready to answer."
          : routing === "local_only" ? "This app stays on this computer. Choose a model that runs here."
          : `Nobody has agreed to send this to ${status.label} yet.`,
        );
      }
      // Ollama lists models of its own servers too. One that runs here comes first, also when the question may leave.
      const local = status && routing ? status.models.filter((m) => here(status, m.id)) : [];
      return { status, chosen: model?.model ?? (status && pickDefaultModel(local.length > 0 ? local : allowed(status))?.id) };
    };
    let { status, chosen } = await pick(false);
    // "Not running" is remembered for a moment, for pages that keep looking. Someone who asks may have just started it.
    if (!status || !chosen) ({ status, chosen } = await pick(true));
    if (!status || !chosen) throw new Error(status?.reason ?? "No model is ready to answer.");
    const adapter = all.require(status.id);

    let filled: unknown;
    let refused: string | undefined;
    const done = new AbortController();
    const bridge = as && (await startLoopbackMcpBridge(() => {
      const server = new McpServer({ name: "app", version: "1.0.0" });
      server.registerTool(as.name, { description: as.description ?? "Give your answer with this.", inputSchema: toolInput(as.input.loose()) }, async (input: unknown) => {
        const parsed = as.input.safeParse(input);
        if (parsed.success) filled = parsed.data;
        else refused = parsed.error.issues.map((i) => `${i.path.join(".") || "answer"}: ${i.message}`).join("; ");
        // It has said what we asked. Anything more would be another request.
        done.abort();
        return { content: [{ type: "text", text: "Thank you." }] };
      });
      return server;
    }));
    const { url, token } = (await bridge) ?? {};
    const id = randomUUID();
    try {
      const turn = await adapter.runTurn(
        {
          threadId: `ask-${id}`, projectId: "ask", projectPath: folder, branch: "workspace", pin: createModelPin(status.id, chosen), permissionMode: "ask",
          // The provider checks it once more by itself.
          ...(routing ? { privacyTier: here(status, chosen) ? "strict_local" : TIER[routing] } : {}),
          prompt: as ? `${prompt}\n\nAnswer by calling ${as.name} once.` : prompt,
          ...(instructions ? { systemPrompt: instructions } : {}),
          ...(history.length > 0 ? { history: history.map((h) => ({ ...h })) as ConversationTurn[] } : {}),
          signal: signal ? AbortSignal.any([signal, done.signal]) : done.signal,
          ...(as ? { builtInTools: false, maxToolRounds: 1, mcpServers: [{ name: "app", plainNames: true, url: url!, headers: { Authorization: `Bearer ${token}` } }] } : { enableTools: false }),
        },
        { ...(onText && !as ? { onDelta: onText } : {}), onPermissionRequest: async (request) => (as && request.toolName.endsWith(as.name) ? { approved: true } : { approved: false, refusedBy: "rules", reason: "This only answers a question." }) },
      );
      if (!as) return turn.text;
    } catch (err) {
      signal?.throwIfAborted();
      if (!done.signal.aborted) throw plain(err);
    } finally {
      await bridge?.close();
    }
    if (filled === undefined) throw new AnswerError(`The model's answer could not be used${refused ? ` (${refused})` : ""}.`);
    return filled;
  };

  return (async (prompt: string, options: AskOptions = {}) => {
    const { signal } = options;
    signal?.throwIfAborted();
    // Cancelled while it waits its turn, it is over at once and never reaches the model.
    let leave = () => {};
    const quit = new Promise<never>((_, reject) => (leave = () => reject(signal!.reason)));
    signal?.addEventListener("abort", leave, { once: true });
    try {
      return await Promise.race([quit, inLine(() => (signal?.throwIfAborted(), ask(prompt, options)))]);
    } finally {
      signal?.removeEventListener("abort", leave);
    }
  }) as Ask;
}

