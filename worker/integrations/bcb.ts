// Banco Central do Brasil public data (SGS API): CDI and Selic rates for goal return estimates.
// Only public series ids are requested; no personal data leaves the app. Rates are estimates, never guarantees.

import { all, first, run } from '../core/db.ts';
import type { Env } from '../env.ts';
import type { RateInfo } from '../../shared/types.ts';

const SERIES: { key: RateInfo['key']; id: number }[] = [
  { key: 'cdi_annual', id: 4389 },   // CDI, annualised base 252, % a.a.
  { key: 'selic_annual', id: 432 },  // Selic target, % a.a.
];
const DAY_MS = 24 * 60 * 60 * 1000;
const MANUAL_MIN_MS = 5 * 60 * 1000;
const TIMEOUT_MS = 10_000;

/** "14,90" or "14.90" (percent) -> "0.149" (decimal fraction). Pure string math, no floats. Null when not a sane percentage. */
export function parseSgsValue(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const m = /^(\d{1,3})(?:[.,](\d{1,8}))?$/.exec(v.trim());
  if (!m) return null;
  const frac = m[2] ?? '';
  const decimals = frac.length + 2;
  const digits = (m[1]! + frac).padStart(decimals + 1, '0');
  const intPart = digits.slice(0, -decimals).replace(/^0+(?=\d)/, '');
  const fracPart = digits.slice(-decimals).replace(/0+$/, '');
  if (Number(intPart) > 1) return null; // above 100% a year is not a plausible CDI/Selic
  if (intPart === '1' && fracPart) return null;
  return fracPart ? `${intPart}.${fracPart}` : intPart;
}

/** "27/11/2026" -> "2026-11-27" */
function parseSgsDate(v: unknown): string | null {
  const m = typeof v === 'string' ? /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(v) : null;
  return m ? `${m[3]}-${m[2]}-${m[1]}` : null;
}

async function fetchSeries(id: number, fetchImpl: typeof fetch): Promise<{ value: string; date: string } | null> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  try {
    const res = await fetchImpl(`https://api.bcb.gov.br/dados/serie/bcdata.sgs.${id}/dados/ultimos/1?formato=json`, {
      signal: ctl.signal, headers: { accept: 'application/json' },
    });
    if (!res.ok) return null;
    const body: unknown = await res.json();
    const row = Array.isArray(body) ? (body[0] as { data?: unknown; valor?: unknown } | undefined) : undefined;
    const value = parseSgsValue(row?.valor);
    const date = parseSgsDate(row?.data);
    return value && date ? { value, date } : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Fetch fresh rates at most once a day per series (called by the hourly job). Never throws.
 * `force` (manual refresh) still waits 5 minutes between fetches.
 */
export async function refreshRatesIfStale(env: Env, now: Date = new Date(), fetchImpl: typeof fetch = fetch, force = false): Promise<{ updated: boolean }> {
  try {
    const stored = await all<{ key: string; fetched_at: string }>(env, 'SELECT key, fetched_at FROM rates');
    const age = (key: string): number => {
      const t = Date.parse(stored.find((r) => r.key === key)?.fetched_at ?? '');
      return Number.isFinite(t) ? now.getTime() - t : Infinity;
    };
    const due = SERIES.filter((s) => age(s.key) >= (force ? MANUAL_MIN_MS : DAY_MS));
    if (due.length === 0) return { updated: false };
    const results = await Promise.all(due.map(async (s) => ({ s, r: await fetchSeries(s.id, fetchImpl) })));
    let updated = false;
    for (const { s, r } of results) {
      if (!r) continue;
      await run(env,
        `INSERT INTO rates (key, value, date, source, fetched_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, date = excluded.date, source = excluded.source, fetched_at = excluded.fetched_at`,
        s.key, r.value, r.date, `bcb-sgs-${s.id}`, now.toISOString());
      updated = true;
    }
    return { updated };
  } catch {
    return { updated: false };
  }
}

export async function getRate(env: Env, key: RateInfo['key']): Promise<RateInfo | null> {
  return first<RateInfo>(env, 'SELECT key, value, date, source, fetched_at FROM rates WHERE key = ?', key);
}
