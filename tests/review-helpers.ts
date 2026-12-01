// Shared fixtures for the review tests: an in-memory D1 with every migration, and small insert helpers.
import { createD1, applyMigrations, createR2, type LocalD1 } from '../scripts/shims.ts';
import { getSettings } from '../worker/core/db.ts';
import type { Env } from '../worker/env.ts';
import type { Settings } from '../shared/types.ts';

let seq = 0;
const id = (p: string): string => `${p}_${++seq}`;
const NOW = '2025-11-01T00:00:00.000Z';

export function makeEnv(): Env & { DB: LocalD1 } {
  const DB = createD1();
  applyMigrations(DB);
  return { DB, VAULT: createR2(), APP_PASSWORD: 'x', SESSION_SECRET: 'x'.repeat(40) } as Env & { DB: LocalD1 };
}

export async function settingsOf(env: Env, patch: Partial<Settings> = {}): Promise<Settings> {
  return { ...(await getSettings(env)), ...patch };
}

export function addBill(env: Env & { DB: LocalD1 }, b: {
  payee: string; amount: number; kind?: 'bill' | 'subscription' | 'income'; day?: number; every?: 1 | 12; start?: string;
  active?: number; pattern?: string | null; category?: string;
}): string {
  const bid = id('bill');
  const kind = b.kind ?? 'bill';
  env.DB.raw.prepare(
    `INSERT INTO recurring_bills (id, payee, amount_minor, currency, kind, day_of_month, interval_months, start_date, category_id, account_id, autopay, active, match_pattern, created_at, updated_at)
     VALUES (?, ?, ?, 'BRL', ?, ?, ?, ?, ?, NULL, 0, ?, ?, ?, ?)`)
    .run(bid, b.payee, b.amount, kind, b.day ?? 1, b.every ?? 1, b.start ?? '2024-01-01',
      b.category ?? (kind === 'income' ? 'cat_income' : kind === 'subscription' ? 'cat_subscriptions' : 'cat_utilities'),
      b.active ?? 1, b.pattern ?? null, NOW, NOW);
  return bid;
}

export function addTx(env: Env & { DB: LocalD1 }, t: { date: string; amount: number; payee?: string | null; category?: string; account?: string }): string {
  const tid = id('tx');
  env.DB.raw.prepare(
    `INSERT INTO transactions (id, date, amount_minor, currency, category_id, payee, note, linked_ref, created_at, account_id)
     VALUES (?, ?, ?, 'BRL', ?, ?, NULL, NULL, ?, ?)`)
    .run(tid, t.date, t.amount, t.category ?? (t.amount > 0 ? 'cat_income' : 'cat_other'), t.payee ?? null, NOW, t.account ?? 'acc_main');
  return tid;
}

export function addGoal(env: Env & { DB: LocalD1 }, g: {
  name?: string; target: number; start?: number; startMonth: string; targetMonth: string; status?: 'active' | 'reached' | 'paused'; rate?: string;
}): string {
  const gid = id('goal');
  env.DB.raw.prepare(
    `INSERT INTO savings_goals (id, name, target_minor, currency, start_month, target_month, start_minor, monthly_return, deposit_day, status, created_at, updated_at)
     VALUES (?, ?, ?, 'BRL', ?, ?, ?, ?, 5, ?, ?, ?)`)
    .run(gid, g.name ?? 'House fund', g.target, g.startMonth, g.targetMonth, g.start ?? 0, g.rate ?? '0', g.status ?? 'active', NOW, NOW);
  return gid;
}

export function contribute(env: Env & { DB: LocalD1 }, goalId: string, month: string, amount: number): void {
  env.DB.raw.prepare('INSERT INTO goal_contributions (id, goal_id, month, amount_minor, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(id('gc'), goalId, month, amount, NOW);
}
