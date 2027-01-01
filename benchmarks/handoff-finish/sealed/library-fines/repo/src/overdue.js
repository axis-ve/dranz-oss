import { daysLate, fineFor } from './fines.js';
import { formatMoney } from './money.js';

export function table(headings, rows) {
  const all = [headings, ...rows].map((row) => row.map(String));
  const widths = headings.map((_, i) => Math.max(...all.map((row) => row[i].length)));
  return all.map((row) => row.map((cell, i) => cell.padEnd(widths[i])).join('  ').trimEnd()).join('\n');
}

export function overdueList(data, asOf) {
  const rows = data.loans
    .filter((loan) => !loan.returned && daysLate(loan, asOf) > 0)
    .sort((a, b) => daysLate(b, asOf) - daysLate(a, asOf))
    .map((loan) => {
      const member = data.members.find((m) => m.card === loan.card);
      const book = data.books.find((b) => b.id === loan.book);
      return [member?.name ?? loan.card, book?.title ?? loan.book, daysLate(loan, asOf), formatMoney(fineFor(loan, asOf))];
    });
  if (!rows.length) return 'Nothing is overdue.';
  return table(['Borrower', 'Book', 'Days late', 'Fine so far'], rows);
}
