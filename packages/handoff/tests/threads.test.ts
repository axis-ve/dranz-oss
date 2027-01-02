import { DranzStore, querySpend } from "@dranz-oss/handoff";
import type { ArtifactRef } from "@dranz-oss/protocol";
import { beforeEach, describe, expect, it } from "vitest";

let store: DranzStore;
let projectId: string;
beforeEach(() => {
  store = new DranzStore(":memory:");
  projectId = store.createProject({ name: "app", path: "/work/app" }).id;
});
const thread = (title: string, project = projectId) => store.createThread({ projectId: project, title, activeProvider: "venice", activeModel: "m", permissionMode: "ask" }).id;
const file = (id: string): ArtifactRef => ({ id, sha256: id, kind: "image", mimeType: "image/png", byteSize: 1, localPath: `/blobs/${id}`, label: id, createdAt: "2030-01-01" });

describe("setProjectPrivacyTier", () => {
  it("changes the project and every thread in it, and nothing else", () => {
    const other = store.createProject({ name: "other", path: "/work/other" }).id;
    const [a, b, c] = [thread("a"), thread("b"), thread("c", other)];
    const before = store.getThread(a)!;
    expect(store.setProjectPrivacyTier(projectId, "strict_local")?.privacyTier).toBe("strict_local");
    expect([a, b, c].map((id) => store.getThread(id)!.privacyTier)).toEqual(["strict_local", "strict_local", "team_subscriptions"]);
    expect(store.getThread(a)).toEqual({ ...before, privacyTier: "strict_local" });
    expect(store.setProjectPrivacyTier("none", "strict_local")).toBeUndefined();
  });
});

describe("updateThread", () => {
  it("is found by its new title, and no longer by the old one", () => {
    const [renamed, other] = [thread("Untitled draft"), thread("Untitled notes")];
    store.updateThread(renamed, { title: "Invoice export" });
    expect(store.search("invoice")).toMatchObject([{ entityType: "thread", entityId: renamed, title: "Invoice export" }]);
    expect(store.search("untitled").map((hit) => hit.entityId)).toEqual([other]);
  });
});

describe("deleteThread", () => {
  it("removes what was said, leaves other threads alone, and keeps what was spent", () => {
    const [gone, kept] = [thread("secret plan"), thread("other plan")];
    for (const id of [gone, kept]) {
      store.appendEvent({ threadId: id, type: "user_message", payload: { text: "the zebra word" } });
      store.recordDecision({ threadId: id, statement: "zebra first", sourceProvider: "venice" });
      store.setProviderSession(id, "claude", "s");
      store.createGrant({ projectId, threadId: id, branch: "main", toolKind: "shell", scopePattern: "make", duration: "for_thread" });
      store.recordUsage({ id: `u-${id}`, projectId, threadId: id, provider: "venice", model: "m", billingKind: "api_metered", inputTokens: 1, outputTokens: 1, cachedInputTokens: 0, estimatedCostUsd: 0.5, estimatedSavingsUsd: 0, createdAt: "2030-01-01T00:00:00.000Z" });
      store.saveArtifact(id, file(`own-${id}`));
      store.saveArtifact(id, file("shared"));
    }
    const { memory } = store.rememberMemory({ scope: "project", projectId, category: "standard", key: "pm", value: "Use pnpm", source: "user", sourceThreadId: gone });

    expect(store.deleteThread(gone)).toEqual({ unusedFiles: [`/blobs/own-${gone}`] });
    expect(store.getThread(gone)).toBeUndefined();
    expect([store.listEvents(gone), store.listDecisions(gone), store.listArtifacts(gone)]).toEqual([[], [], []]);
    expect(store.getProviderSession(gone, "claude")).toBeUndefined();
    expect(store.listGrants().map((g) => g.threadId)).toEqual([kept]);
    expect(new Set(store.search("zebra").map((h) => h.threadId))).toEqual(new Set([kept]));
    expect(store.search("secret")).toEqual([]);
    expect(store.getMemory(memory!.id)?.value).toBe("Use pnpm");
    expect(querySpend(store.db, { groupBy: "project" }).rows).toMatchObject([{ costUsd: 1, turns: 2 }]);
    expect(store.listArtifacts(kept)).toHaveLength(2);
    expect(store.deleteThread(gone)).toBeUndefined();
  });
});

describe("saveArtifact", () => {
  it("lets two threads hold the same file", () => {
    const [a, b] = [thread("a"), thread("b")];
    expect(store.saveArtifact(a, file("x")).id).toBe("x");
    const copy = store.saveArtifact(b, file("x"));
    expect(copy).toEqual({ ...file("x"), id: copy.id });
    expect(copy.id).not.toBe("x");
    expect(store.saveArtifact(b, file("x"))).toEqual(copy);
    expect(store.listArtifacts(b)).toHaveLength(1);
  });
});

describe("work done before", () => {
  it("keeps the dates it is given, so an old thread takes its place in the list", () => {
    const now = thread("now");
    const old = store.createThread({ projectId, title: "old", activeProvider: "venice", activeModel: "m", createdAt: "2020-01-01T00:00:00.000Z" });
    expect(old.updatedAt).toBe("2020-01-01T00:00:00.000Z");
    store.appendEvent({ threadId: old.id, type: "user_message", payload: { text: "hi" }, createdAt: "2020-01-02T00:00:00.000Z" });
    expect(store.getThread(old.id)).toMatchObject({ createdAt: "2020-01-01T00:00:00.000Z", updatedAt: "2020-01-02T00:00:00.000Z" });
    expect(store.listEvents(old.id)[0]!.createdAt).toBe("2020-01-02T00:00:00.000Z");
    expect(store.listThreads().map((t) => t.id)).toEqual([now, old.id]);
  });

  it("saves all of a transaction or none of it", () => {
    const save = (fail: boolean) => store.transaction(() => {
      const id = thread("half");
      store.appendEvent({ threadId: id, type: "user_message", payload: { text: "zebra" } });
      if (fail) throw new Error("no");
      return id;
    });
    expect(() => save(true)).toThrow("no");
    expect(store.listThreads()).toEqual([]);
    expect(store.search("zebra")).toEqual([]);
    expect(store.listEvents(save(false))).toHaveLength(1);
  });
});
