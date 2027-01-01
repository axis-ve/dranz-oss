import type { ConversationTurn } from "@dranz-oss/protocol";

/** What an agent said in a turn that is left out, cut to what the next one would miss. */
export interface AgentNote {
  /** The turn it comes from. */
  turn: number;
  text: string;
}

const MAX_LINE = 320;
const MAX_PER_TURN = 700;
const MAX_ASKED = 420;
/** The part of the room that what short answers were about may take before the findings get theirs. */
const ASKED_SHARE = 0.35;
const SHORT_REPLY = 90;

/** Words that mark what is worth keeping. A line without any still counts for the names and numbers in it. */
const CUES: Array<[RegExp, number]> = [
  [/\b(?:because|cause[ds]?|causing|due to|root|turns? out|the (?:problem|issue|bug|reason|culprit)|that(?:'|’)s why|explains|actually)\b/i, 3],
  [/\b(?:fail(?:s|ed|ing|ure)?|did(?:n(?:'|’)t| not)|does(?:n(?:'|’)t| not)|can(?:'|’)?t|cannot|won(?:'|’)t|error|crash\w*|revert\w*|rolled back|broke\w*|worse|flaky)\b/i, 3],
  [/\b(?:todo|later|remaining|not yet|still (?:need|have|to)|left (?:to|out|for)|follow[- ]?up|have(?:n(?:'|’)t| not)|untouched|for now|before (?:we )?(?:merge|ship|release))\b/i, 3],
  [/\b(?:decided?|instead|switch(?:ed|ing)?|chose|going with|went with|rather than|agreed|recommend|prefer|keep(?:ing)?|safer|so that)\b/i, 2],
  [/\b(?:changed|renamed|added|removed|moved|replaced|created|updated|set|bumped|capped|now (?:uses?|lives?|reads?|returns?|runs?)|lives? in)\b/i, 2],
];
const FILLER = /^(?:let me|i(?:'|’)ll|sure|ok(?:ay)?|great|good|sounds|here(?:'|’)?s|want me|shall i|should i|happy to|done[.!]?$|running|looking|checking)\b/i;
const NAMES = /`[^`\n]+`|\b[\w-]+(?:\/[\w.-]+)+|\b\w+\.(?:[a-z]{1,5})\b|\b[a-z]+[A-Z]\w+|\b\w+_\w+|(?<!\w)--?[a-z][\w-]+/g;
const NUMBERS = /\b\d[\d.,]*\s?(?:%|ms|s|kb|mb|gb|px|min|x)?\b/gi;

const OPTION = /^(?:[-*•]|\*{0,2}(?:\d+|option \w|[a-d])[.):]|\(?[a-d]\))\s?/i;

interface Line {
  text: string;
  score: number;
  order: number;
}

/** The words of a reply without its code, one sentence or list item each. */
function linesOf(content: string): string[] {
  return content
    .replace(/```[\s\S]*?(?:```|$)/g, "\n")
    .split(/\r?\n/)
    .flatMap((line) => (/^\s*(?:[-*•]|\d+[.)]|\(?[a-d][.)])\s/i.test(line) ? [line] : line.split(/(?<=[.!?])\s+(?=[\p{Lu}`"'“(])/u)))
    .map((line) => line.trim())
    .filter((line) => line.length > 12 && !/^(?:\||#{1,6}\s|[-=_*]{3,}$)/.test(line));
}

const words = (text: string) => new Set(text.toLowerCase().match(/[\p{L}\p{N}_]{4,}/gu) ?? []);

function score(line: string, about: Set<string>): number {
  let points = 0;
  for (const [cue, worth] of CUES) if (cue.test(line)) points += worth;
  points += Math.min(3, line.match(NAMES)?.length ?? 0);
  points += Math.min(2, (line.match(NUMBERS)?.length ?? 0) * 0.75);
  let shared = 0;
  for (const word of words(line)) if (about.has(word)) shared++;
  points += Math.min(2, shared * 0.5);
  if (FILLER.test(line)) points -= 3;
  if (line.endsWith("?")) points -= 1;
  return points;
}

/** What the user's short answer was about: the options and the question at the end of the reply before it. */
function askedBefore(content: string): string {
  const lines = linesOf(content);
  const kept: string[] = [];
  let left = MAX_ASKED;
  // A list of options is worth more here than the words around it.
  const options = lines.filter((line) => OPTION.test(line));
  const from = options.length >= 2 ? [...options, ...lines.slice(lines.indexOf(options.at(-1)!) + 1)] : lines;
  const each = options.length >= 2 ? Math.max(90, Math.floor(MAX_ASKED / (options.length + 1))) : MAX_LINE;
  for (const line of from.toReversed()) {
    const text = line.length > each ? `${line.slice(0, each)}…` : line;
    if (text.length + 1 > left) break;
    left -= text.length + 1;
    kept.unshift(text);
  }
  return kept.join("\n");
}

const isShortReply = (turn: ConversationTurn | undefined) => turn?.role === "user" && turn.content.trim().length <= SHORT_REPLY;

export interface AgentNotesOptions {
  /** What the thread is about and what is asked now. Lines that share its words come first. */
  about?: string;
}

/** Reads a conversation once, then picks what to keep of its agents for any place where the full turns begin. */
export function agentNotes(turns: ConversationTurn[], { about = "" }: AgentNotesOptions = {}): (start: number, maxChars: number) => AgentNote[] {
  const topic = words(about);
  const read = turns.map((turn, i) => {
    if (turn.role === "user") return undefined;
    const asked = isShortReply(turns[i + 1]) ? askedBefore(turn.content) : "";
    const lines = linesOf(turn.content).map((text, order): Line => ({ text: text.length > MAX_LINE ? `${text.slice(0, MAX_LINE)}…` : text, score: score(text, topic), order }));
    return { asked, lines: lines.filter((line) => line.score >= 3 && !asked.includes(line.text)) };
  });

  return (start, maxChars) => {
    let left = maxChars;
    const kept = new Map<number, { asked: string; lines: Line[]; chars: number }>();
    const at = (turn: number) => kept.get(turn) ?? { asked: "", lines: [], chars: 0 };
    const take = (turn: number, chars: number, change: (note: ReturnType<typeof at>) => void) => {
      const note = at(turn);
      const cost = chars + (note.chars ? 1 : 24);
      if (cost > left) return;
      left -= cost;
      note.chars += cost;
      change(note);
      kept.set(turn, note);
    };
    // First what short answers are about: without it "yes, the second one" means nothing. The shortest go first, so that most of them fit.
    const asks = read.slice(0, start).flatMap((reply, turn) => (reply?.asked ? [{ turn, asked: reply.asked }] : [])).toSorted((a, b) => a.asked.length - b.asked.length);
    const findingsRoom = Math.floor(maxChars * (1 - ASKED_SHARE));
    for (const { turn, asked } of asks) if (left - asked.length > findingsRoom) take(turn, asked.length, (note) => (note.asked = asked));
    // Then the lines that say the most, a few from every reply before many from one.
    const lines = read.slice(0, start).flatMap((reply, turn) =>
      (reply?.lines ?? []).toSorted((a, b) => b.score - a.score).map((line, rank) => ({ turn, line, worth: line.score - rank * 1.5 - line.text.length / 160 })),
    );
    for (const { turn, line } of lines.toSorted((a, b) => b.worth - a.worth || a.turn - b.turn)) {
      if (at(turn).chars + line.text.length > MAX_PER_TURN + at(turn).asked.length) continue;
      take(turn, line.text.length, (note) => note.lines.push(line));
    }
    for (const { turn, asked } of asks) if (!at(turn).asked) take(turn, asked.length, (note) => (note.asked = asked));
    return [...kept]
      .toSorted(([a], [b]) => a - b)
      .map(([turn, { asked, lines: said }]) => ({ turn, text: [...said.toSorted((a, b) => a.order - b.order).map((l) => l.text), ...(asked ? [asked] : [])].join("\n") }));
  };
}
