// Savings goals: a monthly plan that re-plans itself after every logged month.

import { json, readJson, str, int, oneOf, badRequest, notFound, type Body } from '../core/http.ts';
import { all, first, run, newId, nowIso } from '../core/db.ts';
import { isValidMonth, monthsBetweenInclusive, addMonthsToKey, lastDayOfMonth, todayIn, daysInMonth } from '../core/dates.ts';
import { requiredMonthlyDeposit, parseRate } from '../core/money.ts';
import { monthlyOnDay } from '../core/recurrence.ts';
import { makeItem, nineAm, type TimedItemProvider } from '../core/timed-items.ts';
import type { Router } from '../core/router.ts';
import type { Env } from '../env.ts';
import type { ForecastEvent, Goal, GoalPlan, GoalPlanRow, GoalWithPlan, Settings, TimedItem } from '../../shared/types.ts';

const MAX_MONTHS = 600;

interface Contribution { month: string; amount_minor: number }

export function computePlan(goal: Goal, contributions: Contribution[], currentMonth: string): GoalPlan {
  const r = parseRate(goal.monthly_return);
  const n = monthsBetweenInclusive(goal.start_month, goal.target_month);
  const byMonth = new Map(contributions.map((c) => [c.month, c.amount_minor]));
  const planDeposit = requiredMonthlyDeposit({
    targetMinor: goal.target_minor, startMinor: goal.start_minor, monthlyRate: r, months: n,
  });

  let planBal = goal.start_minor, actualBal = goal.start_minor, remaining = 0;
  let lastLogged: { actual: number; plan: number } | null = null;
  const rows: GoalPlanRow[] = [];
  for (let i = 0; i < n; i++) {
    const month = addMonthsToKey(goal.start_month, i);
    planBal = (planBal + planDeposit) * (1 + r);
    const dep = byMonth.get(month) ?? null;
    let actual: number | null = null;
    if (dep !== null) {
      actualBal = (actualBal + dep) * (1 + r);
      actual = Math.round(actualBal);
      lastLogged = { actual, plan: Math.round(planBal) };
    } else {
      remaining++;
    }
    rows.push({
      month, plan_deposit_minor: planDeposit, actual_deposit_minor: dep,
      plan_balance_minor: Math.round(planBal), actual_balance_minor: actual,
      gap_minor: actual === null ? null : actual - Math.round(planBal),
    });
  }
  const balanceNow = Math.round(actualBal);
  const neededFromNow = remaining === 0 ? 0 : requiredMonthlyDeposit({
    targetMinor: goal.target_minor, startMinor: balanceNow, monthlyRate: r, months: remaining,
  });
  let status: GoalPlan['status'] = 'not_started';
  if (balanceNow >= goal.target_minor) status = 'reached';
  else if (lastLogged) status = lastLogged.actual >= lastLogged.plan ? 'on_track' : 'behind';
  const thisMonthRow = rows.find((x) => x.month === currentMonth);
  return {
    months: n,
    plan_deposit_minor: planDeposit,
    balance_now_minor: balanceNow,
    progress: goal.target_minor > 0 ? Math.min(1, balanceNow / goal.target_minor) : 0,
    months_remaining: remaining,
    needed_per_month_from_now_minor: neededFromNow,
    status,
    gap_minor: lastLogged ? lastLogged.actual - lastLogged.plan : 0,
    this_month: thisMonthRow ? { month: currentMonth, logged: thisMonthRow.actual_deposit_minor !== null } : null,
    interest_minor: Math.round(planBal) - goal.start_minor - planDeposit * n,
    rows,
  };
}

type GoalFields = Pick<Goal, 'name' | 'target_minor' | 'start_minor' | 'start_month' | 'target_month' | 'monthly_return' | 'deposit_day' | 'where_kept' | 'status'>;

function parseGoal(b: Body, base?: Goal): GoalFields {
  const has = (k: string): boolean => k in b || !base;
  const g: GoalFields = {
    name: has('name') ? str(b, 'name', { max: 80 }) : base!.name,
    target_minor: has('target_minor') ? int(b, 'target_minor', { min: 1 }) : base!.target_minor,
    start_minor: 'start_minor' in b ? int(b, 'start_minor', { min: 0 }) : base?.start_minor ?? 0,
    start_month: has('start_month') ? str(b, 'start_month', { max: 7 }) : base!.start_month,
    target_month: has('target_month') ? str(b, 'target_month', { max: 7 }) : base!.target_month,
    monthly_return: 'monthly_return' in b ? str(b, 'monthly_return', { max: 12 }) : base?.monthly_return ?? '0',
    deposit_day: 'deposit_day' in b ? int(b, 'deposit_day', { min: 1, max: 31 }) : base?.deposit_day ?? 5,
    where_kept: 'where_kept' in b ? str(b, 'where_kept', { required: false, max: 80 }) : base?.where_kept ?? null,
    status: 'status' in b ? oneOf(b, 'status', ['active', 'reached', 'paused'] as const) : base?.status ?? 'active',
  };
  if (!isValidMonth(g.start_month) || !isValidMonth(g.target_month)) throw badRequest('start_month and target_month must be YYYY-MM');
  const n = monthsBetweenInclusive(g.start_month, g.target_month);
  if (n < 1 || n > MAX_MONTHS) throw badRequest('target_month must be on or after start_month (max 50 years)');
  try { parseRate(g.monthly_return); } catch (e) { throw badRequest((e as Error).message); }
  return g;
}

async function loadGoal(env: Env, id: string): Promise<Goal> {
  const goal = await first<Goal>(env, 'SELECT * FROM savings_goals WHERE id = ?', id);
  if (!goal) throw notFound('Goal not found');
  return goal;
}

async function withPlan(env: Env, goal: Goal, settings: Settings): Promise<GoalWithPlan> {
  const contributions = await all<Contribution>(env, 'SELECT month, amount_minor FROM goal_contributions WHERE goal_id = ? ORDER BY month', goal.id);
  return { ...goal, plan: computePlan(goal, contributions, todayIn(settings.timezone).slice(0, 7)) };
}

export function register(router: Router): void {
  router.get('/api/goals', async ({ env, settings }) => {
    const goals = await all<Goal>(env, "SELECT * FROM savings_goals ORDER BY status = 'active' DESC, created_at");
    return json({ goals: await Promise.all(goals.map((g) => withPlan(env, g, settings))) });
  });

  router.post('/api/goals', async ({ request, env, settings }) => {
    const g = parseGoal(await readJson(request));
    const id = newId(), now = nowIso();
    await run(env,
      `INSERT INTO savings_goals (id, name, target_minor, currency, start_month, target_month, start_minor, monthly_return, deposit_day, where_kept, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)`,
      id, g.name, g.target_minor, settings.currency, g.start_month, g.target_month, g.start_minor, g.monthly_return, g.deposit_day, g.where_kept, now, now);
    return json({ goal: await withPlan(env, await loadGoal(env, id), settings) }, 201);
  });

  router.put('/api/goals/:id', async ({ request, env, params, settings }) => {
    const existing = await loadGoal(env, params.id!);
    const g = parseGoal(await readJson(request), existing);
    await run(env,
      `UPDATE savings_goals SET name = ?, target_minor = ?, start_month = ?, target_month = ?, start_minor = ?, monthly_return = ?,
              deposit_day = ?, where_kept = ?, status = ?, updated_at = ? WHERE id = ?`,
      g.name, g.target_minor, g.start_month, g.target_month, g.start_minor, g.monthly_return, g.deposit_day, g.where_kept, g.status, nowIso(), existing.id);
    return json({ goal: await withPlan(env, await loadGoal(env, existing.id), settings) });
  });

  router.delete('/api/goals/:id', async ({ env, params }) => {
    const goal = await loadGoal(env, params.id!);
    await run(env, 'DELETE FROM goal_contributions WHERE goal_id = ?', goal.id);
    await run(env, 'DELETE FROM savings_goals WHERE id = ?', goal.id);
    return json({ ok: true });
  });

  router.put('/api/goals/:id/contributions/:month', async ({ request, env, params, settings }) => {
    const goal = await loadGoal(env, params.id!);
    const month = params.month!;
    if (!isValidMonth(month)) throw badRequest('month must be YYYY-MM');
    if (month < goal.start_month || month > goal.target_month) throw badRequest('month is outside the goal period');
    const amount = int(await readJson(request), 'amount_minor', { min: -goal.target_minor * 10, max: goal.target_minor * 10 });
    await run(env,
      `INSERT INTO goal_contributions (id, goal_id, month, amount_minor, created_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(goal_id, month) DO UPDATE SET amount_minor = excluded.amount_minor`,
      newId(), goal.id, month, amount, nowIso());
    return json({ goal: await withPlan(env, goal, settings) });
  });

  router.delete('/api/goals/:id/contributions/:month', async ({ env, params, settings }) => {
    const goal = await loadGoal(env, params.id!);
    await run(env, 'DELETE FROM goal_contributions WHERE goal_id = ? AND month = ?', goal.id, params.month);
    return json({ goal: await withPlan(env, goal, settings) });
  });
}

export const provider: TimedItemProvider = {
  module: 'finance',
  async listTimedItems(env, settings) {
    const goals = await all<Goal>(env, "SELECT * FROM savings_goals WHERE status = 'active'");
    const items: TimedItem[] = [];
    for (const g of goals) {
      const [y, m] = g.start_month.split('-').map(Number) as [number, number];
      const firstDeposit = `${g.start_month}-${String(Math.min(g.deposit_day, daysInMonth(y, m))).padStart(2, '0')}`;
      const until = lastDayOfMonth(g.target_month);
      items.push(makeItem({
        module: 'finance', entityId: g.id, kind: 'goal_deposit',
        title: `Save for ${g.name}`, date: firstDeposit, tz: settings.timezone,
        recurrence: monthlyOnDay(g.deposit_day, until), alertsMinutesBefore: [nineAm(0)], updatedAt: g.updated_at,
      }));
      items.push(makeItem({
        module: 'finance', entityId: g.id, kind: 'goal_checkin',
        title: `Log this month's deposit: ${g.name}`, date: lastDayOfMonth(g.start_month), tz: settings.timezone,
        recurrence: `FREQ=MONTHLY;BYMONTHDAY=-1;UNTIL=${until.replaceAll('-', '')}`, alertsMinutesBefore: [nineAm(0)], updatedAt: g.updated_at,
      }));
    }
    return items;
  },
};

/**
 * GoalsApi.upcomingGoalDeposits (CONTRACTS v2): planned deposits of active goals dated within [from, to],
 * for the cash forecast. Months already logged are skipped; the amount is "needed per month from now".
 */
export async function upcomingGoalDeposits(env: Env, settings: Settings, from: string, to: string): Promise<ForecastEvent[]> {
  const goals = await all<Goal>(env, "SELECT * FROM savings_goals WHERE status = 'active'");
  const out: ForecastEvent[] = [];
  for (const goal of goals) {
    const contributions = await all<Contribution>(env, 'SELECT month, amount_minor FROM goal_contributions WHERE goal_id = ?', goal.id);
    const logged = new Set(contributions.map((c) => c.month));
    const plan = computePlan(goal, contributions, todayIn(settings.timezone).slice(0, 7));
    if (plan.needed_per_month_from_now_minor <= 0) continue;
    for (let month = from.slice(0, 7); month <= to.slice(0, 7); month = addMonthsToKey(month, 1)) {
      if (month < goal.start_month || month > goal.target_month || logged.has(month)) continue;
      const [y, m] = month.split('-').map(Number) as [number, number];
      const date = `${month}-${String(Math.min(goal.deposit_day, daysInMonth(y, m))).padStart(2, '0')}`;
      if (date < from || date > to) continue;
      out.push({ date, label: `Save for ${goal.name}`, amount_minor: -plan.needed_per_month_from_now_minor, kind: 'goal_deposit', ref: goal.id });
    }
  }
  return out;
}
