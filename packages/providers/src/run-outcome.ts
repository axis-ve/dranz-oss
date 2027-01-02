import type { DranzStore } from "@dranz-oss/handoff";
import { ProviderError, type ActionCheck, type ProviderAdapter, type ProviderTurnCallbacks, type ProviderTurnRequest, type ProviderTurnResult, type RefusedBy, type RunKind, type RunRecord } from "@dranz-oss/protocol";
import { endedEarly, NO_ANSWER, ReplyText } from "./reply-text.js";

type Outcome = Pick<RunRecord, "result" | "reason">;

const IN_THE_WAY: ReadonlySet<string> = new Set(["auth_failed", "rate_limited", "model_unavailable", "binary_missing", "network_error"]);

/** What agents say, in plain text, when the plan, the quota or the money is used up. */
const SAYS_LIMITED =
  /\b(?:rate.?limit|usage limit|(?<!disk )quota|too many requests|exhausted your (?:capacity|credits?|balance|plan)|(?:balance|credits?|capacity) exhausted|(?:out of|insufficient|not enough) (?:credits?|balance|funds))\b/i;
export const saysLimited = (message: string): boolean => SAYS_LIMITED.test(message);

/** Agents that pass another problem on as plain text. */
const SAYS_BLOCKED =
  /\b(?:overloaded|unauthori[sz]ed|invalid api key|(?:not|please|must|need to|to) (?:logged|signed|log|sign) in|(?:status|http|error)\W{0,3}(?:401|403|429|503)|fetch failed|econn\w+|enotfound|etimedout)\b/i;

/** Tells a run the user stopped, or that something else got in the way, from one the model did not manage. */
export function howRunFailed(err: unknown, signal?: AbortSignal): Outcome {
  const code = err instanceof ProviderError ? err.code : undefined;
  if (signal?.aborted || code === "aborted" || (err instanceof Error && err.name === "AbortError")) return { result: "stopped" };
  if (code && IN_THE_WAY.has(code)) return { result: "blocked", reason: code };
  const said = err instanceof Error ? err.message : String(err);
  if (code !== "provider_error" && (saysLimited(said) || SAYS_BLOCKED.test(said))) {
    return { result: "blocked", reason: code ?? "service" };
  }
  return { result: "failed", reason: code ?? "error" };
}

const SILENT: Record<RefusedBy, string> = {
  person: "It ended without writing an answer, after you said no to what it asked.",
  nobody: "It ended without writing an answer, because nobody answered its question. Nobody said no. Send a message to go on.",
  rules: "It ended without writing an answer, because something it wanted to do is not allowed here.",
};

/**
 * Runs a turn that a person reads. Agents that got no answer to a question like to write that the user said no, or write
 * nothing at all, so the reply says what happened.
 */
export async function runSpokenTurn(adapter: ProviderAdapter, req: ProviderTurnRequest, callbacks: ProviderTurnCallbacks, work = new WorkCheck()): Promise<ProviderTurnResult> {
  let madeImage = false;
  const { onImage } = callbacks;
  const result = await adapter.runTurn(req, {
    ...callbacks,
    ...(onImage ? { onImage: (image) => { madeImage = true; onImage(image); } } : {}),
    onActionChecked: (info) => {
      work.see(info);
      callbacks.onActionChecked?.(info);
    },
  });
  const silent = !result.text.trim() && !madeImage && !req.signal?.aborted;
  if (!silent && !work.unanswered) return result;
  const reply = new ReplyText(callbacks.onDelta, result.text);
  reply.note(silent ? work.silentBecause : "Nobody answered a question of the agent's, so what it asked for was not done. Nobody said no to it.");
  return { ...result, text: reply.text, ...(silent ? { stopReason: NO_ANSWER } : {}) };
}

/** Watches what a turn is let do, to tell whether it could do its work at all. */
export class WorkCheck {
  private readonly refusedBy = new Set<RefusedBy>();
  private acted = false;

  /** With `readOnly`, a refusal is no obstacle: reading was all it was there for. */
  constructor(private readonly readOnly = false) {}

  readonly see = (info: ActionCheck): void => {
    if (!info.allowed) this.refusedBy.add(info.refusedBy ?? "rules");
    else if (info.risk !== "low") this.acted = true;
  };

  /** Whether a question stayed without an answer. Where only reading is wanted, nobody was asked. */
  get unanswered(): boolean {
    return !this.readOnly && this.refusedBy.has("nobody");
  }

  /** What was refused first counts for a turn that then ended without a word. */
  get silentBecause(): string {
    const [who] = this.refusedBy;
    return who ? SILENT[who] : "It ended without writing an answer. Send a message to go on.";
  }

  /** Who kept it from its work. Undefined when nothing was refused, or when it was allowed more than reading. */
  get stoppedBy(): RefusedBy | undefined {
    return this.acted || this.readOnly ? undefined : (["person", "nobody", "rules"] as const).find((who) => this.refusedBy.has(who));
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
    const result = await runSpokenTurn(adapter, req, callbacks, work);
    const { result: ended = "finished", reason } = endedEarly(result.stopReason) ?? {};
    save(signal?.aborted ? { result: "stopped" } : { result: ended, reason });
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
