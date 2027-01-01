// Cloaky's 16x16 pixel-cell signs with stepped cell motion (HAND / WHILE / ANSWER).
import { gridToSvgPath } from "./faces-data.js";

const SIZE = 16;
type CellTest = (x: number, y: number) => boolean;

interface Pen {
  fill: (x1: number, y1: number, x2: number, y2: number, sign?: string) => void;
  clear: (x1: number, y1: number, x2: number, y2: number) => void;
  h: (x1: number, x2: number, y: number) => void;
  v: (x: number, y1: number, y2: number) => void;
  box: (x1: number, y1: number, x2: number, y2: number) => void;
  d: (x: number, y: number, dx: number, dy: number, steps: number) => void;
  ring: (cx: number, cy: number, r: number, thick?: number) => void;
  disc: (cx: number, cy: number, r: number, sign?: string) => void;
  rows: (from: number, lines: string[]) => void;
}

function draw(fn: (p: Pen) => void): string[] {
  const grid = Array.from({ length: SIZE }, () => Array<string>(SIZE).fill("."));
  const set = (x: number, y: number, sign = "#") => { if (x >= 0 && x < SIZE && y >= 0 && y < SIZE) grid[y]![x] = sign; };
  const scan = (test: CellTest, sign = "#") => { for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) if (test(x, y)) set(x, y, sign); };
  const pen: Pen = {
    fill: (x1, y1, x2, y2, sign = "#") => { for (let y = y1; y <= y2; y++) for (let x = x1; x <= x2; x++) set(x, y, sign); },
    clear: (x1, y1, x2, y2) => pen.fill(x1, y1, x2, y2, "."),
    h: (x1, x2, y) => pen.fill(x1, y, x2, y + 1),
    v: (x, y1, y2) => pen.fill(x, y1, x + 1, y2),
    box: (x1, y1, x2, y2) => { pen.h(x1, x2, y1); pen.h(x1, x2, y2 - 1); pen.v(x1, y1, y2); pen.v(x2 - 1, y1, y2); },
    d: (x, y, dx, dy, steps) => { for (let at = 0; at < steps; at++) pen.fill(x + at * dx, y + at * dy, x + at * dx + 1, y + at * dy); },
    ring: (cx, cy, r, thick = 2) => scan((x, y) => { const f = Math.hypot(x + 0.5 - cx, y + 0.5 - cy); return f <= r && f > r - thick; }),
    disc: (cx, cy, r, sign = "#") => scan((x, y) => Math.hypot(x + 0.5 - cx, y + 0.5 - cy) <= r, sign),
    rows: (from, lines) => lines.forEach((row, y) => [...row].forEach((ch, x) => { if (ch === "#") set(x, from + y); })),
  };
  fn(pen);
  return grid.map((r) => r.join(""));
}

const turn = (rows: string[]) => rows[0]!.split("").map((_, x) => rows.map((row) => row[x]!).join(""));
const flip = (rows: string[]) => [...rows].reverse();
const bitmap = (from: number, spec: string) => draw((p) => p.rows(from, spec.split("|")));
const frame = (inside: (p: Pen) => void) => draw((p) => { p.box(1, 1, 14, 14); inside(p); });

const up = draw((p) => { p.v(7, 2, 13); p.d(6, 3, -1, 1, 4); p.d(8, 3, 1, 1, 4); });
const undo = bitmap(2, "....##|...##|..##########|..###########|...##.....###|....##.....##|...........##|...........##|..........###|...##########|...#########");

export const SIGNS = {
  plus: draw((p) => { p.h(2, 13, 7); p.v(7, 2, 13); }),
  minus: draw((p) => { p.h(2, 13, 7); }),
  close: draw((p) => { p.d(2, 2, 1, 1, 12); p.d(12, 2, -1, 1, 12); }),
  tick: draw((p) => { p.d(2, 8, 1, 1, 4); p.d(6, 10, 1, -1, 7); }),
  "open-row": draw((p) => { p.d(5, 3, 1, 1, 5); p.d(9, 8, -1, 1, 5); }),
  "open-menu": draw((p) => { p.d(3, 5, 1, 1, 5); p.d(11, 5, -1, 1, 5); }),
  more: draw((p) => { p.fill(2, 7, 3, 8); p.fill(7, 7, 8, 8); p.fill(12, 7, 13, 8); }),
  send: up,
  "arrow-up": up,
  "arrow-down": flip(up),
  right: turn(flip(up)),
  "open-outside": draw((p) => { p.v(2, 4, 13); p.h(2, 11, 12); p.h(2, 6, 4); p.v(10, 9, 13); p.h(9, 13, 2); p.v(12, 2, 6); p.d(7, 8, 1, -1, 5); }),
  search: draw((p) => { p.ring(7, 7, 5.6); p.d(10, 10, 1, 1, 4); }),
  folder: draw((p) => { p.fill(1, 2, 6, 3); p.box(1, 4, 14, 13); }),
  file: draw((p) => { p.v(3, 1, 14); p.h(3, 12, 13); p.h(3, 8, 1); p.d(8, 2, 1, 1, 3); p.v(11, 5, 14); p.fill(8, 4, 12, 5); }),
  terminal: draw((p) => { p.box(1, 2, 14, 13); p.d(4, 6, 1, 1, 2); p.d(4, 8, 1, 0, 1); p.h(8, 11, 9); }),
  run: draw((p) => {
    for (let at = 0; at < 6; at++) {
      const end = 5 + at * 2 - (at > 3 ? at - 3 : 0);
      p.fill(4, 2 + at, end, 2 + at); p.fill(4, 13 - at, end, 13 - at);
    }
  }),
  stop: draw((p) => p.fill(3, 3, 12, 12)),
  undo,
  // A closed round, so it never reads as an arrow that leads somewhere.
  again: bitmap(1, "......####...##|....########.##|...###....#####|..##.......####|..##.....######|.##......######|.##|.##|.##..........##|.##..........##|..##........##|...###....###|....########|......####"),
  "hand-off": draw((p) => { p.fill(1, 6, 4, 9); p.h(7, 13, 7); p.d(9, 3, 1, 1, 5); p.d(13, 8, -1, 1, 5); }),
  swarm: draw((p) => { for (const y of [2, 7, 12]) for (const x of [2, 7, 12]) p.fill(x, y, x + 1, y + 1); }),
  copy: draw((p) => { p.box(5, 1, 14, 10); p.clear(1, 4, 11, 14); p.box(1, 5, 10, 14); }),
  remove: draw((p) => { p.fill(6, 1, 9, 2); p.h(2, 13, 3); p.v(3, 6, 14); p.v(11, 6, 14); p.h(3, 12, 13); p.v(7, 7, 10); }),
  edit: bitmap(1, "..........##|.........####|........##.###|.......##...##|......##...##|.....##...##|....##...##|...##...##|..##...##|..##..##|..##.##|..####|..###"),
  watch: bitmap(3, ".....######|...##......##|..##..####..##|.##...####...##|.##...####...##|..##..####..##|...##......##|.....######"),
  security: draw((p) => { p.h(2, 13, 1); p.v(2, 1, 8); p.v(12, 1, 8); p.d(3, 9, 1, 1, 4); p.d(11, 9, -1, 1, 4); p.fill(7, 13, 8, 14); }),
  locked: draw((p) => { p.fill(3, 7, 12, 14); p.v(5, 3, 6); p.v(9, 3, 6); p.h(6, 9, 1); p.clear(7, 9, 8, 11); }),
  notices: bitmap(1, ".......##|......####|....########|...##......##|...##......##|...##......##|...##......##|..##........##|..##........##|.##############|.##############||......####|.......##"),
  settings: draw((p) => {
    p.ring(8, 8, 5.1);
    for (const [x, y] of [[7, 1], [7, 13], [1, 7], [13, 7], [3, 3], [11, 3], [3, 11], [11, 11]] as const) p.fill(x, y, x + 1, y + 1);
  }),
  branch: draw((p) => { p.fill(2, 1, 5, 4); p.fill(2, 11, 5, 14); p.fill(10, 2, 13, 5); p.v(3, 5, 10); p.v(11, 6, 8); p.h(5, 12, 8); }),
  commit: draw((p) => { p.h(1, 14, 7); p.box(5, 5, 10, 10); p.clear(7, 7, 8, 8); }),
  review: draw((p) => { p.h(4, 11, 4); p.v(7, 1, 8); p.h(4, 11, 12); }),
  warning: bitmap(1, ".......##|......####|......####|.....##..##|.....##..##|....##.##.##|....##.##.##|...##..##..##|...##..##..##|..##........##|..##...##...##|.##....##....##|.##############|.##############"),
  picture: frame((p) => { p.fill(4, 4, 5, 5); p.fill(8, 8, 9, 8); p.fill(7, 9, 10, 9); p.fill(6, 10, 11, 10); p.fill(5, 11, 12, 11); }),
  download: draw((p) => { p.v(7, 1, 9); p.d(4, 6, 1, 1, 4); p.d(10, 6, -1, 1, 4); p.v(1, 10, 14); p.v(13, 10, 14); p.h(1, 14, 13); }),
  talk: draw((p) => { p.box(1, 2, 14, 11); p.fill(3, 12, 6, 13); p.fill(3, 14, 4, 14); }),
  mic: draw((p) => { p.fill(6, 2, 9, 7); p.h(7, 8, 1); p.h(7, 8, 8); p.v(3, 6, 8); p.v(11, 6, 8); p.fill(4, 9, 5, 10); p.fill(10, 9, 11, 10); p.h(6, 8, 11); p.v(7, 12, 13); }),
  day: draw((p) => {
    p.fill(6, 6, 9, 9);
    p.fill(7, 1, 8, 3); p.fill(7, 12, 8, 14); p.fill(1, 7, 3, 8); p.fill(12, 7, 14, 8);
    for (const [x, y] of [[3, 3], [11, 3], [3, 11], [11, 11]] as const) p.fill(x, y, x + 1, y + 1);
  }),
  night: draw((p) => { p.disc(8, 8, 6.2); p.disc(11, 5, 4.6, "."); }),
  new: draw((p) => { p.fill(7, 1, 8, 14); p.fill(1, 7, 14, 8); p.fill(6, 4, 9, 11); p.fill(4, 6, 11, 9); }),
  panel: draw((p) => { p.box(1, 2, 14, 13); p.v(5, 2, 13); }),
  plan: draw((p) => { for (const y of [3, 7, 11]) { p.fill(2, y, 3, y + 1); p.h(6, 13, y); } }),
  filter: draw((p) => { p.h(1, 14, 3); p.h(4, 11, 7); p.h(6, 9, 11); }),
  "done-square": frame((p) => { p.d(4, 8, 1, 1, 3); p.d(7, 9, 1, -1, 4); }),
  "warning-square": frame((p) => { p.v(7, 4, 8); p.fill(7, 10, 8, 11); }),
  "about-square": frame((p) => { p.fill(7, 4, 8, 5); p.v(7, 7, 11); }),
  "stop-square": frame((p) => { p.fill(5, 5, 10, 10); }),
  expand: draw((p) => { p.h(9, 14, 1); p.v(13, 1, 6); p.d(8, 6, 1, -1, 5); p.h(1, 6, 13); p.v(1, 9, 14); p.d(6, 9, -1, 1, 5); }),
  collapse: draw((p) => { p.h(9, 13, 6); p.v(9, 2, 6); p.d(13, 2, -1, 1, 4); p.h(2, 6, 9); p.v(5, 9, 13); p.d(2, 13, 1, -1, 4); }),
  pin: draw((p) => { p.h(4, 11, 2); p.v(5, 3, 7); p.v(9, 3, 7); p.h(3, 12, 8); p.v(7, 10, 13); }),
} as const;

export type SignName = keyof typeof SIGNS | "down" | "back";
const ALIAS: Record<string, keyof typeof SIGNS> = { down: "download", back: "undo" };

export const signRows = (name: SignName): string[] => SIGNS[(ALIAS[name] ?? name) as keyof typeof SIGNS];
export const cellsToSvgPath = (rows: string[], at = 0): string => gridToSvgPath(rows, "#", at * SIZE);

const every: CellTest = () => true;
const mapGrid = (from: string[], fn: (s: string, x: number, y: number) => string) =>
  from.map((row, y) => [...row].map((s, x) => fn(s, x, y)).join(""));
const shift = (from: string[], dx: number, dy: number, pick: CellTest = every, room: CellTest = every) => {
  const to = from.map((row, y) => [...row].map((s, x) => (s === "#" && pick(x, y) ? "." : s)));
  from.forEach((row, y) =>
    [...row].forEach((s, x) => {
      const [nx, ny] = [x + dx, y + dy];
      if (s === "#" && pick(x, y) && nx >= 0 && nx < SIZE && ny >= 0 && ny < SIZE && room(nx, ny)) to[ny]![nx] = "#";
    }),
  );
  return to.map((r) => r.join(""));
};
const keep = (from: string[], pick: CellTest) => mapGrid(from, (s, x, y) => (s === "#" && pick(x, y) ? "#" : "."));
const put = (from: string[], x1: number, y1: number, x2: number, y2: number) =>
  mapGrid(from, (s, x, y) => (x >= x1 && x <= x2 && y >= y1 && y <= y2 ? "#" : s));

const leave = (from: string[], dx: number, dy: number, pick: CellTest = every, room: CellTest = every) =>
  [2, 5, null, -5, -2].map((far) => (far === null ? keep(from, (x, y) => !pick(x, y)) : shift(from, dx * far, dy * far, pick, room)));
const nudge = (from: string[], dx: number, dy: number, pick: CellTest = every, far = [1, 2, 2, 1]) =>
  far.map((s) => shift(from, dx * s, dy * s, pick));
const reveal = (from: string[], limits: number[], along: (x: number, y: number) => number = (x) => x, pick: CellTest = every) =>
  limits.map((lim) => keep(from, (x, y) => !pick(x, y) || along(x, y) <= lim));

const fromCentre = (x: number, y: number) => Math.max(Math.abs(x - 7.5), Math.abs(y - 7.5));
const diamond = (x: number, y: number) => Math.abs(x - 7.5) + Math.abs(y - 7.5);
const rim: CellTest = (x, y) => x === 1 || x === 14 || y === 1 || y === 14;
const inside: CellTest = (x, y) => x >= 3 && x <= 12 && y >= 3 && y <= 12;
const blank = Array<string>(SIZE).fill(".".repeat(SIZE));
const closedEye = put(blank, 2, 7, 13, 8);
const tickIn = (from: string[], pick: CellTest = every) => reveal(from, [3, 5, 7, 9, 11], (x) => x, pick);
const pulled = (from: string[]) => keep(from, (x, y) => !rim(x, y));
const dots = (from: string[], many: number) => [4, 7, 10].slice(0, many).reduce((acc, x) => put(acc, x, 6, x + 1, 7), from);
const quarters = (from: string[]) => {
  const all = [from];
  for (let at = 1; at < 4; at++) all.push(turn(flip(all.at(-1)!)));
  return all;
};
const dropped = (from: string[]) => leave(from, 0, 1, (_x, y) => y <= 9, (_x, y) => y <= 11);

const blink = (from: string[], pick: CellTest) => {
  const off = keep(from, (x, y) => !pick(x, y));
  return [off, from, off];
};
/** The commit's square runs along its line. */
const along = (from: string[], dx: number) => {
  const line = put(blank, 1, 7, 14, 8).map((row) => [...row]);
  for (let y = 5; y <= 10; y++) for (let x = 5; x <= 10; x++) line[y]![x + dx] = from[y]![x]!;
  return line.map((row) => row.join(""));
};
const sway = (from: string[], w: number) => shift(shift(from, w, 0, (_x, y) => y <= 2), -2 * w, 0, (_x, y) => y >= 13);

interface MoveDef { ms: number; strip: (from: string[]) => string[][]; }
const hand = (frames: (f: string[]) => string[][], ms = 80): MoveDef => ({ ms, strip: (f) => [f, ...frames(f), f] });
const loop = (frames: (f: string[]) => string[][], ms: number): MoveDef => ({ ms, strip: (f) => { const a = frames(f); return [...a, a[0]!]; } });
const answer = (frames: (f: string[]) => string[][], ms = 80): MoveDef => ({ ms, strip: (f) => { const a = frames(f); return [...a, a.at(-1)!]; } });

const pulse = hand((o) => [pulled(o), o, pulled(o)]);
const bloom = hand((o) => reveal(o, [1.5, 3.5], fromCentre));
const wipeDown = hand((o) => reveal(o, [4, 8], (_x, y) => y));
const liftUp = hand((o) => leave(o, 0, -1));

export const HAND_MOVES: Record<SignName, MoveDef> = {
  send: liftUp,
  "arrow-up": liftUp,
  "arrow-down": hand((o) => leave(o, 0, 1)),
  right: hand((o) => leave(o, 1, 0)),
  "open-outside": hand((o) => nudge(o, 1, -1, (x, y) => y <= 8 && x >= 7)),
  download: hand(dropped),
  "open-row": hand((o) => nudge(o, 1, 0)),
  "open-menu": hand((o) => nudge(o, 0, 1)),
  run: hand((o) => nudge(o, 1, 0)),
  undo: hand((o) => nudge(o, -1, 0)),
  again: hand((o) => quarters(o).slice(1)),
  "hand-off": hand((o) => nudge(o, 1, 0, (x) => x >= 6, [1, 1, 1])),
  swarm: hand((o) => reveal(o, [0, 1, 2, 3], (x, y) => Math.floor(x / 5) + Math.floor(y / 5))),
  search: hand((o) => nudge(o, -1, -1, every, [1, 1, 1])),
  copy: hand((o) => nudge(o, 1, -1, (x, y) => y <= 4 || x >= 11, [1, 1, 1])),
  remove: hand((o) => nudge(o, 0, -1, (_x, y) => y <= 4, [1, 1, 1])),
  folder: hand((o) => nudge(o, 0, -1, (_x, y) => y <= 3, [1, 1, 1])),
  edit: hand((o) => nudge(o, -1, 1, every, [1, 0, 1])),
  watch: hand(() => [closedEye, closedEye]),
  settings: pulse,
  day: pulse,
  night: hand((o) => { const dark = keep(o, (x, y) => !(y === 9 && x >= 12)); return [dark, dark, o, dark]; }),
  plus: bloom,
  minus: bloom,
  close: bloom,
  stop: hand((o) => Array(3).fill(keep(o, (x, y) => x <= 4 || x >= 11 || y <= 4 || y >= 11)) as string[][]),
  new: hand((o) => reveal(o, [2, 4.5], diamond)),
  plan: wipeDown,
  filter: wipeDown,
  down: hand(dropped),
  back: hand((o) => nudge(o, -1, 0)),
  tick: hand((o) => tickIn(o)),
  more: hand((o) => [2, 7, 12].map((dot) => shift(o, 0, -2, (x) => x === dot || x === dot + 1)), 110),
  // A line gets written on the page.
  file: hand((o) => [put(o, 6, 8, 7, 8), put(o, 6, 8, 9, 8), put(put(o, 6, 8, 9, 8), 6, 10, 7, 10), put(put(o, 6, 8, 9, 8), 6, 10, 9, 10)], 110),
  terminal: hand((o) => blink(o, (x, y) => y >= 9 && y <= 10 && x >= 8 && x <= 11), 140),
  branch: hand((o) => reveal(o, [5, 8, 10]), 100),
  commit: hand((o) => [-2, -4, -2, 2, 4, 2].map((dx) => along(o, dx)), 70),
  review: hand((o) => [1, 1, 1].map((by) => shift(shift(o, 0, -by, (_x, y) => y <= 9), 0, by, (_x, y) => y >= 11))),
  talk: hand((o) => [1, 2, 3].map((many) => dots(o, many)), 140),
  security: hand((o) => reveal(o, [3, 6, 9, 12], (_x, y) => y)),
  // It listens: the head fills up from below.
  mic: hand((o) => [6, 4, 2].map((from) => keep(o, (x, y) => !(x >= 6 && x <= 9 && y >= 1 && y < from))), 110),
  locked: hand((o) => nudge(o, 0, -1, (_x, y) => y <= 6, [1, 1, 1])),
  warning: hand((o) => blink(o, (x, y) => x >= 7 && x <= 8 && y >= 6 && y <= 12), 120),
  notices: hand((o) => [sway(o, 1), o, sway(o, -1), o, sway(o, 1)]),
  // The sun crosses the picture.
  picture: hand((o) => nudge(o, 1, 0, (x, y) => x >= 4 && x <= 5 && y >= 4 && y <= 5, [2, 4, 6, 3])),
  panel: hand((o) => nudge(o, 1, 0, (x, y) => x >= 5 && x <= 6 && y >= 4 && y <= 11, [2, 4, 4, 2])),
  "done-square": hand((o) => tickIn(o, inside)),
  "warning-square": hand((o) => blink(o, inside), 120),
  "about-square": hand((o) => blink(o, inside), 120),
  "stop-square": hand((o) => Array(3).fill(keep(o, (x, y) => rim(x, y) || x === 2 || x === 13 || y === 2 || y === 13 || (x >= 7 && x <= 8 && y >= 7 && y <= 8))) as string[][]),
  expand: hand((o) => [1, 1, 1].map((by) => shift(shift(o, by, -by, (x, y) => x > y), -by, by, (x, y) => x < y))),
  collapse: hand((o) => [1, 1, 1].map((by) => shift(shift(o, -by, by, (x, y) => x > y + 1), by, -by, (x, y) => x < y - 1))),
  pin: hand((o) => nudge(o, 0, 1, every, [1, 2, 1])),
};

export const WHILE_MOVES: Partial<Record<SignName, MoveDef>> = {
  mic: loop((o) => [7, 5, 3, 1, 3, 5].map((from) => keep(o, (x, y) => !(x >= 6 && x <= 9 && y >= 1 && y < from))), 140),
  terminal: loop((o) => [o, keep(o, (x, y) => !(y >= 9 && y <= 10 && x >= 8 && x <= 11))], 500),
  talk: loop((o) => [0, 1, 2, 3].map((m) => dots(o, m)), 320),
  download: loop((o) => [o, ...dropped(o)], 125),
  again: loop(quarters, 125),
  search: loop((o) => [o, shift(o, 1, 0), shift(o, 1, 1), shift(o, 0, 1)], 180),
};

export const ANSWER_MOVES: Partial<Record<SignName, MoveDef>> = {
  tick: answer((o) => [blank, ...tickIn(o), o]),
  "done-square": answer((o) => [keep(o, (x, y) => !inside(x, y)), ...tickIn(o, inside), o]),
  notices: answer((o) => [sway(o, 1), o, sway(o, -1), o, sway(o, 1), o], 100),
  new: answer((o) => [blank, ...reveal(o, [2, 4.5], diamond), o], 100),
};
