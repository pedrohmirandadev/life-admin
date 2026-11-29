// Occurrence math for recurring bills, subscriptions and income. Pure.

import { addDays, daysInMonth, fmt, parseDate } from '../core/dates.ts';

export interface RecurSpec {
  /** Day of month (clamped to the month's last day). */
  day: number;
  /** 1 = monthly, 12 = yearly (the month comes from `start`). */
  interval: number;
  /** No occurrence before this date. */
  start: string;
}

/** Occurrence dates within [from, to], ascending. */
export function occurrencesBetween(spec: RecurSpec, from: string, to: string): string[] {
  const out: string[] = [];
  const a = parseDate(from), b = parseDate(to);
  const startMonth = parseDate(spec.start).m;
  for (let t = a.y * 12 + (a.m - 1); t <= b.y * 12 + (b.m - 1); t++) {
    const y = Math.floor(t / 12), m = (t % 12) + 1;
    if (spec.interval === 12 && m !== startMonth) continue;
    const date = fmt(y, m, Math.min(spec.day, daysInMonth(y, m)));
    if (date >= from && date <= to && date >= spec.start) out.push(date);
  }
  return out;
}

/** First occurrence on or after `from` (never before `start`). */
export function nextOccurrence(spec: RecurSpec, from: string): string | null {
  const lo = from > spec.start ? from : spec.start;
  return occurrencesBetween(spec, lo, addDays(lo, spec.interval === 12 ? 400 : 40))[0] ?? null;
}
