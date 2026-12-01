// Review module: the weekly review (with the allowance), Month and Year in review, "reviewed" marks and the
// review pushes. Everything is computed on demand from existing data; only the marks are stored (review_marks).

import { json, badRequest } from '../core/http.ts';
import { all, first, run, nowIso } from '../core/db.ts';
import { addDays, addMonthsToKey, diffDays, isValidDate, isValidMonth, lastDayOfMonth, parseDate, todayIn, fmt, daysInMonth } from '../core/dates.ts';
import { collectItems, expandItems, type TimedItemProvider } from '../core/timed-items.ts';
import { tr } from '../core/i18n.ts';
import type { NudgeProvider } from '../core/nudges.ts';
import type { Router } from '../core/router.ts';
import type { Env } from '../env.ts';
import { computePlan } from './goals.ts';
import { budgetStatuses, buildForecast } from './finance-insights.ts';
import { matchSpan } from './review-match.ts';
import {
  asPreview, computeAllowance, goalDeposit, loadAllowanceData, matchedPayments, unmatchedBills, mondayOf, mondaysOfMonth, allowanceFor,
  type AllowanceData,
} from './review-allowance.ts';
import type {
  Allowance, ForecastWarning, GoalPlanRow, MonthKey, MonthReview, Nudge, Settings, TimedKind, Transaction, UpkeepArea, WeekReview, YearReview,
} from '../../shared/types.ts';

export interface ReviewOptions {
  /** Test seam: the clock (default `new Date()`). */
  now?: () => Date;
}

type Period = 'week' | 'month' | 'year';
const PERIODS: readonly Period[] = ['week', 'month', 'year'];
const NEXT7_KINDS: readonly TimedKind[] = ['bill_due', 'subscription_renewal', 'goal_deposit', 'upkeep_due', 'renewal_due', 'doc_expiry', 'occasion', 'buy_gift_by'];
const UPKEEP_AREAS: readonly UpkeepArea[] = ['home', 'car', 'health', 'other'];
const TIDY_LIMIT = 10;

// ---------------------------------------------------------------- small helpers
const markOf = async (env: Env, period: Period, key: string): Promise<string | null> =>
  (await first<{ reviewed_at: string }>(env, 'SELECT reviewed_at FROM review_marks WHERE period = ? AND key = ?', period, key))?.reviewed_at ?? null;

/** Hour of day (0-23) in the user's zone. */
export function localHour(tz: string, now: Date): number {
  return Number(new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', hourCycle: 'h23' }).format(now)) % 24;
}

const isYear = (s: unknown): s is string => typeof s === 'string' && /^\d{4}$/.test(s) && Number(s) >= 1970 && Number(s) <= 2100;

function monthName(settings: Settings, month: MonthKey): string {
  const { y, m } = parseDate(`${month}-01`);
  const lang = settings.uiLanguage === 'pt-BR' ? 'pt-BR' : 'en-GB';
  const name = new Intl.DateTimeFormat(lang, { month: 'long', timeZone: 'UTC' }).format(new Date(Date.UTC(y, m - 1, 1)));
  return lang === 'pt-BR' ? name : name.charAt(0).toUpperCase() + name.slice(1);
}

interface CatTotal { category_id: string; category: string; kind: string; total: number }

/** Net amount per category over [from, to] (deleted rows excluded). */
const categoryTotals = (env: Env, from: string, to: string): Promise<CatTotal[]> =>
  all<CatTotal>(env,
    `SELECT t.category_id, c.name AS category, c.kind, SUM(t.amount_minor) AS total
       FROM transactions t JOIN categories c ON c.id = t.category_id
      WHERE t.deleted_at IS NULL AND t.date >= ? AND t.date <= ? GROUP BY t.category_id, c.name, c.kind`, from, to);

/** v4 contract change (orchestrator): category rows carry `category_id` so the app can translate built-in names. */
export interface CatSpend { category_id: string; category: string; spent_minor: number }
export type WeekReviewOut = Omit<WeekReview, 'by_category'> & { by_category: CatSpend[] };
export type MonthReviewOut = Omit<MonthReview, 'top_categories' | 'budgets_over'> & { top_categories: CatSpend[]; budgets_over: { category_id: string; category: string }[] };
export type YearReviewOut = Omit<YearReview, 'top_categories'> & { top_categories: CatSpend[] };

function summarise(rows: CatTotal[]): { spent_minor: number; income_minor: number; saved_minor: number; top_categories: CatSpend[] } {
  let spent = 0, income = 0, saved = 0;
  const cats: CatSpend[] = [];
  for (const r of rows) {
    if (r.kind === 'expense') { spent -= r.total; cats.push({ category_id: r.category_id, category: r.category, spent_minor: -r.total }); }
    else if (r.kind === 'income') income += r.total;
    else if (r.category_id === 'cat_savings') saved -= r.total; // money moved out of the account = saved
  }
  return {
    spent_minor: spent, income_minor: income, saved_minor: saved,
    top_categories: cats.filter((c) => c.spent_minor > 0).sort((a, b) => b.spent_minor - a.spent_minor || a.category.localeCompare(b.category)).slice(0, 5),
  };
}

// ---------------------------------------------------------------- week
async function warningFor(env: Env, settings: Settings, today: string, now: Date): Promise<ForecastWarning> {
  const f = await buildForecast(env, settings, 30, now);
  const cushion = settings.allowanceCushionMinor ?? 0;
  const tight = f.accounts.length > 0 && f.lowest.balance_minor < cushion;
  const last = await first<{ at: string | null }>(env, 'SELECT MAX(created_at) AS at FROM import_batches WHERE undone_at IS NULL');
  return {
    tight_date: tight ? f.lowest.date : null,
    tight_balance_minor: tight ? f.lowest.balance_minor : null,
    import_age_days: last?.at ? Math.max(0, diffDays(todayIn(settings.timezone, new Date(last.at)), today)) : null,
    stale_accounts: f.stale_accounts,
  };
}

async function goalsFor(data: AllowanceData, currentMonth: MonthKey, month: MonthKey): Promise<WeekReview['goals']> {
  return data.goals.filter((g) => g.status === 'active').map((g) => {
    const contributions = data.contributions.get(g.id) ?? [];
    const plan = computePlan(g, contributions, currentMonth, data.cdi);
    return { id: g.id, name: g.name, progress: plan.progress, status: plan.status, deposit_this_month_minor: goalDeposit(g, contributions, month, data.cdi) };
  });
}

async function buildWeek(env: Env, settings: Settings, providers: TimedItemProvider[], startIn: string | null, now: Date): Promise<WeekReviewOut> {
  const today = todayIn(settings.timezone, now);
  if (startIn !== null && !isValidDate(startIn)) throw badRequest('start must be YYYY-MM-DD');
  const start = mondayOf(startIn ?? today);
  const end = addDays(start, 6);
  const month = start.slice(0, 7);
  const first7 = mondaysOfMonth(month)[0] ?? start;
  const data = await loadAllowanceData(env, settings, first7, addDays(start, 13));

  const result = computeAllowance(data, start);
  const next: Allowance = asPreview(computeAllowance(data, addDays(start, 7)));

  const matched = matchedPayments(data);
  const spentByCat = new Map<string, { category: string; spent: number }>();
  for (const t of data.txs) {
    if (t.kind !== 'expense' || t.date < start || t.date > end || matched.has(t.id)) continue;
    spentByCat.set(t.category_id, { category: t.category, spent: (spentByCat.get(t.category_id)?.spent ?? 0) - t.amount_minor });
  }
  const by_category: CatSpend[] = [...spentByCat].filter(([, v]) => v.spent !== 0).map(([category_id, v]) => ({ category_id, category: v.category, spent_minor: v.spent }))
    .sort((a, b) => b.spent_minor - a.spent_minor || a.category.localeCompare(b.category));

  const spanOf = new Map(data.bills.map((b) => [b.id, matchSpan(b)]));
  const unmatched_bills = unmatchedBills(data).filter((u) => {
    const graceEnd = addDays(u.due, spanOf.get(u.id) ?? 12); // listed in the review of the week its payment window closes
    return graceEnd >= start && graceEnd <= end && graceEnd <= today;
  });

  const budgets = (await budgetStatuses(env, settings, month)).filter((b) => b.status === 'near' || b.status === 'over');

  // The next 7 days: the upcoming ones (today on) for the current/future weeks, the week after for a past week.
  const from = end < today ? addDays(end, 1) : start > today ? start : today;
  const items = await collectItems(providers, env, settings);
  const noIdea = new Set((await all<{ id: string }>(env,
    `SELECT o.id FROM occasions o WHERE NOT EXISTS (SELECT 1 FROM gift_ideas g WHERE g.person_id = o.person_id AND g.status IN ('idea', 'bought'))`)).map((r) => r.id));
  const next7 = expandItems(items.filter((i) => NEXT7_KINDS.includes(i.kind)), from, addDays(from, 6))
    .map((i) => (i.kind === 'occasion' && noIdea.has(i.sourceRef.entityId) ? { ...i, no_gift_idea: true } : i));

  const tidyFrom = addDays(today, -30);
  const uncategorised = await all<Transaction>(env,
    `SELECT t.id, t.date, t.amount_minor, t.currency, t.category_id, c.name AS category, t.payee, t.note, t.linked_ref, t.account_id, a.name AS account, t.import_batch_id
       FROM transactions t JOIN categories c ON c.id = t.category_id LEFT JOIN accounts a ON a.id = t.account_id
      WHERE t.deleted_at IS NULL AND t.category_id = 'cat_other' AND t.date >= ? AND t.date <= ?
      ORDER BY t.date DESC, t.created_at DESC LIMIT ?`, tidyFrom, today, TIDY_LIMIT);
  const count = await first<{ n: number }>(env,
    "SELECT COUNT(*) AS n FROM transactions WHERE deleted_at IS NULL AND category_id = 'cat_other' AND date >= ? AND date <= ?", tidyFrom, today);

  const watched = await all<{ id: string; title: string }>(env,
    "SELECT id, title FROM watchlist WHERE status = 'watched' AND watched_on >= ? AND watched_on <= ? ORDER BY watched_on, title", start, end);

  return {
    start, end, result, next, by_category, budgets,
    warning: await warningFor(env, settings, today, now),
    goals: await goalsFor(data, today.slice(0, 7), month),
    next7, tidy: { uncategorised, uncategorised_count: count?.n ?? 0, unmatched_bills }, watched,
    reviewed_at: await markOf(env, 'week', start),
  };
}

// ---------------------------------------------------------------- month
interface UpkeepDoneRow { done_on: string; title: string; area: UpkeepArea; show_details: number; person_name: string | null; person_kind: string | null }

/** Privacy-safe upkeep log lines: health items without show_details never reveal their title or owner (local adapter for timedTitle). */
async function upkeepDone(env: Env, settings: Settings, from: string, to: string): Promise<MonthReview['upkeep_done']> {
  const rows = await all<UpkeepDoneRow>(env,
    `SELECT l.done_on, i.title, i.area, i.show_details, p.name AS person_name, p.kind AS person_kind
       FROM upkeep_log l JOIN upkeep_items i ON i.id = l.item_id LEFT JOIN people p ON p.id = i.person_id
      WHERE l.done_on >= ? AND l.done_on <= ? ORDER BY l.done_on, i.title`, from, to);
  return rows.map((r) => {
    const hidden = r.area === 'health' && !r.show_details;
    if (hidden) return { title: tr(settings, r.person_kind === 'pet' ? 'review.generic.pet' : 'review.generic.health'), area: r.area, owner: null, done_on: r.done_on };
    return { title: r.title, area: r.area, owner: r.area === 'health' ? r.person_name : null, done_on: r.done_on };
  });
}

async function buildMonth(env: Env, settings: Settings, monthIn: string | null, now: Date): Promise<MonthReviewOut> {
  const today = todayIn(settings.timezone, now);
  if (monthIn !== null && !isValidMonth(monthIn)) throw badRequest('month must be YYYY-MM');
  const month = monthIn ?? addMonthsToKey(today.slice(0, 7), -1);
  const from = `${month}-01`, to = lastDayOfMonth(month);
  const sum = summarise(await categoryTotals(env, from, to));
  const data = await loadAllowanceData(env, settings, from, to);

  let weeks_total = 0, weeks_within = 0;
  for (const monday of mondaysOfMonth(month)) {
    if (addDays(monday, 6) >= today) continue; // only weeks that have ended
    const a = computeAllowance(data, monday);
    if (a.status === 'no_income') continue;
    weeks_total++;
    // An over-committed week has nothing to spend: it is within only if nothing was spent.
    if (a.status === 'over_committed' ? a.spent_minor <= 0 : (a.left_minor ?? -1) >= 0) weeks_within++;
  }

  const goals = data.goals.filter((g) => g.status !== 'paused' && g.start_month <= month).map((g) => {
    const plan = computePlan(g, (data.contributions.get(g.id) ?? []).filter((c) => c.month <= month), month, data.cdi);
    return { id: g.id, name: g.name, progress: plan.progress, status: plan.status };
  });

  const watched = await all<{ id: string; title: string; rating: number | null }>(env,
    "SELECT id, title, rating FROM watchlist WHERE status = 'watched' AND watched_on >= ? AND watched_on <= ? ORDER BY watched_on, title", from, to);

  const { y, m } = parseDate(from);
  const occ = await all<{ id: string; person_id: string; person: string; day: number }>(env,
    `SELECT o.id, o.person_id, p.name AS person, o.day FROM occasions o JOIN people p ON p.id = o.person_id
      WHERE o.type = 'birthday' AND o.month = ? ORDER BY o.day, p.name`, m);
  const birthdays: MonthReview['birthdays'] = [];
  for (const o of occ) {
    const given = await first<{ n: number }>(env,
      `SELECT COUNT(*) AS n FROM gift_ideas WHERE person_id = ? AND status = 'given' AND (occasion_id = ? OR substr(given_at, 1, 7) = ?)`, o.person_id, o.id, month);
    birthdays.push({ person: o.person, date: fmt(y, m, Math.min(o.day, daysInMonth(y, m))), gift_given: (given?.n ?? 0) > 0 });
  }

  return {
    month, ...sum, weeks_within, weeks_total,
    budgets_over: (await budgetStatuses(env, settings, month)).filter((b) => b.status === 'over').map((b) => ({ category_id: b.category_id, category: b.category })),
    goals, upkeep_done: await upkeepDone(env, settings, from, to), watched, birthdays,
    reviewed_at: await markOf(env, 'month', month),
  };
}

// ---------------------------------------------------------------- year
async function buildYear(env: Env, settings: Settings, yearIn: string | null, now: Date): Promise<YearReviewOut> {
  const today = todayIn(settings.timezone, now);
  if (yearIn !== null && !isYear(yearIn)) throw badRequest('year must be YYYY');
  const year = yearIn ?? String(Number(today.slice(0, 4)) - 1);
  const rows = await all<CatTotal & { month: string }>(env,
    `SELECT substr(t.date, 1, 7) AS month, t.category_id, c.name AS category, c.kind, SUM(t.amount_minor) AS total
       FROM transactions t JOIN categories c ON c.id = t.category_id
      WHERE t.deleted_at IS NULL AND t.date >= ? AND t.date <= ? GROUP BY substr(t.date, 1, 7), t.category_id, c.name, c.kind`, `${year}-01-01`, `${year}-12-31`);
  const months = Array.from({ length: 12 }, (_, i) => {
    const month = `${year}-${String(i + 1).padStart(2, '0')}`;
    const s = summarise(rows.filter((r) => r.month === month));
    return { month, spent_minor: s.spent_minor, saved_minor: s.saved_minor };
  });
  // Whole-year top categories: merge the monthly rows per category.
  const merged = new Map<string, CatTotal>();
  for (const r of rows) {
    const k = r.category_id;
    const cur = merged.get(k);
    merged.set(k, cur ? { ...cur, total: cur.total + r.total } : { category_id: k, category: r.category, kind: r.kind, total: r.total });
  }
  const sum = summarise([...merged.values()]);
  let best: string | null = null, bestSaved = 0;
  for (const m of months) if (m.saved_minor > bestSaved) { best = m.month; bestSaved = m.saved_minor; }

  const plan = await first<{ goal_id: string | null }>(env, "SELECT goal_id FROM house_plan WHERE id = 'main'");
  let house_fund: GoalPlanRow[] | null = null;
  if (plan?.goal_id) {
    const data = await loadAllowanceData(env, settings, `${year}-01-01`, `${year}-01-01`);
    const goal = data.goals.find((g) => g.id === plan.goal_id);
    if (goal) house_fund = computePlan(goal, data.contributions.get(goal.id) ?? [], today.slice(0, 7), data.cdi).rows;
  }

  const top_films = await all<{ id: string; title: string; rating: number }>(env,
    `SELECT id, title, rating FROM watchlist WHERE status = 'watched' AND rating >= 4 AND watched_on >= ? AND watched_on <= ?
      ORDER BY rating DESC, watched_on, title LIMIT 10`, `${year}-01-01`, `${year}-12-31`);
  const byArea = Object.fromEntries(UPKEEP_AREAS.map((a) => [a, 0])) as Record<UpkeepArea, number>;
  for (const r of await all<{ area: UpkeepArea; n: number }>(env,
    `SELECT i.area, COUNT(*) AS n FROM upkeep_log l JOIN upkeep_items i ON i.id = l.item_id
      WHERE l.done_on >= ? AND l.done_on <= ? GROUP BY i.area`, `${year}-01-01`, `${year}-12-31`)) byArea[r.area] = r.n;

  return {
    year, spent_minor: sum.spent_minor, income_minor: sum.income_minor, saved_minor: sum.saved_minor, months, best_month: best,
    house_fund, top_films, upkeep_by_area: byArea, top_categories: sum.top_categories, reviewed_at: await markOf(env, 'year', year),
  };
}

// ---------------------------------------------------------------- marks
function checkKey(period: string, key: string): asserts period is Period {
  if (!PERIODS.includes(period as Period)) throw badRequest('period must be week, month or year');
  const ok = period === 'week' ? isValidDate(key) && mondayOf(key) === key : period === 'month' ? isValidMonth(key) : isYear(key);
  if (!ok) throw badRequest(period === 'week' ? 'key must be the Monday of the week (YYYY-MM-DD)' : period === 'month' ? 'key must be YYYY-MM' : 'key must be YYYY');
}

// ---------------------------------------------------------------- routes
export function register(router: Router, providers: TimedItemProvider[], opts: ReviewOptions = {}): void {
  const clock = (): Date => (opts.now ? opts.now() : new Date());

  router.get('/api/review/week', async ({ env, url, settings }) =>
    json(await buildWeek(env, settings, providers, url.searchParams.get('start'), clock())));

  router.get('/api/review/month', async ({ env, url, settings }) =>
    json(await buildMonth(env, settings, url.searchParams.get('month'), clock())));

  router.get('/api/review/year', async ({ env, url, settings }) =>
    json(await buildYear(env, settings, url.searchParams.get('year'), clock())));

  router.get('/api/review/allowance', async ({ env, settings }) =>
    json({ allowance: await allowanceFor(env, settings, mondayOf(todayIn(settings.timezone, clock()))) }));

  router.post('/api/review/:period/:key/done', async ({ env, params }) => {
    const period = params.period!, key = params.key!;
    checkKey(period, key);
    await run(env, 'INSERT INTO review_marks (period, key, reviewed_at) VALUES (?, ?, ?) ON CONFLICT(period, key) DO NOTHING', period, key, nowIso());
    return json({ ok: true, reviewed_at: await markOf(env, period, key) });
  });

  router.delete('/api/review/:period/:key/done', async ({ env, params }) => {
    const period = params.period!, key = params.key!;
    checkKey(period, key);
    await run(env, 'DELETE FROM review_marks WHERE period = ? AND key = ?', period, key);
    return json({ ok: true });
  });
}

// ---------------------------------------------------------------- nudges
/** The review pushes due at `now` (Sunday ≥ reviewHour, 1st ≥ 09:00 for 7 days, 1 Jan ≥ 10:00 for 14 days), unless marked. */
export async function buildReviewNudges(env: Env, settings: Settings, now: Date = new Date()): Promise<Nudge[]> {
  const today = todayIn(settings.timezone, now);
  const hour = localHour(settings.timezone, now);
  const { y, m, d } = parseDate(today);
  const out: Nudge[] = [];
  const marked = async (period: Period, key: string): Promise<boolean> => (await markOf(env, period, key)) !== null;
  const nudge = (period: Period, key: string, kind: Nudge['kind'], title: string, body: string): Nudge => ({
    id: `review:${period}:${key}`, module: 'review', kind, severity: 'info', title, body, push: true,
    actions: [{ label: tr(settings, 'review.action.done'), method: 'POST', path: `/api/review/${period}/${key}/done`, dismisses: true, style: 'primary' }],
  });

  // Week: from Sunday at reviewHour until the next Sunday (the week is marked, or the one after it ends).
  const monday = mondayOf(today);
  const week = today === addDays(monday, 6) ? (hour >= settings.reviewHour ? monday : null) : addDays(monday, -7);
  if (week && !(await marked('week', week))) {
    out.push(nudge('week', week, 'review_week', tr(settings, 'review.push.week'), tr(settings, 'review.push.week_body')));
  }

  // Month: the month that just ended, from the 1st at 09:00 for 7 days.
  if (d <= 7 && (d > 1 || hour >= 9)) {
    const key = addMonthsToKey(today.slice(0, 7), -1);
    if (!(await marked('month', key))) {
      out.push(nudge('month', key, 'review_month', tr(settings, 'review.push.month', { month: monthName(settings, key) }), tr(settings, 'review.push.month_body')));
    }
  }

  // Year: the year that just ended, from 1 January 10:00 for 14 days.
  if (m === 1 && d <= 14 && (d > 1 || hour >= 10)) {
    const key = String(y - 1);
    if (!(await marked('year', key))) {
      out.push(nudge('year', key, 'review_year', tr(settings, 'review.push.year', { year: key }), tr(settings, 'review.push.year_body')));
    }
  }
  return out;
}

export const nudgeProvider: NudgeProvider = {
  module: 'review',
  listNudges: (env, settings) => buildReviewNudges(env, settings),
};
