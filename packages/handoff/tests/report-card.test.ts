import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ReportCardSchema, RunRecordSchema, type ProviderId, type RunRecord } from "@dranz-oss/protocol";
import { DranzStore, STORE_SCHEMA_VERSION } from "@dranz-oss/handoff";

const open: DranzStore[] = [];
const dirs: string[] = [];
afterEach(() => {
  for (const store of open.splice(0)) store.close();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function setup(dbPath = ":memory:") {
  const store = new DranzStore(dbPath);
  open.push(store);
  const project = store.createProject({ name: "Shop", path: path.join(os.tmpdir(), "report-card-shop") });
  const thread = store.createThread({ projectId: project.id, title: "Work", activeProvider: "claude", activeModel: "opus" });
  let minute = 0;
  const run = (provider: ProviderId, model: string, result: RunRecord["result"], times = 1, extra: Partial<RunRecord> = {}) => {
    for (let i = 0; i < times; i++) {
      store.recordRun({
        projectId: project.id, threadId: thread.id, provider, model, kind: "message", result,
        startedAt: new Date(Date.UTC(2027, 0, 1, 0, minute++)).toISOString(), durationMs: 1000 * (i + 1), ...extra,
      });
    }
  };
  return { store, project, thread, run };
}

describe("report card", () => {
  it("does not grade before ten runs, and says how many are left", () => {
    const { store, run } = setup();
    run("claude", "opus", "finished", 9);
    expect(store.getReportCard().models[0]).toMatchObject({ runs: 9, kept: 9, toGo: 1 });
    expect(store.getReportCard().models[0]!.grade).toBeUndefined();
    run("claude", "opus", "finished");
    expect(store.getReportCard().models[0]).toMatchObject({ grade: "A", toGo: 0 });
  });

  it("keeps stopped and blocked runs out of the grade", () => {
    const { store, run } = setup();
    run("codex", "gpt", "finished", 10);
    run("codex", "gpt", "stopped", 4);
    run("codex", "gpt", "blocked", 6);
    expect(store.getReportCard().models[0]).toMatchObject({ runs: 14, graded: 10, kept: 10, stopped: 4, blocked: 6, grade: "A" });
  });

  it("says why runs could not do their work", () => {
    const { store, run } = setup();
    run("codex", "gpt", "finished", 3);
    for (const [reason, times] of [["refused", 2], ["auth_failed", 1], ["rate_limited", 3]] as const) run("codex", "gpt", "blocked", times, { reason });
    run("codex", "gpt", "blocked");
    const report = ReportCardSchema.parse(store.getReportCard());
    expect(report.models[0]).toMatchObject({ blocked: 7, blockedBy: { refused: 2, auth_failed: 1, rate_limited: 3, unknown: 1 } });
  });

  it("counts undone work since the checkpoint against the model, once", () => {
    const { store, thread, run } = setup();
    run("claude", "opus", "finished", 10);
    expect(store.markRunsUndone(thread.id, "2027-01-01T00:07:00.000Z")).toBe(3);
    expect(store.markRunsUndone(thread.id, "2027-01-01T00:07:00.000Z")).toBe(0);
    expect(store.getReportCard().models[0]).toMatchObject({ kept: 7, undone: 3, grade: "C" });
  });

  it("counts work again when going back is undone, and only the work that is in the files then", () => {
    const { store, thread, run } = setup();
    vi.useFakeTimers();
    try {
      const at = (minute: number) => new Date(Date.UTC(2027, 0, 1, 0, minute)).toISOString();
      const work = (minute: number, model: string) => run("claude", model, "finished", 1, { startedAt: at(minute) });
      const goBack = (minute: number, to: number) => {
        vi.setSystemTime(at(minute));
        return store.markRunsUndone(thread.id, at(to));
      };
      const kept = () => store.getReportCard().models.filter((model) => model.kept).map((model) => model.model).sort();

      work(1, "first");
      work(3, "second");
      work(5, "third");
      expect(goBack(11, 4)).toBe(1); // the files before were saved at 10
      expect(kept()).toEqual(["first", "second"]);
      expect(goBack(21, 2)).toBe(1); // saved at 20
      expect(kept()).toEqual(["first"]);
      expect(goBack(31, 20)).toBe(0); // the second step is undone, the third run was gone before it
      expect(kept()).toEqual(["first", "second"]);
      work(35, "fourth");
      expect(goBack(41, 10)).toBe(1); // to before the first step back: the fourth run did not exist yet
      expect(kept()).toEqual(["first", "second", "third"]);

      const other = store.createThread({ projectId: thread.projectId, title: "Other", activeProvider: "claude", activeModel: "x" });
      store.markRunsUndone(other.id, at(0));
      expect(kept()).toEqual(["first", "second", "third"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("names a best model only when it is clearly ahead", () => {
    const { store, run } = setup();
    run("claude", "opus", "finished", 30);
    expect(store.getReportCard()).toMatchObject({ tied: false });
    expect(store.getReportCard().best).toBeUndefined();
    run("codex", "gpt", "finished", 30);
    expect(store.getReportCard()).toMatchObject({ tied: true });
    run("codex", "gpt", "failed", 10);
    expect(store.getReportCard()).toMatchObject({ tied: false, best: { provider: "claude", model: "opus" } });
  });

  it("counts usage from before recording began, without grading it, and only once", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "report-card-"));
    dirs.push(dir);
    const file = path.join(dir, "old.db");
    const { store, project, thread } = setup(file);
    for (let i = 0; i < 12; i++) {
      store.recordUsage({
        id: `use_${i}`, projectId: project.id, threadId: thread.id, provider: "claude", model: "opus", billingKind: "subscription",
        inputTokens: 1, outputTokens: 1, cachedInputTokens: 0, estimatedCostUsd: 0, estimatedSavingsUsd: 0, durationMs: 500, createdAt: "2026-12-01T00:00:00.000Z",
      });
    }
    const gone = store.createThread({ projectId: project.id, title: "Gone", activeProvider: "claude", activeModel: "opus" });
    store.recordUsage({
      id: "use_gone", projectId: project.id, threadId: gone.id, provider: "claude", model: "opus", billingKind: "subscription",
      inputTokens: 1, outputTokens: 1, cachedInputTokens: 0, estimatedCostUsd: 0, estimatedSavingsUsd: 0, durationMs: 500, createdAt: "2026-12-01T00:00:00.000Z",
    });
    store.deleteThread(gone.id);
    store.db.exec("DROP TABLE runs; PRAGMA user_version = 3");
    open.splice(open.indexOf(store), 1);
    store.close();
    for (let i = 0; i < 2; i++) {
      const again = new DranzStore(file);
      expect(again.db.prepare("PRAGMA user_version").get()).toEqual({ user_version: STORE_SCHEMA_VERSION });
      expect(again.getReportCard().models).toMatchObject([{ runs: 12, graded: 0, toGo: 10, typicalMs: 500 }]);
      expect(again.getReportCard().models[0]!.grade).toBeUndefined();
      expect(again.getUsageSummary().totalTurns).toBe(13);
      again.close();
    }
  });

  it("keeps the runs of a test build that already had the table", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "report-card-"));
    dirs.push(dir);
    const file = path.join(dir, "test-build.db");
    const { store, run } = setup(file);
    run("claude", "opus", "finished", 2);
    store.db.exec("PRAGMA user_version = 3");
    open.splice(open.indexOf(store), 1);
    store.close();
    const again = new DranzStore(file);
    open.push(again);
    expect(again.getReportCard().models).toMatchObject([{ runs: 2, kept: 2 }]);
  });

  it("forgets the runs of a deleted thread, and tells projects apart", () => {
    const { store, project, thread, run } = setup();
    run("claude", "opus", "finished", 2);
    expect(store.getReportCard({ projectId: project.id }).models).toHaveLength(1);
    expect(store.getReportCard({ projectId: "other" }).models).toEqual([]);
    store.deleteThread(thread.id);
    expect(store.db.prepare("SELECT COUNT(*) AS n FROM runs").get()).toEqual({ n: 0 });
  });

  it("gives what its schemas describe", () => {
    const { store, run } = setup();
    run("claude", "opus", "finished", 12);
    run("codex", "gpt", "failed", 12, { reason: "error" });
    const card = store.getReportCard();
    expect(ReportCardSchema.strict().parse(card)).toEqual(card);
    const saved = store.recordRun({ projectId: store.listProjects()[0]!.id, threadId: store.listThreads()[0]!.id, provider: "claude", model: "opus", kind: "delegate", result: "blocked", reason: "refused", startedAt: "2027-01-02T00:00:00.000Z" });
    expect(RunRecordSchema.strict().parse(saved)).toEqual(saved);
  });
});
