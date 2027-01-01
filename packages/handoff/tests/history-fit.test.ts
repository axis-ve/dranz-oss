import type { ConversationTurn } from "@dranz-oss/protocol";
import { compileTurnContext, renderTurns } from "@dranz-oss/handoff";
import { describe, expect, it } from "vitest";

const GOAL = "Build a stock page. #goal#";
const RULE = "Never add a package. #rule#";

function random(seed: number) {
  let state = seed * 7919;
  return (below: number) => (state = (state * 48271) % 2147483647) % below;
}

/** A conversation of any shape: many short turns, few long ones, a pasted log in the middle. */
function conversation(seed: number): ConversationTurn[] {
  const pick = random(seed);
  const turns: ConversationTurn[] = [];
  const rounds = 5 + pick(120);
  const paste = pick(rounds);
  const ruleAt = 1 + pick(3);
  for (let i = 0; i < rounds; i++) {
    const words = i === 0 ? GOAL : i === ruleAt ? RULE : i === paste ? "log ".repeat(5_000) : "more ".repeat(pick(60));
    turns.push({ role: "user", content: `<u${i}> ${words}` });
    if (pick(12) > 0) turns.push({ role: "assistant", provider: "claude", content: `<a${i}> ${"said ".repeat(pick(500))}` });
  }
  return turns;
}

describe("a conversation that does not fit", () => {
  it("keeps the goal and an early rule, repeats nothing, and stays in its budget", () => {
    for (let seed = 1; seed <= 300; seed++) {
      const turns = conversation(seed);
      for (const maxHistoryChars of [3_000, 12_000, 60_000]) {
        const { history } = compileTurnContext({ instructions: "", turns, goal: turns[0]!.content, maxHistoryChars });
        const text = history.map((t) => t.content).join("\n\n");
        const count = (part: string) => text.split(part).length - 1;
        expect([seed, maxHistoryChars, count("#goal#"), count("#rule#")]).toEqual([seed, maxHistoryChars, 1, 1]);
        for (const { content } of turns) expect(count(content.slice(0, content.indexOf(">") + 1))).toBeLessThanOrEqual(1);
        expect(history.every((t, i) => t.role !== history[i - 1]?.role)).toBe(true);
        // The note that says what is missing comes on top.
        expect(text.length).toBeLessThan(maxHistoryChars + 600);
      }
    }
  });

  it("moves its start in steps, so most turns of a long thread begin like the one before", () => {
    const turns = Array.from({ length: 200 }, (_, i): ConversationTurn => ({ role: i % 2 ? "assistant" : "user", content: `<${i}> ${"word ".repeat(100)}` }));
    let same = 0;
    let before = "";
    for (let n = 101; n < 199; n += 2) {
      const now = renderTurns(compileTurnContext({ instructions: "", turns: turns.slice(0, n), goal: turns[0]!.content, maxHistoryChars: 30_000 }).history);
      if (before && now.startsWith(before.slice(0, 2_000))) same++;
      before = now;
    }
    expect(same).toBeGreaterThan(30);
  });
});
