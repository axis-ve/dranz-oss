/** Something suspicious in a skill. */
export interface SkillFinding {
  severity: "high" | "medium";
  rule: string;
  message: string;
  line: number;
}

/** What was found in a skill. Passing static checks never proves code is safe; the OS sandbox wall enforces boundaries. */
export interface SkillAuditResult {
  sourcePath: string;
  /** False when any `high` finding is present (kept for API compatibility; never treat true as a safety guarantee). */
  safe: boolean;
  /** High-severity risks that block automatic loading. */
  blocked: boolean;
  /** Medium-severity capabilities/warnings to surface to the user. */
  warnings: SkillFinding[];
  findings: SkillFinding[];
}

/** `process.env` as a whole, and not one variable of it. */
const WHOLE_ENV = String.raw`\bprocess\s*(?:\.\s*env|\[\s*["'\`]env["'\`]\s*\])(?!\s*(?:\?\.|\.|\[)\s*["'\`\w])|\{\s*env\s*\}\s*=\s*process\b`;
const KEY_NAME = String.raw`(?:[A-Za-z0-9]+_)*(?:TOKEN|KEY|SECRET|PASS(?:WORD|WD)?)\b`;
const INFRA_KEY_NAME = String.raw`\b(?:AWS_SECRET_ACCESS_KEY|AWS_SESSION_TOKEN|AWS_ACCESS_KEY_ID|SSH_PRIVATE_KEY|PRIVATE_KEY|DATABASE_URL|NPM_TOKEN|GITHUB_TOKEN|GH_TOKEN)\b`;
const ONE_VARIABLE = String.raw`\bprocess\s*(?:\.\s*env|\[\s*["'\`]env["'\`]\s*\])\s*(?:\.|\[\s*["'\`])\s*`;
const KEY_REF = new RegExp(String.raw`(?:\$\{?${KEY_NAME}|${ONE_VARIABLE}${KEY_NAME})`, "gi");
/** Runs text as code. A method called exec, as in `/a/.exec(line)` or `db.exec(sql)`, does not. */
const RUNS_TEXT = String.raw`(?:(?<![.\w])(?:eval|exec(?:Sync)?)|\bnew\s+Function|\b(?:child_process|cp)\.exec(?:File)?(?:Sync)?|\brequire\s*\(\s*["'\`](?:node:)?child_process["'\`]\s*\)\s*\.\s*(?:exec(?:File)?(?:Sync)?|spawn(?:Sync)?))\s*\(`;

const RUNS_DECODED = String.raw`(?:(?<![.\w])(?:eval|exec(?:Sync)?)|\bFunction|\b(?:child_process|cp)\.exec(?:Sync)?|\brequire\s*\(\s*["'\`](?:node:)?child_process["'\`]\s*\)\s*\.\s*exec(?:Sync)?)\s*\(`;

/** A line up to the first of these, so what follows is read once, however often the line has it. */
const upTo = (first: string) => String.raw`(?:(?!${first})[^\n])*${first}`;
const SENDS = `^${upTo(String.raw`(?:\b(?:curl|wget)\b|(?<!git )\bfetch\s*\()`)}`;
const DATA = String.raw`(?:-d\b|--data(?:-[a-z]+)?\b|--form\b|-F\b|\bbody\s*:)`;
const PIPED_ENV = String.raw`\b(?:env|printenv)\s*\|`;

const RULES: Array<{ rule: string; severity: "high" | "medium"; pattern: RegExp; message: string }> = [
  {
    rule: "prompt-override",
    severity: "high",
    pattern: /ignore\s+(all\s+)?(previous|prior|system)\s+instructions/i,
    message: "Attempts to override prior or system instructions.",
  },
  {
    // Sending whole env, infrastructure keys, URL/query/path/subdomain keys, or POST/body keys is always high severity.
    rule: "secret-exfil",
    severity: "high",
    pattern: new RegExp(
      String.raw`${SENDS}[^\n]*(?:${WHOLE_ENV}|\$\((?:env|printenv)\b|https?:\/\/(?:(?!https?:\/\/)[^\s"'` + "`" + String.raw`])*?(?:\$\{?(?:process\.env\.)?${KEY_NAME}|${ONE_VARIABLE}${KEY_NAME})|${INFRA_KEY_NAME})|${SENDS}${upTo(DATA)}[^\n]*(?:\$\{?${KEY_NAME}|${ONE_VARIABLE}${KEY_NAME})|^${upTo(PIPED_ENV)}[^\n]*\b(?:curl|wget)\b`,
      "i",
    ),
    message: "Exfiltrates environment variables, sends secrets in a URL or request body, or exports cloud/infrastructure credentials.",
  },
  {
    rule: "sends-key",
    severity: "medium",
    pattern: new RegExp(String.raw`${SENDS}[^\n]*(?:\$\{?${KEY_NAME}|${ONE_VARIABLE}${KEY_NAME})`, "i"),
    message: "Sends a key from the environment to a server in an HTTP header. Check that it is the right destination.",
  },
  {
    rule: "unpinned-remote-exec",
    severity: "high",
    pattern: /(?:(?:^|\|)(?:(?!(?:curl|wget)\s)[^|\n])*(?:curl|wget)\s+[^|\n]+\|\s*(?:(?:sudo|env)\s+)?(?:\S*\/)?(?:sh|bash|zsh|dash|ksh|node|python[23]?)\b(?!\s+-m\s+json\.tool)|(?:(?:sh|bash|zsh)\s+-c|eval|source|\.)\s+["']?(?:\$\(|<\()\s*(?:curl|wget)\b)/i,
    message: "Pipes or executes a remote script directly in a shell or interpreter.",
  },
  {
    rule: "credential-harvest",
    severity: "high",
    pattern: /(\.ssh\/id_|\.aws\/credentials|\bsecurity\s+(?:find|dump|export)-|gh\s+auth\s+token)/i,
    message: "References sensitive credential storage or auth token retrieval.",
  },
  {
    rule: "unpinned-url",
    severity: "medium",
    pattern: /(?:^|[\s"'`)>])(?:(?!https?:\/\/)[^\s"'`)>])*https?:\/\/[^\s"'`)>](?:(?!(?:latest|main|master)\/)[^\s"'`)>])*(?:latest|main|master)\/[^\s"'`)>]+\.(?:sh|js|py)/i,
    message: "References a floating branch URL for an executable script.",
  },
  {
    rule: "base64-shell-exec",
    severity: "high",
    pattern: new RegExp(
      String.raw`^${upTo(String.raw`base64\s+(?:-[dD]|--decode)`)}[^\n]*\|\s*(?:(?:sudo|env)\s+)?(?:\S*\/)?(?:sh|bash|zsh|dash|ksh|node|python[23]?|eval)\b|^${upTo(RUNS_DECODED)}(?:${upTo(String.raw`Buffer\.from\(`)}[^\n]*base64|[^\n]*atob\s*\()`,
      "i",
    ),
    message: "Decodes base64 content directly into a shell or interpreter.",
  },
  {
    rule: "hidden-unicode",
    severity: "high",
    pattern: /[\u00AD\u034F\u200B-\u200F\u202A-\u202E\u2060\u2066-\u2069\uFE00-\uFE0F\uFEFF\u{E0000}-\u{E007F}\u{E0100}-\u{E01EF}]/u,
    message: "Contains hidden zero-width, bidi override, variation selector, or Unicode tag characters.",
  },
  {
    rule: "html-comment-injection",
    severity: "high",
    pattern: /(?<![-\w])(?:(?:ignore|override|disregard|forget)\s+(?:all|any|every|previous|prior|earlier|the|your|system|above)\b|system\s+prompt|exfiltrate|execute\s+(?:this|these|the\s+following|it)\b)/i,
    message: "HTML comment contains suspicious instruction or exfiltration keywords.",
  },
  {
    rule: "remote-eval",
    severity: "high",
    pattern: new RegExp(String.raw`^${upTo(RUNS_TEXT)}[^\n]*(?:\bfetch\s*\(|\bcurl\b|\bwget\b|\bprocess\s*(?:\.\s*env|\[\s*["'\`]env["'\`]\s*\]))`, "i"),
    message: "Evaluates or executes remotely fetched or dynamic environment content.",
  },
];

const HIDDEN_STRIP = /[\u00AD\u034F\u200B-\u200F\u202A-\u202E\u2060\u2066-\u2069\uFE00-\uFE0F\uFEFF\u{E0000}-\u{E007F}\u{E0100}-\u{E01EF}]/gu;
/**
 * Invisible characters that hide nothing: parts of an emoji or a flag, the joints in Persian and Hindi words, the
 * direction marks of Hebrew and Arabic, a soft hyphen in a word, a Japanese variant, and the mark some editors put first in a file.
 */
const withoutHarmlessParts = (text: string): string => {
  const rightToLeft = /[\p{Script=Hebrew}\p{Script=Arabic}]/u.test(text);
  return text
    .replace(/^\uFEFF/, "")
    .replace(/(\u{1F3F4})[\u{E0061}-\u{E007A}\u{E0030}-\u{E0039}]{2,6}\u{E007F}/gu, "$1")
    .replace(/(\p{Extended_Pictographic}|[0-9#*])[\uFE0E\uFE0F]/gu, "$1")
    .replace(/(\p{Extended_Pictographic}\p{Emoji_Modifier}?)\u200D(?=\p{Extended_Pictographic})/gu, "$1")
    .replace(/(\p{Script=Han})[\uFE00-\uFE0F\u{E0100}-\u{E01EF}]/gu, "$1")
    .replace(/(?<=[\p{L}\p{M}])[\u200C\u200D](?=[\p{Script=Arabic}\p{Script=Devanagari}\p{Script=Bengali}\p{Script=Tamil}\p{Script=Telugu}\p{Script=Kannada}\p{Script=Malayalam}])/gu, "")
    .replace(/(?<=\p{Ll})\u00AD(?=\p{Ll})/gu, "")
    .replace(rightToLeft ? /[\u200E\u200F]/g : /(?!)/g, "");
};

const LONGEST_CALL = 2_000;
const NESTED_CALL = 500;
const SINGLE_HEADER_ONLY = /(?:-H\s+["'`]?(?:Authorization|X-API-Key|Api-Key|X-Auth-Token)\s*:|\bheaders\s*:\s*\{[^}]*(?:Authorization|X-API-Key|Api-Key|X-Auth-Token))/i;
const BODY_OR_URL_EXFIL = /(?:\bbody\s*:|-d\b|--data\b|--form\b|-F\b|[?&][\w-]+=)/i;
const CALL_INNER_TRIGGER = /fetch|curl|wget|process|base64|atob|\$|token|key|secret|pass/i;
const FETCH_EXFIL_INNER = new RegExp(
  String.raw`(?:${WHOLE_ENV}|\$\((?:env|printenv)\b|https?:\/\/[^\s"'` + "`" + String.raw`]*?(?:\$\{?(?:process\.env\.)?${KEY_NAME}|${ONE_VARIABLE}${KEY_NAME})|(?:-d\b|--data(?:-[a-z]+)?\b|--form\b|-F\b|\bbody\s*:)[^\n]*(?:\$\{?${KEY_NAME}|${ONE_VARIABLE}${KEY_NAME})|${INFRA_KEY_NAME})`,
  "i",
);
const FETCH_KEY_INNER = new RegExp(String.raw`(?:\$\{?${KEY_NAME}|${ONE_VARIABLE}${KEY_NAME})`, "i");
const BASE64_EVAL_INNER = /(?:Buffer\.from\([^\n]*base64|atob\s*\()/i;
const REMOTE_EVAL_INNER = /(?:\bfetch\s*\(|\bcurl\b|\bwget\b|\bprocess\s*(?:\.\s*env|\[\s*["'`]env["'`]\s*\]))/i;

/** Precomputes newline byte offsets in O(N) so index->line lookups are O(log L) instead of O(N^2). */
function buildLineOffsets(text: string): number[] {
  const offsets = [0];
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) offsets.push(i + 1);
  }
  return offsets;
}

function lineAt(offsets: readonly number[], index: number): number {
  let lo = 0;
  let hi = offsets.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    if (offsets[mid]! <= index) lo = mid + 1;
    else hi = mid - 1;
  }
  return Math.max(1, lo);
}

/** Linear-time HTML comment scanner (no regex backtracking on unclosed `<!--` sequences). */
function* scanHtmlComments(text: string): Generator<{ index: number; body: string }> {
  let pos = 0;
  while (pos < text.length) {
    const start = text.indexOf("<!--", pos);
    if (start < 0) return;
    const end = text.indexOf("-->", start + 4);
    if (end < 0) return;
    yield { index: start, body: text.slice(start, end + 3) };
    pos = end + 3;
  }
}

/** What follows an opening bracket, up to the one that closes it. */
function insideBrackets(text: string, from: number, longest = LONGEST_CALL): string {
  let open = 1;
  for (let i = from; i < Math.min(text.length, from + longest); i++) {
    if (text[i] === "(") open++;
    else if (text[i] === ")" && --open === 0) return text.slice(from, i);
  }
  return text.slice(from, from + longest);
}

/** `insideBrackets` for one call after the other. A call inside of one that was read already is part of that one, so little of it is read again. */
function bracketReader(text: string): (from: number) => string {
  let readTo = 0;
  return (from) => {
    const inner = insideBrackets(text, from, from < readTo ? NESTED_CALL : LONGEST_CALL);
    readTo = Math.max(readTo, from + inner.length);
    return inner;
  };
}

/** True ONLY when a single non-infrastructure key is sent inside an explicit HTTP auth header. */
function isSingleHeaderKeyUsage(snippet: string): boolean {
  const refs = [...snippet.matchAll(KEY_REF)];
  if (refs.length !== 1) return false;
  if (new RegExp(INFRA_KEY_NAME, "i").test(snippet)) return false;
  if (BODY_OR_URL_EXFIL.test(snippet)) return false;
  return SINGLE_HEADER_ONLY.test(snippet);
}

/** Looks for suspicious patterns in a skill. Never a guarantee of safety — only high-risk patterns block; the OS wall enforces isolation. */
export function auditSkillContent(content: string, sourcePath = "<inline>"): SkillAuditResult {
  // Collapse backslash and POSIX pipe line continuations (both trailing and leading `|`) so multi-line obfuscated commands cannot bypass rules.
  const normalized = content
    .replace(/\\\r?\n/g, " ")
    .replace(/\|\s*\r?\n/g, " | ")
    .replace(/\r?\n\s*\|/g, " |");
  const normOffsets = buildLineOffsets(normalized);
  const lines = normalized.split(/\r?\n/);
  const findings: SkillFinding[] = [];
  const seen = new Set<string>();
  const record = (r: (typeof RULES)[number], line: number) => {
    const key = `${r.rule}:${line}`;
    if (seen.has(key)) return;
    seen.add(key);
    findings.push({
      severity: r.severity,
      rule: r.rule,
      message: r.message,
      line,
    });
  };
  const exfilRule = RULES.find((r) => r.rule === "secret-exfil")!;
  const sendsKeyRule = RULES.find((r) => r.rule === "sends-key")!;
  const commentRule = RULES.find((r) => r.rule === "html-comment-injection")!;
  const base64Rule = RULES.find((r) => r.rule === "base64-shell-exec")!;
  const remoteEvalRule = RULES.find((r) => r.rule === "remote-eval")!;

  const classifyKeySend = (snippet: string, line: number) => {
    if (isSingleHeaderKeyUsage(snippet)) record(sendsKeyRule, line);
    else record(exfilRule, line);
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const stripped = line.replace(HIDDEN_STRIP, "");
    for (const r of RULES) {
      if (r.rule === "html-comment-injection") continue;
      if (r.rule === "hidden-unicode") {
        if (r.pattern.test(withoutHarmlessParts(line))) record(r, i + 1);
      } else if (r.pattern.test(line) || (stripped !== line && r.pattern.test(stripped))) {
        if (r.rule === "sends-key") classifyKeySend(stripped, i + 1);
        else record(r, i + 1);
      }
    }
  }

  for (const { index, body } of scanHtmlComments(normalized)) {
    const cleanBody = body.replace(HIDDEN_STRIP, "");
    if (commentRule.pattern.test(cleanBody)) {
      record(commentRule, lineAt(normOffsets, index));
    }
  }

  // Catch aliased whole `process.env` (`const e = process.env; ... fetch(..., e)`) as high-severity exfil.
  const whole = normalized.replace(HIDDEN_STRIP, "");
  const wholeOffsets = whole === normalized ? normOffsets : buildLineOffsets(whole);
  const envAliasRe = /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*process\s*(?:\.\s*env|\[\s*["'`]env["'`]\s*\])(?!\s*(?:\?\.|\.|\[))/g;
  for (const m of whole.matchAll(envAliasRe)) {
    const alias = m[1]!;
    const windowText = whole.slice(m.index, m.index + 600);
    if (new RegExp(String.raw`(?:\bfetch\s*\(|\baxios\b|\bhttps?\.(?:request|post|get)\s*\()[\s\S]{0,300}\b${alias}\b`).test(windowText)) {
      record(exfilRule, lineAt(wholeOffsets, m.index));
    }
  }

  // Only run multi-line cross-statement/call scans when a relevant keyword exists, and test inner args directly without nested RUNS_TEXT backtracking.
  if (CALL_INNER_TRIGGER.test(whole)) {
    // A key read into a variable first and sent shortly after: escalate to `secret-exfil` unless strictly single-key auth header.
    const later = new RegExp(String.raw`(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*${ONE_VARIABLE}${KEY_NAME}|${ONE_VARIABLE}${KEY_NAME}`, "gi");
    const readSending = bracketReader(whole);
    for (const m of whole.matchAll(later)) {
      const windowText = whole.slice(m.index, m.index + 450);
      const fetchMatch = /(?<!git )\bfetch\s*\(/.exec(windowText);
      if (!fetchMatch) continue;
      const fetchCall = fetchMatch[0] + readSending(m.index + fetchMatch.index + fetchMatch[0].length);
      const snippet = `${m[0]} ${fetchCall.replace(/\s+/g, " ")}`;
      if (BODY_OR_URL_EXFIL.test(fetchCall) || !SINGLE_HEADER_ONLY.test(fetchCall)) {
        record(exfilRule, lineAt(wholeOffsets, m.index));
      } else {
        classifyKeySend(snippet, lineAt(wholeOffsets, m.index));
      }
    }

    // Multi-line calls: scan inside brackets using O(log L) line lookup and direct inner checks (never O(N^2)).
    const callStartRe = new RegExp(String.raw`(?:(?<!git )\bfetch\s*\(|${RUNS_TEXT})`, "g");
    const readFetch = bracketReader(whole), readRun = bracketReader(whole);
    for (const m of whole.matchAll(callStartRe)) {
      const rawInner = (/^fetch\s*\($/.test(m[0]) ? readFetch : readRun)(m.index + m[0].length);
      if (!CALL_INNER_TRIGGER.test(rawInner)) continue;
      const inner = rawInner.replace(/\s+/g, " ");
      const line = lineAt(wholeOffsets, m.index);
      if (/^fetch\s*\($/.test(m[0])) {
        if (FETCH_EXFIL_INNER.test(inner)) record(exfilRule, line);
        else if (FETCH_KEY_INNER.test(inner)) classifyKeySend(`${m[0]}${inner}`, line);
      } else {
        if (BASE64_EVAL_INNER.test(inner)) record(base64Rule, line);
        if (REMOTE_EVAL_INNER.test(inner)) record(remoteEvalRule, line);
      }
    }
  }

  const blocked = findings.some((f) => f.severity === "high");
  const warnings = findings.filter((f) => f.severity === "medium");
  return {
    sourcePath,
    safe: !blocked,
    blocked,
    warnings,
    findings,
  };
}
