// Finance: transactions, categories, monthly summary, recurring bills & subscriptions.

import { json, readJson, str, int, oneOf, bool, badRequest, notFound, type Body } from '../core/http.ts';
import { all, first, run, changes, newId, nowIso } from '../core/db.ts';
import { isValidDate, isValidMonth, todayIn, daysInMonth, addDays } from '../core/dates.ts';
import { monthlyOnDay } from '../core/recurrence.ts';
import { makeItem, nineAm, type TimedItemProvider } from '../core/timed-items.ts';
import type { Router } from '../core/router.ts';
import type { Env } from '../env.ts';
import type { NudgeProvider } from '../core/nudges.ts';
import type { Bill, BudgetStatus, Category, FinanceSummary, Forecast, Settings, Transaction } from '../../shared/types.ts';

interface BillInput {
  payee: string;
  amountMinor: number;
  kind: Bill['kind'];
  day: number;
  startDate: string;
  categoryId: string;
  autopay: boolean;
}

function parseBill(b: Body, settings: Settings): BillInput {
  const startDate = str(b, 'start_date', { required: false, max: 10 }) || todayIn(settings.timezone);
  if (!isValidDate(startDate)) throw badRequest('start_date must be YYYY-MM-DD');
  const kind = oneOf(b, 'kind', ['bill', 'subscription'] as const);
  return {
    payee: str(b, 'payee', { max: 120 }),
    amountMinor: int(b, 'amount_minor', { min: 1 }),
    kind,
    day: int(b, 'day_of_month', { min: 1, max: 31 }),
    startDate,
    categoryId: str(b, 'category_id', { required: false, max: 64 }) || (kind === 'subscription' ? 'cat_subscriptions' : 'cat_utilities'),
    autopay: bool(b, 'autopay', false),
  };
}

const billToBody = (e: Bill): Body => ({
  payee: e.payee, amount_minor: e.amount_minor, kind: e.kind, day_of_month: e.day_of_month,
  start_date: e.start_date, category_id: e.category_id, autopay: !!e.autopay,
});

async function listBills(env: Env): Promise<Bill[]> {
  return all<Bill>(env,
    `SELECT b.*, c.name AS category FROM recurring_bills b JOIN categories c ON c.id = b.category_id
      ORDER BY b.active DESC, b.day_of_month, b.payee`);
}

interface NewTx {
  date: string;
  amountMinor: number;
  categoryId: string;
  payee?: string | null;
  note?: string | null;
  linkedRef?: string | null;
}

export async function insertTransaction(env: Env, settings: Settings, tx: NewTx): Promise<Transaction> {
  if (!isValidDate(tx.date)) throw badRequest('date must be YYYY-MM-DD');
  if (tx.amountMinor === 0) throw badRequest('amount_minor cannot be zero');
  if (!(await first(env, 'SELECT id FROM categories WHERE id = ?', tx.categoryId))) throw badRequest('Unknown category_id');
  const id = newId();
  await run(env,
    `INSERT INTO transactions (id, date, amount_minor, currency, category_id, payee, note, linked_ref, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id, tx.date, tx.amountMinor, settings.currency, tx.categoryId, tx.payee || null, tx.note || null, tx.linkedRef || null, nowIso());
  return (await first<Transaction>(env, 'SELECT * FROM transactions WHERE id = ?', id))!;
}

/**
 * FinanceApi.recordExpense — used by gifts. Idempotent on linkedRef: calling it twice
 * for the same idea returns the first transaction instead of charging again.
 */
export async function recordExpense(env: Env, settings: Settings, input: {
  amountMinor: number; categoryName: string; date: string; note?: string; linkedRef: string;
}): Promise<Transaction> {
  if (!input.linkedRef) throw new Error('linkedRef is required');
  const existing = await first<Transaction>(env, 'SELECT * FROM transactions WHERE linked_ref = ?', input.linkedRef);
  if (existing) return existing;
  const cat = (await first<{ id: string }>(env, 'SELECT id FROM categories WHERE name = ?', input.categoryName))
    ?? { id: 'cat_other' };
  return insertTransaction(env, settings, {
    date: input.date, amountMinor: -Math.abs(input.amountMinor), categoryId: cat.id, note: input.note ?? null, linkedRef: input.linkedRef,
  });
}

export function register(router: Router): void {
  router.get('/api/categories', async ({ env }) =>
    json({ categories: await all<Category>(env, 'SELECT id, name, kind FROM categories ORDER BY kind, name') }));

  router.get('/api/transactions', async ({ env, url, settings }) => {
    const month = url.searchParams.get('month') || todayIn(settings.timezone).slice(0, 7);
    if (!isValidMonth(month)) throw badRequest('month must be YYYY-MM');
    const rows = await all<Transaction>(env,
      `SELECT t.id, t.date, t.amount_minor, t.currency, t.category_id, c.name AS category, t.payee, t.note, t.linked_ref
         FROM transactions t JOIN categories c ON c.id = t.category_id
        WHERE t.deleted_at IS NULL AND substr(t.date, 1, 7) = ?
        ORDER BY t.date DESC, t.created_at DESC`, month);
    return json({ month, transactions: rows });
  });

  router.post('/api/transactions', async ({ request, env, settings }) => {
    const b = await readJson(request);
    const tx = await insertTransaction(env, settings, {
      date: str(b, 'date', { max: 10 }),
      amountMinor: int(b, 'amount_minor'),
      categoryId: str(b, 'category_id', { max: 64 }),
      payee: str(b, 'payee', { required: false, max: 120 }),
      note: str(b, 'note', { required: false, max: 500 }),
    });
    return json({ transaction: tx }, 201);
  });

  router.delete('/api/transactions/:id', async ({ env, params }) => {
    const r = await run(env, 'UPDATE transactions SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL', nowIso(), params.id);
    if (!changes(r)) throw notFound('Transaction not found');
    return json({ ok: true });
  });

  router.get('/api/finance/summary', async ({ env, url, settings }) => {
    const month = url.searchParams.get('month') || todayIn(settings.timezone).slice(0, 7);
    if (!isValidMonth(month)) throw badRequest('month must be YYYY-MM');
    const byCat = await all<FinanceSummary['by_category'][number]>(env,
      `SELECT c.name AS category, c.kind, SUM(t.amount_minor) AS total_minor, COUNT(*) AS count
         FROM transactions t JOIN categories c ON c.id = t.category_id
        WHERE t.deleted_at IS NULL AND substr(t.date, 1, 7) = ?
        GROUP BY c.id ORDER BY total_minor ASC`, month);
    let income = 0, expenses = 0, savings = 0;
    for (const r of byCat) {
      if (r.kind === 'income') income += r.total_minor;
      else if (r.kind === 'transfer') savings += r.total_minor;
      else expenses += r.total_minor;
    }
    const bills = (await listBills(env)).filter((b) => b.active);
    const subs = bills.filter((b) => b.kind === 'subscription').reduce((s, b) => s + b.amount_minor, 0);
    const summary: FinanceSummary = {
      month, income_minor: income, expenses_minor: expenses, savings_minor: savings,
      net_minor: income + expenses + savings, by_category: byCat,
      monthly_bills_minor: bills.reduce((s, b) => s + b.amount_minor, 0),
      subscriptions_month_minor: subs, subscriptions_year_minor: subs * 12,
    };
    return json(summary);
  });

  router.get('/api/bills', async ({ env }) => json({ bills: await listBills(env) }));

  router.post('/api/bills', async ({ request, env, settings }) => {
    const bill = parseBill(await readJson(request), settings);
    const id = newId(), now = nowIso();
    await run(env,
      `INSERT INTO recurring_bills (id, payee, amount_minor, currency, kind, day_of_month, start_date, category_id, autopay, active, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
      id, bill.payee, bill.amountMinor, settings.currency, bill.kind, bill.day, bill.startDate, bill.categoryId, bill.autopay ? 1 : 0, now, now);
    return json({ bill: await first<Bill>(env, 'SELECT * FROM recurring_bills WHERE id = ?', id) }, 201);
  });

  router.put('/api/bills/:id', async ({ request, env, params, settings }) => {
    const existing = await first<Bill>(env, 'SELECT * FROM recurring_bills WHERE id = ?', params.id);
    if (!existing) throw notFound('Bill not found');
    const b = await readJson(request);
    const bill = parseBill({ ...billToBody(existing), ...b }, settings);
    const active = bool(b, 'active', !!existing.active);
    await run(env,
      `UPDATE recurring_bills SET payee = ?, amount_minor = ?, kind = ?, day_of_month = ?, start_date = ?, category_id = ?,
              autopay = ?, active = ?, updated_at = ? WHERE id = ?`,
      bill.payee, bill.amountMinor, bill.kind, bill.day, bill.startDate, bill.categoryId, bill.autopay ? 1 : 0, active ? 1 : 0, nowIso(), params.id);
    return json({ bill: await first<Bill>(env, 'SELECT * FROM recurring_bills WHERE id = ?', params.id) });
  });

  router.delete('/api/bills/:id', async ({ env, params }) => {
    if (!changes(await run(env, 'DELETE FROM recurring_bills WHERE id = ?', params.id))) throw notFound('Bill not found');
    return json({ ok: true });
  });
}

/** First date >= start whose day is `day` (clamped to the month's end). */
function firstOnOrAfter(start: string, day: number): string {
  const [y, m] = start.split('-').map(Number) as [number, number];
  for (let i = 0; i < 2; i++) {
    const total = y * 12 + (m - 1) + i;
    const yy = Math.floor(total / 12), mm = (total % 12) + 1;
    const d = `${yy}-${String(mm).padStart(2, '0')}-${String(Math.min(day, daysInMonth(yy, mm))).padStart(2, '0')}`;
    if (d >= start) return d;
  }
  return start;
}

export const provider: TimedItemProvider = {
  module: 'finance',
  async listTimedItems(env, settings) {
    const bills = await all<Bill>(env, 'SELECT * FROM recurring_bills WHERE active = 1');
    return bills.map((b) => {
      const isSub = b.kind === 'subscription';
      return makeItem({
        module: 'finance', entityId: b.id, kind: isSub ? 'subscription_renewal' : 'bill_due',
        title: isSub ? `Renews: ${b.payee}` : `Bill due: ${b.payee}`,
        notes: settings.privacyMode ? null : `Amount: ${(b.amount_minor / 100).toFixed(2)} ${b.currency}`,
        date: firstOnOrAfter(b.start_date, b.day_of_month), tz: settings.timezone,
        recurrence: monthlyOnDay(b.day_of_month), alertsMinutesBefore: [nineAm(isSub ? 7 : 3)], updatedAt: b.updated_at,
      });
    });
  },
};

// ---- v2 contract (CONTRACTS.md "FinanceApi v2"). Architect stubs; finance-builder implements. ----

/** Finance nudges: subscription suggestions, price increases, renewals, budgets, low balance. */
export const nudgeProvider: NudgeProvider = {
  module: 'finance',
  async listNudges() { return []; },
};

/** Day-by-day balance for the next `days` days, starting from today's balance of in-forecast accounts. */
export async function buildForecast(env: Env, settings: Settings, days = 30): Promise<Forecast> {
  const from = todayIn(settings.timezone);
  const to = addDays(from, days - 1);
  void env;
  return { from, to, start_balance_minor: 0, accounts: [], days: [], lowest: { date: from, balance_minor: 0 }, end_balance_minor: 0, stale_accounts: [] };
}

/** Budget status for every budget in a month (YYYY-MM). */
export async function budgetStatuses(env: Env, settings: Settings, month: string): Promise<BudgetStatus[]> {
  void env; void settings; void month;
  return [];
}

/** Best category for a payee: learned rule, then built-in keywords, then Other/Income. */
export async function guessCategory(env: Env, payee: string, amountMinor: number): Promise<string> {
  void env; void payee;
  return amountMinor > 0 ? 'cat_income' : 'cat_other';
}
