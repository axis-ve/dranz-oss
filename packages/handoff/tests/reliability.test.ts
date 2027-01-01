import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DranzStore, inspectCheckout } from "@dranz-oss/handoff";

const tmpDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
  }
});

describe("handoff reliability guards", () => {
  it("degrades gracefully when an events row contains corrupted JSON", () => {
    const dir = makeTempDir("dranz-corrupt-");
    const store = new DranzStore(path.join(dir, "state.db"));
    const proj = store.createProject({ name: "rel", path: dir });
    const thr = store.createThread({
      projectId: proj.id,
      title: "Corrupt JSON recovery",
      activeProvider: "venice",
      activeModel: "llama-3.3-70b",
    });

    store.appendEvent({
      threadId: thr.id,
      type: "user_message",
      payload: { text: "healthy before" },
    });
    store.db
      .prepare(
        `INSERT INTO events (id, thread_id, type, provider, model, payload_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run("evt_bad_json", thr.id, "assistant_message", "venice", "llama-3.3-70b", "{broken json", new Date().toISOString());
    store.appendEvent({
      threadId: thr.id,
      type: "assistant_message",
      provider: "venice",
      model: "llama-3.3-70b",
      payload: { text: "healthy after" },
    });

    const events = store.listEvents(thr.id);
    expect(events).toHaveLength(3);
    expect(events[0]?.payload).toEqual({ text: "healthy before" });
    expect(events[1]?.payload).toEqual({});
    expect(events[2]?.payload).toEqual({ text: "healthy after" });
    store.close();
  });

  it("cuts a long diff between lines, so the filter never sees half a key", async () => {
    const repo = makeTempDir("dranz-git-cut-");
    const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: repo, stdio: "ignore" });
    git("init", "-b", "main");
    fs.writeFileSync(path.join(repo, "a.txt"), "one\n");
    git("add", ".");
    git("commit", "-m", "init");
    const key = `gh${"p_"}${"a1B2c3D4".repeat(5)}`;
    fs.writeFileSync(path.join(repo, "a.txt"), `one\n${key}\ntwo\n`);
    const whole = (await inspectCheckout(repo, 10_000)).diffExcerpt;
    const { diffExcerpt, truncated } = await inspectCheckout(repo, whole.indexOf(key) + 20);
    expect(truncated).toBe(true);
    expect(diffExcerpt).toContain("+++ b/a.txt");
    expect(diffExcerpt).not.toContain(key.slice(0, 8));
  });

  it("skips diff work when maxDiffChars === 0 and serves repeat calls from the 2s cache", async () => {
    const repo = makeTempDir("dranz-git-cache-");
    execFileSync("git", ["init", "-b", "main"], { cwd: repo, stdio: "ignore" });
    execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: repo, stdio: "ignore" });
    execFileSync("git", ["config", "user.name", "Test User"], { cwd: repo, stdio: "ignore" });
    fs.writeFileSync(path.join(repo, "app.ts"), "export const v = 1;\n");
    execFileSync("git", ["add", "app.ts"], { cwd: repo, stdio: "ignore" });
    execFileSync("git", ["commit", "-m", "init"], { cwd: repo, stdio: "ignore" });
    fs.writeFileSync(path.join(repo, "app.ts"), "export const v = 2;\n");

    const first = await inspectCheckout(repo, 0);
    expect(first.isGitRepo).toBe(true);
    expect(first.branch).toBe("main");
    expect(first.diffStat).toBe("");
    expect(first.diffExcerpt).toBe("");
    expect(first.truncated).toBe(false);
    expect(first.dirtyFiles.some((f) => f.path === "app.ts")).toBe(true);

    // Mutate workspace within the 2_000 ms cache window; cached snapshot should be returned.
    fs.writeFileSync(path.join(repo, "extra.txt"), "untracked\n");
    const second = await inspectCheckout(repo, 0);
    expect(second).toBe(first);

    // Distinct maxDiffChars key still computes full diff cleanly.
    const withDiff = await inspectCheckout(repo, 4_000);
    expect(withDiff.diffStat).toContain("app.ts");
    expect(withDiff.diffExcerpt).toContain("+export const v = 2;");
  });
});
