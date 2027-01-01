// Invented data, so the screen has something to show. Replace it with yours.
import type { SpendPanelRow } from "../components/SpendPanel.js";
import type { SpendAndUsageProps } from "./SpendAndUsage.js";

const at = (time: string) => `2030-04-30T${time}:00Z`;

const providers: SpendPanelRow[] = [
  { id: "venice", provider: "venice", label: "Venice", billing: "metered", spentUsd: 214.4, turns: 1_840, capUsd: 250 },
  { id: "gateway", label: "Our gateway", billing: "metered", spentUsd: 96.1, turns: 412, unknownCostTurns: 38 },
  { id: "claude", provider: "claude", label: "Claude", billing: "plan", spentUsd: 0, turns: 2_305 },
  { id: "codex", provider: "codex", label: "Codex", billing: "plan", spentUsd: 0, turns: 1_120 },
  { id: "ollama", provider: "ollama", label: "Ollama", billing: "local", spentUsd: 0, turns: 640 },
];

const teams: SpendPanelRow[] = [
  { id: "payments", label: "Payments", billing: "metered", spentUsd: 152.3, turns: 2_610, unknownCostTurns: 12, capUsd: 150 },
  { id: "search", label: "Search", billing: "metered", spentUsd: 88.2, turns: 1_954, unknownCostTurns: 26, capUsd: 150 },
  { id: "platform", label: "Platform", billing: "metered", spentUsd: 70, turns: 1_753, capUsd: 200 },
];

/** Busy on weekdays, quiet at weekends. April 2030 starts on a Monday. */
const weights = Array.from({ length: 30 }, (_, i) => (i % 7 > 4 ? 1 : 6 + ((i * 7) % 5)));
/** Splits a total over the month in whole cents. `lean` moves it towards the end of the month, or the start. */
const spread = (total: number, lean = 0) => {
  const shares = weights.map((w, i) => w * (1 + (lean * (i - 14.5)) / 15));
  const sum = shares.reduce((all, share) => all + share, 0);
  const cents = shares.map((share) => Math.round((total * 100 * share) / sum));
  cents[29]! += Math.round(total * 100) - cents.reduce((all, c) => all + c, 0);
  return cents.map((c) => c / 100);
};

const PARTS: Record<string, number[]> = {
  "provider/venice": spread(214.4, 0.4),
  "provider/gateway": spread(96.1, -0.2),
  "team/payments": spread(152.3, 0.6),
  "team/search": spread(88.2, -0.3),
};
const total = PARTS["provider/venice"]!.map((usd, i) => usd + PARTS["provider/gateway"]![i]!);
PARTS["team/platform"] = total.map((usd, i) => Math.max(0, usd - PARTS["team/payments"]![i]! - PARTS["team/search"]![i]!));

export const spendAndUsageSample: SpendAndUsageProps = {
  title: "Spend and usage",
  subject: "All teams",
  timeZone: "UTC",
  now: Date.parse(at("16:20")),
  periods: [{ id: "april", label: "April" }],
  periodId: "april",
  days: total.map((spentUsd, i) => ({
    date: `2030-04-${String(i + 1).padStart(2, "0")}`,
    spentUsd,
    ...(i === 10 || i === 16 ? { unknownCostTurns: 19 } : {}),
  })),
  groups: [
    { id: "provider", label: "Provider", rows: providers },
    { id: "team", label: "Team", rows: teams },
  ],
  capUsd: 500,
  daysFor: (groupId, rowId) => PARTS[`${groupId}/${rowId}`],
  capRequest: {
    title: "Cap request",
    request: "Raise the Payments cap from $150 to $200 for April",
    requestedBy: "Ana",
    yourStepId: "budget",
    steps: [
      { id: "lead", label: "Team lead", state: "approved", decisions: [{ name: "Ben", at: at("15:48") }] },
      { id: "budget", label: "Budget owner", state: "waiting", approvers: ["Mira"], since: at("15:48") },
    ],
  },
  slots: 3,
  runs: [
    { id: "r1", title: "Reindex the help pages", state: "running", provider: "ollama", owner: "Search", note: "Build machine 2", since: at("16:04") },
    { id: "r2", title: "Rewrite the refund tests", state: "held", provider: "venice", owner: "Payments", note: "Payments is over its cap", since: at("15:40") },
    { id: "r3", title: "Check the refund wording", state: "held", provider: "venice", owner: "Payments", note: "Payments is over its cap", since: at("15:52") },
    { id: "r4", title: "Sort last week's bug reports", state: "queued", provider: "claude", owner: "Platform" },
  ],
};
