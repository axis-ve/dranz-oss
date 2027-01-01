import { expect, it } from "vitest";
import { parseClaudePlan } from "../src/adapters/claude-code.js";
import { parseCodexPlan } from "../src/adapters/codex-app-server.js";

it("reads Claude's plan, and reports nothing when the answer has another shape", () => {
  const five_hour = { utilization: 41, resets_at: "2030-01-01T10:00:00Z" };
  expect(parseClaudePlan({ rate_limits: { five_hour, seven_day: { utilization: null }, model_scoped: [{ display_name: "Big", utilization: 7, resets_at: null }] } })).toEqual([
    { minutes: 300, usedPercent: 41, resetsAt: "2030-01-01T10:00:00Z" },
    { label: "Big", minutes: 10_080, usedPercent: 7 },
  ]);
  // An account without plan limits has nothing to report. Limits that could not be fetched are something else.
  expect(parseClaudePlan({ rate_limits_available: false, rate_limits: null })).toEqual([]);
  expect(() => parseClaudePlan({ rate_limits_available: true, rate_limits: null })).toThrow(/could not read/);
  for (const odd of [undefined, null, {}, { rate_limits: null }, { rate_limits: { five_hour: "41%", model_scoped: "x" } }]) expect(parseClaudePlan(odd)).toEqual([]);
});

it("reads Codex's plan from its two windows", () => {
  expect(parseCodexPlan({ rateLimits: { primary: { usedPercent: 12, windowDurationMins: 300, resetsAt: 1_893_456_000 }, secondary: null } })).toEqual([
    { minutes: 300, usedPercent: 12, resetsAt: "2030-01-01T00:00:00.000Z" },
  ]);
  expect(parseCodexPlan({})).toEqual([]);
});
