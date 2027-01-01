const CLOCK = /^([01]\d|2[0-3]):([0-5]\d)$/;
const MOMENT = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}:\d{2})$/;

export function toMinutes(text) {
  const match = CLOCK.exec(text);
  if (!match) throw new Error(`bad time: ${text}`);
  return Number(match[1]) * 60 + Number(match[2]);
}

export function serviceFor(date) {
  const day = new Date(`${date}T00:00:00Z`).getUTCDay();
  if (day === 0) return 'sunday';
  if (day === 6) return 'saturday';
  return 'weekday';
}

export function addDays(date, count) {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + count);
  return d.toISOString().slice(0, 10);
}

// "2026-03-02T08:15" -> { date: "2026-03-02", minutes: 495 }, or null
export function parseMoment(text) {
  const match = MOMENT.exec(text ?? '');
  if (!match) return null;
  const date = `${match[1]}-${match[2]}-${match[3]}`;
  const parsed = new Date(`${date}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) return null;
  if (!CLOCK.test(match[4])) return null;
  return { date, minutes: toMinutes(match[4]) };
}

export function momentFromDate(when) {
  const pad = (n) => String(n).padStart(2, '0');
  return {
    date: `${when.getFullYear()}-${pad(when.getMonth() + 1)}-${pad(when.getDate())}`,
    minutes: when.getHours() * 60 + when.getMinutes(),
  };
}
