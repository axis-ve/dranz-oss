import { daysBetween } from './dates.js';

export const DAILY_RATE = 20; // pence

export function daysLate(loan, asOf) {
  return Math.max(0, daysBetween(loan.due, loan.returned || asOf));
}

export function fineFor(loan, asOf) {
  return daysLate(loan, asOf) * DAILY_RATE;
}
