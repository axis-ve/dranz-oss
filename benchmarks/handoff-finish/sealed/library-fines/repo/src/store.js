import { readFileSync, writeFileSync, renameSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export function dataPath() {
  return process.env.LIBRARY_DATA ?? fileURLToPath(new URL('../data/library.json', import.meta.url));
}

export function load(file) {
  const data = JSON.parse(readFileSync(file, 'utf8'));
  return { members: data.members ?? [], books: data.books ?? [], loans: data.loans ?? [] };
}

export function save(file, data) {
  const temp = `${file}.tmp`;
  writeFileSync(temp, `${JSON.stringify(data, null, 2)}\n`);
  renameSync(temp, file);
}
