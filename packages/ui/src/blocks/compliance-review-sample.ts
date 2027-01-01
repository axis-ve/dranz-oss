// Invented data, so the screen has something to show. Replace it with yours.
import type { AuditLogEntry } from "../components/AuditLog.js";
import type { PolicyTableRule, PolicyTestResult } from "../components/PolicyTable.js";
import type { ComplianceReviewProps } from "./ComplianceReview.js";

const rules: PolicyTableRule[] = [
  { id: "records", effect: "deny", rule: "records/live/**", isPattern: true, scope: "Paths", source: "Policy file" },
  { id: "publish", effect: "deny", rule: "npm publish", isPattern: true, scope: "Commands", source: "Policy file" },
  { id: "destructive", effect: "ask", rule: "Deletes or discards work", scope: "Everything", source: "Built in" },
  { id: "outside", effect: "ask", rule: "Outside the project folder", scope: "Everything", source: "Built in" },
  { id: "credentials", effect: "ask", rule: "Names a credential file", scope: "Everything", source: "Built in" },
  { id: "push", effect: "ask", rule: "git push", isPattern: true, scope: "Commands", source: "Policy file" },
  { id: "grant-test", effect: "allow", rule: "make test", isPattern: true, scope: "Branch intake-form", source: "Granted by Mira" },
  { id: "grant-seed", effect: "allow", rule: "make seed", isPattern: true, scope: "Branch intake-form", source: "Granted by Ben", ended: "Revoked" },
  { id: "reading", effect: "allow", rule: "Reading in the folder", scope: "Everything", source: "Mode" },
  { id: "rest", effect: "ask", rule: "Everything else", scope: "Everything", source: "Mode" },
];

const has = (pattern: RegExp) => (command: string) => pattern.test(command);
/** Checked in the order of the table. The first match decides. */
const MATCHES: Array<[ruleId: string, matches: (command: string) => boolean]> = [
  ["records", has(/(^|[\s/])records\/live\//)],
  ["publish", has(/npm publish/)],
  ["destructive", has(/^(rm|git reset|git clean)\b/)],
  ["outside", has(/(^|\s)(\/|~|\.\.\/)/)],
  ["credentials", has(/(^|[\s/])\.env\b/)],
  ["push", has(/git push/)],
  ["grant-test", has(/^make test$/)],
  ["reading", has(/^(ls|cat|git status|git diff)\b/)],
];

/**
 * A stand-in that only knows this sample's rules. In your app, run `testPolicy` from
 * dranz/handoff on your server: it asks the real gate and names the rule that decided.
 */
export function samplePolicyTest(command: string): PolicyTestResult {
  const ruleId = MATCHES.find(([, matches]) => matches(command))?.[0] ?? "rest";
  const rule = rules.find((r) => r.id === ruleId)!;
  return { command, decision: rule.effect, ruleId, reason: `Rule: ${rule.isPattern ? `"${rule.rule}"` : rule.rule.toLowerCase()}, ${rule.source!.toLowerCase()}.` };
}

type Happening = Omit<AuditLogEntry, "id" | "at" | "hash">;
const HAPPENINGS: Happening[] = [
  { actor: "Local model", action: "Read a file", target: "src/intake/form.tsx", outcome: "allowed" },
  { actor: "Local model", action: "Ran a command", target: "make test", outcome: "allowed", raw: "make test", facts: [["Rule", "Granted by Mira"], ["Branch", "intake-form"]] },
  { actor: "Local model", action: "Asked to run a command", target: "git push origin intake-form", outcome: "asked", raw: "git push origin intake-form", facts: [["Rule", "git push, policy file"]] },
  { actor: "Mira", action: "Allowed it once", target: "git push origin intake-form", outcome: "allowed" },
  { actor: "Local model", action: "Tried to read a file", target: "records/live/2030-04.csv", outcome: "blocked", raw: "cat records/live/2030-04.csv", facts: [["Rule", "records/live/**, policy file"]] },
  { actor: "Local model", action: "Edited a file", target: "src/intake/validate.ts", outcome: "asked" },
  { actor: "Ben", action: "Revoked a grant", target: "make seed" },
  { actor: "Ben", action: "Picked an outside model", target: "Claude", outcome: "blocked", facts: [["Rule", "This project is local only"]] },
];

/** Not a real hash: a made-up value of the right length. */
const pretendHash = (n: number) => Array.from({ length: 8 }, (_, i) => ((n + 1) * (i + 3) * 2_654_435_761 % 4_294_967_296).toString(16).padStart(8, "0")).join("");

const COUNT = 1_200;
const LAST = Date.parse("2030-04-30T16:20:00Z");
const entries: AuditLogEntry[] = Array.from({ length: COUNT }, (_, n) => ({
  id: `entry-${n + 1}`,
  at: new Date(LAST - (COUNT - n) * 31 * 60_000).toISOString(),
  ...HAPPENINGS[(n * 5 + (n >> 3)) % HAPPENINGS.length]!,
  hash: pretendHash(n),
}));

export const complianceReviewSample: ComplianceReviewProps = {
  title: "Intake form",
  subject: "Project review, April",
  timeZone: "UTC",
  facts: [
    { label: "Models", value: "On this computer only" },
    { label: "Network for commands", value: "Off" },
    { label: "Grants in force", value: "1, and 1 revoked" },
    { label: "Blocked in April", value: "300 attempts" },
  ],
  boundary: {
    zones: [
      { id: "computer", label: "This computer" },
      { id: "network", label: "Your network" },
      { id: "outside", label: "Outside" },
    ],
    flows: [
      { id: "prompts", data: "Prompts and replies", reaches: "computer", blocked: true, note: "Local only: no outside model" },
      { id: "files", data: "Files in the project", reaches: "computer", blocked: true, note: "Commands run without a network" },
      { id: "code", data: "Commits", reaches: "network", note: "To your code host, after a yes" },
      { id: "log", data: "Audit log", reaches: "computer", note: "Kept here until you export it" },
      { id: "updates", data: "Update checks", reaches: "outside", note: "Version number only" },
    ],
    basis: "Drawn from this project's settings. It is not a recording of network traffic.",
  },
  rules,
  entries,
  chain: { state: "intact" },
  roles: [
    { id: "author", label: "Author", members: 6 },
    { id: "reviewer", label: "Reviewer", members: 3 },
    { id: "auditor", label: "Auditor", members: 1 },
  ],
  permissions: [
    { id: "run", label: "Start a run", group: "Work" },
    { id: "approve", label: "Approve a command", group: "Work" },
    { id: "deploy", label: "Deploy", group: "Work" },
    { id: "grant", label: "Give or revoke a grant", group: "Rules" },
    { id: "policy", label: "Change the policy file", group: "Rules" },
    { id: "log", label: "Read the audit log", group: "Records" },
    { id: "export", label: "Export evidence", group: "Records" },
  ],
  access: {
    author: { run: "allow", approve: "allow", deploy: "ask", policy: "ask" },
    reviewer: { run: "allow", approve: "allow", deploy: "allow", grant: "allow", policy: "ask", log: "allow" },
    auditor: { log: "allow", export: "allow" },
  },
  evidence: {
    periods: [
      { id: "april", label: "April" },
      { id: "march", label: "March" },
      { id: "all", label: "Everything" },
    ],
    formats: [
      { id: "jsonl", label: "JSON lines" },
      { id: "csv", label: "CSV" },
    ],
    parts: [
      { id: "log", label: "Audit log", count: COUNT, required: true },
      { id: "rules", label: "Policy, with past versions", count: 4 },
      { id: "grants", label: "Grants, with revoked ones", count: 2 },
      { id: "access", label: "Access by role", count: 3 },
      { id: "commands", label: "Full command text", count: 450, startsOff: true },
    ],
    proves: "The hash chain shows that no record changed since you last kept its hash. It cannot show that something was never recorded.",
    onExport: () => {},
  },
};
