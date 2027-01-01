import type { Readable } from "node:stream";

/**
 * Calls back for each line of JSON a process prints, and skips lines that are something else.
 * Not node:readline, which also splits at U+2028 and U+2029: JSON may contain both unescaped.
 */
export function onJsonLine(stream: Readable, handle: (message: Record<string, unknown>) => void): void {
  let rest = "";
  const parse = (line: string) => {
    let message: unknown;
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }
    if (message !== null && typeof message === "object") handle(message as Record<string, unknown>);
  };
  stream.setEncoding("utf8");
  stream.on("data", (chunk: string) => {
    rest += chunk;
    if (!chunk.includes("\n")) return;
    const lines = rest.split("\n");
    rest = lines.pop() ?? "";
    lines.forEach(parse);
  });
  stream.on("end", () => parse(rest));
}
