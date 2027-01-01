const DAY = 86_400_000;

export function dayNumber(iso) {
  const [y, m, d] = String(iso).split('-').map(Number);
  return Date.UTC(y, m - 1, d) / DAY;
}

export function isoDay(number) {
  return new Date(number * DAY).toISOString().slice(0, 10);
}

export function addDays(iso, days) {
  return isoDay(dayNumber(iso) + days);
}

export function daysBetween(from, to) {
  return dayNumber(to) - dayNumber(from);
}

export function today() {
  const now = new Date();
  return isoDay(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) / DAY);
}
