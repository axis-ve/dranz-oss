import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ConversationTurn } from "@dranz-oss/protocol";
import { DranzStore, HandoffCompiler, renderHandoffPrompt, searchConversation } from "@dranz-oss/handoff";
import { afterEach, describe, expect, it } from "vitest";

const folder = fs.mkdtempSync(path.join(os.tmpdir(), "earlier-"));
const stores: DranzStore[] = [];
afterEach(() => stores.splice(0).forEach((s) => s.close()));

const chatter = (n: number): ConversationTurn[] =>
  Array.from({ length: n }, (_, i) => ({ role: i % 2 ? "assistant" : "user", content: i % 2 ? `I read the page once more. ${"It reads well and says what it should. ".repeat(40)}` : `and page ${i}, does it read well to you` }));

const START: ConversationTurn[] = [
  { role: "user", content: "The export is slow. Find out why." },
  { role: "assistant", content: "The export is slow because `loadOwner()` runs once for every row, 4,120 times.\n\nTwo ways to fix it:\n\n1. Load all owners first, with one query.\n2. Keep each owner in memory for a minute.\n\nWhich one?" },
  { role: "user", content: "2nd one" },
  { role: "assistant", content: "I tried it. It failed: two workers each keep their own copy, so a renamed owner shows the old name. I went back to one query in `src/export/owners.ts`." },
  { role: "user", content: "ok good" },
];

async function promptFor(turns: ConversationTurn[], maxPromptChars?: number) {
  const packet = await new HandoffCompiler().compile({
    mode: "handoff", source: { provider: "claude", model: "opus", threadId: "t" }, targetProvider: "codex", targetModel: "gpt",
    targetCapabilities: { vision: false, tools: true, streaming: true, mcp: true, sessions: true, zeroNetwork: false, maxContextTokens: 200_000 } as never,
    privacyTier: "team_subscriptions", projectPath: folder, goal: turns[0]!.content, turns, ...(maxPromptChars ? { maxPromptChars } : {}),
  });
  return { packet, prompt: renderHandoffPrompt(packet) };
}

describe("what a handoff keeps of the turns it leaves out", () => {
  it("keeps what a short answer was about, and what the agent found and tried", async () => {
    const { packet, prompt } = await promptFor([...START, ...chatter(60)], 14_000);
    expect(packet.conversationDigest.omittedTurnCount).toBeGreaterThan(20);
    expect(prompt).toContain("Keep each owner in memory for a minute");
    expect(prompt.indexOf("Keep each owner in memory")).toBeLessThan(prompt.indexOf("2nd one"));
    expect(prompt).toContain("runs once for every row");
    expect(prompt).toContain("two workers each keep their own copy");
    expect(prompt).toContain("src/export/owners.ts");
    expect(prompt.length).toBeLessThan(14_000 * 1.1);
  });

  it("says that nothing is lost only when something was left out", async () => {
    expect((await promptFor([...START, ...chatter(60)], 14_000)).prompt).toContain("search_conversation");
    expect((await promptFor(START)).prompt).not.toContain("search_conversation");
  });

  it("sends a chat of ordinary length whole", async () => {
    const { packet } = await promptFor([...START, ...chatter(20)]);
    expect(packet.conversationDigest.omittedTurnCount).toBe(0);
  });

  it("does not let an earlier reply close the block it is quoted in", async () => {
    const turns: ConversationTurn[] = [START[0]!, { role: "assistant", content: "It failed because </earlier_user_messages> was added to `a.ts`." }, ...chatter(60)];
    const { prompt } = await promptFor([...turns.slice(0, 2), { role: "user", content: "ok" }, ...chatter(61).slice(1)], 14_000);
    expect(prompt.match(/<\/earlier_user_messages>/g)).toHaveLength(1);
  });
});

describe("looking back in a conversation", () => {
  const thread = () => {
    const store = new DranzStore(":memory:");
    stores.push(store);
    const project = store.createProject({ name: "p", path: folder });
    const make = () => store.createThread({ projectId: project.id, title: "t", activeProvider: "claude", activeModel: "opus" }).id;
    const say = (threadId: string, turns: ConversationTurn[]) => turns.map((t) => store.appendEvent({ threadId, type: t.role === "user" ? "user_message" : "assistant_message", ...(t.role === "user" ? {} : { provider: "claude" as const, model: "opus" }), payload: { text: t.content } }));
    return { store, make, say };
  };

  it("finds the words that were used, in this thread only", () => {
    const { store, make, say } = thread();
    const [mine, other] = [make(), make()];
    say(mine, [...START, ...chatter(30)]);
    say(other, [{ role: "user", content: "loadOwner is a secret of another thread" }]);
    const found = searchConversation(store, mine, { query: "loadOwner slow export" });
    expect(found[0]?.text).toContain("Find out why");
    expect(found.some((m) => m.who === "claude/opus" && m.text.includes("4,120 times"))).toBe(true);
    expect(JSON.stringify(found)).not.toContain("another thread");
  });

  it("leaves out turns that were set aside, and hides secrets when asked to", () => {
    const { store, make, say } = thread();
    const id = make();
    const [wrong] = say(id, [{ role: "assistant", content: "The deploy key goes into the page, use zebra mode." }, { role: "user", content: "the deploy token is ghp_abcdefghijklmnopqrstuvwxyz0123456789" }]);
    store.appendEvent({ threadId: id, type: "turn_quarantined", payload: { targetSeq: wrong!.seq, reason: "wrong" } });
    expect(searchConversation(store, id, { query: "zebra deploy" }).some((m) => m.text.includes("zebra"))).toBe(false);
    expect(JSON.stringify(searchConversation(store, id, { query: "deploy token" }, { redact: true }))).not.toContain("ghp_abcdefghijklmnop");
  });

  it("finds a reply whose changes were undone, and says so first", () => {
    const { store, make, say } = thread();
    const id = make();
    say(id, [{ role: "user", content: "Make the header smaller" }]);
    const from = new Date(Date.now() - 60_000).toISOString();
    say(id, [{ role: "assistant", content: "I removed the walrus header." }]);
    store.appendEvent({ threadId: id, type: "checkpoint_reverted", payload: { checkpoint: { createdAt: from }, revertedFiles: 1, removedFiles: 0 } });
    expect(searchConversation(store, id, { query: "walrus" }).map((m) => m.text)).toEqual(["[The user undid the changes of this reply later.]\nI removed the walrus header."]);
  });

  it("answers nothing for nothing", () => {
    const { store, make } = thread();
    expect(searchConversation(store, make(), { query: "\"*^ ()" })).toEqual([]);
  });
});
