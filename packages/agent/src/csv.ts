import Papa from "papaparse";

/** Reads a CSV file as a spreadsheet saves it. One object a row, by the names in the first line. Throws when it is no such list. */
export function fromCsv(text: string): Array<Record<string, string>> {
  const { data, errors, meta } = Papa.parse<Record<string, string>>(text.replace(/^\uFEFF/, ""), { header: true, skipEmptyLines: "greedy", transformHeader: (name) => name.trim() });
  if (errors.some((e) => e.type === "Quotes")) throw new Error("This file ends in the middle of a quoted text.");
  const names = meta.fields ?? [];
  // A row that is shorter or longer than the first line still has every name, and nothing else.
  return data.map((row) => Object.fromEntries(names.map((name) => [name, row[name] ?? ""])));
}

/**
 * Writes rows as a CSV file that a spreadsheet reads back, line breaks included. `columns` sets their order.
 * A text that starts like a formula gets a `'` in front, so that a spreadsheet does not run it.
 */
export function toCsv<Row extends object>(rows: readonly Row[], columns: ReadonlyArray<keyof Row & string> = Object.keys(rows[0] ?? {}) as Array<keyof Row & string>): string {
  return `${Papa.unparse({ fields: [...columns], data: rows.map((row) => columns.map((name) => row[name])) }, { escapeFormulae: /^[=+@\t\r]|^-(?!\d)/ })}\r\n`;
}
