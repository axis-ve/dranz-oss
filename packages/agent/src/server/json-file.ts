import fs from "node:fs";
import path from "node:path";
import writeFileAtomic from "write-file-atomic";

export interface JsonFile<T> {
  /** For `watch`. */
  readonly path: string;
  /** What the file holds now. Read again every time, because other programs may write to it. */
  read(): T;
  /**
   * Changes the file: `clinic.change((data) => { data.visits.push(visit); })`. It starts from what the file holds at that
   * moment, so fields you do not know and changes of other programs stay. When the function throws, nothing is saved.
   * Returns what the function returns. Do not make it async.
   */
  change<R>(edit: (data: T) => R): R;
}

/** Data of your own in one JSON file. `empty` is what it holds before the first change. */
export function jsonFile<T>(file: string, empty: T): JsonFile<T> {
  const at = path.resolve(file);
  const read = (): T => {
    let text: string;
    try {
      text = fs.readFileSync(at, "utf8");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return structuredClone(empty);
      throw err;
    }
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new Error(`${path.basename(at)} is not readable as JSON right now.`);
    }
  };
  return {
    path: at,
    read,
    change(edit) {
      const data = read();
      const result = edit(data);
      if (result instanceof Promise) throw new Error("change() takes a function that is not async. Await first, then change.");
      fs.mkdirSync(path.dirname(at), { recursive: true });
      // A new file is for this person alone. One that is there keeps the rights it has.
      writeFileAtomic.sync(at, `${JSON.stringify(data, null, 2)}\n`, fs.existsSync(at) ? undefined : { mode: 0o600 });
      return result;
    },
  };
}
