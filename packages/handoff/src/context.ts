import crypto from "node:crypto";
import { roughTokenEstimate, type ContextBudgetTelemetry, type ConversationTurn, type Decision } from "@dranz-oss/protocol";
import { redactSecrets } from "./dlp.js";
import { fitHistory, omittedNote } from "./history.js";
import type { TurnMemoryProfile } from "./memory/read.js";
import { conflictLine, decisionLine, noteLine, NOTES_GUIDE, quoted, ruleLine, toNote, WHO_DECIDES } from "./quote.js";

const MAX_RULE_CHARS = 6_000;
const MAX_NOTE_CHARS = 4_000;

/** What goes into the prompt of one turn. */
export interface TurnContextInput {
  /** What the agent is and how it should work. The same on every turn. */
  instructions: string;
  /** Pinned decisions. Superseded ones are skipped, active ones are never left out. */
  decisions?: Decision[];
  memory?: TurnMemoryProfile;
  /** Lines about the present moment, such as the branch or the number of changed files. */
  now?: string[];
  turns?: ConversationTurn[];
  /** What the thread is about, from `goalFromEvents`. When its message no longer fits, it is kept apart. */
  goal?: string;
  /** Older turns that are not in `turns` at all, so the note about what is left out counts them too. */
  unloadedTurns?: number;
  /** Replies whose file changes were undone, for the telemetry. */
  revertedTurns?: number;
  /** Replies/turns explicitly set aside and excluded from context. */
  quarantinedTurns?: number;
  /** Optional user-written reasons for set-aside turns (never the excluded turn content). */
  setAsideReasons?: string[];
  /** Deduplicated earlier failed tool/command attempts to avoid repeating unchanged. */
  deadEnds?: string[];
  /** Budget for `turns`. Older ones are left out beyond it. */
  maxHistoryChars?: number;
  /** Remove secrets from earlier turns, notes and decisions. Turn it on when they go to a cloud provider. */
  redactSecrets?: boolean;
}

/** The parts of a prompt, ready to send. */
export interface TurnContext {
  /** Stays the same from turn to turn until a rule or a decision changes, so providers can cache it. */
  systemPrompt: string;
  /** What is only true for this turn. Send it with the user's message. */
  turnContext: string;
  history: ConversationTurn[];
  omittedTurnCount: number;
  telemetry: ContextBudgetTelemetry;
}

function takeWhileFits(lines: string[], maxChars: number): string[] {
  let left = maxChars;
  return lines.filter((line) => (left -= line.length + 1) >= 0);
}

/** Puts together everything a model is told for one turn. */
export function compileTurnContext(input: TurnContextInput): TurnContext {
  const { memory } = input;
  const scrub = (text: string) => (input.redactSecrets ? redactSecrets(text).text : text);
  const active = (input.decisions ?? []).filter((d) => d.status === "active");

  // Only `user_verified` memories enter `<saved_rules>`; non-user entries are quoted as `<saved_notes>`.
  const conflicts = memory?.conflicts ?? [];
  const disputed = new Set(conflicts.flatMap((c) => [c.active.id, c.conflicting.id]));
  const verified = (memory?.staticMemories ?? []).filter((m) => m.trustTier === "user_verified");
  const userRules = verified.filter((m) => !disputed.has(m.id));
  const nonUserStatic = (memory?.staticMemories ?? []).filter((m) => m.trustTier !== "user_verified" && m.trustTier !== "external_untrusted");
  // A pair with a rule in it is told on every turn, any other only when one of the two comes up.
  const either = (ids: Set<string>) => (c: (typeof conflicts)[number]) => ids.has(c.active.id) || ids.has(c.conflicting.id);
  const ofRules = either(new Set(verified.map((m) => m.id)));
  const ofMatches = either(new Set((memory?.dynamicMemories ?? []).map((h) => h.memory.id)));
  const disputes = conflicts.filter(ofRules).map((c) => scrub(conflictLine(c)));
  const noteDisputes = conflicts.filter((c) => !ofRules(c) && ofMatches(c)).map((c) => scrub(conflictLine(c)));

  const allRules = userRules.map((m) => scrub(ruleLine(m)));
  const rules = takeWhileFits(allRules, MAX_RULE_CHARS);
  const notShown = allRules.length - rules.length;
  const allNotes = [
    ...nonUserStatic.map((m) => scrub(noteLine(toNote(m)))),
    ...(memory?.dynamicMemories ?? []).filter((h) => h.memory.trustTier !== "external_untrusted" && !disputed.has(h.memory.id)).map((h) => scrub(noteLine(toNote(h.memory, h)))),
  ];
  const notes = takeWhileFits(allNotes, MAX_NOTE_CHARS);

  const systemPrompt = [
    input.instructions,
    WHO_DECIDES,
    // Only for what is below. A note that matches one message must not change the part that providers cache.
    ...(rules.length + disputes.length > 0 ? [NOTES_GUIDE] : []),
    ...(rules.length > 0
      ? [`<saved_rules>\n${rules.join("\n")}\n</saved_rules>${notShown > 0 ? `\n${notShown} more did not fit. Search memory for them when they may apply.` : ""}`]
      : []),
    ...(disputes.length > 0 ? [disputes.join("\n")] : []),
    ...(active.length > 0 ? [`Decisions pinned in this thread. Keep to them until the user changes them:\n${active.map((d) => scrub(decisionLine(d))).join("\n")}`] : []),
  ].join("\n\n");

  const setAsideCount = input.quarantinedTurns ?? 0;
  const setAsideReasons = (input.setAsideReasons ?? []).map((r) => scrub(r).trim()).filter(Boolean);
  const setAsideNote =
    setAsideCount > 0
      ? `[Note from the app: ${setAsideCount} earlier ${setAsideCount === 1 ? "turn was" : "turns were"} set aside and excluded from context${setAsideReasons.length > 0 ? ` (${setAsideReasons.map(quoted).join("; ")})` : ""}. Do not rely on or repeat those set-aside attempts.]`
      : undefined;
  const deadEnds = (input.deadEnds ?? []).map((d) => scrub(d).trim()).filter(Boolean);

  const turnContext = [
    ...(input.now?.length ? [input.now.join("\n")] : []),
    ...(setAsideNote ? [setAsideNote] : []),
    // The guide is repeated because a session that began before the first note never saw it.
    ...(notes.length > 0 ? [`Notes that may help with this message. ${NOTES_GUIDE}\n<saved_notes>\n${notes.join("\n")}\n</saved_notes>`] : []),
    ...(noteDisputes.length > 0 ? [noteDisputes.join("\n")] : []),
    ...(deadEnds.length > 0
      ? [`Earlier failed attempts (avoid repeating unchanged):\n<dead_ends>\n${deadEnds.map((d) => `- ${quoted(d)}`).join("\n")}\n</dead_ends>`]
      : []),
  ].join("\n\n");

  const turns = (input.turns ?? []).map((t) => ({ ...t, content: scrub(t.content) }));
  const unloaded = input.unloadedTurns ?? 0;
  const fitted = fitHistory(turns, input.maxHistoryChars ?? Infinity, { goal: input.goal && scrub(input.goal) });
  const history = fitted.omittedTurnCount + unloaded > 0 ? startWithNote(fitted.turns, omittedNote(fitted, unloaded)) : fitted.turns;

  const tokens = (list: ConversationTurn[]) => list.reduce((sum, t) => sum + roughTokenEstimate(t.content), 0);
  const raw = tokens(turns);
  const sent = tokens(history);
  const outdated = memory?.staleMemories ?? [];
  return {
    systemPrompt,
    turnContext,
    history,
    omittedTurnCount: fitted.omittedTurnCount + unloaded,
    telemetry: {
      rawHistoryTokens: raw,
      compiledHistoryTokens: sent,
      tokensSaved: Math.max(0, raw - sent),
      savingsPct: raw > sent ? Math.round(((raw - sent) / raw) * 1000) / 10 : 0,
      memoryTokens: roughTokenEstimate([...rules, ...disputes, ...notes, ...noteDisputes].join("\n")),
      staticPrefixTokens: roughTokenEstimate(systemPrompt),
      dynamicTailTokens: roughTokenEstimate(turnContext),
      prefixCacheHash: crypto.createHash("sha256").update(systemPrompt).digest("hex").slice(0, 16),
      memoriesInjected: rules.length + notes.length,
      excludedStale: outdated.filter((h) => h.anchorState === "stale").length,
      excludedMissing: outdated.filter((h) => h.anchorState === "missing").length,
      excludedQuarantined: memory?.quarantinedCount ?? 0,
      excludedExpired: memory?.expiredCount ?? 0,
      excludedSuperseded: memory?.supersededCount ?? 0,
      excludedOverBudget: notShown + allNotes.length - notes.length,
      quarantinedTurns: (input.revertedTurns ?? 0) + setAsideCount,
      deadEndGuardrails: deadEnds.length,
    },
  };
}

function startWithNote(turns: ConversationTurn[], note: string): ConversationTurn[] {
  const [first, ...rest] = turns;
  return first?.role === "user" ? [{ ...first, content: `${note}\n\n${first.content}` }, ...rest] : [{ role: "user", content: note }, ...turns];
}
