// Cloaky's 18 expressive states under the hood + 3x5 pixel figures.
export type CloakyState =
  | "ready" | "reading" | "searching" | "thinking" | "writing" | "running"
  | "helpers" | "cost" | "approval" | "question" | "limited" | "done"
  | "failed" | "stopped" | "undone" | "asleep" | "thanks" | "new";

export type LitTone = "wait" | "ok" | "stop";

export const STATE_TONE: Partial<Record<CloakyState, LitTone>> = {
  approval: "wait", question: "wait", limited: "wait", done: "ok", failed: "stop",
};

export const STATE_BEST: Partial<Record<CloakyState, number>> = {
  ready: 0.5, reading: 0.5, searching: 0.6, thinking: 0.7, writing: 2.2,
  running: 0.2, helpers: 0.1, cost: 0.5, approval: 0.3, new: 0.3,
};

export const COUNT_GLYPHS: Record<string, string> = {
  "0": "####.##.##.####", "1": ".#.##..#..#.###", "2": "###..#####..###", "3": "###..####..####",
  "4": "#.##.####..#..#", "5": "####..###..####", "6": "####..####.####", "7": "###..#..#..#..#",
  "8": "####.#####.####", "9": "####.####..####", "/": "..#..#.#.#..#..", "+": "....#.###.#....",
  "-": "......###......", " ": "...............",
};

/** Splits a 3x5 glyph string from `COUNT_GLYPHS` into its five 3-cell rows. */
export const glyphBits = (glyph: string): string[] => [0, 3, 6, 9, 12].map((at) => glyph.slice(at, at + 3));

/** Turns a grid of cell rows into one SVG path of horizontal runs for `sign`. */
export function gridToSvgPath(rows: readonly string[], sign = "#", left = 0, top = 0): string {
  let out = "";
  for (let y = 0; y < rows.length; y++) {
    const row = rows[y]!;
    for (let x = 0; x < row.length; ) {
      if (row[x] !== sign) { x++; continue; }
      const start = x;
      while (row[x] === sign) x++;
      out += `M${start + left} ${y + top}h${x - start}v1h-${x - start}z`;
    }
  }
  return out;
}

const TAU = Math.PI * 2;
const rows = (...own: string[]) => own.map((r) => r.padEnd(5, "."));
const NONE = Array<string>(7).fill(".....");
const OPEN = [".....", ".###.", ".###.", ".###.", ".###.", ".###.", ".###."];
const SHUT = [".....", ".....", ".....", "#####", "#####", ".....", "....."];
const DOLLAR = ["..#..", ".####", "#.#..", ".###.", "..#.#", "####.", "..#.."];
const ASKS = rows(".###", ".###", ".###", ".###", "", ".###", ".###");
const PROMPT = rows("##", ".##", "..##", "...##", "..##", ".##", "##");
const CARET = rows("", "", "", "", "", "#####", "#####");
const WHAT = rows(".###", "##.##", "...##", "..##", "..##", "", "..##");
const ARC = rows("", ".###", "#####", "##.##", "#...#", "", "");
const CROSS = rows("", "#...#", "##.##", ".###.", "##.##", "#...#", "");
const STOP = rows("", "#####", "#####", "#####", "#####", "#####", "");
const HEAVY = rows("", "", "", "#####", ".###.", ".###.", "");
const BACK = rows("", "...##", ".####", "#####", ".####", "...##", "");
const HEART = rows("", "##.##", "#####", "#####", ".###.", "..#..", "");
const SPARK = rows("..#..", "..#..", ".###.", "#####", ".###.", "..#..", "..#..");

const during = (t: number, ...moments: Array<[number, number]>) => moments.some(([from, to]) => t >= from && t < to);
const put = (width: number, height: number, x: number, y: number) =>
  NONE.map((row, down) => [...row].map((_, along) => (along >= x && along < x + width && down >= y && down < y + height ? "#" : ".")).join(""));
const RING: Array<[number, number]> = [[1, 0], [2, 0], [3, 0], [4, 1], [4, 2], [4, 3], [3, 4], [2, 4], [1, 4], [0, 3], [0, 2], [0, 1]];
const both = (eye: string[]): [string[], string[]] => [eye, eye];

export interface FaceFrame {
  eyes: [string[], string[]];
  x?: number;
  y?: number;
}

export function faceForState(state: CloakyState, t: number): FaceFrame {
  switch (state) {
    case "ready":
      return { eyes: both(during(t, [1.6, 1.75], [4.4, 4.55], [4.75, 4.9]) ? SHUT : OPEN), x: during(t, [2.4, 3.6]) ? 1 : 0 };
    case "reading": {
      const at = Math.floor(t * 3) % 9;
      return { eyes: both(put(3, 3, at % 3, Math.floor(at / 3) * 2)) };
    }
    case "searching": {
      const x = [1, 2, 3, 2, 1, 1][Math.floor(t * 2) % 6]!;
      const lens = rows(".###", "#...#", "#...#", "#...#", ".###", "", "")
        .map((r, down) => (down > 0 && down < 4 && down === (x === 2 ? 1 : 2) ? `${r.slice(0, x)}#${r.slice(x + 1)}` : r));
      return { eyes: both(lens), x: x - 2 };
    }
    case "thinking": {
      const lit = Math.floor(t * 8) % 12;
      const own = Array.from({ length: 5 }, () => Array<string>(5).fill("."));
      for (let tail = 0; tail < 8; tail++) {
        const [x, y] = RING[(((lit - tail) % 12) + 12) % 12]!;
        own[y]![x] = tail < 5 ? "#" : "o";
      }
      return { eyes: both([".....", ...own.map((r) => r.join("")), "....."]), y: 0 };
    }
    case "writing": {
      let left = Math.floor(((t % 3) / 2.5) * 34);
      const [a, b]: [string[], string[]] = [[], []];
      for (const [one, two] of [[5, 2], [0, 0], [3, 5], [0, 0], [4, 5], [0, 0], [5, 5]] as Array<[number, number]>) {
        a.push("#".repeat(Math.max(0, Math.min(one, left))).padEnd(5, "."));
        left -= one;
        b.push("#".repeat(Math.max(0, Math.min(two, left))).padEnd(5, "."));
        left -= two;
      }
      return { eyes: [a, b] };
    }
    case "running":
      return { eyes: [PROMPT, Math.floor(t * 2) % 2 ? NONE : CARET] };
    case "helpers": {
      const pair = (off: number) =>
        ["##.##", "##.##"].map((r, down) => (during((t + off * 1.3) % 3, [1, 1.15]) ? (down ? "##.##" : ".....") : r));
      const mid = [".....", ".....", "....."];
      return { eyes: [[...pair(0), ...mid, ...pair(1.2)], [...pair(2), ...mid, ...pair(0.7)]] };
    }
    case "cost":
      return { eyes: both(during(t, [2.9, 3.05]) ? SHUT : DOLLAR) };
    case "approval":
      return {
        eyes: both(during(t, [0.9, 1.1], [1.3, 1.5], [3.9, 4.1], [4.3, 4.5]) ? NONE : ASKS),
        y: during(t, [0.9, 1.5], [3.9, 4.5]) ? -1 : 0,
      };
    case "question":
      return { eyes: both(WHAT), x: during(t, [1.5, 3]) ? 1 : during(t, [3, 4.5]) ? -1 : 0 };
    case "done":
      return { eyes: both(ARC), y: during(t, [0.6, 0.8], [1, 1.2], [3.6, 3.8], [4, 4.2]) ? -1 : 0 };
    case "failed":
      return { eyes: both(CROSS), x: during(t, [0.5, 0.62], [0.74, 0.86]) ? -1 : during(t, [0.62, 0.74], [0.86, 0.98]) ? 1 : 0 };
    case "stopped":
      return { eyes: both(STOP) };
    case "limited":
      return { eyes: both(during(t, [2, 2.6], [4.6, 5]) ? SHUT : HEAVY), y: during(t, [2, 2.8]) ? 1 : 0 };
    case "undone":
      return { eyes: during(t, [0.8, 1.1], [1.6, 1.9]) ? [NONE, BACK] : both(BACK), x: during(t, [0.8, 1.9]) ? -1 : 0 };
    case "asleep":
      return { eyes: both(SHUT), y: Math.sin((t / 6) * TAU * 2) > 0 ? 1 : 0 };
    case "thanks":
      return { eyes: both(HEART), y: during(t, [0.6, 0.8], [1, 1.2]) ? -1 : 0 };
    case "new":
      return { eyes: during(t, [1, 1.3], [4, 4.3]) ? [SPARK, OPEN] : during(t, [1.3, 1.6], [4.3, 4.6]) ? [OPEN, SPARK] : both(SPARK) };
  }
}
