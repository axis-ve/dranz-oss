import { describe, expect, it } from "vitest";
import { commandLines, findMissed, freeLines, runInShells, shells } from "./shell-compare.js";

/** With other lines: SHELL_LINES=3000 SHELL_SEED=7 pnpm vitest run packages/handoff/tests/shell-compare.test.ts */
const COUNT = Number(process.env.SHELL_LINES ?? 300);
const SEED = Number(process.env.SHELL_SEED ?? 1);
const AT_ONCE = 5000;

describe.skipIf(process.platform === "win32" || shells.length === 0)("the gate and real shells", () => {
  it(`agree on ${COUNT} command lines`, { timeout: 120_000 + COUNT * 50 }, async () => {
    const source = commandLines(SEED);
    let ran = 0;
    let reads = 0;
    let started = 0;
    const missed: string[] = [];
    for (let done = 0; done < COUNT; done += AT_ONCE) {
      const lines = Array.from({ length: Math.min(AT_ONCE, COUNT - done) }, () => source.next().value as string);
      const free = freeLines(lines);
      const outcomes = await runInShells([...free.keys()]);
      ran += free.size;
      reads += [...free.values()].filter((verdict) => verdict.reads).length;
      started += outcomes.reduce((sum, { runs }) => sum + runs.length, 0);
      missed.push(...findMissed(free, outcomes));
    }
    if (process.env.SHELL_LINES) console.log(`${COUNT} lines written, ${ran} free in full auto and ${reads} of those in ask mode. Run in ${shells.map(({ name }) => name).join(", ")}: ${started} programs started, ${missed.length} missed.`);
    expect(missed).toEqual([]);
    // Stricter exact read-only allowlist refuses complex syntax without a wall, while never missing any real shell execution.
    expect(ran).toBeGreaterThanOrEqual(5);
    expect(started).toBeGreaterThanOrEqual(ran);
  });
});
