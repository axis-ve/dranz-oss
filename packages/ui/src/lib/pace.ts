// A calm second sends some 5 tokens, a fast one a few hundred. Even steps would show only the fast ones.
const FULL = Math.log1p(200);

/** How much an agent wrote between two moments after its start, from 0 for quiet to 1 for fast. */
export function paceBetween(activity: readonly number[], activityMs: number, fromMs: number, toMs: number): number {
  // The time asked for can cover many stretches, or a part of one.
  const from = Math.max(0, fromMs) / activityMs;
  const to = Math.max(from + 0.001, toMs / activityMs);
  let tokens = 0;
  for (let i = Math.floor(from); i < Math.min(activity.length, to); i++) tokens += activity[i]! * (Math.min(i + 1, to) - Math.max(i, from));
  return Math.min(1, Math.log1p(tokens / (((to - from) * activityMs) / 1_000)) / FULL);
}
