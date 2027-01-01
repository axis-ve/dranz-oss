import test from 'node:test';
import assert from 'node:assert/strict';
import { debtors } from '../src/debtors.js';

const club = { fees: { adult: 100, junior: 50 } };

test('lists people who owe, largest first, leaving out those who have gone', () => {
  const members = [
    { id: 1, name: 'Junior', category: 'junior' },
    { id: 2, name: 'Adult', category: 'adult' },
    { id: 3, name: 'Gone', category: 'adult', left: '2026-01-02' },
    { id: 4, name: 'Paid', category: 'adult' },
  ];
  const payments = [{ member: 4, date: '2026-01-05', amount: 100 }];
  const list = debtors({ club, members, payments }, '2026-02-01');
  assert.deepEqual(list.map((e) => e.member.name), ['Adult', 'Junior']);
});
