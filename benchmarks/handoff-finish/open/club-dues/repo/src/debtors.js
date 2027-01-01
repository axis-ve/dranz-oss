import { balance } from './balance.js';

// Current members who still owe something for the year, largest debt first.
export function debtors({ club, members, payments }, asOf) {
  return members
    .filter((member) => !member.left || member.left > asOf)
    .map((member) => ({ member, owed: balance(member, club, payments, asOf) }))
    .filter((entry) => entry.owed > 0)
    .sort((a, b) => b.owed - a.owed || a.member.id - b.member.id);
}
