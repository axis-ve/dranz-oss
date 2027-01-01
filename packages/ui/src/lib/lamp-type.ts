import { COUNT_GLYPHS, glyphBits } from "./faces-data.js";

// Five rows high, as wide as each letter needs. Rows are split by "/".
const LETTERS: Record<string, string> = {
  A: ".#./#.#/###/#.#/#.#", B: "##./#.#/##./#.#/##.", C: ".##/#../#../#../.##", D: "##./#.#/#.#/#.#/##.",
  E: "###/#../##./#../###", F: "###/#../##./#../#..", G: ".##/#../#.#/#.#/.##", H: "#.#/#.#/###/#.#/#.#",
  I: "#/#/#/#/#", J: "..#/..#/..#/#.#/.#.", K: "#.#/#.#/##./#.#/#.#", L: "#../#../#../#../###",
  M: "#...#/##.##/#.#.#/#...#/#...#", N: "#..#/##.#/##.#/#.##/#..#", // N's slant runs the full height so it never reads as M
  O: "###/#.#/#.#/#.#/###", P: "###/#.#/###/#../#..", Q: "###/#.#/#.#/###/..#", R: "##./#.#/##./#.#/#.#",
  S: ".##/#../.#./..#/##.", T: "###/.#./.#./.#./.#.", U: "#.#/#.#/#.#/#.#/###", V: "#.#/#.#/#.#/#.#/.#.",
  W: "#...#/#...#/#.#.#/##.##/#...#", X: "#.#/#.#/.#./#.#/#.#", Y: "#.#/#.#/.#./.#./.#.", Z: "###/..#/.#./#../###",
  $: ".####/#.#../.###./..#.#/####.", "~": "..../.#.#/#.#./..../....", ".": "././././#", ":": "./#/./#/.",
  "'": "#/#/./././", "!": "#/#/#/./#", "?": "##./..#/.#./.../.#.", "%": "#.#/..#/.#./#../#.#",
};

const SPACE = [".", ".", ".", ".", "."];

function glyph(char: string): string[] {
  const letter = LETTERS[char];
  if (letter) return letter.split("/").slice(0, 5);
  const figure = char === " " ? undefined : COUNT_GLYPHS[char];
  return figure ? glyphBits(figure) : SPACE;
}

/** Five rows of "#" and "." that spell the text, one dark column between letters. */
export function lampRows(text: string): string[] {
  const glyphs = [...text.toUpperCase()].map(glyph);
  return [0, 1, 2, 3, 4].map((row) => glyphs.map((g) => g[row]).join("."));
}

/** Splits text into pages that each fit the columns, between words wherever it can. The last page is not left with one short word. */
export function lampPages(text: string, columns: number): string[] {
  const width = (value: string) => lampRows(value)[0]!.length;
  const pages: string[] = [];
  let page = "";
  for (let word of text.replaceAll("_", " ").trim().split(/\s+/)) {
    if (page && width(`${page} ${word}`) <= columns) {
      page = `${page} ${word}`;
      continue;
    }
    if (page) pages.push(page);
    while (word.length > 1 && width(word) > columns) {
      let fits = word.length - 1;
      while (fits > 1 && width(word.slice(0, fits)) > columns) fits--;
      pages.push(word.slice(0, fits));
      word = word.slice(fits);
    }
    page = word;
  }
  if (page) pages.push(page);
  // A word moves over while that makes the two last pages more even.
  const before = pages.at(-2)?.split(" ") ?? [];
  while (before.length > 1) {
    const longer = `${before.at(-1)} ${pages.at(-1)}`;
    if (width(longer) >= width(before.join(" "))) break;
    before.pop();
    pages.splice(-2, 2, before.join(" "), longer);
  }
  return pages;
}
