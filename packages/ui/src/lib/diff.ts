import { structuredPatch } from "diff";
import parseDiff from "parse-diff";

export interface DiffFile {
  path: string;
  /** Where a renamed file came from. */
  from?: string;
  /** Git's letter: A added, D deleted, R renamed, M changed. */
  status?: string;
  /** This file's part of the diff. */
  diffText?: string;
  /** The lines themselves, in place of `diffText`. `compareTexts` makes them from two texts. */
  lines?: DiffLine[];
  /** Counted from the lines when left out. */
  added?: number;
  removed?: number;
  defaultOpen?: boolean;
}

export interface DiffLine {
  kind: "ins" | "del" | "ctx" | "hunk" | "note";
  /** The line's number in the new file, or in the old one for a removed line. */
  number: number | null;
  text: string;
}

/** A header that starts a file's part. Changed lines always carry a sign or a space, so none can look like one. */
const FILE_START = { git: /^(?=diff --git )/m, plain: /^(?=--- .+\n\+\+\+ .+\n@@ )/m };
const splitFiles = (text: string) =>
  text.split(text.includes("diff --git ") ? FILE_START.git : FILE_START.plain).filter((part) => part.trim());

export interface DiffContent {
  lines: DiffLine[];
  added: number;
  removed: number;
  /** Git only says that the file changed. */
  binary: boolean;
}

function signedLine(line: string): DiffLine {
  const sign = line[0];
  if (sign === "+" || sign === "-") return { kind: sign === "+" ? "ins" : "del", number: null, text: line.slice(1) };
  return { kind: "ctx", number: null, text: sign === " " ? line.slice(1) : line };
}

/** Lines with a sign and no position, which is what some tools send. */
function looseLines(text: string): DiffLine[] {
  return text.split("\n").map((line) => (line.startsWith("@@") ? { kind: "hunk", number: null, text: line } : signedLine(line)));
}

function fileLines(text: string, parsed = parseDiff(text)[0]): Omit<DiffContent, "added" | "removed"> {
  const lines: DiffLine[] = [];
  for (const chunk of parsed?.chunks ?? []) {
    lines.push({ kind: "hunk", number: null, text: chunk.content });
    for (const change of chunk.changes) {
      const body = change.content.slice(1);
      if (change.content.startsWith("\\")) lines.push({ kind: "note", number: null, text: body.trim() });
      else if (change.type === "add") lines.push({ kind: "ins", number: change.ln, text: body });
      else if (change.type === "del") lines.push({ kind: "del", number: change.ln, text: body });
      else lines.push({ kind: "ctx", number: change.ln2, text: body });
    }
  }
  // The parser drops what a wrong count in the "@@" line leaves out, and takes a removed "-- text" for a
  // header. A person may be deciding on this change, so unless every line is accounted for, show it as it came.
  const start = text.search(/^@@/m);
  const expected = start >= 0 ? text.slice(start).split("\n").length : text.startsWith("diff --git ") ? 0 : -1;
  return { lines: lines.length === expected ? lines : looseLines(text), binary: parsed?.binary ?? false };
}

/** The lines of a diff, without git's own header lines. Nothing in it is ever left out. */
export function diffLines(diffText: string): DiffContent {
  const text = diffText.replace(/\r\n/g, "\n").replace(/\n$/, "");
  const files = splitFiles(text).map((part) => fileLines(part.replace(/\n$/, "")));
  const lines = files.flatMap((file) => file.lines);
  return { lines, ...countLines(lines), binary: files.some((file) => file.binary) };
}

export function countLines(lines: DiffLine[]): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const line of lines) {
    if (line.kind === "ins") added++;
    else if (line.kind === "del") removed++;
  }
  return { added, removed };
}

/** Compares two texts line by line, with a few lines around each change. The lines carry no numbers. */
export function compareTexts(before: string, after: string): DiffLine[] {
  const split = (text: string) => text.replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n");
  // An empty text has no lines, rather than one empty line.
  if (!before) return after ? split(after).map((text) => ({ kind: "ins", number: null, text })) : [];
  if (!after) return split(before).map((text) => ({ kind: "del", number: null, text }));
  // Two snippets rarely end in a line break, and that is only worth a note when one of them does.
  const sameEnd = before.endsWith("\n") === after.endsWith("\n");
  const { hunks } = structuredPatch("", "", before, after, "", "", { context: 3 });
  return hunks.flatMap((hunk, i): DiffLine[] => [
    ...(i > 0 ? [{ kind: "hunk" as const, number: null, text: "" }] : []),
    ...hunk.lines
      .filter((line) => !(sameEnd && line.startsWith("\\")))
      .map((line) => (line.startsWith("\\") ? { kind: "note" as const, number: null, text: line.slice(1).trim() } : signedLine(line.replace(/\r$/, "")))),
  ]);
}

/** Splits what `git diff` prints into one entry per file. */
export function parseUnifiedDiff(diffText: string): DiffFile[] {
  const text = diffText.replace(/\r\n/g, "\n").trimEnd();
  return splitFiles(text).map((part, i) => {
    const diff = part.replace(/\n$/, "");
    const file = parseDiff(diff)[0];
    const path = (file?.deleted ? file.from : file?.to) ?? file?.from ?? "diff";
    const renamed = !file?.new && !file?.deleted && file?.from && file.from !== file.to ? file.from : undefined;
    const { added, removed } = countLines(fileLines(diff, file).lines);
    return {
      path,
      from: renamed,
      status: !part.startsWith("diff --git ") ? undefined : file?.new ? "A" : file?.deleted ? "D" : renamed ? "R" : "M",
      diffText: diff,
      added,
      removed,
      defaultOpen: i === 0,
    };
  });
}
