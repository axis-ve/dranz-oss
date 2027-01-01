#!/usr/bin/env node
import { fileURLToPath } from 'node:url';
import { loadClub, savePayments } from '../src/store.js';
import { debtors } from '../src/debtors.js';
import { parseAmount, formatMoney } from '../src/money.js';
import { membersTable, owingTable } from '../src/report.js';
import { parseArgs } from '../src/args.js';

function main(argv) {
  const { command, rest, options } = parseArgs(argv);
  const dir = options.data ?? fileURLToPath(new URL('../data', import.meta.url));
  const asOf = options['as-of'] ?? new Date().toISOString().slice(0, 10);
  const data = loadClub(dir);

  if (command === 'members') {
    console.log(membersTable(data.members));
  } else if (command === 'owing') {
    console.log(owingTable(debtors(data, asOf)));
  } else if (command === 'pay') {
    const [id, text] = rest;
    const member = data.members.find((m) => m.id === Number(id));
    if (!member) throw new Error(`no member number ${id}`);
    const amount = parseAmount(text);
    data.payments.push({ member: member.id, date: asOf, amount, method: options.method ?? 'bank' });
    savePayments(dir, data.payments);
    console.log(`Recorded ${formatMoney(amount)} from ${member.name}`);
  } else {
    console.log('usage: dues members | owing | pay <member-number> <amount>');
    process.exitCode = command ? 1 : 0;
  }
}

try {
  main(process.argv.slice(2));
} catch (error) {
  console.error(`dues: ${error.message}`);
  process.exitCode = 1;
}
