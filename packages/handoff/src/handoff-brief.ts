import type { Decision, HandoffBrief, HandoffBriefEdits, MemoryProfile, ThreadEvent, VerificationEntry } from "@dranz-oss/protocol";
import { redactSecrets } from "./dlp.js";
import { normalizeVerificationEntry } from "./verification.js";

const RULE_CUE_RE =
  /^(?:[-*•]\s*)?(?:(?:rule|constraint|invariant|requirement|must|never|always|do not|don't|keep|only use|no new)\b[^.!\n]{6,220}|[^\n]{0,40}\b(?:rule|constraint|invariant)\s*:\s*[^\n]{6,220})/i;
const OPEN_WORK_BULLET_RE = /^\s*(?:[-*•]\s*\[\s\]\s+|(?:TODO|FIXME|Remaining|Open work|Next step(?:s)?)\s*:\s*)(.+)$/i;

function dedupeStrings(items: string[], maxItems: number): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of items) {
    const trimmed = raw.replace(/\s+/g, " ").trim();
    const key = trimmed.toLowerCase();
    if (!trimmed || seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
    if (out.length >= maxItems) break;
  }
  return out;
}

/** Extracts explicit rule/constraint statements from non-set-aside user turns and standing memories. */
export function extractRulesFromEvents(
  events: ThreadEvent[],
  opts: { setAsideSeqs?: ReadonlySet<number>; memoryProfile?: MemoryProfile; maxItems?: number } = {},
): string[] {
  const setAside = opts.setAsideSeqs ?? new Set<number>();
  // Only memories explicitly verified by the user become top-level handoff rules.
  const found: string[] = (opts.memoryProfile?.staticMemories ?? [])
    .filter((m) => m.trustTier === "user_verified")
    .map((m) => `${m.key}: ${m.value}`);

  for (const event of events) {
    if (setAside.has(event.seq)) continue;
    if (event.type === "handoff_created") {
      const rules = (event.payload.packet as { rules?: unknown } | undefined)?.rules;
      if (Array.isArray(rules)) for (const r of rules) if (typeof r === "string" && r.trim()) found.push(r);
      continue;
    }
    if (event.type !== "user_message" || typeof event.payload.text !== "string") continue;
    for (const rawLine of event.payload.text.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (line && line.length <= 260 && RULE_CUE_RE.test(line)) found.push(line.replace(/^[-*•]\s*/, ""));
    }
  }
  return dedupeStrings(found, opts.maxItems ?? 12);
}

/** Extracts remaining open work from acceptance criteria, currently failing verification checks, and recent unchecked TODO bullets. */
export function extractOpenWorkFromEvents(
  events: ThreadEvent[],
  opts: { setAsideSeqs?: ReadonlySet<number>; verificationTrail?: VerificationEntry[]; acceptanceCriteria?: string[]; maxItems?: number } = {},
): string[] {
  const setAside = opts.setAsideSeqs ?? new Set<number>();
  const items: string[] = [...(opts.acceptanceCriteria ?? [])];

  const latestByCommand = new Map<string, VerificationEntry>();
  for (const entry of opts.verificationTrail ?? []) latestByCommand.set(entry.command, normalizeVerificationEntry(entry));
  for (const entry of latestByCommand.values()) {
    if (entry.exitCode !== 0) items.push(`Fix failing check: \`${entry.command}\` (exit ${entry.exitCode} — ${entry.summary})`);
  }

  const recentTextEvents = events
    .filter((ev) => !setAside.has(ev.seq) && (ev.type === "user_message" || ev.type === "assistant_message") && typeof ev.payload.text === "string")
    .slice(-6);
  for (const ev of recentTextEvents) {
    for (const line of String(ev.payload.text).split(/\r?\n/)) {
      const m = OPEN_WORK_BULLET_RE.exec(line);
      if (m?.[1]?.trim()) items.push(m[1].trim());
    }
  }
  return dedupeStrings(items, opts.maxItems ?? 10);
}

export interface BuildHandoffBriefInput {
  goal: string;
  rules?: string[];
  decisions?: Decision[];
  openWork?: string[];
  verificationTrail?: VerificationEntry[];
  summary?: string;
  userEdits?: HandoffBriefEdits;
  redactSecrets?: boolean;
}

export interface BuiltHandoffBrief {
  brief: HandoffBrief;
  redactionCount: number;
}

/** Compiles a structured `HandoffBrief`, merges user edits, and applies DLP redaction when enabled. */
export function buildHandoffBrief(input: BuildHandoffBriefInput): BuiltHandoffBrief {
  const shouldRedact = input.redactSecrets === true;
  let redactionCount = 0;
  const scrub = (text: string): string => {
    if (!shouldRedact || !text) return text;
    const res = redactSecrets(text);
    redactionCount += res.redactionCount;
    return res.text;
  };

  const goal = scrub(input.userEdits?.goal?.trim() || input.goal.trim() || "Continue task");
  const rules = dedupeStrings((input.userEdits?.rules ?? input.rules ?? []).map(scrub), 20);
  const decisions = dedupeStrings(
    (input.decisions ?? []).filter((d) => d.status === "active").map((d) => scrub(d.rationale ? `${d.statement} (${d.rationale})` : d.statement)),
    24,
  );
  const openWork = dedupeStrings((input.userEdits?.openWork ?? input.openWork ?? []).map(scrub), 20);
  const testResults = (input.verificationTrail ?? []).map((entry) => {
    const n = normalizeVerificationEntry(entry);
    return { ...n, command: scrub(n.command), summary: scrub(n.summary), excerpt: scrub(n.excerpt) };
  });
  const rawSummary = input.userEdits?.summary !== undefined ? input.userEdits.summary : input.summary;
  const summary = rawSummary?.trim() ? scrub(rawSummary.trim()) : undefined;

  return { brief: { goal, rules, decisions, openWork, testResults, ...(summary ? { summary } : {}) }, redactionCount };
}
