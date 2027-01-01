import { appendFile, readFile } from 'node:fs/promises';
import { formatEntry, parseEntry } from './entry.js';

async function readText(file) {
  try {
    return await readFile(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return '';
    throw error;
  }
}

export async function readLog(file) {
  const text = await readText(file);
  return text.split(/\r?\n/).filter((line) => line.trim()).map(parseEntry);
}

export async function appendEntries(file, entries) {
  if (!entries.length) return;
  const text = await readText(file);
  const gap = text && !text.endsWith('\n') ? '\n' : '';
  await appendFile(file, gap + entries.map((entry) => `${formatEntry(entry)}\n`).join(''));
}
