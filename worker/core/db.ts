// Thin typed helpers over the D1 binding (env.DB).
import type { Env, D1Result } from '../env.ts';
import type { Settings } from '../../shared/types.ts';

export const newId = (): string => crypto.randomUUID();
export const nowIso = (): string => new Date().toISOString();

export async function all<T = Record<string, unknown>>(env: Env, sql: string, ...params: unknown[]): Promise<T[]> {
  const r = await env.DB.prepare(sql).bind(...params).all<T>();
  return r.results || [];
}

export async function first<T = Record<string, unknown>>(env: Env, sql: string, ...params: unknown[]): Promise<T | null> {
  return (await env.DB.prepare(sql).bind(...params).first<T>()) || null;
}

export async function run(env: Env, sql: string, ...params: unknown[]): Promise<D1Result> {
  return env.DB.prepare(sql).bind(...params).run();
}

export const changes = (r: D1Result): number => r.meta?.changes ?? 0;

// ---- settings -----------------------------------------------------------------
export const DEFAULT_SETTINGS: Settings = {
  currency: 'BRL',
  locale: 'pt-BR',
  timezone: 'America/Sao_Paulo',
  privacyMode: true,
  monthlyIncomeMinor: null,
  lockAfterMinutes: 5,
  uiLanguage: 'en',
  allowanceCushionMinor: 0,
  reviewHour: 18,
  showAllowanceOnHome: true,
};

export async function getSettings(env: Env): Promise<Settings> {
  const rows = await all<{ key: string; value: string }>(env, 'SELECT key, value FROM settings');
  const s: Settings = { ...DEFAULT_SETTINGS };
  for (const r of rows) {
    try { (s as unknown as Record<string, unknown>)[r.key] = JSON.parse(r.value); } catch { /* ignore corrupt row */ }
  }
  return s;
}

export async function setSetting(env: Env, key: keyof Settings, value: unknown): Promise<void> {
  await run(env, 'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    key, JSON.stringify(value));
}
