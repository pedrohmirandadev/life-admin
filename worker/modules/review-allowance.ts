// Weekly allowance: "how much can I spend this week and still pay every bill and reach all my goals".
// Money is integer minor units; every division is a floor on a non-negative integer. The maths is pure
// (computeAllowance & co. take plain data); allowanceFor / monthCommitments only load the data.
//
// Rules (spec "Weekly allowance"): week = Monday–Sunday and belongs to the month of its Monday; free(M) = income(M) −
// committed(M); base = Σ over the week's months floor(free × days of the week in that month / days in month);
// carry = Σ (base − spent) of the earlier weeks of the same month (resets each month); available = base + carry.

import { all } from '../core/db.ts';
import { addDays, daysInMonth, lastDayOfMonth, parseDate, weekday } from '../core/dates.ts';
import { computePlan, storedCdi } from './goals.ts';
import { matchBillPayments, type MatchTx } from './review-match.ts';
import { listBills } from './finance-data.ts';
import type { Env } from '../env.ts';
import type { Allowance, AllowanceLine, Bill, Goal, ISODate, MonthKey, Minor, Settings } from '../../shared/types.ts';

export interface Contribution { month: string; amount_minor: number }
export interface SpendTx { id: string; date: ISODate; amount_minor: Minor; payee: string | null; category_id: string; category: string; kind: string }

export interface AllowanceData {
  monthlyIncomeMinor: Minor | null;
  bills: Bill[];
  goals: Goal[];
  contributions: Map<string, Contribution[]>;
  cdi: number | null;
  /** Non-deleted transactions around the weeks involved (the window must cover ±35 days around them). */
  txs: SpendTx[];
}

export interface MonthCommitments { income_minor: Minor | null; lines: AllowanceLine[]; committed_minor: Minor }

// ---------------------------------------------------------------- dates
/** The Monday of the week containing `date`. */
export const mondayOf = (date: ISODate): ISODate => addDays(date, -((weekday(date) + 6) % 7));

/** Mondays that belong to `month` (the 1st … last day), ascending. */
export function mondaysOfMonth(month: MonthKey): ISODate[] {
  const first = `${month}-01`;
  const out: ISODate[] = [];
  for (let d = addDays(mondayOf(first), mondayOf(first) < first ? 7 : 0); d.slice(0, 7) === month; d = addDays(d, 7)) out.push(d);
  return out;
}

/** How many of the week's 7 days fall in each month. */
export function daysByMonth(weekStart: ISODate): Map<MonthKey, number> {
  const out = new Map<MonthKey, number>();
  for (let i = 0; i < 7; i++) {
    const m = addDays(weekStart, i).slice(0, 7);
    out.set(m, (out.get(m) ?? 0) + 1);
  }
  return out;
}

const monthDays = (month: MonthKey): number => { const { y, m } = parseDate(`${month}-01`); return daysInMonth(y, m); };

// ---------------------------------------------------------------- goals
/** Deposit a goal asks for in `month`, from contributions dated BEFORE that month only. 0 for paused/reached/out-of-range goals. */
export function goalDeposit(goal: Goal, contributions: Contribution[], month: MonthKey, cdi: number | null): Minor {
  if (goal.status !== 'active' || month < goal.start_month || month > goal.target_month) return 0;
  const before = contributions.filter((c) => c.month < month);
  return Math.max(0, computePlan(goal, before, month, cdi).needed_per_month_from_now_minor);
}

// ---------------------------------------------------------------- commitments (pure)
export function commitmentsOf(data: Pick<AllowanceData, 'monthlyIncomeMinor' | 'bills' | 'goals' | 'contributions' | 'cdi'>, month: MonthKey): MonthCommitments {
  const end = lastDayOfMonth(month);
  const lines: AllowanceLine[] = [];
  let income = 0, incomeBills = 0;
  for (const b of data.bills) {
    if (!b.active || b.start_date > end) continue;
    const perMonth = b.interval_months === 12 ? Math.floor(b.amount_minor / 12) : b.amount_minor;
    if (b.kind === 'income') { income += perMonth; incomeBills++; continue; }
    lines.push({
      label_key: b.interval_months === 12 ? 'review.line.yearly' : b.kind === 'subscription' ? 'review.line.subscription' : 'review.line.bill',
      label_vars: { name: b.payee }, amount_minor: perMonth,
    });
  }
  for (const g of data.goals) {
    const amount = goalDeposit(g, data.contributions.get(g.id) ?? [], month, data.cdi);
    if (amount > 0) lines.push({ label_key: 'review.line.goal', label_vars: { name: g.name }, amount_minor: amount });
  }
  return {
    income_minor: incomeBills > 0 ? income : data.monthlyIncomeMinor ?? null,
    lines,
    committed_minor: lines.reduce((s, l) => s + l.amount_minor, 0),
  };
}

// ---------------------------------------------------------------- spending (pure)
/** Transaction ids that are the payment of a bill occurrence, over the whole loaded window. */
export function matchedPayments(data: AllowanceData, from: ISODate, to: ISODate): Set<string> {
  const candidates: MatchTx[] = data.txs.filter((t) => t.kind === 'expense' && t.amount_minor < 0);
  return matchBillPayments(data.bills, candidates, from, to).matched;
}

/** Positive = money spent: expense-category transactions in [from, to] minus unmatched-payments exclusions; refunds reduce it. */
export function spentBetween(data: AllowanceData, matched: Set<string>, from: ISODate, to: ISODate): Minor {
  let total = 0;
  for (const t of data.txs) if (t.kind === 'expense' && t.date >= from && t.date <= to && !matched.has(t.id)) total -= t.amount_minor;
  return total;
}

// ---------------------------------------------------------------- allowance (pure)
export function computeAllowance(data: AllowanceData, weekStart: ISODate): Allowance {
  const start = mondayOf(weekStart);
  const end = addDays(start, 6);
  const month = start.slice(0, 7);
  const cache = new Map<MonthKey, MonthCommitments>();
  const commit = (m: MonthKey): MonthCommitments => { let c = cache.get(m); if (!c) { c = commitmentsOf(data, m); cache.set(m, c); } return c; };
  const matched = matchedPayments(data, addDays(mondaysOfMonth(month)[0] ?? start, -1), end);

  const baseOf = (monday: ISODate): Minor => {
    let sum = 0;
    for (const [m, days] of daysByMonth(monday)) {
      const income = commit(m).income_minor;
      if (income === null) continue;
      const free = income - commit(m).committed_minor;
      if (free > 0) sum += Math.floor((free * days) / monthDays(m));
    }
    return sum;
  };

  const own = commit(month);
  const spent = spentBetween(data, matched, start, end);
  const free = own.income_minor === null ? null : own.income_minor - own.committed_minor;
  const base: Allowance = {
    week_start: start, week_end: end, month, income_minor: own.income_minor, committed: own.lines,
    free_month_minor: free, base_minor: null, carry_minor: 0, available_minor: null, spent_minor: spent, left_minor: null,
    status: 'no_income', gap_minor: 0,
  };
  if (free === null) return base;

  const overCommitted = free < 0;
  let carry = 0;
  for (const m of mondaysOfMonth(month)) {
    if (m >= start) break;
    carry += (overCommitted ? 0 : baseOf(m)) - spentBetween(data, matched, m, addDays(m, 6));
  }
  const weekBase = overCommitted ? 0 : baseOf(start);
  return {
    ...base, base_minor: weekBase, carry_minor: carry, available_minor: weekBase + carry,
    left_minor: weekBase + carry - spent, status: overCommitted ? 'over_committed' : 'ok', gap_minor: overCommitted ? -free : 0,
  };
}

/** The same week as it will look when it starts: nothing spent yet. */
export const asPreview = (a: Allowance): Allowance => ({ ...a, spent_minor: 0, left_minor: a.available_minor });

// ---------------------------------------------------------------- loading
interface TxRow { id: string; date: string; amount_minor: number; payee: string | null; category_id: string; category: string; kind: string }

export async function loadAllowanceData(env: Env, settings: Settings, from: ISODate, to: ISODate): Promise<AllowanceData> {
  const [bills, goals, contribRows, cdi, txs] = await Promise.all([
    listBills(env, from),
    all<Goal>(env, 'SELECT * FROM savings_goals'),
    all<Contribution & { goal_id: string }>(env, 'SELECT goal_id, month, amount_minor FROM goal_contributions'),
    storedCdi(env),
    all<TxRow>(env,
      `SELECT t.id, t.date, t.amount_minor, t.payee, t.category_id, c.name AS category, c.kind
         FROM transactions t JOIN categories c ON c.id = t.category_id
        WHERE t.deleted_at IS NULL AND t.date >= ? AND t.date <= ? ORDER BY t.date, t.id`, addDays(from, -35), addDays(to, 35)),
  ]);
  const contributions = new Map<string, Contribution[]>();
  for (const c of contribRows) contributions.set(c.goal_id, [...(contributions.get(c.goal_id) ?? []), { month: c.month, amount_minor: c.amount_minor }]);
  return { monthlyIncomeMinor: settings.monthlyIncomeMinor ?? null, bills, goals, contributions, cdi, txs };
}

/** Income, committed lines and total for a month (bills, subscriptions, yearly items spread 1/12, goal deposits). */
export async function monthCommitments(env: Env, settings: Settings, month: MonthKey): Promise<MonthCommitments> {
  return commitmentsOf(await loadAllowanceData(env, settings, `${month}-01`, `${month}-01`), month);
}

/** The allowance of the week starting `weekStart` (any date: it is moved to its Monday). */
export async function allowanceFor(env: Env, settings: Settings, weekStart: ISODate): Promise<Allowance> {
  const start = mondayOf(weekStart);
  const first = mondaysOfMonth(start.slice(0, 7))[0] ?? start;
  return computeAllowance(await loadAllowanceData(env, settings, first, addDays(start, 6)), start);
}
