import { describe, expect, it } from "vitest";
import { DranzStore, querySpend } from "@dranz-oss/handoff";
import type { UsageRecord } from "@dranz-oss/protocol";

function ledger() {
  const store = new DranzStore(":memory:");
  const project = store.createProject({ name: "app", path: "/work/app" });
  const thread = store.createThread({ projectId: project.id, title: "t", activeProvider: "venice", activeModel: "m" });
  let n = 0;
  const add = (part: Partial<UsageRecord>) =>
    store.recordUsage({
      id: `u${n++}`, projectId: project.id, threadId: thread.id, provider: "venice", model: "a", billingKind: "api_metered",
      inputTokens: 100, outputTokens: 20, cachedInputTokens: 0, estimatedCostUsd: 0.5, estimatedSavingsUsd: 0, createdAt: "2030-01-01T10:00:00.000Z", ...part,
    });
  add({});
  add({ model: "b", estimatedCostUsd: 0.25, createdAt: "2030-01-02T10:00:00.000Z" });
  add({ model: "b", estimatedCostUsd: null, createdAt: "2030-01-02T11:00:00.000Z" });
  add({ provider: "claude", model: "c", billingKind: "subscription", estimatedCostUsd: 0, createdAt: "2030-01-03T10:00:00.000Z" });
  return store;
}

describe("spend", () => {
  it("adds up metered turns and counts the ones without a price", () => {
    const { rows } = querySpend(ledger().db, { groupBy: "provider" });
    expect(rows).toMatchObject([
      { id: "venice", billingKind: "api_metered", costUsd: 0.75, turns: 3, unknownCostTurns: 1, tokens: 360 },
      { id: "claude", billingKind: "subscription", costUsd: 0, turns: 1, unknownCostTurns: 0 },
    ]);
  });

  it("groups by day and keeps to the range", () => {
    const { days, rows } = querySpend(ledger().db, { groupBy: "model", from: "2030-01-02", to: "2030-01-03" });
    expect(days).toEqual([expect.objectContaining({ date: "2030-01-02", costUsd: 0.25, turns: 2, unknownCostTurns: 1 })]);
    expect(rows.map((r) => r.id)).toEqual(["b"]);
  });

  it("counts days where the reader is, also around a clock change", () => {
    const store = new DranzStore(":memory:");
    const projectId = store.createProject({ name: "app", path: "/work/app" }).id;
    const threadId = store.createThread({ projectId, title: "t", activeProvider: "venice", activeModel: "m" }).id;
    const daysOf = (times: string[], timeZone?: string) => {
      store.db.exec("DELETE FROM usage_ledger");
      times.forEach((createdAt, i) =>
        store.recordUsage({ id: `u${i}`, projectId, threadId, provider: "venice", model: "m", billingKind: "api_metered", inputTokens: 1, outputTokens: 1, cachedInputTokens: 0, estimatedCostUsd: 1, estimatedSavingsUsd: 0, createdAt }),
      );
      return querySpend(store.db, { groupBy: "model", timeZone }).days.map((d) => [d.date, d.turns]);
    };
    // Eight in the evening of the 9th in Los Angeles is the 10th in UTC.
    const evening = ["2030-01-10T04:00:00.000Z", "2030-01-10T09:00:00.000Z"];
    expect(daysOf(evening)).toEqual([["2030-01-10", 2]]);
    expect(daysOf(evening, "UTC")).toEqual([["2030-01-10", 2]]);
    expect(daysOf(evening, "America/Los_Angeles")).toEqual([["2030-01-09", 1], ["2030-01-10", 1]]);
    // New York's clocks go forward on 10 March 2030, so that day starts at 05:00 UTC and ends at 04:00.
    const spring = ["2030-03-10T04:59:59.000Z", "2030-03-10T05:00:00.000Z", "2030-03-11T03:59:59.000Z", "2030-03-11T04:00:00.000Z"];
    expect(daysOf(spring, "America/New_York")).toEqual([["2030-03-09", 1], ["2030-03-10", 2], ["2030-03-11", 1]]);
    // They go back on 3 November 2030, so that day has 25 hours.
    const autumn = ["2030-11-03T03:59:59.000Z", "2030-11-03T04:00:00.000Z", "2030-11-04T04:59:59.000Z", "2030-11-04T05:00:00.000Z"];
    expect(daysOf(autumn, "America/New_York")).toEqual([["2030-11-02", 1], ["2030-11-03", 2], ["2030-11-04", 1]]);
    expect(() => daysOf(evening, "Mars/Olympus")).toThrow(/time zone/i);
  });
});
