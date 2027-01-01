import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DranzStore } from "@dranz-oss/handoff";

const tmpDirs: string[] = [];
afterEach(() => {
  while (tmpDirs.length > 0) fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
});

describe("SQLite FTS5 instant search", () => {
  it("indexes threads, messages, decisions, and artifacts and safely handles punctuation queries", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dranz-fts-"));
    tmpDirs.push(dir);
    const store = new DranzStore(path.join(dir, "state.db"));
    const proj = store.createProject({ name: "alpha", path: dir });
    const thr = store.createThread({
      projectId: proj.id,
      title: "Stripe idempotency outage",
      activeProvider: "venice",
      activeModel: "llama-3.3-70b",
    });

    store.appendEvent({
      threadId: thr.id,
      type: "assistant_message",
      provider: "venice",
      model: "llama-3.3-70b",
      payload: { text: "Wrapped retryBackoff inside IMMEDIATE SQLite transaction." },
    });
    store.recordDecision({
      threadId: thr.id,
      scope: "payments",
      statement: "Never retry non-idempotent charge writes",
      sourceProvider: "claude",
    });
    store.saveArtifact(thr.id, {
      id: "art_fts_1",
      sha256: "a".repeat(64),
      kind: "screenshot",
      mimeType: "image/png",
      byteSize: 1200,
      localPath: path.join(dir, "shot.png"),
      label: "flamegraph-checkout.png",
      captionSummary: "Hot loop in payment webhook retry handler",
      createdAt: new Date().toISOString(),
    });

    expect(store.search("idempotency").length).toBeGreaterThanOrEqual(2);
    expect(store.search("flamegraph").some((h) => h.entityType === "artifact")).toBe(true);
    expect(store.search("retryBackoff", { threadId: thr.id }).some((h) => h.entityType === "event")).toBe(true);
    // Punctuation must not throw FTS5 syntax error
    expect(() => store.search('non-idempotent: "foo"* (bar)')).not.toThrow();
    expect(store.search("   ")).toEqual([]);
    store.close();
  });
});
