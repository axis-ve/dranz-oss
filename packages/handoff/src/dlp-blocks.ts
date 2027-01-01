/** Secrets that only the lines around them give away: a column of passwords, and the values of a Kubernetes Secret. */
export type Span = readonly [start: number, end: number];

function* linesOf(text: string, from = 0, to = text.length): Generator<Span> {
  while (from < to) {
    const next = text.indexOf("\n", from);
    const end = next < 0 || next > to ? to : next;
    yield [from, text[end - 1] === "\r" ? end - 1 : end];
    from = end + 1;
  }
}

const CELL = /("(?:[^"]|"")*"|[^"]*)/y;

/** The cells of one line, without their quotes. Undefined when it is no line of a table. */
function cellsOf(text: string, [start, end]: Span, separator: string): Span[] | undefined {
  const cells: Span[] = [];
  for (let at = start; ; at++) {
    let stop: number;
    if (text[at] === '"') {
      CELL.lastIndex = at;
      stop = at + CELL.exec(text)![0].length;
      if (stop > end || stop === at) return undefined;
      cells.push([at + 1, stop - 1]);
    } else {
      const next = text.indexOf(separator, at);
      stop = next < 0 || next > end ? end : next;
      cells.push([at, stop]);
    }
    if (stop >= end) return cells;
    if (text[stop] !== separator) return undefined;
    at = stop;
  }
}

/** What stands under a heading like `password`, as browsers and password managers write it: `name,url,username,password`. */
export function secretColumns(text: string, isSecret: (heading: string) => boolean): Span[] {
  const found: Span[] = [];
  let table: { separator: string; width: number; columns: number[] } | undefined;
  for (const line of linesOf(text)) {
    if (line[1] - line[0] > 10_000) { table = undefined; continue; }
    if (table) {
      const cells = cellsOf(text, line, table.separator);
      if (cells?.length === table.width) {
        for (const column of table.columns) {
          const [start, end] = cells[column]!;
          const value = text.slice(start, end);
          found.push([start + value.length - value.trimStart().length, end - value.length + value.trimEnd().length]);
        }
        continue;
      }
      table = undefined;
    }
    // A program writes no space after a comma. With one, it is a sentence: `enter your user name and password, and press …`.
    const separator = /[,;] /.test(text.slice(...line)) ? undefined : /[,;\t]/.exec(text.slice(...line))?.[0];
    const cells = separator && cellsOf(text, line, separator);
    if (!cells || cells.length < 2) continue;
    const headings = cells.map((cell) => text.slice(...cell).trim());
    if (!headings.every((h) => /^[A-Za-z][\w .-]{0,60}$/.test(h))) continue;
    const columns = headings.flatMap((h, i) => (isSecret(h) ? [i] : []));
    if (columns.length > 0) table = { separator: separator!, width: cells.length, columns };
  }
  return found;
}

/** Every value of a Kubernetes Secret, whatever its name is. */
export function kubernetesSecrets(text: string): Span[] {
  const found: Span[] = [];
  let start = 0;
  for (const end of [...[...text.matchAll(/^---[ \t]*$/gm)].map((m) => m.index), text.length]) {
    const part = text.slice(start, end);
    if (/^[ \t]*["']?kind["']?[ \t]*:[ \t]*["']?Secret["']?[ \t]*,?[ \t]*\r?$/m.test(part) || /"kind"\s*:\s*"Secret"/.test(part)) {
      for (const block of part.matchAll(/^([ \t]*)(?:data|stringData):[ \t]*\r?\n((?:\1[ \t]+[^\n]*(?:\n|$)|[ \t]*\r?\n)+)/gm)) {
        const from = start + block.index + block[0].length - block[2]!.length;
        for (const line of linesOf(text, from, from + block[2]!.length)) {
          const value = /^[ \t]*["']?[\w.-]+["']?[ \t]*:[ \t]*["']?([^\s"'|>][^\r\n"']*)/d.exec(text.slice(...line))?.indices?.[1];
          if (value) found.push([line[0] + value[0], line[0] + value[1]]);
        }
      }
      for (const block of part.matchAll(/"(?:data|stringData)"\s*:\s*\{([^{}]{1,100000})\}/dg)) {
        const [from] = block.indices![1]!;
        for (const value of block[1]!.matchAll(/:\s*"([^"]{1,20000})"/dg)) found.push([start + from + value.indices![1]![0], start + from + value.indices![1]![1]]);
      }
    }
    start = end;
  }
  return found;
}
