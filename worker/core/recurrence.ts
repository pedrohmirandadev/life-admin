// A small, tested subset of RFC 5545 RRULE, enough for this app:
//   FREQ=DAILY|WEEKLY|MONTHLY|YEARLY, INTERVAL, COUNT, UNTIL (YYYYMMDD),
//   BYMONTH (one month), BYMONTHDAY (list, negatives allowed), BYSETPOS=-1 (last match).
// Kept dependency-free on purpose. Rules are written so Apple Calendar reads them the same way.

import { parseDate, fmt, daysInMonth, addDays, isValidDate } from './dates.ts';

const MAX_ITER = 5000;

export type Freq = 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'YEARLY';

export interface RRule {
  freq: Freq;
  interval: number;
  count?: number;
  until?: string;
  byMonth?: number;
  byMonthDay?: number[];
  lastOnly?: boolean;
}

const FREQS: readonly Freq[] = ['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'];

function posInt(v: string, k: string): number {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1) throw new Error(`Bad ${k}`);
  return n;
}

export function parseRRule(rule: string): RRule {
  if (typeof rule !== 'string' || !rule.trim()) throw new Error('Empty RRULE');
  let freq: Freq | undefined;
  const out: Omit<RRule, 'freq'> = { interval: 1 };
  for (const part of rule.replace(/^RRULE:/, '').split(';')) {
    const [k, v] = part.split('=');
    if (!k || !v) throw new Error(`Bad RRULE part: ${part}`);
    switch (k) {
      case 'FREQ':
        if (!(FREQS as readonly string[]).includes(v)) throw new Error(`Unsupported FREQ ${v}`);
        freq = v as Freq;
        break;
      case 'INTERVAL': out.interval = posInt(v, k); break;
      case 'COUNT': out.count = posInt(v, k); break;
      case 'UNTIL': {
        const m = /^(\d{4})(\d{2})(\d{2})/.exec(v);
        if (!m) throw new Error('Bad UNTIL');
        out.until = `${m[1]}-${m[2]}-${m[3]}`;
        break;
      }
      case 'BYMONTH': {
        const n = posInt(v, k);
        if (n > 12) throw new Error('Bad BYMONTH');
        out.byMonth = n;
        break;
      }
      case 'BYMONTHDAY':
        out.byMonthDay = v.split(',').map((x) => {
          const n = Number(x);
          if (!Number.isInteger(n) || n === 0 || n < -31 || n > 31) throw new Error('Bad BYMONTHDAY');
          return n;
        });
        break;
      case 'BYSETPOS':
        if (v !== '-1') throw new Error('Only BYSETPOS=-1 is supported');
        out.lastOnly = true;
        break;
      default:
        throw new Error(`Unsupported RRULE part ${k}`);
    }
  }
  if (!freq) throw new Error('RRULE needs FREQ');
  return { freq, ...out };
}

function resolveDays(y: number, m: number, byMonthDay: number[], lastOnly?: boolean): number[] {
  const dim = daysInMonth(y, m);
  let days = byMonthDay.map((d) => (d < 0 ? dim + d + 1 : d)).filter((d) => d >= 1 && d <= dim);
  days = [...new Set(days)].sort((a, b) => a - b);
  if (lastOnly && days.length) days = [days[days.length - 1]!];
  return days;
}

/** Occurrence dates of a rule starting at dtstart, within [from, to] inclusive. */
export function expand(rule: string | RRule, dtstart: string, from: string, to: string): string[] {
  const r = typeof rule === 'string' ? parseRRule(rule) : rule;
  if (!isValidDate(dtstart)) throw new Error('Bad dtstart');
  const out: string[] = [];
  let produced = 0;
  const end = r.until && r.until < to ? r.until : to;
  const emit = (date: string): boolean => {
    if (date < dtstart) return true;
    if (date > end) return false;
    produced++;
    if (r.count && produced > r.count) return false;
    if (date >= from) out.push(date);
    return true;
  };

  const s = parseDate(dtstart);
  for (let i = 0; i < MAX_ITER; i++) {
    let candidates: string[];
    if (r.freq === 'DAILY') {
      candidates = [addDays(dtstart, i * r.interval)];
    } else if (r.freq === 'WEEKLY') {
      candidates = [addDays(dtstart, i * 7 * r.interval)];
    } else if (r.freq === 'MONTHLY') {
      const total = s.y * 12 + (s.m - 1) + i * r.interval;
      const y = Math.floor(total / 12), m = (total % 12) + 1;
      if (r.byMonth && r.byMonth !== m) continue;
      const days = r.byMonthDay ? resolveDays(y, m, r.byMonthDay, r.lastOnly) : (s.d <= daysInMonth(y, m) ? [s.d] : []);
      candidates = days.map((d) => fmt(y, m, d));
    } else {
      const y = s.y + i * r.interval;
      const m = r.byMonth || s.m;
      const days = r.byMonthDay ? resolveDays(y, m, r.byMonthDay, r.lastOnly) : (s.d <= daysInMonth(y, m) ? [s.d] : []);
      candidates = days.map((d) => fmt(y, m, d));
    }
    let keepGoing = true;
    for (const c of candidates) {
      if (!emit(c)) { keepGoing = false; break; }
    }
    if (!keepGoing) break;
    const last = candidates[candidates.length - 1];
    if (last !== undefined && last > end) break;
  }
  return out;
}

function range(a: number, b: number): number[] {
  const r: number[] = [];
  for (let i = a; i <= b; i++) r.push(i);
  return r;
}

/** RRULE for "every month on day D", falling back to the month's last day when D doesn't exist. */
export function monthlyOnDay(day: number, until?: string): string {
  if (!Number.isInteger(day) || day < 1 || day > 31) throw new Error('Day must be 1-31');
  const base = day <= 28
    ? `FREQ=MONTHLY;BYMONTHDAY=${day}`
    : `FREQ=MONTHLY;BYMONTHDAY=${range(28, day).join(',')};BYSETPOS=-1`;
  return until ? `${base};UNTIL=${until.replaceAll('-', '')}` : base;
}

/** RRULE for a yearly date; Feb 29 becomes "last day of February". */
export function yearlyOn(month: number, day: number): string {
  if (month === 2 && day === 29) return 'FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=-1';
  return `FREQ=YEARLY;BYMONTH=${month};BYMONTHDAY=${day}`;
}
