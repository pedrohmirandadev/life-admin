// Shared finance queries: accounts with computed balances and bills with their next date.

import { all } from '../core/db.ts';
import { nextOccurrence, type RecurSpec } from './finance-recurring.ts';
import type { Env } from '../env.ts';
import type { Account, Bill } from '../../shared/types.ts';

export const MAIN_ACCOUNT = 'acc_main';

const ACCOUNT_SELECT = `
  SELECT a.id, a.name, a.type, a.institution, a.currency, a.anchor_balance_minor, a.anchor_date,
         a.card_closing_day, a.card_due_day, a.in_forecast, a.archived, a.updated_at,
         a.anchor_balance_minor + COALESCE((
           SELECT SUM(t.amount_minor) FROM transactions t
            WHERE t.account_id = a.id AND t.deleted_at IS NULL AND (a.anchor_date IS NULL OR t.date > a.anchor_date)), 0) AS balance_minor
    FROM accounts a`;

/** Accounts with balance = anchor + transactions dated after the anchor date. */
export async function listAccounts(env: Env, includeArchived = false): Promise<Account[]> {
  return all<Account>(env, `${ACCOUNT_SELECT} ${includeArchived ? '' : 'WHERE a.archived = 0'} ORDER BY a.archived, a.created_at, a.name`);
}

export async function getAccount(env: Env, id: string): Promise<Account | null> {
  return (await all<Account>(env, `${ACCOUNT_SELECT} WHERE a.id = ?`, id))[0] ?? null;
}

export const billSpec = (b: Pick<Bill, 'day_of_month' | 'interval_months' | 'start_date'>): RecurSpec =>
  ({ day: b.day_of_month, interval: b.interval_months, start: b.start_date });

/** Every bill/subscription/income with category name and `next_date` (on or after `today`). */
export async function listBills(env: Env, today: string): Promise<Bill[]> {
  const rows = await all<Bill>(env,
    `SELECT b.*, c.name AS category FROM recurring_bills b JOIN categories c ON c.id = b.category_id
      ORDER BY b.active DESC, b.day_of_month, b.payee`);
  return rows.map((b) => ({ ...b, next_date: nextOccurrence(billSpec(b), today) }));
}
