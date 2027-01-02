import { TAKE_OVER } from "./handoff-prompt.js";
import type { ConversationTurn, HandoffPacketV1, RefusedBy, ThreadEvent, ThreadEventType } from "@dranz-oss/protocol";
import { turnsAboutRequest, type RelatedTurn } from "./about-request.js";
import { agentNotes } from "./agent-notes.js";
import { onlyGreets } from "./greeting.js";
import { escapePromptMarkup, holdsText, LOOK_BACK, quoted, renderAboutRequest, renderEarlierMessages } from "./quote.js";
import {
  capLine, cleanToolText, ERROR_LINE_RE, EXIT_ONLY_RE, firstNonEmptyString,
  isRefusedToolPayload, parseJsonObject, STACK_FRAME_RE, toolInputObject, toolNameFromPayload,
} from "./tool-output.js";

/** The events that make up a conversation. */
export const CONVERSATION_EVENTS: ThreadEventType[] = [
  "user_message", "assistant_message", "handoff_created", "delegate_completed",
  "delegate_failed", "checkpoint_reverted", "turn_quarantined", "turn_interrupted",
];

export interface SetAsideState {
  seq: number;
  eventId?: string;
  reason: string;
  setAsideAt: string;
}

export interface ThreadConversation {
  turns: ConversationTurn[];
  revertedTurns: number;
  quarantinedTurns: number;
  setAsideReasons?: string[];
}

/** Resolves currently active set-aside turns across a thread's event stream (accounting for `restore: true`). */
export function resolveSetAsideTurns(events: ThreadEvent[]): Map<number, SetAsideState> {
  const idToSeq = new Map<string, number>();
  const allSeqs: number[] = [];
  for (const ev of events) { idToSeq.set(ev.id, ev.seq); allSeqs.push(ev.seq); }

  const active = new Map<number, SetAsideState>();
  for (const ev of events) {
    if (ev.type !== "turn_quarantined") continue;
    const { targetSeq, targetEventId, fromSeq, toSeq, restore, reason } = ev.payload as Record<string, unknown>;
    const targets: Array<{ seq: number; eventId?: string }> = [];
    if (typeof targetSeq === "number" && Number.isInteger(targetSeq)) {
      targets.push({ seq: targetSeq, ...(typeof targetEventId === "string" ? { eventId: targetEventId } : {}) });
    } else if (typeof targetEventId === "string") {
      const resolved = idToSeq.get(targetEventId);
      if (resolved !== undefined) targets.push({ seq: resolved, eventId: targetEventId });
    }
    if (typeof fromSeq === "number" && typeof toSeq === "number") {
      const lo = Math.min(fromSeq, toSeq), hi = Math.max(fromSeq, toSeq);
      for (const s of allSeqs) if (s >= lo && s <= hi) targets.push({ seq: s });
    }
    if (restore === true) {
      for (const t of targets) active.delete(t.seq);
    } else {
      const note = typeof reason === "string" ? reason.trim() : "";
      for (const t of targets) active.set(t.seq, { seq: t.seq, ...(t.eventId ? { eventId: t.eventId } : {}), reason: note, setAsideAt: ev.createdAt });
    }
  }
  return active;
}

interface FolderState { since: string; reply?: number; before?: FolderState; }

function repliesInEffect(state: FolderState | undefined): Set<number> {
  const replies = new Set<number>();
  for (let at = state; at; at = at.before) if (at.reply !== undefined) replies.add(at.reply);
  return replies;
}

const REFUSALS: Record<RefusedBy, string> = {
  person: "the user said no to it",
  nobody: "nobody answered its question",
  rules: "the rules do not allow it",
};

const clipText = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}…` : text);

function delegateNote({ type, payload }: ThreadEvent): string | undefined {
  const task = typeof payload.goal === "string" ? `This delegated task was not done: ${quoted(clipText(payload.goal, 300))}.` : "This delegated task was not done.";
  if (payload.refusedBy) return `[${task} Nothing was changed, because ${REFUSALS[payload.refusedBy as RefusedBy] ?? "it was not allowed"}.]`;
  return type === "delegate_failed" ? `[${task} ${payload.stopped ? "The user stopped it" : "It failed"} part-way. Read the files before you rely on them.]` : undefined;
}

type Asked = Partial<Pick<HandoffPacketV1, "goal" | "request" | "acceptanceCriteria" | "conversationDigest">>;

function askedAtHandoff({ type, payload }: ThreadEvent): string | undefined {
  if (type !== "handoff_created") return undefined;
  const { request, goal } = (payload.packet ?? {}) as Asked;
  const asked = request ?? goal;
  return typeof asked === "string" && asked.trim() ? asked.trim() : undefined;
}

function saidWithHandoff({ request, acceptanceCriteria, conversationDigest }: Asked): string[] {
  return [
    ...(acceptanceCriteria?.length ? [`It is done when:\n${acceptanceCriteria.map((c) => `- ${c}`).join("\n")}`] : []),
    ...(request && conversationDigest?.summaryText ? [`[What the agent before wrote down for the next one:\n${conversationDigest.summaryText}]`] : []),
  ];
}

export const handoffMessage = (packet: HandoffPacketV1): string =>
  [packet.request ?? packet.goal, ...saidWithHandoff(packet)].join("\n\n");

export function goalFromEvents(events: ThreadEvent[]): string | undefined {
  const setAside = resolveSetAsideTurns(events);
  let first: string | undefined;
  for (const event of events) {
    if (setAside.has(event.seq)) continue;
    const said = event.type === "user_message" && typeof event.payload.text === "string" ? event.payload.text : askedAtHandoff(event);
    if (!said?.trim() || said === TAKE_OVER) continue;
    const files = event.payload.artifactIds;
    if (!onlyGreets(said, Array.isArray(files) && files.length > 0)) return said;
    first ??= said;
  }
  return first;
}

function joinTurns(messages: ConversationTurn[]): ConversationTurn[] {
  const turns: ConversationTurn[] = [];
  for (const turn of messages) {
    const last = turns.at(-1);
    if (last?.role === turn.role) turns[turns.length - 1] = { ...turn, content: `${last.content}\n\n${turn.content}` };
    else turns.push(turn);
  }
  return turns;
}

export function conversationFromEvents(...args: Parameters<typeof messagesFromEvents>): ThreadConversation {
  const { turns, revertedTurns, quarantinedTurns, setAsideReasons } = messagesFromEvents(...args);
  return { turns: joinTurns(turns), revertedTurns, quarantinedTurns, ...(setAsideReasons?.length ? { setAsideReasons } : {}) };
}

const TURN_EVENT_TYPES = new Set<ThreadEventType>(["user_message", "assistant_message", "delegate_completed", "delegate_failed"]);

/** What stands in for a reply whose changes the user undid. The next model must not build on it, nor try the same again. */
const UNDONE = "[Note from the app: the user undid the changes of this reply, so its text is left out. Do not rely on that attempt or repeat it.]";

export function messagesFromEvents(events: ThreadEvent[], start = 0, next?: string): ThreadConversation {
  const { undone, ...conversation } = readConversation(events, start, next);
  return { ...conversation, revertedTurns: undone.size };
}

/** The replies whose changes the user undid, and did not bring back. */
export const undoneReplies = (events: ThreadEvent[]): Set<number> => readConversation(events).undone;

function readConversation(events: ThreadEvent[], start = 0, next?: string): Omit<ThreadConversation, "revertedTurns"> & { undone: Set<number> } {
  const setAside = resolveSetAsideTurns(events);
  const turns: ConversationTurn[] = [];
  const reasons = new Set<string>();
  const states: FolderState[] = [];
  const replies = new Map<number, ConversationTurn>();
  let quarantinedTurns = 0, at = 0;
  const add = (turn: ConversationTurn) => { if (at >= start) turns.push(turn); };

  for (const [index, event] of events.entries()) {
    at = index;
    const { text, summary, stopReason } = event.payload;
    const setAsideEntry = setAside.get(event.seq);
    if (setAsideEntry) {
      if (TURN_EVENT_TYPES.has(event.type)) {
        quarantinedTurns++;
        if (setAsideEntry.reason) reasons.add(setAsideEntry.reason);
      }
      continue;
    }
    const asked = askedAtHandoff(event);
    if (asked) {
      const after = events[index + 1];
      const message = after ? (after.type === "user_message" ? after.payload.text : undefined) : next;
      const repeated = typeof message === "string" && message.trim().startsWith(asked);
      const content = [...(repeated ? [] : [asked]), ...saidWithHandoff(event.payload.packet as Asked)].join("\n\n");
      if (content) add({ role: "user", content });
      continue;
    }
    const from = { ...(event.provider ? { provider: event.provider } : {}), ...(event.model ? { model: event.model } : {}) };
    if (event.type === "user_message" && typeof text === "string") {
      add({ role: "user", content: text });
    } else if (event.type === "assistant_message" && typeof text === "string" && text) {
      const cut = stopReason === "cancelled" ? "\n\n[The user stopped this reply here.]" : stopReason === "error" ? "\n\n[An error ended this reply here.]" : "";
      const reply: ConversationTurn = { role: "assistant", ...from, content: text + cut };
      replies.set(event.seq, reply);
      states.push({ since: event.createdAt, reply: event.seq, before: states.at(-1) });
      add(reply);
    } else if (event.type === "delegate_completed" || event.type === "delegate_failed") {
      const content = [delegateNote(event), summary].filter((p) => typeof p === "string" && p).join("\n\n");
      if (content) add({ role: "delegate", ...from, content });
    } else if (event.type === "checkpoint_reverted") {
      const { checkpoint, revertedFiles, removedFiles } = event.payload as { checkpoint?: { createdAt?: string }; revertedFiles?: unknown; removedFiles?: unknown };
      const since = checkpoint?.createdAt ?? events.findLast((e) => e.type === "user_message" && e.seq < event.seq)?.createdAt ?? "";
      const before = repliesInEffect(states.at(-1));
      const target = states.findLast((s) => s.since < since);
      states.push({ since: event.createdAt, before: target });
      const broughtBack = [...repliesInEffect(target)].some((r) => !before.has(r));
      const files = [revertedFiles, removedFiles].reduce<number>((sum, n) => sum + (typeof n === "number" ? n : 0), 0);
      const what = broughtBack ? "the user brought back file changes they had undone" : "the user undid file changes made earlier in this conversation";
      add({ role: "user", content: `[Note from the app: ${what}${files > 0 ? `, in ${files} ${files === 1 ? "file" : "files"}` : ""}. Read the files again before you rely on what was said about them.]` });
    } else if (event.type === "turn_interrupted") {
      const steps = Array.isArray(event.payload.interruptedSteps)
        ? (event.payload.interruptedSteps as Array<{ name?: unknown; detail?: unknown }>).map((s) => [s.name, s.detail].filter(Boolean).join(" ")).filter(Boolean)
        : [];
      const running = steps.length > 0 ? ` While running: ${steps.join("; ")}.` : "";
      add({ role: "user", content: `[Note from the app: the previous run was cut off before it finished.${running} Check the current files on disk before continuing so completed work is not repeated.]` });
    }
  }
  const inEffect = repliesInEffect(states.at(-1));
  const undone = new Set([...replies.keys()].filter((seq) => !inEffect.has(seq)));
  for (const seq of undone) replies.get(seq)!.content = UNDONE;
  const setAsideReasons = [...reasons];
  return { turns, undone, quarantinedTurns, ...(setAsideReasons.length > 0 ? { setAsideReasons } : {}) };
}

const size = (t: ConversationTurn) => t.content.length + 32;
const STEP = 8, MIN_MESSAGE_CHARS = 120, USER_SHARE = 0.75, EARLY_SHARE = 0.3, NOTES_SHARE = 0.4, ABOUT_SHARE = 0.35, WORTH_IT = 1 / 3;

function clip(content: string, max: number): string {
  if (content.length <= max) return content;
  const half = Math.max(0, Math.floor((max - 40) / 2));
  return `${content.slice(0, half)}\n[${content.length - half * 2} characters left out]\n${content.slice(content.length - half)}`;
}

export interface FittedHistory {
  turns: ConversationTurn[];
  omittedTurnCount: number;
  goal?: string;
  earlierUserMessages: string[];
  unfitUserMessages: number;
  /** What the agents said in the turns that were left out, shortened. `before` is the user's message it comes before. */
  earlierAgentNotes?: EarlierAgentNote[];
  /** What was said in those turns about the thing that is asked now, word for word. */
  aboutRequest?: RelatedTurn[];
}

export interface EarlierAgentNote { before: number; text: string; }

export interface FitHistoryOptions {
  goal?: string;
  /** What is asked now. The agent's findings about it are kept first. */
  request?: string;
}

function fitMessages(messages: string[], maxChars: number): { kept: string[]; at: number[]; unfit: number } {
  const cost = 8;
  if (messages.reduce((sum, m) => sum + m.length + cost, 0) <= maxChars) return { kept: messages, at: messages.map((_, i) => i), unfit: 0 };
  const early = new Set<number>();
  let room = Math.floor(maxChars * EARLY_SHARE);
  for (const [i, { length }] of messages.entries()) {
    if (length > (maxChars * EARLY_SHARE) / 2) continue;
    if (length + cost > room) break;
    room -= length + cost;
    early.add(i);
  }
  const spent = [...early].reduce((sum, i) => sum + messages[i]!.length + cost, 0);
  const others = shorten(messages.filter((_, i) => !early.has(i)), maxChars - spent, cost);
  let next = 0;
  const kept = messages.flatMap((m, i) => {
    const text = early.has(i) ? m : others[next++];
    return text === undefined ? [] : [{ i, text }];
  });
  return { kept: kept.map(({ text }) => text), at: kept.map(({ i }) => i), unfit: messages.length - kept.length };
}

function shorten(messages: string[], maxChars: number, cost: number): Array<string | undefined> {
  let left = maxChars - messages.length * cost;
  let limit = Infinity;
  const lengths = messages.map((m) => m.length).sort((a, b) => a - b);
  for (const [i, length] of lengths.entries()) {
    const share = Math.floor(left / (lengths.length - i));
    if (length > share) { limit = share; break; }
    left -= length;
  }
  if (limit >= MIN_MESSAGE_CHARS) return messages.map((m) => clip(m, limit));

  const kept = new Map<number, string>();
  left = maxChars;
  for (let i = 0; i < messages.length; i++) {
    const at = i % 2 === 0 ? i / 2 : messages.length - (i + 1) / 2;
    const text = clip(messages[at]!, MIN_MESSAGE_CHARS);
    if (text.length + cost > left) break;
    left -= text.length + cost;
    kept.set(at, text);
  }
  return messages.map((_, i) => kept.get(i));
}

export function fitHistory(turns: ConversationTurn[], maxChars: number, { goal, request }: FitHistoryOptions = {}): FittedHistory {
  if (turns.reduce((sum, t) => sum + size(t), 0) <= maxChars) return { turns: joinTurns(turns), omittedTurnCount: 0, earlierUserMessages: [], unfitUserMessages: 0, earlierAgentNotes: [] };
  if (request) {
    // What is asked now decides what is worth the room. What it leaves goes to the rest of the conversation.
    const plain = fitRecent(turns, maxChars, { goal, request });
    const chars = (part: ConversationTurn[]) => part.reduce((sum, t) => sum + size(t), 0);
    // When most of it fits, room taken for this would only push other things out.
    const missing = chars(turns.slice(0, plain.start)) / chars(turns);
    const about = missing < WORTH_IT ? [] : turnsAboutRequest(turns, fitRecent(turns, Math.floor(maxChars * (1 - ABOUT_SHARE)), { goal, request }).start, request, Math.floor(maxChars * ABOUT_SHARE));
    if (about.length > 0) {
      const used = about.reduce((sum, t) => sum + t.text.length + 24, 0);
      const { start, ...fitted } = fitRecent(turns, maxChars - used, { goal, request });
      const still = about.filter((t) => t.turn < start);
      return { ...fitted, ...(still.length > 0 ? { aboutRequest: still } : {}) };
    }
  }
  const { start: _, ...fitted } = fitRecent(turns, maxChars, { goal, request });
  return fitted;
}

/** The newest turns whole, and of the older ones what the user wrote and what the agents found. `start` is the first whole turn. */
function fitRecent(turns: ConversationTurn[], maxChars: number, { goal, request }: FitHistoryOptions): FittedHistory & { start: number } {

  const latest = turns.findLastIndex((t) => t.role === "user");
  const setsGoal = goal ? turns.findIndex((t) => t.role === "user" && holdsText(t.content, goal)) : -1;
  const share = (i: number) => (i === setsGoal ? 0.4 : i === latest ? 0.3 : 0.25);
  const fitted = turns.map((t, i) => ({ ...t, content: clip(t.content, Math.floor(maxChars * share(i)) - 32) }));
  const tail = Array<number>(turns.length + 1).fill(0);
  for (let i = turns.length - 1; i >= 0; i--) tail[i] = tail[i + 1]! + size(fitted[i]!);

  const notesFor = agentNotes(turns, { about: [goal, request ?? turns[latest]?.content].filter(Boolean).join("\n") });
  const from = (start: number) => {
    const alone = latest >= 0 && latest < start ? size(fitted[latest]!) : 0;
    const pinned = setsGoal >= 0 && setsGoal < start && setsGoal !== latest ? fitted[setsGoal]!.content : undefined;
    const others = turns.slice(0, start).flatMap((t, i) => (t.role === "user" && i !== latest && i !== setsGoal ? [i] : []));
    const { kept, at, unfit } = fitMessages(others.map((i) => turns[i]!.content), Math.floor(maxChars * USER_SHARE) - alone - (pinned?.length ?? 0));
    const said = alone + (pinned?.length ?? 0) + kept.reduce((sum, m) => sum + m.length + 8, 0);
    // The user's own words go first. The notes get what is left of their share.
    const notes = notesFor(start, Math.min(Math.floor(maxChars * NOTES_SHARE), Math.floor(maxChars * USER_SHARE) - said));
    const earlier = notes.map(({ turn, text }) => ({ before: at.filter((i) => others[i]! < turn).length, text }));
    const chars = said + tail[start]! + earlier.reduce((sum, n) => sum + n.text.length + 24, 0);
    return { start, pinned, kept, unfit, earlier, chars };
  };
  const fits = (first: number, step: number) => {
    let at = first;
    while (at < turns.length && tail[at]! > maxChars) at += step;
    let found = from(Math.min(at, turns.length));
    while (found.chars > maxChars && found.start < turns.length) found = from(Math.min(found.start + step, turns.length));
    return found;
  };
  let best = fits(0, STEP);
  if (best.start > latest) best = fits(Math.max(0, best.start - STEP), 1);

  const kept = fitted.filter((_, i) => i >= best.start || i === latest);
  return {
    start: best.start, turns: joinTurns(kept), omittedTurnCount: turns.length - kept.length,
    ...(best.pinned !== undefined ? { goal: best.pinned } : {}),
    earlierUserMessages: best.kept, unfitUserMessages: best.unfit, earlierAgentNotes: best.earlier,
  };
}

export function packetHistoryChars(turns: ConversationTurn[], packetChars: number): number {
  const userChars = turns.reduce((sum, t) => sum + (t.role === "user" ? size(t) : 0), 0);
  return Math.floor(Math.max(packetChars * 0.5, Math.min(packetChars * 0.8, userChars / USER_SHARE)));
}

export function omittedNote({ omittedTurnCount, goal, earlierUserMessages, unfitUserMessages, earlierAgentNotes = [], aboutRequest = [] }: FittedHistory, unloaded = 0): string {
  const words = renderEarlierMessages(earlierUserMessages, unfitUserMessages, earlierAgentNotes);
  const safeGoal = goal ? escapePromptMarkup(goal) : undefined;
  return [
    `[Note from the app: ${omittedTurnCount + unloaded} earlier turns are left out to save space.${words || safeGoal ? ` What the user wrote in them is below, oldest first${earlierAgentNotes.length > 0 ? ", with the main points of the answers" : ""}.` : ""}]`,
    ...(safeGoal ? [`The goal of this thread, as the user first gave it:\n${safeGoal}`] : []),
    ...(words ? [words] : []),
    ...(aboutRequest.length > 0 ? [`What was said before about what the user asks now:\n${renderAboutRequest(aboutRequest)}`] : []),
    LOOK_BACK,
  ].join("\n\n");
}

export interface ExtractDeadEndsOptions { maxItems?: number; redact?: boolean; }
const ECHO_LINE_RE = /^[>$]\s+/;

function firstMeaningfulErrorLine(text: string): string {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (lines.length === 0) return "";
  if (/^Traceback\s+\(most recent call last\):$/i.test(lines[0]!)) {
    return (lines.findLast((l) => !STACK_FRAME_RE.test(l) && !EXIT_ONLY_RE.test(l)) ?? lines.at(-1)!).replace(/\s+/g, " ").trim();
  }
  const meaningful = lines.filter((l) => !STACK_FRAME_RE.test(l) && !ECHO_LINE_RE.test(l));
  const candidates = meaningful.length > 0 ? meaningful : lines;
  const nonExit = candidates.filter((l) => !EXIT_ONLY_RE.test(l));
  const pool = nonExit.length > 0 ? nonExit : candidates;
  return (pool.find((l) => ERROR_LINE_RE.test(l)) ?? pool[0]!).replace(/\s+/g, " ").trim();
}

/** Extracts compact, deduplicated 1-line guardrails from failing `tool_event` records (skipping permission denials). */
export function extractDeadEnds(events: ThreadEvent[], opts?: ExtractDeadEndsOptions): string[] {
  const maxItems = opts?.maxItems ?? 6;
  if (maxItems <= 0) return [];
  const cleanText = (s: string) => cleanToolText(s, opts?.redact !== false);
  const seen = new Map<string, { summary: string; count: number }>();

  for (const event of events) {
    if (event.type !== "tool_event") continue;
    const payload = event.payload;
    const parsed = parseJsonObject(payload.output);
    if (isRefusedToolPayload(payload, parsed)) continue;

    const exitCode = typeof parsed?.exitCode === "number" ? parsed.exitCode : typeof payload.exitCode === "number" ? payload.exitCode : undefined;
    if (payload.isError !== true && parsed?.ok !== false && !(exitCode !== undefined && exitCode !== 0)) continue;

    const toolName = toolNameFromPayload(payload) || "tool";
    const inputObj = toolInputObject(payload);
    const rawTarget = firstNonEmptyString(payload.detail, payload.command, payload.path, payload.file_path, inputObj?.command, inputObj?.cmd, inputObj?.path, inputObj?.file_path);
    const target = rawTarget ? capLine(cleanText(rawTarget), 70) : "";
    const rawError =
      firstNonEmptyString(parsed?.error, parsed?.stderr, parsed?.reason, parsed?.message, parsed?.stdout, parsed?.output, payload.error, ...(parsed ? [] : [payload.output])) ??
      (exitCode !== undefined && exitCode !== 0 ? `exit code ${exitCode}` : "failed");

    const base = capLine(`${target ? `${toolName}(${target})` : toolName}: ${firstMeaningfulErrorLine(cleanText(rawError)) || "failed"}`, 180);
    const prev = seen.get(base);
    if (prev) seen.delete(base);
    seen.set(base, { summary: base, count: (prev?.count ?? 0) + 1 });
  }

  return [...seen.values()].slice(-maxItems).map(({ summary, count }) => {
    if (count <= 1) return capLine(summary, 180);
    const suffix = ` (failed ${count}x)`;
    return `${capLine(summary, 180 - suffix.length)}${suffix}`;
  });
}
