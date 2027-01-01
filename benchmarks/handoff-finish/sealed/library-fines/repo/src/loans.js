import { addDays } from './dates.js';
import { fineFor } from './fines.js';
import { formatMoney } from './money.js';
import { findMember } from './members.js';

export const LOAN_DAYS = 21;
export const LIMITS = { adult: 6, junior: 3 };

export function openLoan(data, bookId) {
  return data.loans.find((loan) => loan.book === bookId && !loan.returned);
}

export function lend(data, card, bookId, date) {
  const member = findMember(data, card);
  if (!data.books.some((book) => book.id === bookId)) throw new Error(`No book ${bookId}`);
  if (openLoan(data, bookId)) throw new Error(`${bookId} is already out`);
  const held = data.loans.filter((loan) => loan.card === card && !loan.returned).length;
  if (held >= LIMITS[member.type]) throw new Error(`${member.name} already has ${held} books`);
  const loan = { book: bookId, card, out: date, due: addDays(date, LOAN_DAYS), returned: null };
  data.loans.push(loan);
  return loan;
}

export function giveBack(data, bookId, date) {
  const loan = openLoan(data, bookId);
  if (!loan) throw new Error(`${bookId} is not on loan`);
  loan.returned = date;
  const pence = fineFor(loan, date);
  return { loan, fine: pence ? formatMoney(pence) : null };
}

export function renew(data, bookId, date) {
  const loan = openLoan(data, bookId);
  if (!loan) throw new Error(`${bookId} is not on loan`);
  if (loan.renewed) throw new Error(`${bookId} has already been renewed once`);
  if (date > loan.due) throw new Error(`${bookId} is overdue and cannot be renewed`);
  loan.due = addDays(loan.due, LOAN_DAYS);
  loan.renewed = true;
  return loan;
}
