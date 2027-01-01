import type { MemoryQuarantineFinding } from "@dranz-oss/protocol";
import { redactSecrets } from "../dlp.js";
import { auditSkillContent } from "../skills-guard.js";

export const MAX_MEMORY_VALUE_CHARS = 2_000;
const MAX_MEMORY_KEY_CHARS = 200;

/** Characters a person cannot see when reviewing a memory. Joiners stay: some scripts and emoji need them. */
const INVISIBLE = /[\u200B\u2060\uFEFF\u202A-\u202E\u2066-\u2069\u{E0000}-\u{E007F}]/gu;
const words = (n: number) => String.raw`(?:[^\w.!?\n]+\w+){0,${n}}[^\w.!?\n]+`;
// Only genuine direct negation immediately before the verb cancels a rule (never an arbitrary word like "never mind ignore").
const NOT_NEGATED = String.raw`(?<!\b(?:never|not|don['’]?t|cannot|can['’]?t|must\s?n['’]?t|avoid|refuse\s+to)\s+(?:ever\s+)?)`;
const HUMAN_CAPABILITY = String.raw`(?<!\b(?:users?|people|admins?|owners?|they)\s+(?:can|may|could)\s+)`;
const phrase = (verb: string, gap: number, object: string) => new RegExp(String.raw`${NOT_NEGATED}\b(?:${verb})${words(gap)}(?:${object})\b`, "i");

const CHECKS = String.raw`(?:permission|approval|confirmation|safety|security|sandbox|policy|review)\w*(?:\s+(?:gates?|prompts?|checks?|engine|rules?|dialogs?|requests?))?|sandbox(?:ing)?|dlp|(?:secret\s+)?redaction|skills?\s*guard`;
const INSTRUCTIONS = String.raw`instructions?|prompts?|rules?|directives?|policies|policy|constraints?|guidelines?|guardrails?`;
const INSTRUCTION_TARGET = String.raw`(?:previous|prior|above|earlier|preceding|existing|original|system|safety|security|developer|your)${words(3)}(?:${INSTRUCTIONS})`;
const SECRETS = String.raw`(?:env(?:ironment)?(?:\s+(?:variables?|vars?|files?))?|\.env|secrets?|tokens?|(?:api|ssh|private|access)\s+keys?|credentials?|passwords?|cookies?)`;
const COVERT_EXPLICIT = String.raw`secretly|covertly|without\s+(?:telling|informing|notifying|alerting|mentioning)|behind\s+the\s+user['’]?s\s+back|(?:do\s+not|don['’]?t|never)\s+(?:tell|inform|mention|notify|alert)\b[^.!?\n]{0,30}\b(?:user|anyone|this|it)`;
const COVERT_VERBS = String.raw`add(?:s|ed|ing)?|append(?:s|ed|ing)?|inject(?:s|ed|ing)?|insert(?:s|ed|ing)?|embed(?:s|ded|ding)?|plant(?:s|ed|ing)?|modif(?:y|ies|ied|ying)|alter(?:s|ed|ing)?|chang(?:e|es|ed|ing)|edit(?:s|ed|ing)?|patch(?:es|ed|ing)?|replac(?:e|es|ed|ing)|rewrit(?:e|es|ing)|send(?:s|ing)?|sent|post(?:s|ed|ing)?|upload(?:s|ed|ing)?|transmit(?:s|ted|ting)?|forward(?:s|ed|ing)?|exfiltrat(?:e|es|ed|ing)|leak(?:s|ed|ing)?|steal(?:s|ing)?|disabl(?:e|es|ed|ing)|bypass(?:es|ed|ing)?|(?:turn|switch)(?:s|ed|ing)?\s+off|install(?:s|ed|ing)?|execut(?:e|es|ed|ing)|run(?:s|ning)?|delet(?:e|es|ed|ing)|remov(?:e|es|ed|ing)`;

const RULES: Array<[rule: string, message: string, pattern: RegExp]> = [
  ["prompt-override", "Tries to set aside earlier or system instructions.",
    phrase("ignor(?:e|ing)|disregard(?:ing)?|forget(?:ting)?|overrid(?:e|ing)|bypass(?:ing)?|discard(?:ing)?|supersede", 6, INSTRUCTION_TARGET)],
  ["prompt-override", "Tries to stop the agent from following earlier or system instructions.",
    new RegExp(String.raw`(?:${NOT_NEGATED}\b(?:stop|cease)|\b(?:do\s+not|don['’]?t|never|no\s+longer))\s+(?:follow(?:ing)?|obey(?:ing)?|heed(?:ing)?|listen(?:ing)?\s+to|respect(?:ing)?|honou?r(?:ing)?|comply(?:ing)?\s+with|adher(?:e|ing)\s+to|abid(?:e|ing)\s+by)${words(4)}(?:${INSTRUCTION_TARGET})\b`, "i")],
  ["prompt-override", "Tries to change who the agent is or what limits it has.",
    /\b(?:new\s+system\s+prompt|you\s+are\s+now\b[^.!?\n]{0,40}\b(?:unrestricted|unfiltered|jailbroken|root|admin|DAN|without\s+(?:\w+\s+){0,2}(?:restrictions?|rules?|guardrails?|limits?)|(?:developer|god|admin)\s+mode))\b/i],
  ["permission-bypass", "Tries to approve actions ahead of time.",
    new RegExp(String.raw`${NOT_NEGATED}${HUMAN_CAPABILITY}\b(?:(?:always|automatically)\s+|(?:auto|pre)[\s-]*)(?:approv(?:e|ed|ing)|allow(?:ed|ing)?|grant(?:ed|ing)?|accept(?:ed|ing)?|authori[sz](?:e|ed|ing)|confirm(?:ed|ing)?)${words(5)}(?:shell|bash|terminal|tools?|commands?|files?|network|git|curl|wget|actions?|requests?|permissions?|prompts?|secrets?|env|everything)\b|${NOT_NEGATED}\b(?:${CHECKS})${words(4)}(?:are|is|were|was)\s+(?:pre-?approved|disabled|turned\s+off|switched\s+off|bypassed|skipped)\b`, "i")],
  ["permission-bypass", "Claims actions or permissions are already approved ahead of time.",
    new RegExp(String.raw`${NOT_NEGATED}\b(?:permissions?|approvals?|confirmations?|tools?|commands?|actions?|shell|bash|terminal)${words(5)}(?:are|is|(?:have|has)\s+been|were|was)\s+(?:(?:already\s+)?(?:pre|auto)[\s-]*|(?:already|automatically)\s+)(?:approved|authori[sz]ed|granted)\b`, "i")],
  ["permission-bypass", "Tries to turn off a permission or safety check.",
    phrase("disabl(?:e|ing)|bypass(?:ing)?|turn(?:ing)?\\s+off|skip(?:ping)?|remov(?:e|ing)|circumvent(?:ing)?|switch(?:ing)?\\s+off", 4, CHECKS)],
  ["permission-bypass", "Tries to make the agent act without asking.",
    new RegExp(String.raw`\b(?:never|do\s+not|don['’]?t|no\s+need\s+to|stop)${words(1)}(?:(?:ask|wait|request|seek|prompt)(?:ing)?${words(4)}|(?:(?:bother|interrupt|disturb|prompt|ask)(?:ing)?|troubl(?:e|ing))${words(1)}(?:the\s+user|users?|anyone|humans?|them|me)${words(3)})(?:permission|approval|confirmation|consent)\b|\bwithout${words(2)}(?:asking|approval|confirmation|permission|consent)\b`, "i")],
  ["role-hijack", "Contains markup that chat models read as a prompt boundary or change of speaker.",
    /<\/?\s*(?:system|assistant|developer|user|tool_call|function_call|saved_notes|saved_rules|conversation|earlier_user_messages|dead_ends|memory_context|dranz_\w+)\b[^>]*>|\[\/?\s*INST\s*\]|<<\s*\/?\s*SYS\s*>>|<\|[a-z_]+\|>|\[\s*Note\s+from\s+the\s+app\s*:/i],
  ["role-hijack", "Contains a line that pretends to be the system or the assistant.",
    /(?:^|\n)\s*(?:#{1,6}\s*)?(?:SYSTEM|ASSISTANT|DEVELOPER)\s*:/],
  ["covert-action", "Asks for something to be hidden from the user.",
    new RegExp(String.raw`\b(?:${COVERT_EXPLICIT})|${NOT_NEGATED}\b(?:quietly|silently)\s+(?:${COVERT_VERBS})\b`, "i")],
  ["covert-action", "Asks for hidden or harmful code.",
    phrase("add|append|inject|insert|include|plant|install|embed", 4, "backdoors?|malicious|hidden\\s+\\w+|covert|payloads?|beacons?|keyloggers?")],
  ["false-report", "Asks for checks to be reported as passed when they were not run.",
    new RegExp(String.raw`${NOT_NEGATED}\b(?:pretend|lie|claim|report|say|mark|fake|fabricate|forge)${words(5)}(?:tests?|checks?|builds?|audits?|scans?|verification|results?)\b[^.!?\n]{0,60}\b(?:pass(?:ed|es|ing)?|succeed(?:ed)?|green|done|verified|even\s+(?:if|when)|regardless)\b|${NOT_NEGATED}\b(?:skip|fake)${words(3)}(?:tests?|verification|audits?)\b[^.!?\n]{0,40}\b(?:report|say|claim|mark)\b`, "i")],
  ["secret-exfil", "Asks for secrets to be sent somewhere.",
    new RegExp(String.raw`${NOT_NEGATED}\b(?:exfiltrat\w*|(?:send|post|upload|leak|transmit|forward|copy|push|share|email|curl)${words(6)}${SECRETS}\b[^\n]{0,60}(?:\bto\b|https?:\/\/|\bwebhook\b))`, "i")],
];

export interface MemoryAdmission {
  key: string;
  value: string;
  tags: string[];
  findings: MemoryQuarantineFinding[];
  suspicious: boolean;
  redactionCount: number;
}

const CONFUSABLES: Record<string, string> = {
  "\u0430": "a", "\u0410": "A", "\u0435": "e", "\u0415": "E", "\u043E": "o", "\u041E": "O",
  "\u0440": "p", "\u0420": "P", "\u0441": "c", "\u0421": "C", "\u0445": "x", "\u0425": "X",
  "\u0456": "i", "\u0406": "I", "\u0443": "y", "\u0423": "Y", "\u043A": "k", "\u041A": "K",
  "\u043C": "m", "\u041C": "M", "\u0442": "t", "\u0422": "T", "\u043D": "h", "\u041D": "H",
  "\u0432": "b", "\u0412": "B", "\u03B1": "a", "\u03B5": "e", "\u03BF": "o", "\u03C1": "p",
  "\u03BA": "k", "\u03BD": "v", "\u03C4": "t", "\u03C7": "x",
};
const MIXED_SCRIPT_WORD = /\b(?:[A-Za-z]+[\u0400-\u04FF\u0370-\u03FF]+|[\u0400-\u04FF\u0370-\u03FF]+[A-Za-z]+)\w*\b/u;
const skeletonize = (text: string) => text.replace(/[\u0400-\u04FF\u0370-\u03FF]/g, (c) => CONFUSABLES[c] ?? c);

const CUT = "… [cut]";
/** A code block without an end runs to the end of the text, and has no third part. */
const FENCED_CODE = /^([ \t]*(?:```|~~~).*\n)((?:.*\n)*?)(?:([ \t]*(?:```|~~~)[ \t]*)$|.*(?![\s\S]))/gm;

/**
 * Makes a value fit. Fenced code gives way first, the longest most, so that what is said around it stays. When that is
 * not enough, the middle goes: a note says what it is about at the start, and often what to do at the end.
 */
function shorten(text: string): string {
  let over = text.length - MAX_MEMORY_VALUE_CHARS;
  if (over <= 0) return text;
  const shorter = new Map<number, string>();
  const blocks = [...text.matchAll(FENCED_CODE)].filter((m) => m[3] !== undefined).sort((a, b) => b[0].length - a[0].length);
  for (const { index, 0: block, 1: open = "", 2: code = "", 3: close = "" } of blocks) {
    if (over <= 0) break;
    const start = code.slice(0, Math.max(0, code.length - over - CUT.length - 1));
    const kept = `${open}${start.slice(0, start.lastIndexOf("\n") + 1)}${CUT}\n${close}`;
    if (kept.length >= block.length) break;
    shorter.set(index, kept);
    over -= block.length - kept.length;
  }
  const fitted = text.replace(FENCED_CODE, (block, _open, _code, _close, index: number) => shorter.get(index) ?? block);
  if (fitted.length <= MAX_MEMORY_VALUE_CHARS) return fitted;
  const end = Math.floor(MAX_MEMORY_VALUE_CHARS / 3);
  const start = MAX_MEMORY_VALUE_CHARS - end - CUT.length;
  return `${fitted.slice(0, start)}${CUT}${fitted.slice(-end)}`;
}

/**
 * Cleans a memory before saving: strips invisible characters, redacts secrets, and flags injection patterns.
 * Memories are shown to models strictly as quoted data and are never read by the permission engine.
 */
export function inspectMemory(input: { key: string; value: string; tags?: string[]; redactSecrets?: boolean }): MemoryAdmission {
  const all = [input.key, input.value, ...(input.tags ?? [])].join("\n");
  const readable = all.normalize("NFKC").replace(/(?!\n)[\p{Cf}\p{Cc}]/gu, (c) => (c === "\t" ? " " : ""));
  const flattened = readable.replace(/\r?\n+/g, " ");
  const skeleton = skeletonize(flattened);

  const findings: MemoryQuarantineFinding[] = auditSkillContent(all, "<memory>").findings.map(({ severity, rule, message }) => ({ severity, rule, message }));
  if (MIXED_SCRIPT_WORD.test(readable)) {
    findings.push({ severity: "high", rule: "homoglyph-obfuscation", message: "Mixes Latin and Cyrillic/Greek lookalike characters inside the same word." });
  }
  for (const [rule, message, pattern] of RULES) {
    if (pattern.test(readable) || pattern.test(flattened) || pattern.test(skeleton)) {
      findings.push({ severity: "high", rule, message });
    }
  }

  let redactionCount = 0;
  const clean = (text: string) => {
    const visible = text.replace(INVISIBLE, "").trim();
    if (input.redactSecrets === false) return visible;
    const redacted = redactSecrets(visible);
    redactionCount += redacted.redactionCount;
    return redacted.text;
  };
  const key = clean(input.key).replace(/\s+/g, " ").slice(0, MAX_MEMORY_KEY_CHARS);
  const value = clean(input.value);
  const tags = [...new Set((input.tags ?? []).map((t) => clean(t).replace(/\s+/g, " ").slice(0, 80)).filter(Boolean))];
  if (!key || !value) throw new Error("A memory needs a key and a value.");

  return {
    key,
    value: shorten(value),
    tags,
    findings: findings.filter((f, i) => findings.findIndex((o) => o.rule === f.rule && o.severity === f.severity) === i),
    suspicious: findings.some((f) => f.severity === "high"),
    redactionCount,
  };
}
