import type { ModelReport, ProviderId, ReportCard as ReportCardData } from "@dranz-oss/protocol";
import { countText } from "./format.js";

/** The model at the top of the card: the best one, the only graded one, or else the one closest to a grade. None when they are too close to call. */
export function reportLead({ best, models, tied }: ReportCardData): ModelReport | undefined {
  if (best) return models.find((m) => m.provider === best.provider && m.model === best.model);
  const graded = models.filter((m) => m.grade);
  if (tied || graded.length > 1) return undefined;
  return graded[0] ?? [...models].sort((a, b) => a.toGo - b.toGo || b.runs - a.runs)[0];
}

/** One line on where things stand. It says no more than the runs do, and "for you", since this is one person's work. */
export function reportHeadline(report: ReportCardData): string {
  if (report.best) return "Works best for you";
  const graded = report.models.filter((m) => m.grade).length;
  if (report.tied || graded > 1) return "Too close to call. Keep going, and one may pull ahead.";
  if (graded === 1) return "Your first grade. One more and you can compare.";
  return `${countText(reportLead(report)?.toGo ?? report.runsToGrade, "more run")} to your first grade`;
}

/** "38 s", "1 min", "1.5 h" */
export function typicalTime(ms: number): string {
  const seconds = Math.max(1, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.round(seconds / 60);
  return minutes < 60 ? `${minutes} min` : `${Math.round(minutes / 6) / 10} h`;
}

/** "10 runs", "90% kept", "usually 1 min". Rounded down, so 100% means every one. */
export function reportFacts(m: ModelReport): string[] {
  return [
    countText(m.runs, "run"),
    ...(m.grade ? [`${Math.floor((m.kept * 100) / m.graded)}% kept`] : []),
    ...(m.typicalMs !== undefined ? [`usually ${typicalTime(m.typicalMs)}`] : []),
  ];
}

/** What kept a run from its work, by its reason. Only a refusal was somebody's decision. */
const IN_THE_WAY: Record<string, string> = {
  refused: "not allowed",
  auth_failed: "not signed in",
  rate_limited: "over a limit",
  network_error: "without a connection",
  model_unavailable: "without the model",
  binary_missing: "not installed",
};

function blockedRuns({ blocked, blockedBy = { refused: blocked } }: ModelReport): string[] {
  if (!blocked) return [];
  const known = Object.entries(IN_THE_WAY).flatMap(([reason, words]) => (blockedBy[reason] ? [{ count: blockedBy[reason], words }] : []));
  const rest = blocked - known.reduce((sum, { count }) => sum + count, 0);
  return [...known, ...(rest > 0 ? [{ count: rest, words: "could not run" }] : [])].map(({ count, words }) => `${count} ${words}`);
}

/** What happened to the runs that were not kept, and to those that do not count. */
export function reportLosses(m: ModelReport): string[] {
  return [
    ...(m.undone ? [`${m.undone} undone`] : []),
    ...(m.failed ? [`${m.failed} failed`] : []),
    ...(m.stopped ? [`${m.stopped} stopped`] : []),
    ...blockedRuns(m),
  ];
}

export interface AgentShare {
  provider: ProviderId;
  /** Part of all runs. */
  percent: number;
  /** Lamps out of ten. */
  lamps: number;
}

/** The most used agents and their part of ten lamps. Each has at least one. */
export function agentShares(report: ReportCardData, most = 3): AgentShare[] {
  const runs = new Map<ProviderId, number>();
  for (const m of report.models) runs.set(m.provider, (runs.get(m.provider) ?? 0) + m.runs);
  const sum = (list: Array<[ProviderId, number]>) => list.reduce((all, [, n]) => all + n, 0);
  const ranked = [...runs].filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]);
  const top = ranked.slice(0, most);
  const shares = top.map(([provider, n]) => ({
    provider,
    percent: Math.round((n / sum(ranked)) * 100),
    lamps: Math.max(1, Math.round((n / sum(top)) * 10)),
  }));
  if (shares[0]) shares[0].lamps += 10 - shares.reduce((all, s) => all + s.lamps, 0);
  return shares;
}
