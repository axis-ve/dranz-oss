import test from 'node:test';
import assert from 'node:assert/strict';
import { fineFor } from '../src/fines.js';

test('nothing on or before the due date', () => {
  assert.equal(fineFor({ due: '2026-03-20', returned: '2026-03-20' }, '2026-04-01'), 0);
});

test('twenty pence a day after that', () => {
  assert.equal(fineFor({ due: '2026-03-20', returned: null }, '2026-03-25'), 100);
});

test('counting is not upset by the clocks changing', () => {
  assert.equal(fineFor({ due: '2026-03-28', returned: '2026-03-30' }, '2026-03-30'), 40);
});
