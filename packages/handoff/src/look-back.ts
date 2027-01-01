import type { ThreadEvent, ThreadEventType } from "@dranz-oss/protocol";
import { redactSecrets } from "./dlp.js";
import { messagesFromEvents, resolveSetAsideTurns, undoneReplies } from "./history.js";
import type { DranzStore } from "./store.js";

export interface SearchConversationInput {
  /** Words that were used, a file or a name. */
  query: string;
  limit?: number;
}

export interface ConversationMatch {
  who: string;
  at: string;
  text: string;
}

const MAX_CHARS = 1_600;
const SAID: ThreadEventType[] = ["user_message", "assistant_message", "delegate_completed"];

/** The part of a long message that holds the most of what was asked, on whole lines. */
function passage(text: string, terms: string[]): string {
  if (text.length <= MAX_CHARS) return text;
  const lines = text.split("\n");
  const hits = lines.map((line) => terms.filter((t) => line.toLowerCase().includes(t)).length);
  let best = { from: 0, to: 0, hits: -1 };
  for (let from = 0, to = 0, chars = 0, sum = 0; from < lines.length; chars -= lines[from]!.length + 1, sum -= hits[from]!, from++) {
    if (to < from) [to, chars, sum] = [from, 0, 0];
    while (to < lines.length && chars + lines[to]!.length + 1 <= MAX_CHARS) [chars, sum, to] = [chars + lines[to]!.length + 1, sum + hits[to]!, to + 1];
    if (sum > best.hits) best = { from, to: Math.max(to, from + 1), hits: sum };
  }
  return `${best.from > 0 ? "…\n" : ""}${lines.slice(best.from, best.to).join("\n").slice(0, MAX_CHARS)}${best.to < lines.length ? "\n…" : ""}`;
}

/**
 * Finds what was said in a thread, word for word. Turns the user set aside stay out, as they do everywhere else. A reply
 * whose changes were undone can still be found, so that nobody tries the same again, and says so first.
 */
export function searchConversation(store: DranzStore, threadId: string, { query, limit = 5 }: SearchConversationInput, opts: { redact?: boolean } = {}): ConversationMatch[] {
  const terms = [...new Set(query.toLowerCase().match(/[\p{L}\p{N}_./-]{3,}/gu) ?? [])];
  const hits = store.search(query, { threadId, any: true, limit: 40 }).filter((hit) => hit.entityType === "event");
  if (hits.length === 0) return [];
  const events = store.listEvents(threadId, 100_000, [...SAID, "turn_quarantined", "checkpoint_reverted"]);
  const setAside = resolveSetAsideTurns(events);
  const undone = undoneReplies(events);
  const byId = new Map(events.filter((e) => SAID.includes(e.type) && !setAside.has(e.seq)).map((e) => [e.id, e]));
  const found = hits.flatMap(({ entityId }) => byId.get(entityId) ?? []).slice(0, Math.min(10, Math.max(1, limit)));
  return found.toSorted((a, b) => a.seq - b.seq).flatMap((event: ThreadEvent) => {
    const [turn] = messagesFromEvents([event]).turns;
    if (!turn) return [];
    const text = `${undone.has(event.seq) ? "[The user undid the changes of this reply later.]\n" : ""}${passage(turn.content, terms)}`;
    return [{ who: turn.role === "user" ? "user" : [turn.provider, turn.model].filter(Boolean).join("/") || turn.role, at: event.createdAt, text: opts.redact ? redactSecrets(text).text : text }];
  });
}
