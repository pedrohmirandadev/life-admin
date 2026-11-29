// Banco Central do Brasil public data (SGS API): CDI and Selic rates for goal return estimates.
// Architect stub — house-builder implements per CONTRACTS.md "Rates v2".

import { first } from '../core/db.ts';
import type { Env } from '../env.ts';
import type { RateInfo } from '../../shared/types.ts';

/** Fetch fresh rates at most once a day (called by the hourly job). Never throws. */
export async function refreshRatesIfStale(env: Env, now: Date = new Date()): Promise<{ updated: boolean }> {
  void env; void now;
  return { updated: false };
}

export async function getRate(env: Env, key: RateInfo['key']): Promise<RateInfo | null> {
  return first<RateInfo>(env, 'SELECT key, value, date, source, fetched_at FROM rates WHERE key = ?', key);
}
