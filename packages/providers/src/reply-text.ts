/** How a turn ended that did not end with a finished answer. */
export interface EarlyEnd {
  /** For the run's record. */
  reason: "too_long" | "declined" | "interrupted" | "most_steps" | "repeated_step" | "quiet" | "provider_error";
  /** What the run counts as. Only what the model itself did not manage is `failed`. */
  result: "interrupted" | "failed";
  /** For the person. */
  says: string;
}

const EARLY_ENDS: EarlyEnd[] = [
  { reason: "too_long", result: "interrupted", says: "This answer was cut off here, because it got too long for the model. Ask it to go on from here." },
  { reason: "declined", result: "failed", says: "The model declined to answer this." },
  { reason: "interrupted", result: "interrupted", says: "This answer was interrupted before it was finished. Send a message to go on." },
  { reason: "most_steps", result: "interrupted", says: "It reached the most steps for one message. Send another message to continue." },
  { reason: "repeated_step", result: "failed", says: "Stopped: it repeated the same step without getting further. Tell it what to do differently to go on." },
  { reason: "quiet", result: "interrupted", says: "After this it said nothing more, not even that it was done, so the turn was ended. If something is missing, send a message to go on." },
  { reason: "provider_error", result: "interrupted", says: "This answer ended with an error before it was finished. Send a message to go on." },
];

/** What each provider calls these, without case, spaces, dashes and underscores. */
const CALLED: Record<string, EarlyEnd["reason"]> = {
  length: "too_long", maxtokens: "too_long", maxoutputtokens: "too_long", modelcontextwindowexceeded: "too_long",
  refusal: "declined", contentfilter: "declined", safety: "declined",
  interrupted: "interrupted", cancelled: "interrupted", aborted: "interrupted",
  maxturnrequests: "most_steps", maxturns: "most_steps", maxtoolrounds: "most_steps",
  repeatedstep: "repeated_step",
  quiet: "quiet",
  error: "provider_error",
};

/** Reads a provider's reason for the end of a turn. Undefined when the answer was finished, or when the reason is not known. */
export function endedEarly(...stopReasons: Array<string | undefined>): EarlyEnd | undefined {
  const names = stopReasons.map((reason) => reason?.toLowerCase().replace(/[-_ ]/g, "") ?? "");
  const reason = names.flatMap((name) => (Object.hasOwn(CALLED, name) ? CALLED[name]! : []))[0];
  return EARLY_ENDS.find((end) => end.reason === reason);
}

/** The `stopReason` of a turn that ended without a word of the agent's. Its text says why. */
export const NO_ANSWER = "no_answer";

/** Whether a turn brought no answer, whatever its text says about why. */
export const gaveNoAnswer = ({ text, stopReason }: { text: string; stopReason?: string }): boolean =>
  !text.trim() || stopReason === NO_ANSWER || endedEarly(stopReason)?.reason === "declined";

/** A tool server that did not start, and why. */
export interface MissingServer {
  name: string;
  reason: string;
}

/** "Good, now I will write the whole file." is shorter than this. A report on finished work seldom is, or has more lines. */
const MAX_OPENING_CHARS = 240;

/** The text of one reply. Puts a blank line where the agent stopped writing to use a tool. */
export class ReplyText {
  private paused = false;
  private lastFrom = 0;

  constructor(private readonly onDelta: ((text: string) => void) | undefined, public text = "") {}

  add(delta: string): void {
    if (!delta) return;
    let piece = delta;
    if (this.paused) this.lastFrom = this.text.length;
    if (this.paused && this.text) {
      const newlines = /\n*$/.exec(this.text)![0].length + /^\n*/.exec(delta)![0].length;
      piece = "\n".repeat(Math.max(0, 2 - newlines)) + delta;
    }
    this.paused = false;
    this.text += piece;
    this.onDelta?.(piece);
  }

  /** Whether the agent wrote something after the last thing it did. */
  get answered(): boolean {
    return this.text.length > 0 && !this.paused;
  }

  /** Whether that is more than the one line with which agents say what they do next. */
  get answeredAtLength(): boolean {
    const last = this.text.slice(this.lastFrom).trim();
    return this.answered && (last.includes("\n") || last.length > MAX_OPENING_CHARS);
  }

  /** Call when the turn is over, with the provider's reasons for it. Says which tools were missing, and that an answer was not finished. */
  end(stopReasons: Array<string | undefined>, missing: readonly MissingServer[] = []): void {
    for (const { name, reason } of missing) this.note(`The tool server "${name}" did not start, so its tools were missing: ${reason}`);
    const early = endedEarly(...stopReasons);
    if (early) this.note(early.says);
  }

  /** Adds something that the agent did not write, in a paragraph of its own. */
  note(says: string): void {
    this.pause();
    this.add(`[${says}]`);
  }

  /** Call when a tool runs or a new message begins. Whatever comes next starts a new paragraph. */
  pause(): void {
    this.paused = true;
  }
}
