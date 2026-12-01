// Finance: accounts, transactions, summary, budgets, recurring bills/subscriptions/income, forecast, nudges.

import { json, readJson, str, int, oneOf, bool, badRequest, notFound, type Body } from '../core/http.ts';
import { all, first, run, changes, newId, nowIso } from '../core/db.ts';
import { isValidDate, isValidMonth, todayIn } from '../core/dates.ts';
import { monthlyOnDay, yearlyOn } from '../core/recurrence.ts';
import { normalizePayee } from '../core/text.ts';
import { tr } from '../core/i18n.ts';
import { makeItem, nineAm, type TimedItemProvider } from '../core/timed-items.ts';
import type { Router } from '../core/router.ts';
import type { Env } from '../env.ts';
import type { Account, Bill, Budget, Category, FinanceSummary, Settings, Transaction } from '../../shared/types.ts';
import { getAccount, listAccounts, listBills, MAIN_ACCOUNT } from './finance-data.ts';
import { learnRule } from './finance-categorize.ts';
import { nextOccurrence } from './finance-recurring.ts';
import { registerImport } from './finance-import.ts';
import { budgetStatuses, buildForecast } from './finance-insights.ts';

export { nudgeProvider, buildForecast, budgetStatuses } from './finance-insights.ts';
export { guessCategory } from './finance-categorize.ts';

interface BillInput {
  payee: string;
  amountMinor: number;
  kind: Bill['kind'];
  day: number;
  interval: 1 | 12;
  startDate: string;
  categoryId: string;
  accountId: string | null;
  matchPattern: string | null;
  autopay: boolean;
}

async function parseBill(env: Env, b: Body, settings: Settings): Promise<BillInput> {
  const startDate = str(b, 'start_date', { required: false, max: 10 }) || todayIn(settings.timezone);
  if (!isValidDate(startDate)) throw badRequest('start_date must be YYYY-MM-DD');
  const kind = oneOf(b, 'kind', ['bill', 'subscription', 'income'] as const);
  const interval = int(b, 'interval_months', { required: false, min: 1, max: 12 }) ?? 1;
  if (interval !== 1 && interval !== 12) throw badRequest('interval_months must be 1 or 12');
  const accountId = str(b, 'account_id', { required: false, max: 64 });
  if (accountId && !(await getAccount(env, accountId))) throw badRequest('Unknown account_id');
  const pattern = str(b, 'match_pattern', { required: false, max: 120 });
  const categoryId = str(b, 'category_id', { required: false, max: 64 })
    || (kind === 'subscription' ? 'cat_subscriptions' : kind === 'income' ? 'cat_income' : 'cat_utilities');
  if (!(await first(env, 'SELECT id FROM categories WHERE id = ?', categoryId))) throw badRequest('Unknown category_id');
  return {
    payee: str(b, 'payee', { max: 120 }),
    amountMinor: int(b, 'amount_minor', { min: 1 }),
    kind, interval, day: int(b, 'day_of_month', { min: 1, max: 31 }), startDate, categoryId,
    accountId: accountId || null, matchPattern: pattern ? normalizePayee(pattern) || null : null,
    autopay: bool(b, 'autopay', false),
  };
}

const billToBody = (e: Bill): Body => ({
  payee: e.payee, amount_minor: e.amount_minor, kind: e.kind, day_of_month: e.day_of_month, interval_months: e.interval_months,
  start_date: e.start_date, category_id: e.category_id, account_id: e.account_id, match_pattern: e.match_pattern, autopay: !!e.autopay,
});

async function oneBill(env: Env, settings: Settings, id: string): Promise<Bill> {
  return (await listBills(env, todayIn(settings.timezone))).find((b) => b.id === id)!;
}

interface NewTx {
  date: string;
  amountMinor: number;
  categoryId: string;
  payee?: string | null;
  note?: string | null;
  linkedRef?: string | null;
  accountId?: string | null;
}

export async function insertTransaction(env: Env, settings: Settings, tx: NewTx): Promise<Transaction> {
  if (!isValidDate(tx.date)) throw badRequest('date must be YYYY-MM-DD');
  if (tx.amountMinor === 0) throw badRequest('amount_minor cannot be zero');
  if (!(await first(env, 'SELECT id FROM categories WHERE id = ?', tx.categoryId))) throw badRequest('Unknown category_id');
  const accountId = tx.accountId || MAIN_ACCOUNT;
  if (!(await first(env, 'SELECT id FROM accounts WHERE id = ?', accountId))) throw badRequest('Unknown account_id');
  const id = newId();
  await run(env,
    `INSERT INTO transactions (id, date, amount_minor, currency, category_id, payee, note, linked_ref, account_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id, tx.date, tx.amountMinor, settings.currency, tx.categoryId, tx.payee || null, tx.note || null, tx.linkedRef || null, accountId, nowIso());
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

const TX_SELECT = `SELECT t.id, t.date, t.amount_minor, t.currency, t.category_id, c.name AS category, t.payee, t.note, t.linked_ref,
       t.account_id, a.name AS account, t.import_batch_id
  FROM transactions t JOIN categories c ON c.id = t.category_id LEFT JOIN accounts a ON a.id = t.account_id`;

const ACCOUNT_TYPES = ['checking', 'savings', 'credit', 'cash', 'investment', 'other'] as const;

async function saveAccount(env: Env, settings: Settings, b: Body, existing: Account | null): Promise<string> {
  const id = existing?.id ?? newId();
  const type = oneOf(b, 'type', ACCOUNT_TYPES, { required: !existing }) ?? existing!.type;
  if (existing?.id === MAIN_ACCOUNT && type !== existing.type) throw badRequest('The main account must stay a checking account');
  const name = 'name' in b || !existing ? str(b, 'name', { max: 80 }) : existing.name;
  const institution = 'institution' in b ? str(b, 'institution', { required: false, max: 80 }) : existing?.institution ?? null;
  const day = (k: string, old: number | null): number | null => (k in b ? int(b, k, { required: false, min: 1, max: 31 }) : old);
  const closing = day('card_closing_day', existing?.card_closing_day ?? null);
  const due = day('card_due_day', existing?.card_due_day ?? null);
  const inForecast = 'in_forecast' in b ? bool(b, 'in_forecast') : existing ? !!existing.in_forecast : true;
  const archived = 'archived' in b ? bool(b, 'archived') : existing ? !!existing.archived : false;
  let anchor = existing?.anchor_balance_minor ?? 0, anchorDate = existing?.anchor_date ?? null;
  if ('balance_minor' in b) {
    anchor = int(b, 'balance_minor');
    anchorDate = str(b, 'balance_date', { required: false, max: 10 }) || todayIn(settings.timezone);
    if (!isValidDate(anchorDate)) throw badRequest('balance_date must be YYYY-MM-DD');
  }
  const now = nowIso();
  if (existing) {
    await run(env,
      `UPDATE accounts SET name = ?, type = ?, institution = ?, card_closing_day = ?, card_due_day = ?, in_forecast = ?, archived = ?,
              anchor_balance_minor = ?, anchor_date = ?, updated_at = ? WHERE id = ?`,
      name, type, institution, closing, due, inForecast ? 1 : 0, archived ? 1 : 0, anchor, anchorDate, now, id);
  } else {
    await run(env,
      `INSERT INTO accounts (id, name, type, institution, currency, anchor_balance_minor, anchor_date, card_closing_day, card_due_day, in_forecast, archived, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
      id, name, type, institution, settings.currency, anchor, anchorDate, closing, due, inForecast ? 1 : 0, now, now);
  }
  return id;
}

export function register(router: Router): void {
  router.get('/api/categories', async ({ env }) =>
    json({ categories: await all<Category>(env, 'SELECT id, name, kind FROM categories ORDER BY kind, name') }));

  // ---- accounts
  router.get('/api/accounts', async ({ env, url }) => json({ accounts: await listAccounts(env, url.searchParams.get('all') === '1') }));

  router.post('/api/accounts', async ({ request, env, settings }) => {
    const id = await saveAccount(env, settings, await readJson(request), null);
    return json({ account: await getAccount(env, id) }, 201);
  });

  router.put('/api/accounts/:id', async ({ request, env, params, settings }) => {
    const existing = await getAccount(env, params.id!);
    if (!existing) throw notFound('Account not found');
    const b = await readJson(request);
    if (existing.id === MAIN_ACCOUNT && b.archived === true) throw badRequest('The main account cannot be archived');
    await saveAccount(env, settings, b, existing);
    return json({ account: await getAccount(env, existing.id) });
  });

  router.delete('/api/accounts/:id', async ({ env, params }) => {
    const existing = await getAccount(env, params.id!);
    if (!existing) throw notFound('Account not found');
    if (existing.id === MAIN_ACCOUNT) throw badRequest('The main account cannot be removed');
    const used = await first(env, 'SELECT 1 AS x FROM transactions WHERE account_id = ? LIMIT 1', existing.id);
    if (used) {
      await run(env, 'UPDATE accounts SET archived = 1, updated_at = ? WHERE id = ?', nowIso(), existing.id);
      return json({ ok: true, archived: true });
    }
    await run(env, 'UPDATE recurring_bills SET account_id = NULL WHERE account_id = ?', existing.id);
    await run(env, 'DELETE FROM import_batches WHERE account_id = ?', existing.id);
    await run(env, 'DELETE FROM accounts WHERE id = ?', existing.id);
    return json({ ok: true, archived: false });
  });

  // ---- transactions
  router.get('/api/transactions', async ({ env, url, settings }) => {
    const month = url.searchParams.get('month') || todayIn(settings.timezone).slice(0, 7);
    if (!isValidMonth(month)) throw badRequest('month must be YYYY-MM');
    const accountId = url.searchParams.get('account_id');
    const rows = await all<Transaction>(env,
      `${TX_SELECT} WHERE t.deleted_at IS NULL AND substr(t.date, 1, 7) = ? ${accountId ? 'AND t.account_id = ?' : ''}
        ORDER BY t.date DESC, t.created_at DESC`, ...(accountId ? [month, accountId] : [month]));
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
      accountId: str(b, 'account_id', { required: false, max: 64 }),
    });
    return json({ transaction: tx }, 201);
  });

  router.put('/api/transactions/:id', async ({ request, env, params }) => {
    const existing = await first<Transaction>(env, 'SELECT * FROM transactions WHERE id = ? AND deleted_at IS NULL', params.id);
    if (!existing) throw notFound('Transaction not found');
    const b = await readJson(request);
    const categoryId = 'category_id' in b ? str(b, 'category_id', { max: 64 }) : existing.category_id;
    if (!(await first(env, 'SELECT id FROM categories WHERE id = ?', categoryId))) throw badRequest('Unknown category_id');
    const payee = 'payee' in b ? str(b, 'payee', { required: false, max: 120 }) : existing.payee;
    const note = 'note' in b ? str(b, 'note', { required: false, max: 500 }) : existing.note;
    await run(env, 'UPDATE transactions SET category_id = ?, payee = ?, note = ? WHERE id = ?', categoryId, payee, note, existing.id);
    const learned = categoryId !== existing.category_id && bool(b, 'learn', true) ? await learnRule(env, payee, categoryId) : false;
    const tx = await first<Transaction>(env, `${TX_SELECT} WHERE t.id = ?`, existing.id);
    return json({ transaction: tx, learned });
  });

  router.delete('/api/transactions/:id', async ({ env, params }) => {
    const r = await run(env, 'UPDATE transactions SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL', nowIso(), params.id);
    if (!changes(r)) throw notFound('Transaction not found');
    return json({ ok: true });
  });

  router.get('/api/finance/summary', async ({ env, url, settings }) => {
    const month = url.searchParams.get('month') || todayIn(settings.timezone).slice(0, 7);
    if (!isValidMonth(month)) throw badRequest('month must be YYYY-MM');
    // Only the savings transfer counts as savings; card payments and other transfers are ignored.
    const byCat = await all<FinanceSummary['by_category'][number] & { id: string }>(env,
      `SELECT c.id, c.name AS category, c.kind, SUM(t.amount_minor) AS total_minor, COUNT(*) AS count
         FROM transactions t JOIN categories c ON c.id = t.category_id
        WHERE t.deleted_at IS NULL AND substr(t.date, 1, 7) = ? AND (c.kind <> 'transfer' OR c.id = 'cat_savings')
        GROUP BY c.id ORDER BY total_minor ASC`, month);
    let income = 0, expenses = 0, savings = 0;
    for (const r of byCat) {
      if (r.kind === 'income') income += r.total_minor;
      else if (r.kind === 'transfer') savings += r.total_minor;
      else expenses += r.total_minor;
    }
    const bills = (await listBills(env, todayIn(settings.timezone))).filter((b) => b.active && b.kind !== 'income');
    const perMonth = (b: Bill): number => (b.interval_months === 12 ? Math.round(b.amount_minor / 12) : b.amount_minor);
    const subs = bills.filter((b) => b.kind === 'subscription');
    const summary: FinanceSummary = {
      month, income_minor: income, expenses_minor: expenses, savings_minor: savings,
      net_minor: income + expenses + savings,
      by_category: byCat.map(({ id: _id, ...r }) => r),
      monthly_bills_minor: bills.reduce((s, b) => s + perMonth(b), 0),
      subscriptions_month_minor: subs.reduce((s, b) => s + perMonth(b), 0),
      subscriptions_year_minor: subs.reduce((s, b) => s + (b.interval_months === 12 ? b.amount_minor : b.amount_minor * 12), 0),
    };
    return json(summary);
  });

  // ---- bills
  router.get('/api/bills', async ({ env, settings }) => json({ bills: await listBills(env, todayIn(settings.timezone)) }));

  router.post('/api/bills', async ({ request, env, settings }) => {
    const bill = await parseBill(env, await readJson(request), settings);
    const id = newId(), now = nowIso();
    await run(env,
      `INSERT INTO recurring_bills (id, payee, amount_minor, currency, kind, day_of_month, interval_months, start_date, category_id, account_id, autopay, active, match_pattern, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`,
      id, bill.payee, bill.amountMinor, settings.currency, bill.kind, bill.day, bill.interval, bill.startDate, bill.categoryId,
      bill.accountId, bill.autopay ? 1 : 0, bill.matchPattern, now, now);
    return json({ bill: await oneBill(env, settings, id) }, 201);
  });

  router.put('/api/bills/:id', async ({ request, env, params, settings }) => {
    const existing = await first<Bill>(env, 'SELECT * FROM recurring_bills WHERE id = ?', params.id);
    if (!existing) throw notFound('Bill not found');
    const b = await readJson(request);
    const bill = await parseBill(env, { ...billToBody(existing), ...b }, settings);
    const active = bool(b, 'active', !!existing.active);
    await run(env,
      `UPDATE recurring_bills SET payee = ?, amount_minor = ?, kind = ?, day_of_month = ?, interval_months = ?, start_date = ?, category_id = ?,
              account_id = ?, match_pattern = ?, autopay = ?, active = ?, updated_at = ? WHERE id = ?`,
      bill.payee, bill.amountMinor, bill.kind, bill.day, bill.interval, bill.startDate, bill.categoryId, bill.accountId, bill.matchPattern,
      bill.autopay ? 1 : 0, active ? 1 : 0, nowIso(), params.id);
    return json({ bill: await oneBill(env, settings, params.id!) });
  });

  router.delete('/api/bills/:id', async ({ env, params }) => {
    if (!changes(await run(env, 'DELETE FROM recurring_bills WHERE id = ?', params.id))) throw notFound('Bill not found');
    return json({ ok: true });
  });

  // ---- budgets
  router.get('/api/budgets', async ({ env, url, settings }) => {
    const month = url.searchParams.get('month') || todayIn(settings.timezone).slice(0, 7);
    if (!isValidMonth(month)) throw badRequest('month must be YYYY-MM');
    const rollover = new Map((await all<{ category_id: string; rollover: number }>(env, 'SELECT category_id, rollover FROM budgets')).map((r) => [r.category_id, r.rollover]));
    return json({ month, budgets: (await budgetStatuses(env, settings, month)).map((b) => ({ ...b, rollover: rollover.get(b.category_id) ?? 0 })) });
  });

  router.put('/api/budgets/:categoryId', async ({ request, env, params, settings }) => {
    const b = await readJson(request);
    const cat = await first<Category>(env, 'SELECT * FROM categories WHERE id = ?', params.categoryId);
    if (!cat) throw notFound('Category not found');
    if (cat.kind !== 'expense') throw badRequest('Budgets are for expense categories');
    const limit = int(b, 'limit_minor', { min: 1 });
    const existing = await first<Budget>(env, 'SELECT * FROM budgets WHERE category_id = ?', cat.id);
    const rollover = 'rollover' in b ? bool(b, 'rollover') : !!existing?.rollover;
    const start = 'start_month' in b ? str(b, 'start_month', { max: 7 }) : existing?.start_month ?? todayIn(settings.timezone).slice(0, 7);
    if (!isValidMonth(start)) throw badRequest('start_month must be YYYY-MM');
    const now = nowIso();
    await run(env,
      `INSERT INTO budgets (id, category_id, limit_minor, currency, rollover, start_month, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(category_id) DO UPDATE SET limit_minor = excluded.limit_minor, rollover = excluded.rollover,
         start_month = excluded.start_month, updated_at = excluded.updated_at`,
      newId(), cat.id, limit, settings.currency, rollover ? 1 : 0, start, now, now);
    const month = todayIn(settings.timezone).slice(0, 7);
    const status = (await budgetStatuses(env, settings, month)).find((s) => s.category_id === cat.id);
    return json({ budget: status });
  });

  router.delete('/api/budgets/:categoryId', async ({ env, params }) => {
    if (!changes(await run(env, 'DELETE FROM budgets WHERE category_id = ?', params.categoryId))) throw notFound('Budget not found');
    return json({ ok: true });
  });

  router.get('/api/forecast', async ({ env, url, settings }) => {
    const raw = url.searchParams.get('days');
    const days = raw === null ? 30 : Number(raw);
    if (!Number.isInteger(days) || days < 1 || days > 90) throw badRequest('days must be 1-90');
    return json(await buildForecast(env, settings, days));
  });

  registerImport(router);
}

/** First occurrence on or after the bill's start date. */
export const provider: TimedItemProvider = {
  module: 'finance',
  async listTimedItems(env, settings) {
    const bills = await all<Bill>(env, "SELECT * FROM recurring_bills WHERE active = 1 AND kind <> 'income'");
    return bills.map((b) => {
      const isSub = b.kind === 'subscription';
      const yearly = b.interval_months === 12;
      const date = nextOccurrence({ day: b.day_of_month, interval: b.interval_months, start: b.start_date }, b.start_date) ?? b.start_date;
      const [, month] = date.split('-').map(Number) as [number, number];
      const amount = `${Math.floor(b.amount_minor / 100)}.${String(b.amount_minor % 100).padStart(2, '0')}`;
      return makeItem({
        module: 'finance', entityId: b.id, kind: isSub ? 'subscription_renewal' : 'bill_due',
        title: tr(settings, isSub ? 'finance.bill_renews' : 'finance.bill_due', { payee: b.payee }),
        notes: settings.privacyMode ? null : tr(settings, 'finance.bill_amount_note', { amount, currency: b.currency }),
        date, tz: settings.timezone,
        recurrence: yearly ? yearlyOn(month, Number(date.slice(8, 10))) : monthlyOnDay(b.day_of_month),
        alertsMinutesBefore: [nineAm(isSub ? 7 : 3)], updatedAt: b.updated_at,
      });
    });
  },
};
