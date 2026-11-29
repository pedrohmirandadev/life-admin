// Date helpers for the UI. Dates are "YYYY-MM-DD" strings; words are English (en-GB order).

const DATE_LOCALE = 'en-GB';

const toUtc = (iso: string): Date => {
  const [y, m, d] = iso.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d));
};

export function fmtDate(iso: string, opts: Intl.DateTimeFormatOptions = { weekday: 'short', day: 'numeric', month: 'short' }): string {
  return new Intl.DateTimeFormat(DATE_LOCALE, { ...opts, timeZone: 'UTC' }).format(toUtc(iso));
}

export function fmtMonth(key: string, long = false): string {
  return new Intl.DateTimeFormat(DATE_LOCALE, { month: long ? 'long' : 'short', year: 'numeric', timeZone: 'UTC' }).format(toUtc(`${key}-01`));
}

export function todayIn(tz: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}

export function addMonthKey(key: string, n: number): string {
  const [y, m] = key.split('-').map(Number) as [number, number];
  const t = y * 12 + (m - 1) + n;
  return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, '0')}`;
}

export function daysBetween(a: string, b: string): number {
  return Math.round((toUtc(b).getTime() - toUtc(a).getTime()) / 86400000);
}

export function relDay(iso: string, today: string): string {
  const n = daysBetween(today, iso);
  if (n === 0) return 'Today';
  if (n === 1) return 'Tomorrow';
  if (n > 1 && n < 7) return fmtDate(iso, { weekday: 'long' });
  return fmtDate(iso);
}

/** Month of the first deposit: this month if payday hasn't passed yet, otherwise next month. */
export function firstDepositMonth(today: string, payday = 5): string {
  return Number(today.slice(8, 10)) > payday ? addMonthKey(today.slice(0, 7), 1) : today.slice(0, 7);
}
