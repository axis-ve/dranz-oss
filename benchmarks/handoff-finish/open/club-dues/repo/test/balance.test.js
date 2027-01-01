import test from 'node:test';
import assert from 'node:assert/strict';
import { balance } from '../src/balance.js';
import { parseAmount, formatMoney } from '../src/money.js';

const club = { fees: { adult: 18000 } };
const member = { id: 1, name: 'A', category: 'adult' };

test('only payments from this year, up to the day, count', () => {
  const payments = [
    { member: 1, date: '2025-12-30', amount: 5000 },
    { member: 1, date: '2026-01-04', amount: 3000 },
    { member: 1, date: '2026-05-01', amount: 2000 },
  ];
  assert.equal(balance(member, club, payments, '2026-03-01'), 15000);
});

test('amounts are read and written in cents', () => {
  assert.equal(parseAmount('75,5'), 7550);
  assert.equal(parseAmount('€180'), 18000);
  assert.equal(formatMoney(7550), '€75.50');
  assert.throws(() => parseAmount('12.345'));
});
