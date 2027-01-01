import type { ProviderId } from "@dranz-oss/protocol";
import type { LitTone } from "./faces-data.js";

/** One conversation in a list of them. */
export interface ThreadListItem {
  id: string;
  title: string;
  /** Where it belongs, such as its project. Give it when there is more than one. */
  place?: string;
  /** How it stands, in a word or two: "Working", "Needs you", "2 h ago". */
  stateLabel?: string;
  costLabel?: string;
  /** Off when left out. "busy" while it works. */
  lampMode?: "on" | "off" | "busy" | "hollow";
  provider?: ProviderId;
  tone?: LitTone;
  seen?: boolean;
  /** Kept in the active inbox until unpinned, even when idle or cleared. */
  pinned?: boolean;
  /** Tucked into the collapsed Settled shelf until reopened or woken by new activity. */
  settled?: boolean;
  /** ISO timestamp of the latest activity, used to wake a settled thread when new work happens. */
  updatedAt?: string;
}

/** A tone means that something happened there that nobody has looked at. The most pressing comes first. */
const PRESSING: Record<LitTone, number> = { wait: 0, stop: 1, ok: 2 };

/** The most pressing thing in the threads that are not open: a question, then a failure, then a result. */
export function pressingTone(items: readonly ThreadListItem[], openId?: string | null): LitTone | undefined {
  const tones = items.flatMap((thread) => (thread.id !== openId && thread.tone ? [thread.tone] : []));
  return tones.sort((a, b) => PRESSING[a] - PRESSING[b])[0];
}

/** What needs someone first, then what is running, then the rest. Within each the order stays as it was given. */
export function byUrgency(items: readonly ThreadListItem[]): ThreadListItem[] {
  const rank = ({ tone, lampMode }: ThreadListItem) => (tone ? PRESSING[tone] : lampMode === "busy" ? 3 : 4);
  return [...items].sort((a, b) => rank(a) - rank(b));
}

/** True when a thread is running or has an unseen question, failure or finished result. */
export function needsAttention(thread: Pick<ThreadListItem, "tone" | "lampMode">): boolean {
  return Boolean(thread.tone || thread.lampMode === "busy");
}

/** True when a single thread may be settled out of the inbox. Running or approval-waiting threads stay put. */
export function canSettle(thread: Pick<ThreadListItem, "tone" | "lampMode">): boolean {
  return thread.lampMode !== "busy" && thread.tone !== "wait";
}

/** True when bulk "Clear" may settle this thread: never clears pinned, working, waiting or failed threads. */
export function canClear(thread: Pick<ThreadListItem, "tone" | "lampMode" | "pinned">): boolean {
  return !thread.pinned && thread.lampMode !== "busy" && thread.tone !== "wait" && thread.tone !== "stop";
}

/** Splits threads into the live inbox (urgent/working, then pinned, then active) and the collapsed Settled shelf. */
export function partitionInbox(items: readonly ThreadListItem[]): {
  inbox: ThreadListItem[];
  settled: ThreadListItem[];
  clearableIds: string[];
} {
  const live: ThreadListItem[] = [];
  const pinned: ThreadListItem[] = [];
  const active: ThreadListItem[] = [];
  const settled: ThreadListItem[] = [];
  for (const item of items) {
    if (needsAttention(item)) live.push(item);
    else if (item.pinned) pinned.push(item);
    else if (item.settled) settled.push(item);
    else active.push(item);
  }
  const inbox = [...byUrgency(live), ...pinned, ...active];
  return {
    inbox,
    settled,
    clearableIds: inbox.filter(canClear).map((item) => item.id),
  };
}
