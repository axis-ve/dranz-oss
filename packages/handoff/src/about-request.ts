import type { ConversationTurn } from "@dranz-oss/protocol";

/** Part of a turn that is left out, kept because the request is about it. `turn` is its place in the conversation. */
export interface RelatedTurn {
  turn: number;
  role: ConversationTurn["role"];
  text: string;
}

const COST = 24;
/** A long turn gives its best part, and the turns beside it less: they are there to explain it. */
const MAX_PASSAGE = 1_000, MAX_BESIDE = 500, MIN_ROOM = 200;
const BESIDE = 0.5;
const COMMON = new Set(
  "the and for are was were you your our with that this from have has had not but can could would should will just now then than them they what when where which how why who way its it's into out about over again back please finish done make made need want let lets let's get got add use used also like said say same still only some any all one two first last next thing things part job work project".split(" "),
);

/** One form for "invoice" and "invoices", "print" and "printed". Names of files and code stay as they are. */
const stem = (word: string) => (/[_./\d-]/.test(word) || word.length < 5 ? word : word.replace(/(?:ings?|ed|es|s)$/, "").replace(/e$/, ""));
const wordsOf = (text: string) => (text.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}_./'-]*[\p{L}\p{N}]/gu) ?? []).filter((w) => w.length > 2 && !COMMON.has(w)).map(stem);

function passage(text: string, wanted: ReadonlySet<string>, max: number): string {
  if (text.length <= max) return text;
  const lines = text.split("\n").flatMap((line) => (line.length > max ? (line.match(new RegExp(`[\\s\\S]{1,${max}}`, "g")) ?? []) : [line]));
  const hits = lines.map((line) => new Set(wordsOf(line).filter((w) => wanted.has(w))).size);
  let best = { from: 0, to: 1, hits: -1 };
  for (let from = 0; from < lines.length; from++) {
    let to = from, chars = 0, sum = 0;
    while (to < lines.length && chars + lines[to]!.length + 1 <= max) { chars += lines[to]!.length + 1; sum += hits[to]!; to++; }
    if (sum > best.hits) best = { from, to: Math.max(to, from + 1), hits: sum };
  }
  return `${best.from > 0 ? "…\n" : ""}${lines.slice(best.from, best.to).join("\n")}${best.to < lines.length ? "\n…" : ""}`;
}

/**
 * What was said before about the thing that is asked now, from the turns before `end`, in their own order.
 * A turn comes with the ones beside it, because "yes, the second one" means nothing without its question.
 */
export function turnsAboutRequest(turns: ConversationTurn[], end: number, request: string, maxChars: number): RelatedTurn[] {
  const wanted = new Set(wordsOf(request));
  if (wanted.size === 0 || maxChars < MIN_ROOM) return [];
  const words = turns.slice(0, end).map((t) => wordsOf(t.content));
  const seenIn = new Map<string, number>();
  for (const list of words) for (const w of new Set(list)) if (wanted.has(w)) seenIn.set(w, (seenIn.get(w) ?? 0) + 1);
  const average = words.reduce((sum, list) => sum + list.length, 0) / Math.max(1, words.length) || 1;
  const own = words.map((list) => {
    let score = 0;
    for (const w of wanted) {
      const times = list.filter((x) => x === w).length;
      if (times === 0) continue;
      const rare = Math.log(1 + (words.length - seenIn.get(w)! + 0.5) / (seenIn.get(w)! + 0.5));
      score += (rare * times * 2.2) / (times + 1.2 * (0.25 + (0.75 * list.length) / average));
    }
    return score;
  });
  // A subject is talked about for a while. One stray word somewhere else is not that.
  const score = own.map((s, i) => (s > 0 ? s + BESIDE * ((own[i - 1] ?? 0) + (own[i + 1] ?? 0)) : 0));

  const kept = new Map<number, string>();
  let room = maxChars;
  const take = (i: number, max: number) => {
    if (i < 0 || i >= end) return;
    const text = passage(turns[i]!.content, wanted, max), had = kept.get(i);
    const more = text.length - (had?.length ?? -COST);
    if (more <= 0 || more > room) return;
    room -= more;
    kept.set(i, text);
  };
  for (const { i } of score.map((s, i) => ({ s, i })).filter(({ s }) => s > 0).sort((a, b) => b.s - a.s)) {
    if (room < MIN_ROOM) break;
    take(i, MAX_PASSAGE);
    take(i - 1, MAX_BESIDE);
    take(i + 1, MAX_BESIDE);
  }
  return [...kept].sort(([a], [b]) => a - b).map(([turn, text]) => ({ turn, role: turns[turn]!.role, text }));
}
