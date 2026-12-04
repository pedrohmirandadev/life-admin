// Date helpers for the UI. Dates are "YYYY-MM-DD" strings. Date words follow the UI language (v4):
// English → en-GB ("Tue 1 Dec"), Português → pt-BR ("ter., 1 de dez."). The app shell calls setDateLanguage()
// whenever settings.uiLanguage changes; every helper also takes an explicit `lang` (default: that language).
import type { UiLanguage } from '../shared/types.ts';
import { translate } from './i18n/index.ts';

let currentLang: UiLanguage = 'en';

/** Called by the app shell with settings.uiLanguage (anything but 'pt-BR' → English). */
export function setDateLanguage(lang: UiLanguage | null | undefined): void {
  currentLang = lang === 'pt-BR' ? 'pt-BR' : 'en';
}

export const dateLanguage = (): UiLanguage => currentLang;

/** Intl locale for date words in a UI language. */
export const dateLocale = (lang: UiLanguage = currentLang): string => (lang === 'pt-BR' ? 'pt-BR' : 'en-GB');

const toUtc = (iso: string): Date => {
  const [y, m, d] = iso.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d));
};

export function fmtDate(iso: string, opts: Intl.DateTimeFormatOptions = { weekday: 'short', day: 'numeric', month: 'short' }, lang: UiLanguage = currentLang): string {
  return new Intl.DateTimeFormat(dateLocale(lang), { ...opts, timeZone: 'UTC' }).format(toUtc(iso));
}

export function fmtMonth(key: string, long = false, lang: UiLanguage = currentLang): string {
  return new Intl.DateTimeFormat(dateLocale(lang), { month: long ? 'long' : 'short', year: 'numeric', timeZone: 'UTC' }).format(toUtc(`${key}-01`));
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

export function relDay(iso: string, today: string, lang: UiLanguage = currentLang): string {
  const n = daysBetween(today, iso);
  if (n === 0) return translate(lang, 'common.today');
  if (n === 1) return translate(lang, 'common.tomorrow');
  if (n > 1 && n < 7) return fmtDate(iso, { weekday: 'long' }, lang);
  return fmtDate(iso, undefined, lang);
}

/** "Today", "Tomorrow", "Yesterday", "3 days ago", "In 5 days", "In 3 weeks", "In 4 months" in the UI language. */
export function whenFromNow(iso: string, today: string, lang: UiLanguage = currentLang): string {
  const n = daysBetween(today, iso);
  if (n === 0) return translate(lang, 'common.today');
  if (n === 1) return translate(lang, 'common.tomorrow');
  if (n === -1) return translate(lang, 'common.yesterday');
  if (n < 0) return translate(lang, 'common.when.days_ago', { count: -n });
  if (n < 14) return translate(lang, 'common.when.in_days', { count: n });
  if (n < 60) return translate(lang, 'common.when.in_weeks', { count: Math.round(n / 7) });
  return translate(lang, 'common.when.in_months', { count: Math.round(n / 30) });
}

/** Month of the first deposit: this month if payday hasn't passed yet, otherwise next month. */
export function firstDepositMonth(today: string, payday = 5): string {
  return Number(today.slice(8, 10)) > payday ? addMonthKey(today.slice(0, 7), 1) : today.slice(0, 7);
}
