import type { ThreadEvent } from "@dranz-oss/protocol";
import { resolveSetAsideTurns } from "../history.js";

// Node's own splitter, because it knows where words and sentences end in languages that do not write spaces.
const sentenceSplitter = new Intl.Segmenter("en", { granularity: "sentence" });
const wordSplitter = new Intl.Segmenter("en", { granularity: "word" });

/**
 * Stands for text in a message that someone else wrote. A sentence with it in is not the user's own.
 * No Markdown parser is used: none of them knows quotation marks, and only these few forms matter.
 */
const NOT_THEIRS = "\uFFFC";
const PASTED_CODE = /^[ \t]*(```|~~~)[\s\S]*?(?:^[ \t]*\1.*$|(?![\s\S]))/gm;
/** A file or a page that an app or the user put in, from its first tag on. */
const TAGGED = /^[ \t]*<([a-z][\w-]*)(?:\s[^>\n]*)?>[\s\S]*?(?:<\/\1>|(?![\s\S]))/gim;
const QUOTED_LINE = /^[ \t]*>.*$/gm;
const APOSTROPHE = String.raw`(?<=[\p{L}\p{N}])['’](?=[\p{L}\p{N}])`;
const QUOTATION = new RegExp(
  [
    String.raw`(?<![\p{L}\p{N}])"[^"]*(?:"|$)`,
    String.raw`(?<![\p{L}\p{N}])'(?:[^'\n]|${APOSTROPHE})*'(?![\p{L}\p{N}])`,
    String.raw`‘(?:[^‘’\n]|${APOSTROPHE})*’(?![\p{L}\p{N}])`,
    "“[^“”]*[“”]", "„[^“”]*[“”]", "«[^«»]*»", "»[^«»]*«", "「[^「」]*」", "『[^『』]*』",
  ].join("|"),
  "gu",
);
const LINE = /^(\s*)((?:[-*•+]|\d+[.)])\s+)?(.*)$/;
const LEADS_IN = /[:：]$/;
const QUESTION = /[?？؟][\p{P}\s]*$/u;

const plain = (text: string) => text.normalize("NFKC").replace(/’/g, "'").toLowerCase();
const wordsOf = (text: string) => [...wordSplitter.segment(plain(text))].filter((w) => w.isWordLike).map((w) => w.segment);
/** The splitter takes "done. next" for one sentence, because the second does not start with a capital. */
const sentencesOf = (text: string) =>
  [...sentenceSplitter.segment(text)].flatMap((s) => s.segment.split(/(?<=[\p{L}\p{N}]{2}\.)\s+/u)).map((s) => s.trim()).filter(Boolean);

/**
 * The sentences of a message that are the user's own statements: not quotations of more than one word, pasted code or
 * questions. A line that ends in a colon goes with what follows it, as "Never do this:" changes what the list means.
 */
function ownSentences(message: string): string[] {
  const own = message
    .replace(PASTED_CODE, NOT_THEIRS)
    .replace(TAGGED, NOT_THEIRS)
    .replace(QUOTED_LINE, NOT_THEIRS)
    .replace(QUOTATION, (quote) => (wordsOf(quote).length > 1 ? NOT_THEIRS : quote));
  const found: string[] = [];
  let leads: Array<{ depth: number; text: string }> = [];
  let belowLead = false;
  for (const line of own.split("\n")) {
    const [, indent = "", mark, text = ""] = LINE.exec(line.trimEnd()) ?? [];
    if (!text) continue;
    const depth = indent.length + (mark ? 1 : 0);
    const above = leads.filter((lead) => lead.depth < depth || (belowLead && !mark && lead === leads.at(-1)));
    const sentences = sentencesOf(text);
    found.push(...sentences.map((sentence) => [...above.map((lead) => lead.text), sentence].join(" ")));
    belowLead = LEADS_IN.test(text);
    leads = above.filter((lead) => lead.depth < depth);
    if (belowLead) leads.push({ depth, text: sentences.at(-1)! });
  }
  return found.filter((s) => !s.includes(NOT_THEIRS) && !QUESTION.test(s));
}

/** Whether a sentence has every word of a note, in the same order, with no more words between them than the note has. */
function says(sentence: string, note: string[]): boolean {
  const words = wordsOf(sentence);
  return words.some((word, start) => {
    if (word !== note[0]) return false;
    let at = start;
    return note.slice(1).every((next) => (at = words.indexOf(next, at + 1)) >= 0) && at - start < note.length * 2;
  });
}

/**
 * Where the user wrote what a note says, in their own words. The note only points at their sentences: what comes back
 * is the whole of them, so an agent cannot leave out the "never". `events` are the thread's messages and what was set aside.
 */
export function askedByUser(events: ThreadEvent[], note: string): string | undefined {
  const parts = sentencesOf(note).map(wordsOf).filter((words) => words.length > 0);
  // One word is in too many sentences to show anything.
  if (parts.length === 0 || parts.some((words) => words.length < 2)) return undefined;
  const setAside = resolveSetAsideTurns(events);
  for (const { type, seq, payload } of events.toReversed()) {
    // `shown` is what the user wrote when the app sent the agent more than that.
    const text = payload.shown ?? payload.text;
    if (type !== "user_message" || typeof text !== "string" || setAside.has(seq)) continue;
    const message = plain(text);
    if (!parts.flat().every((word) => message.includes(word))) continue;
    const own = ownSentences(text);
    const pointedAt = parts.map((words) => own.find((sentence) => says(sentence, words)));
    if (pointedAt.every((sentence) => sentence !== undefined)) {
      return own.filter((sentence) => pointedAt.includes(sentence)).join("\n");
    }
  }
  return undefined;
}
