// Banco Central do Brasil public data (SGS API): CDI and Selic rates for goal return estimates.
// Only public series ids are requested; no personal data leaves the app. Rates are estimates, never guarantees.

import { all, first, run } from '../core/db.ts';
import { isValidDate } from '../core/dates.ts';
import type { Env } from '../env.ts';
import type { RateInfo } from '../../shared/types.ts';

const SERIES: { key: RateInfo['key']; id: number }[] = [
  { key: 'cdi_annual', id: 4389 },   // CDI, annualised base 252, % a.a.
  { key: 'selic_annual', id: 432 },  // Selic target, % a.a.
];
const DAY_MS = 24 * 60 * 60 * 1000;
const MANUAL_MIN_MS = 5 * 60 * 1000;
const RETRY_MS = 60 * 60 * 1000;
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
  if (Number(m[1]) === 0 && /^0*$/.test(frac)) return null; // a zero rate is a bad payload
  if (Number(intPart) > 1) return null; // above 100% a year is not a plausible CDI/Selic
  if (intPart === '1' && fracPart) return null;
  return fracPart ? `${intPart}.${fracPart}` : intPart;
}

/** "27/11/2026" -> "2026-11-27" */
export function parseSgsDate(v: unknown): string | null {
  const m = typeof v === 'string' ? /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(v) : null;
  const iso = m ? `${m[3]}-${m[2]}-${m[1]}` : null;
  return iso && isValidDate(iso) ? iso : null;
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
 * Attempts are recorded (table rate_attempts): after a failed attempt the job retries no sooner than 1 hour later,
 * and a forced refresh waits 5 minutes after any attempt, so a BCB outage never causes request storms.
 */
export async function refreshRatesIfStale(env: Env, now: Date = new Date(), fetchImpl: typeof fetch = fetch, force = false): Promise<{ updated: boolean }> {
  try {
    const attempt = await first<{ attempted_at: string; ok: number }>(env, "SELECT attempted_at, ok FROM rate_attempts WHERE id = 'main'");
    const sinceAttempt = attempt ? now.getTime() - Date.parse(attempt.attempted_at) : Infinity;
    if (force ? sinceAttempt < MANUAL_MIN_MS : attempt && !attempt.ok && sinceAttempt < RETRY_MS) return { updated: false };

    const stored = await all<{ key: string; fetched_at: string }>(env, 'SELECT key, fetched_at FROM rates');
    const age = (key: string): number => {
      const t = Date.parse(stored.find((r) => r.key === key)?.fetched_at ?? '');
      return Number.isFinite(t) ? now.getTime() - t : Infinity;
    };
    const due = force ? SERIES : SERIES.filter((s) => age(s.key) >= DAY_MS);
    if (due.length === 0) return { updated: false };
    const mark = (ok: boolean): Promise<unknown> => run(env,
      `INSERT INTO rate_attempts (id, attempted_at, ok) VALUES ('main', ?, ?)
       ON CONFLICT(id) DO UPDATE SET attempted_at = excluded.attempted_at, ok = excluded.ok`, now.toISOString(), ok ? 1 : 0);
    await mark(false); // recorded before the request, so even a crash cannot cause a retry storm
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
    await mark(results.every((x) => x.r));
    return { updated };
  } catch {
    return { updated: false };
  }
}

export async function getRate(env: Env, key: RateInfo['key']): Promise<RateInfo | null> {
  return first<RateInfo>(env, 'SELECT key, value, date, source, fetched_at FROM rates WHERE key = ?', key);
}
