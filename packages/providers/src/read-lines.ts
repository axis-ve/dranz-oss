import fs from "node:fs";
import { StringDecoder } from "node:string_decoder";
import { promisify } from "node:util";

const CHUNK_BYTES = 256 * 1024;
/** A larger file is not read to its end only to say how many lines it has. */
const MAX_COUNTED_BYTES = 64 * 1024 * 1024;
const NEWLINE = 10;
const readChunk = promisify(fs.read);

export interface FileLines {
  text: string;
  /** The last line in `text`. */
  endLine: number;
  /** Left out for a very large file whose end was not reached. */
  totalLines?: number;
  truncated: boolean;
}

/**
 * Reads lines `from` to `to` of an open file, at most `maxBytes` of them, and never holds more than that and one chunk.
 * `readline` splits lines too, but keeps a whole line in memory, and a file can be one line of gigabytes.
 */
export async function readFileLines(fd: number, opts: { from: number; to: number; maxBytes: number; signal?: AbortSignal }): Promise<FileLines> {
  const { from, to, maxBytes } = opts;
  const countAll = fs.fstatSync(fd).size <= MAX_COUNTED_BYTES;
  const chunk = Buffer.allocUnsafe(CHUNK_BYTES);
  const kept: Buffer[] = [];
  let room = maxBytes, cut = false, line = 1, atEnd = false;
  while (line <= to || countAll) {
    opts.signal?.throwIfAborted();
    const { bytesRead } = await readChunk(fd, chunk, 0, CHUNK_BYTES, null);
    if (bytesRead === 0) { atEnd = true; break; }
    const part = chunk.subarray(0, bytesRead);
    for (let at = 0; at < bytesRead; ) {
      const newline = part.indexOf(NEWLINE, at);
      const next = newline < 0 ? bytesRead : newline + 1;
      if (line >= from && line <= to) {
        const wanted = part.subarray(at, next);
        if (wanted.length > room) cut = true;
        if (room > 0) kept.push(Buffer.from(wanted.subarray(0, room)));
        room = Math.max(0, room - wanted.length);
      }
      if (newline >= 0) line++;
      at = next;
    }
  }
  const decoder = new StringDecoder("utf8");
  let text = kept.map((part) => decoder.write(part)).join("");
  let endLine = Math.min(to, line);
  if (cut) {
    // Ends with the last whole line, so the next part can start on the one after it. A single longer line is cut.
    const whole = text.lastIndexOf("\n");
    if (whole >= 0) text = text.slice(0, whole).replace(/\r$/, "");
    endLine = from + text.split("\n").length - 1;
  } else {
    text += decoder.end();
    if (line > to) text = text.replace(/\r?\n$/, "");
  }
  return { text: text.replaceAll("\r\n", "\n"), endLine, ...(atEnd ? { totalLines: line } : {}), truncated: cut || !atEnd || endLine < line };
}
