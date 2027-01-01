import type { DranzStore } from "@dranz-oss/handoff";
import { ProviderError, type ActionCheck, type ProviderAdapter, type ProviderTurnCallbacks, type ProviderTurnRequest, type ProviderTurnResult, type RefusedBy, type RunKind, type RunRecord } from "@dranz-oss/protocol";

type Outcome = Pick<RunRecord, "result" | "reason">;

const IN_THE_WAY: ReadonlySet<string> = new Set(["auth_failed", "rate_limited", "model_unavailable", "binary_missing", "network_error"]);

/** Agents that pass a limit or sign-in problem on as plain text. */
const SAYS_BLOCKED =
  /\b(?:rate.?limit|usage limit|quota|too many requests|overloaded|unauthori[sz]ed|invalid api key|(?:out of|insufficient|not enough) credits?|(?:not|please|must|need to|to) (?:logged|signed|log|sign) in|(?:status|http|error)\W{0,3}(?:401|403|429|503)|fetch failed|econn\w+|enotfound|etimedout)\b/i;

/** Tells a run the user stopped, or that something else got in the way, from one the model did not manage. */
export function howRunFailed(err: unknown, signal?: AbortSignal): Outcome {
  const code = err instanceof ProviderError ? err.code : undefined;
  if (signal?.aborted || code === "aborted" || (err instanceof Error && err.name === "AbortError")) return { result: "stopped" };
  if (code && IN_THE_WAY.has(code)) return { result: "blocked", reason: code };
  if (code !== "provider_error" && SAYS_BLOCKED.test(err instanceof Error ? err.message : String(err))) {
    return { result: "blocked", reason: code ?? "service" };
  }
  return { result: "failed", reason: code ?? "error" };
}

/** Watches what a turn is let do, to tell whether it could do its work at all. */
export class WorkCheck {
  private readonly refusedBy = new Set<RefusedBy>();
  private acted = false;

  readonly see = (info: ActionCheck): void => {
    if (!info.allowed) this.refusedBy.add(info.refusedBy ?? "rules");
    else if (info.risk !== "low") this.acted = true;
  };

  /** Who kept it from its work. Undefined when nothing was refused, or when it was allowed more than reading. */
  get stoppedBy(): RefusedBy | undefined {
    return this.acted ? undefined : (["person", "nobody", "rules"] as const).find((who) => this.refusedBy.has(who));
  }
}

/**
 * Runs a turn and records how it ended.
 *
 * A run that was refused something, and was allowed nothing beyond reading, could not do its work. It counts as
 * `blocked` with the reason `refused`, however it ended: it is no success of the model's, and no failure either.
 */
export async function runRecorded(
  store: DranzStore,
  kind: RunKind,
  adapter: ProviderAdapter,
  req: ProviderTurnRequest,
  callbacks: ProviderTurnCallbacks,
  work = new WorkCheck(),
): Promise<ProviderTurnResult> {
  const { projectId, threadId, pin, signal } = req;
  const started = Date.now();
  let runId: string | undefined;
  try {
    runId = store.startRun({
      projectId,
      threadId,
      kind,
      // A failed run only knows the model that was asked for, so a finished one goes by that name too.
      provider: pin.provider,
      model: pin.model,
      startedAt: new Date(started).toISOString(),
    }).id;
  } catch (err) {
    if (store.getThread(threadId)) console.warn("A run could not be started in the store.", err);
  }
  const save = (outcome: Outcome) => {
    const blocked = work.stoppedBy && outcome.result !== "stopped";
    const finalOutcome = blocked ? ({ result: "blocked", reason: "refused" } as const) : outcome;
    const durationMs = Date.now() - started;
    try {
      if (runId && store.finishRun(runId, { ...finalOutcome, durationMs })) return;
      store.recordRun({
        projectId,
        threadId,
        kind,
        provider: pin.provider,
        model: pin.model,
        ...finalOutcome,
        startedAt: new Date(started).toISOString(),
        durationMs,
      });
    } catch (err) {
      // The thread may have been deleted meanwhile. The work itself must not fail over its record.
      if (store.getThread(threadId)) console.warn("A run could not be recorded.", err);
    }
  };
  try {
    const result = await adapter.runTurn(req, {
      ...callbacks,
      onActionChecked: (info) => {
        work.see(info);
        callbacks.onActionChecked?.(info);
      },
    });
    save(signal?.aborted ? { result: "stopped" } : { result: "finished" });
    return result;
  } catch (err) {
    // The turn did not take place: it is tried again at once with a new session, and that one counts.
    if (err instanceof ProviderError && err.code === "session_missing") {
      if (runId) {
        try {
          store.deleteRun(runId);
        } catch {
          // Ignore if thread was deleted.
        }
      }
    } else {
      save(howRunFailed(err, signal));
    }
    throw err;
  }
}
