// Budgets, the 30-day cash forecast, subscription detection and finance nudges.

import { all } from '../core/db.ts';
import { tr } from '../core/i18n.ts';
import { addDays, addMonthsToKey, diffDays, todayIn } from '../core/dates.ts';
import { normalizePayee } from '../core/text.ts';
import { formatMoney } from '../../lib/money.ts';
import { upcomingGoalDeposits } from './goals.ts';
import { billSpec, listAccounts, listBills, MAIN_ACCOUNT } from './finance-data.ts';
import { occurrencesBetween } from './finance-recurring.ts';
import type { Env } from '../env.ts';
import type { NudgeProvider } from '../core/nudges.ts';
import type {
  Account, Bill, Budget, BudgetStatus, Forecast, ForecastDay, ForecastEvent, Nudge, Settings,
} from '../../shared/types.ts';

/** Whole-word containment on normalized text: "gas" is not inside "posto gasolina". */
export const hasWords = (norm: string, pattern: string): boolean => !!pattern && ` ${norm} `.includes(` ${pattern} `);

// ---------------------------------------------------------------- budgets
function spentOf(totalMinor: number): number {
  return Math.max(0, -totalMinor);
}

export function statusOf(spent: number, available: number): BudgetStatus['status'] {
  if (spent > available) return 'over';
  return available > 0 && spent * 100 >= available * 85 ? 'near' : 'ok';
}

/** Budget status for every budget in a month (YYYY-MM). Rollover carries `available − spent` forward from start_month. */
export async function budgetStatuses(env: Env, settings: Settings, month: string): Promise<BudgetStatus[]> {
  void settings;
  const budgets = await all<Budget>(env,
    'SELECT b.*, c.name AS category FROM budgets b JOIN categories c ON c.id = b.category_id ORDER BY c.name');
  const active = budgets.filter((b) => b.start_month <= month);
  if (!active.length) return [];
  const spentRows = await all<{ category_id: string; month: string; total: number }>(env,
    `SELECT category_id, substr(date, 1, 7) AS month, SUM(amount_minor) AS total FROM transactions
      WHERE deleted_at IS NULL AND substr(date, 1, 7) <= ? GROUP BY category_id, substr(date, 1, 7)`, month);
  const spent = new Map(spentRows.map((r) => [`${r.category_id}|${r.month}`, spentOf(r.total)]));
  return active.map((b) => {
    let carried = 0;
    if (b.rollover && b.start_month < month) {
      for (let m = b.start_month; m < month; m = addMonthsToKey(m, 1)) {
        carried = b.limit_minor + carried - (spent.get(`${b.category_id}|${m}`) ?? 0);
      }
    }
    const spentNow = spent.get(`${b.category_id}|${month}`) ?? 0;
    const available = b.limit_minor + carried;
    return {
      budget_id: b.id, category_id: b.category_id, category: b.category ?? b.category_id, month,
      limit_minor: b.limit_minor, carried_minor: carried, available_minor: available,
      spent_minor: spentNow, remaining_minor: available - spentNow, status: statusOf(spentNow, available),
    };
  });
}

// ---------------------------------------------------------------- forecast
interface RecentTx { date: string; amount_minor: number; payee: string | null }

/** The words a bill's payment shows on statements (v4: exported for the review module; logic unchanged). */
export const billPattern = (b: Pick<Bill, 'match_pattern' | 'payee'>): string => b.match_pattern || normalizePayee(b.payee);

/** Was this occurrence already paid/received (a matching transaction around its due date)? */
function alreadyMatched(b: Bill, date: string, txs: RecentTx[]): boolean {
  const pattern = billPattern(b);
  if (!pattern) return false;
  const span = b.interval_months === 12 ? 30 : 12;
  const lo = addDays(date, -span), hi = addDays(date, span);
  return txs.some((t) => t.date >= lo && t.date <= hi && (b.kind === 'income' ? t.amount_minor > 0 : t.amount_minor < 0)
    && hasWords(normalizePayee(t.payee), pattern));
}

const dayOf = (a: Account | undefined): number | null => a?.card_due_day ?? null;

export async function buildForecast(env: Env, settings: Settings, days = 30, now: Date = new Date()): Promise<Forecast> {
  const count = Math.min(90, Math.max(1, Math.trunc(days) || 30));
  const from = todayIn(settings.timezone, now);
  const to = addDays(from, count - 1);
  const accounts = await listAccounts(env);
  const cash = accounts.filter((a) => a.in_forecast && (a.type === 'checking' || a.type === 'cash'));
  const cards = accounts.filter((a) => a.in_forecast && a.type === 'credit');
  const cashIds = new Set(cash.map((a) => a.id));
  const cardIds = new Set(cards.map((a) => a.id));
  const known = cash.filter((a) => a.anchor_date);
  const startBalance = known.reduce((s, a) => s + a.balance_minor, 0);
  if (!known.length) {
    // No balance was ever set: a forecast would be fiction.
    return {
      from, to, start_balance_minor: 0, accounts: [], days: [], lowest: { date: from, balance_minor: 0 }, end_balance_minor: 0,
      stale_accounts: cash.map((a) => a.name),
    };
  }

  const bills = (await listBills(env, from)).filter((b) => b.active);
  const txs = await all<RecentTx>(env,
    'SELECT date, amount_minor, payee FROM transactions WHERE deleted_at IS NULL AND date >= ?', addDays(from, -35));

  const events: ForecastEvent[] = [];
  const cardExtras = new Map<string, { date: string; bill: Bill }[]>();
  // Occurrences from today on, plus a look-ahead so a card cycle that closes inside the window is complete.
  const horizon = addDays(to, 62);
  for (const b of bills) {
    const accId = b.account_id ?? MAIN_ACCOUNT;
    for (const date of occurrencesBetween(billSpec(b), from, horizon)) {
      if (alreadyMatched(b, date, txs)) continue;
      if (cardIds.has(accId) && b.kind !== 'income') {
        const list = cardExtras.get(accId) ?? [];
        list.push({ date, bill: b });
        cardExtras.set(accId, list);
      } else if (cashIds.has(accId) && date <= to) {
        events.push({
          date, label: b.payee, amount_minor: b.kind === 'income' ? b.amount_minor : -b.amount_minor,
          kind: b.kind === 'income' ? 'income' : b.kind, ref: b.id,
        });
      }
    }
  }

  // One card-bill event per due date: what the card owes now (first due only) plus card-paid bills dated before its closing day.
  for (const card of cards) {
    const due = dayOf(card);
    if (!due) continue;
    const dues = occurrencesBetween({ day: due, interval: 1, start: '1970-01-01' }, from, to);
    const closingDay = card.card_closing_day;
    let prevClosing: string | null = null;
    dues.forEach((dueDate, i) => {
      const closing = closingDay
        ? occurrencesBetween({ day: closingDay, interval: 1, start: '1970-01-01' }, addDays(dueDate, -62), addDays(dueDate, -1)).at(-1) ?? addDays(dueDate, -7)
        : addDays(dueDate, -7);
      const lo = i === 0 ? from : prevClosing!;
      const extras = (cardExtras.get(card.id) ?? []).filter((x) => x.date >= lo && x.date < closing);
      const total = (i === 0 ? Math.max(0, -card.balance_minor) : 0) + extras.reduce((s, x) => s + x.bill.amount_minor, 0);
      prevClosing = closing;
      if (total > 0) events.push({ date: dueDate, label: tr(settings, 'finance.card_bill', { card: card.name }), amount_minor: -total, kind: 'card_bill', ref: card.id });
    });
  }

  events.push(...await upcomingGoalDeposits(env, settings, from, to));

  const byDate = new Map<string, ForecastEvent[]>();
  for (const e of events) byDate.set(e.date, [...(byDate.get(e.date) ?? []), e]);
  const outDays: ForecastDay[] = [];
  let balance = startBalance;
  let lowest = { date: from, balance_minor: Number.POSITIVE_INFINITY };
  for (let i = 0; i < count; i++) {
    const date = addDays(from, i);
    const todays = (byDate.get(date) ?? []).sort((a, b) => b.amount_minor - a.amount_minor);
    balance += todays.reduce((s, e) => s + e.amount_minor, 0);
    outDays.push({ date, balance_minor: balance, events: todays });
    if (balance < lowest.balance_minor) lowest = { date, balance_minor: balance };
  }
  return {
    from, to, start_balance_minor: startBalance,
    accounts: known.map((a) => ({ id: a.id, name: a.name, balance_minor: a.balance_minor, anchor_date: a.anchor_date })),
    days: outDays, lowest, end_balance_minor: balance,
    stale_accounts: cash.filter((a) => !a.anchor_date || diffDays(a.anchor_date, from) > 7).map((a) => a.name),
  };
}

// ---------------------------------------------------------------- subscription detection
export interface DetectTx { date: string; amount_minor: number; payee: string | null; account_id: string | null }

export interface SubscriptionSuggestion {
  key: string;
  payee: string;
  amountMinor: number;
  intervalMonths: 1 | 12;
  lastDate: string;
  count: number;
  accountId: string | null;
}

const within10 = (a: number, ref: number): boolean => Math.abs(a - ref) * 10 <= ref;

/**
 * Same normalized payee, ≥3 charges, amounts within ±10% of the next one, ~monthly (26–35 days)
 * or yearly (360–370 days) all the way. Expenses only (negative amounts).
 */
export function detectSubscriptions(txs: DetectTx[], bills: Pick<Bill, 'payee' | 'match_pattern'>[], today: string): SubscriptionSuggestion[] {
  const known = bills.map((b) => b.match_pattern || normalizePayee(b.payee)).filter(Boolean);
  const groups = new Map<string, DetectTx[]>();
  for (const t of txs) {
    if (t.amount_minor >= 0) continue;
    const key = normalizePayee(t.payee);
    if (key.length < 3) continue;
    groups.set(key, [...(groups.get(key) ?? []), t]);
  }
  const out: SubscriptionSuggestion[] = [];
  for (const [key, list] of groups) {
    if (known.some((p) => hasWords(key, p) || hasWords(p, key))) continue;
    const sorted = list.slice().sort((a, b) => a.date.localeCompare(b.date));
    const series: DetectTx[] = [sorted.at(-1)!];
    let interval: 1 | 12 | null = null;
    for (let i = sorted.length - 2; i >= 0; i--) {
      const t = sorted[i]!, head = series[0]!;
      const gap = diffDays(t.date, head.date);
      if (gap === 0) continue; // same-day duplicate
      const kind = gap >= 26 && gap <= 35 ? 1 : gap >= 360 && gap <= 370 ? 12 : null;
      if (kind === null || (interval !== null && kind !== interval) || !within10(-t.amount_minor, -head.amount_minor)) break;
      interval = kind;
      series.unshift(t);
    }
    const last = series.at(-1)!;
    if (series.length < 3 || !interval) continue;
    if (diffDays(last.date, today) > (interval === 1 ? 45 : 400)) continue;
    out.push({
      key, payee: (last.payee ?? key).trim(), amountMinor: -last.amount_minor, intervalMonths: interval,
      lastDate: last.date, count: series.length, accountId: last.account_id,
    });
  }
  return out.sort((a, b) => b.amountMinor - a.amountMinor);
}

// ---------------------------------------------------------------- nudges
function moneyText(settings: Settings, minor: number): string {
  const s = formatMoney(minor, settings.currency, settings.locale, { cents: minor % 100 !== 0 });
  return s.replace(/ /g, ' ');
}

const slug = (s: string): string => s.replace(/\s+/g, '_');
const dismissPath = (id: string): string => `/api/nudges/${encodeURIComponent(id)}/dismiss`;

/** Built-in category names are translated by id at display time (DB rows keep their English names). */
export function categoryLabel(settings: Settings, id: string, name: string): string {
  const key = `finance.cat.${id}`;
  const out = tr(settings, key);
  return out === key ? name : out;
}

function inDays(settings: Settings, n: number): string {
  return n === 0 ? tr(settings, 'finance.when_today') : n === 1 ? tr(settings, 'finance.when_tomorrow') : tr(settings, 'finance.when_days', { n });
}

export async function buildNudges(env: Env, settings: Settings, now: Date = new Date()): Promise<Nudge[]> {
  const today = todayIn(settings.timezone, now);
  const month = today.slice(0, 7);
  const m = (v: number): string => moneyText(settings, v);
  const out: Nudge[] = [];
  const bills = await listBills(env, today);

  // Subscription suggestions
  const txs = await all<DetectTx>(env,
    `SELECT t.date, t.amount_minor, t.payee, t.account_id FROM transactions t JOIN categories c ON c.id = t.category_id
      WHERE t.deleted_at IS NULL AND t.amount_minor < 0 AND c.kind = 'expense' AND t.date >= ? AND t.date <= ?`,
    addDays(today, -900), today);
  for (const s of detectSubscriptions(txs, bills, today)) {
    const id = `finance:subscription_suggest:${slug(s.key)}`;
    const yearly = s.intervalMonths === 12;
        out.push({
      id, module: 'finance', kind: 'subscription_suggest', severity: 'info', push: false,
      title: tr(settings, 'finance.sub_suggest_title', { payee: s.payee }),
      body: yearly ? tr(settings, 'finance.sub_suggest_body_yearly', { amount: m(s.amountMinor) }) : tr(settings, 'finance.sub_suggest_body_monthly', { amount: m(s.amountMinor), year: m(s.amountMinor * 12) }),
      actions: [
        {
          label: tr(settings, 'finance.action_add_sub'), method: 'POST', path: '/api/bills', dismisses: true, style: 'primary',
          body: {
            payee: s.payee, amount_minor: s.amountMinor, kind: 'subscription', day_of_month: Number(s.lastDate.slice(8, 10)),
            interval_months: s.intervalMonths, start_date: s.lastDate, category_id: 'cat_subscriptions',
            account_id: s.accountId, match_pattern: s.key, autopay: true,
          },
        },
        { label: tr(settings, 'finance.action_not_sub'), method: 'POST', path: dismissPath(id), body: {}, dismisses: false, style: 'secondary' },
      ],
    });
  }

  // Price increases and renewals
  const recent = await all<RecentTx>(env, 'SELECT date, amount_minor, payee FROM transactions WHERE deleted_at IS NULL AND amount_minor < 0 AND date >= ? AND date <= ? ORDER BY date, created_at', addDays(today, -400), today);
  for (const b of bills.filter((x) => x.active && x.kind !== 'income')) {
    const pattern = billPattern(b);
    const yearly = b.interval_months === 12;
    if (pattern && b.kind === 'subscription') {
      const since = addDays(today, yearly ? -400 : -45);
      const latest = recent.filter((t) => t.date >= since && hasWords(normalizePayee(t.payee), pattern)).at(-1);
      if (latest && -latest.amount_minor * 100 > b.amount_minor * 102) {
        const price = -latest.amount_minor;
        const more = (price - b.amount_minor) * (yearly ? 1 : 12);
        const renew = b.next_date ?? addDays(today, 30);
        const remindDate = addDays(renew, -2) < today ? today : addDays(renew, -2);
        out.push({
          id: `finance:price_increase:${b.id}:${price}`, module: 'finance', kind: 'price_increase', severity: 'warn', push: true,
          title: tr(settings, 'finance.price_up_title', { payee: b.payee, price: m(price) }), body: tr(settings, 'finance.price_up_body', { was: m(b.amount_minor), more: m(more) }),
          actions: [
            { label: tr(settings, 'finance.action_keep_it'), method: 'PUT', path: `/api/bills/${b.id}`, body: { amount_minor: price }, dismisses: true, style: 'primary' },
            {
              label: tr(settings, 'finance.action_remind_cancel'), method: 'POST', path: '/api/reminders', dismisses: true, style: 'secondary',
              body: { title: tr(settings, 'finance.cancel_reminder_title', { payee: b.payee }), date: remindDate, repeat: 'none', alert_days_before: 0 },
            },
          ],
        });
      }
    }
    if (b.kind === 'subscription' && b.next_date) {
      const n = diffDays(today, b.next_date);
      if (n >= 0 && n <= 7 && !alreadyMatched(b, b.next_date, recent)) {
        const id = `finance:renewal_soon:${b.id}:${b.next_date}`;
        out.push({
          id, module: 'finance', kind: 'renewal_soon', severity: 'info', push: true,
          title: tr(settings, 'finance.renews_title', { payee: b.payee, when: inDays(settings, n) }), body: tr(settings, 'finance.renews_body', { amount: m(b.amount_minor) }),
          actions: [
            { label: tr(settings, 'finance.action_keep'), method: 'POST', path: dismissPath(id), body: {}, dismisses: false, style: 'primary' },
            { label: tr(settings, 'finance.action_cancel_sub'), method: 'PUT', path: `/api/bills/${b.id}`, body: { active: false }, dismisses: true, style: 'danger' },
          ],
        });
      }
    }
  }

  // Budgets
  for (const s of await budgetStatuses(env, settings, month)) {
    if (s.status === 'ok') continue;
    const over = s.status === 'over';
    out.push({
      id: `finance:budget_${over ? 'over' : 'near'}:${s.category_id}:${month}`, module: 'finance',
      kind: over ? 'budget_over' : 'budget_near', severity: over ? 'bad' : 'warn', push: over, actions: [],
      title: over ? tr(settings, 'finance.budget_over_title', { category: categoryLabel(settings, s.category_id, s.category) }) : tr(settings, 'finance.budget_near_title', { category: categoryLabel(settings, s.category_id, s.category), percent: Math.floor((s.spent_minor * 100) / s.available_minor) }),
      body: over
        ? tr(settings, 'finance.budget_over_body', { spent: m(s.spent_minor), limit: m(s.available_minor), over: m(s.spent_minor - s.available_minor) })
        : tr(settings, 'finance.budget_near_body', { spent: m(s.spent_minor), limit: m(s.available_minor), left: m(s.remaining_minor) }),
    });
  }

  // Balance
  const accounts = await listAccounts(env);
  const cash = accounts.filter((a) => a.in_forecast && (a.type === 'checking' || a.type === 'cash'));
  if (cash.some((a) => a.anchor_date)) {
    const f = await buildForecast(env, settings, 30, now);
    if (f.lowest.balance_minor < 0) {
      out.push({
        id: `finance:low_balance:${f.lowest.date}`, module: 'finance', kind: 'low_balance', severity: 'bad', push: true,
        title: tr(settings, 'finance.low_balance_title', { when: inDays(settings, diffDays(today, f.lowest.date)) }),
        body: tr(settings, 'finance.low_balance_body', { amount: m(f.lowest.balance_minor), date: f.lowest.date }), actions: [],
      });
    }
  }
  for (const a of cash) {
    if (!a.anchor_date) {
      out.push({
        id: `finance:stale_balance:${a.id}:never`, module: 'finance', kind: 'stale_balance', severity: 'info', push: false, actions: [],
        title: tr(settings, 'finance.stale_never_title', { account: a.name }), body: tr(settings, 'finance.stale_never_body'),
      });
    } else if (diffDays(a.anchor_date, today) > 14) {
      out.push({
        id: `finance:stale_balance:${a.id}:${a.anchor_date}`, module: 'finance', kind: 'stale_balance', severity: 'info', push: false, actions: [],
        title: tr(settings, 'finance.stale_title', { account: a.name }), body: tr(settings, 'finance.stale_body', { days: diffDays(a.anchor_date, today) }),
      });
    }
  }
  return out;
}

export const nudgeProvider: NudgeProvider = {
  module: 'finance',
  listNudges: (env, settings) => buildNudges(env, settings),
};
