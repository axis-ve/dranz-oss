import type { DranzStore } from "@dranz-oss/handoff";
import {
  pickDefaultModel,
  type HybridRoutingMode,
  type ProviderStatus,
  type ThreadRecord,
} from "@dranz-oss/protocol";
import { evaluateEscalation, findModel, isLocalTarget, needsLeaveComputerConfirmation, type ProviderRegistry } from "@dranz-oss/providers";
import type { AgentMessage, Route, ThreadRouting } from "../shared.js";

const OFFERS = {
  context_size: "This conversation is getting long for a local model.",
  missing_capability: "This job needs something the local model can't do.",
  repeated_failures: "The local model keeps getting stuck on this.",
} as const;

/**
 * Where each thread may run. `local_only` is the store's own `strict_local`, which every way out of a thread already
 * checks: turns, handoffs, delegated work and teams. This only adds what the store has no place for.
 */
export class Routing {
  constructor(
    private readonly store: DranzStore,
    private readonly registry: ProviderRegistry,
    /** How new threads start. */
    readonly start: HybridRoutingMode,
  ) {
    store.db.exec("CREATE TABLE IF NOT EXISTS agent_routing (thread_id TEXT PRIMARY KEY, mode TEXT NOT NULL, may_leave INTEGER NOT NULL DEFAULT 0);");
  }

  of(thread: ThreadRecord): Omit<ThreadRouting, "offer"> {
    const row = this.store.db.prepare("SELECT mode, may_leave FROM agent_routing WHERE thread_id = ?").get(thread.id) as
      | { mode?: string; may_leave?: number }
      | undefined;
    const mayLeave = row?.may_leave === 1;
    // Keep strict_local authoritative when no routing row exists or when mayLeave is already granted.
    const mode =
      row?.mode === "local_only" || row?.mode === "local_first" || row?.mode === "venice_only"
        ? thread.privacyTier === "strict_local" && mayLeave
          ? "local_only"
          : row.mode
        : thread.privacyTier === "strict_local"
          ? "local_only"
          : this.start;
    return { mode, mayLeave };
  }

  set(thread: ThreadRecord, { mode, mayLeave }: Omit<ThreadRouting, "offer">): ThreadRecord {
    // Switching to local_only always clears any prior cloud leave approval so later switches must re-confirm.
    const effectiveMayLeave = mode === "local_only" ? false : mayLeave;
    this.store.db
      .prepare("INSERT INTO agent_routing (thread_id, mode, may_leave) VALUES (?, ?, ?) ON CONFLICT(thread_id) DO UPDATE SET mode = excluded.mode, may_leave = excluded.may_leave")
      .run(thread.id, mode, effectiveMayLeave ? 1 : 0);
    // Until the user has confirmed leaving this computer, enforce strict_local downstream (offline sandboxes, redirect blocking, cloud guards).
    const privacyTier =
      mode === "local_only" || !effectiveMayLeave
        ? "strict_local"
        : mode === "venice_only"
          ? "venice_plus_local"
          : "team_subscriptions";
    return this.store.updateThread(thread.id, { privacyTier });
  }

  isLocal({ provider, model }: Route, status = this.registry.lastStatus(provider)): boolean {
    return isLocalTarget(provider, status ?? this.registry.get(provider), model);
  }

  /** Who would receive a message sent now, when nobody has agreed to that yet. */
  leavingTo({ provider, model }: Route, mayLeave: boolean): string | undefined {
    const status = this.registry.lastStatus(provider) ?? this.registry.get(provider);
    const { required, location } = needsLeaveComputerConfirmation({ provider, status, model, cloudApproved: mayLeave });
    return required ? location.providerLabel : undefined;
  }

  label({ provider, model }: Route): string {
    const status = this.registry.lastStatus(provider) ?? this.registry.get(provider);
    const { location } = needsLeaveComputerConfirmation({ provider, status, model, cloudApproved: true });
    return location.executionLocation === "local" ? `On this computer · ${location.providerLabel}` : `Sent to ${location.providerLabel}`;
  }

  /** What a thread in this mode starts with. Venice comes without a model: which one to pay for is the person's choice. */
  route(mode: HybridRoutingMode, statuses: ProviderStatus[], messages: AgentMessage[] = []): Route | undefined {
    if (mode === "venice_only") return this.registry.get("venice") && { provider: "venice", model: messages.findLast((m) => m.provider === "venice")?.model ?? "" };
    const here = statuses.filter((s) => this.isLocal({ provider: s.id, model: "" }, s)).map((s) => ({ ...s, models: s.models.filter((m) => !m.remoteHost) }));
    const best = here.find((s) => s.available && s.models.length > 0) ?? here[0];
    return best && { provider: best.id, model: pickDefaultModel(best.models)?.id ?? "" };
  }

  /** Never switches by itself. It says when switching could help, and only when there is something to switch to. */
  offer(thread: ThreadRecord, messages: AgentMessage[]): string | undefined {
    if (this.of(thread).mode !== "local_first" || !this.isLocal({ provider: thread.activeProvider, model: thread.activeModel }) || !this.registry.lastStatus("venice")?.available) return undefined;
    const lastTurn = messages.slice(messages.findLastIndex((m) => m.role === "user") + 1);
    const { reasons } = evaluateEscalation({
      contextChars: messages.reduce((sum, m) => sum + m.text.length, 0),
      consecutiveFailures: lastTurn.flatMap((m) => m.steps ?? []).filter((step) => step.status === "failed").length,
      localModel: findModel(this.registry.lastStatus(thread.activeProvider), thread.activeModel),
    });
    return reasons[0] && OFFERS[reasons[0]];
  }
}
