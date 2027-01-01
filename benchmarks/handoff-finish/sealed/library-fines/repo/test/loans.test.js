import test from 'node:test';
import assert from 'node:assert/strict';
import { lend, giveBack, renew } from '../src/loans.js';

const fresh = () => ({
  members: [{ card: 'V1', name: 'Test Reader', type: 'junior' }],
  books: ['A', 'B', 'C', 'D'].map((id) => ({ id, title: id })),
  loans: [],
});

test('a loan is due three weeks later', () => {
  assert.equal(lend(fresh(), 'V1', 'A', '2026-03-02').due, '2026-03-23');
});

test('a junior card stops at three books', () => {
  const data = fresh();
  for (const id of ['A', 'B', 'C']) lend(data, 'V1', id, '2026-03-02');
  assert.throws(() => lend(data, 'V1', 'D', '2026-03-02'), /already has 3/);
});

test('returning late reports the fine', () => {
  const data = fresh();
  lend(data, 'V1', 'A', '2026-03-02');
  assert.equal(giveBack(data, 'A', '2026-03-25').fine, '£0.40');
});

test('only one renewal', () => {
  const data = fresh();
  lend(data, 'V1', 'A', '2026-03-02');
  renew(data, 'A', '2026-03-10');
  assert.throws(() => renew(data, 'A', '2026-03-11'), /already been renewed/);
});
