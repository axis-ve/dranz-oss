import { parseArgs } from './args.js';
import { today } from './dates.js';
import { formatEntry, makeEntry, word } from './entry.js';
import { appendEntries, readLog } from './log.js';
import { summarise } from './summary.js';

const USAGE = `usage:
  garden water <bed> <litres> [--date YYYY-MM-DD] [--note text]
  garden harvest <bed> <crop> <grams> [--date YYYY-MM-DD] [--note text]
  garden list [--bed name]
  garden summary
  garden import <file.csv>`;

export async function run(argv, { logFile, out, err }) {
  try {
    const [command, ...rest] = argv;
    const { words, options } = parseArgs(rest);
    const date = options.date ?? today();

    if (command === 'water') {
      const [bed, litres] = words;
      const entry = makeEntry({ date, kind: 'water', bed, litres, note: options.note });
      await appendEntries(logFile, [entry]);
      out(formatEntry(entry));
    } else if (command === 'harvest') {
      const [bed, crop, grams] = words;
      const entry = makeEntry({ date, kind: 'harvest', bed, crop, grams, note: options.note });
      await appendEntries(logFile, [entry]);
      out(formatEntry(entry));
    } else if (command === 'list') {
      let entries = await readLog(logFile);
      if (options.bed) entries = entries.filter((e) => e.bed === word(options.bed, 'bed'));
      entries.sort((a, b) => a.date.localeCompare(b.date));
      for (const entry of entries) out(formatEntry(entry));
    } else if (command === 'summary') {
      for (const { bed, litres, grams } of summarise(await readLog(logFile))) {
        out(`${bed.padEnd(12)} ${String(litres).padStart(6)} L ${String(grams).padStart(7)} g`);
      }
    } else if (command === 'import') {
      err('import is not written yet');
      return 1;
    } else {
      err(USAGE);
      return 1;
    }
    return 0;
  } catch (error) {
    err(error.message);
    return 1;
  }
}
