import { describe, expect, it } from "vitest";
import { HAND_MOVES, SIGNS, signRows, type SignName } from "../src/lib/signs-data.js";

describe("icons", () => {
  // A move that shifts the wrong cells looks like a still icon, and nobody notices for months.
  it("all move when pointed at, and end where they began", () => {
    const names = [...Object.keys(SIGNS), "down", "back"] as SignName[];
    const still = names.filter((name) => {
      const frames = HAND_MOVES[name].strip(signRows(name)).map((frame) => frame.join("\n"));
      return new Set(frames).size < 2 || frames[0] !== frames.at(-1);
    });
    expect(still).toEqual([]);
  });
});
