/**
 * Neutralizes Unicode BiDi overrides (Trojan Source, CVE-2021-42574), C0/C1 control characters,
 * and non-ZWJ invisible formatters into visible `\u{...}` tokens before rendering security-sensitive
 * approval diffs, commands, paths, and tool parameters.
 */
const HIDDEN_RENDER_RE =
  /[\x00-\x08\x0B-\x1F\x7F-\x9F\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180B-\u180F\u200B\u200C\u200E\u200F\u2028\u2029\u202A-\u202E\u2060-\u2064\u2066-\u206F\u3164\uFE00-\uFE0F\uFEFF\uFFA0\uFFF9-\uFFFB\u{E0000}-\u{E007F}\u{E0100}-\u{E01EF}]/gu;

/** Part of an emoji (⚠️), the end of a Windows line, or the joint inside a Persian or Hindi word: nothing is hidden there. */
function belongs(ch: string, text: string, at: number): boolean {
  if (ch === "\r") return at === text.length - 1 || text[at + 1] === "\n";
  const before = text.slice(Math.max(0, at - 2), at);
  if (ch === "\uFE0F" || ch === "\uFE0E") return /(?:\p{Extended_Pictographic}|[0-9#*])$/u.test(before);
  return ch === "\u200C" && /[\p{Script=Arabic}\p{Script=Devanagari}\p{Script=Bengali}\p{Script=Tamil}\p{Script=Telugu}\p{Script=Kannada}\p{Script=Malayalam}]$/u.test(before);
}

export function escapeHiddenText(text: string): string {
  return text.replace(HIDDEN_RENDER_RE, (ch, at: number) => (belongs(ch, text, at) ? ch : `\\u{${ch.codePointAt(0)!.toString(16).toUpperCase()}}`));
}
