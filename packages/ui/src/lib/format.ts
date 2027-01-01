// The kit's words are English, so dates and money are too. Intl objects are slow to make: keep them.
const LOCALE = "en-US";
const cache = new Map<string, Intl.DateTimeFormat>();

function dateFormat(options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = JSON.stringify(options);
  const known = cache.get(key);
  if (known) return known;
  const made = new Intl.DateTimeFormat(LOCALE, options);
  cache.set(key, made);
  return made;
}

function format(iso: string, options: Intl.DateTimeFormatOptions): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : dateFormat(options).format(date);
}

/** "14:02", or "14:02:31" with seconds. Without a time zone it is the viewer's own. */
export function clockText(iso: string, opts: { timeZone?: string; seconds?: boolean } = {}): string {
  return format(iso, { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: opts.timeZone, ...(opts.seconds ? { second: "2-digit" } : {}) });
}

/** "Apr 9", or "Apr 9, 2030" with `year`. A plain date such as "2030-04-09" stays on that day everywhere. */
export function dayText(iso: string, timeZone?: string, opts?: { year?: boolean }): string {
  return format(iso, { month: "short", day: "numeric", ...(opts?.year ? { year: "numeric" } : {}), timeZone: /^\d{4}-\d{2}-\d{2}$/.test(iso) ? "UTC" : timeZone });
}

/** "Apr 9, 14:02" */
export function dayClockText(iso: string, timeZone?: string): string {
  return `${dayText(iso, timeZone)}, ${clockText(iso, { timeZone })}`;
}

const UNITS = [
  ["day", 86_400_000],
  ["hour", 3_600_000],
  ["minute", 60_000],
  ["second", 1_000],
] as const;

const num = (options?: Intl.NumberFormatOptions) => new Intl.NumberFormat(LOCALE, options);
const UNIT_FMTS = Object.fromEntries(UNITS.map(([unit]) => [unit, num({ style: "unit", unit, unitDisplay: "narrow" })])) as Record<(typeof UNITS)[number][0], Intl.NumberFormat>;
const INT_FMT = num();
const MONEY_FMT = num({ style: "currency", currency: "USD" });
const PRICE_FMT = num({ style: "currency", currency: "USD", maximumFractionDigits: 8 });

/** How long, in its largest whole unit: "42s", "14m", "3h", "2d". */
export function spanText(ms: number): string {
  const [unit, size] = UNITS.find(([, size]) => ms >= size) ?? UNITS[3];
  return UNIT_FMTS[unit].format(Math.max(0, Math.floor(ms / size)));
}

/** How long since then: "14m". Undefined for a time it cannot read, and as long as `now` is not known. */
export function sinceText(iso: string | undefined, now: number | undefined): string | undefined {
  const ms = (now ?? Number.NaN) - Date.parse(iso ?? "");
  return Number.isNaN(ms) ? undefined : spanText(ms);
}

/** "$1,240.50". A cost under a cent is not rounded to nothing. */
export function moneyText(usd: number): string {
  return usd > 0 && usd < 0.01 ? "under $0.01" : MONEY_FMT.format(usd);
}

/** A price, which is never rounded: "$0.165", "$2.00" */
export function priceText(usd: number): string {
  return PRICE_FMT.format(usd);
}

/** The same without empty cents, for a scale or a cap: "$0.0025", "$2.50", "$10" */
export function moneyTick(usd: number): string {
  return priceText(usd).replace(/\.00$/, "");
}

const COMPACT_FMT = num({ notation: "compact", maximumFractionDigits: 1 });

/** "940", "12.4K", "1.2M" */
export const compactText = (count: number): string => COMPACT_FMT.format(count);

/** "1,204" */
export const intText = (count: number): string => INT_FMT.format(count);

/** "1 turn", "1,204 turns" */
export function countText(count: number, one: string, many = `${one}s`): string {
  return `${INT_FMT.format(count)} ${count === 1 ? one : many}`;
}
