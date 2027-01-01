import { formatMoney } from './money.js';

export function membersTable(members) {
  return members
    .map((m) => `${String(m.id).padStart(4)}  ${m.name.padEnd(24)} ${m.category}${m.left ? ` (left ${m.left})` : ''}`)
    .join('\n');
}

export function owingTable(entries) {
  if (entries.length === 0) return 'Nobody owes anything.';
  const lines = entries.map(
    ({ member, owed }) => `${String(member.id).padStart(4)}  ${member.name.padEnd(24)} ${formatMoney(owed).padStart(9)}`,
  );
  const total = entries.reduce((sum, e) => sum + e.owed, 0);
  return [...lines, `${entries.length} owing, ${formatMoney(total)} in total`].join('\n');
}
