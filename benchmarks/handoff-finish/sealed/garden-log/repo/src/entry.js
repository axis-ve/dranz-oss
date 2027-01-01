import { isDate } from './dates.js';

const WORD = /^[\p{L}\p{N}-]+$/u;

export function word(text, what) {
  const value = String(text ?? '').trim().toLowerCase().normalize('NFC');
  if (!WORD.test(value)) throw new Error(`${what} must be one word (letters, digits, -): "${text ?? ''}"`);
  return value;
}

export function amount(text, what) {
  const value = Number(text);
  if (!Number.isFinite(value) || value <= 0) throw new Error(`${what} must be a number above zero: "${text ?? ''}"`);
  return Math.round(value * 100) / 100;
}

export function makeEntry({ date, kind, bed, crop, litres, grams, note }) {
  if (!isDate(date)) throw new Error(`not a date: "${date}"`);
  const entry = { date, kind, bed: word(bed, 'bed') };
  if (kind === 'water') entry.litres = amount(litres, 'litres');
  else if (kind === 'harvest') {
    entry.crop = word(crop, 'crop');
    entry.grams = amount(grams, 'grams');
  } else throw new Error(`unknown kind: ${kind}`);
  if (note) entry.note = String(note).replace(/\s+/g, ' ').trim();
  return entry;
}

export function formatEntry(entry) {
  const { date, kind, note, ...fields } = entry;
  const parts = [date, kind, ...Object.entries(fields).map(([key, value]) => `${key}=${value}`)];
  if (note) parts.push(`note=${JSON.stringify(note)}`);
  return parts.join(' ');
}

export function parseEntry(line) {
  const match = /^(\S+) (water|harvest) (.*)$/.exec(line);
  if (!match) throw new Error(`cannot read log line: ${line}`);
  const [, date, kind, rest] = match;
  const pair = /(\w+)=("(?:[^"\\]|\\.)*"|\S+)/g;
  if (rest.replace(pair, '').trim()) throw new Error(`cannot read log line: ${line}`);
  const fields = {};
  for (const [, key, value] of rest.matchAll(pair)) {
    fields[key] = value.startsWith('"') ? JSON.parse(value) : value;
  }
  return makeEntry({ date, kind, ...fields });
}
