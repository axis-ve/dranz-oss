import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatEntry, makeEntry, parseEntry } from '../src/entry.js';
import { parseCsv } from '../src/csv.js';

test('a line survives the round trip', () => {
  const entry = makeEntry({ date: '2026-05-04', kind: 'harvest', bed: 'South', crop: 'tomatoes', grams: '450', note: 'say "cheese"' });
  assert.deepEqual(parseEntry(formatEntry(entry)), entry);
});

test('refuses nonsense', () => {
  assert.throws(() => makeEntry({ date: '2026-02-30', kind: 'water', bed: 'north', litres: 1 }));
  assert.throws(() => makeEntry({ date: '2026-02-03', kind: 'water', bed: 'north', litres: 'ten' }));
});

test('csv with a quoted comma', () => {
  assert.deepEqual(parseCsv('a,b\r\n1,"two, three"\r\n'), [['a', 'b'], ['1', 'two, three']]);
});
