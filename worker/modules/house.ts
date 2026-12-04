// House: down-payment plan, FGTS and the financing simulator (SAC / Price).
// Everything is an estimate: rates change, banks decide. Money is integer minor units; floats live only inside
// rate math and are rounded back at the edge.

import { json, readJson, int, str, oneOf, badRequest, type Body } from '../core/http.ts';
import { all, first, run, nowIso } from '../core/db.ts';
import { addMonthsToKey, isValidDate, isValidMonth, monthsBetweenInclusive, todayIn, diffDays } from '../core/dates.ts';
import type { Router } from '../core/router.ts';
import { tr } from '../core/i18n.ts';
import type { NudgeProvider } from '../core/nudges.ts';
import type { Env } from '../env.ts';
import type { DownPaymentBasis, DownPaymentResult, Goal, GoalPlan, GoalWithPlan, HousePlan, HouseScenario, HouseSimulation, LoanSummary, Nudge, RateInfo, Settings } from '../../shared/types.ts';
import { getRate, refreshRatesIfStale } from '../integrations/bcb.ts';
import { withPlan } from './goals.ts';

const FGTS_YEARLY = 0.03;
const SCENARIO_OFFSETS = [0, 6, 12, 18, 24];

// ---------------------------------------------------------------- pure simulator
export interface SimInput {
  purchaseMonth: string;
  priceMinor: number;
  /** Savings-goal balance projected to the purchase month. */
  fundMinor: number;
  /** FGTS balance projected to the purchase month. */
  fgtsMinor: number;
  useFgts: boolean;
  /** Share of price, e.g. 0.05. */
  closingRate: number;
  /** Effective yearly loan rate, e.g. 0.115. */
  loanRateYear: number;
  years: number;
  incomeMinor: number | null;
  maxIncomeShare: number;
  minDownShare: number;
  amortization: 'sac' | 'price';
  /** Language of the problem texts (default English). */
  lang?: Pick<Settings, 'uiLanguage'>;
}

type Lang = Pick<Settings, 'uiLanguage'>;

/** Monthly rate from an effective yearly one: (1+annual)^(1/12) - 1. */
export function monthlyRate(annual: number): number {
  return Math.pow(1 + annual, 1 / 12) - 1;
}

/** First installment per unit of loan. */
function firstFactor(system: 'sac' | 'price', i: number, n: number): number {
  if (system === 'sac') return 1 / n + i;
  return i === 0 ? 1 / n : i / (1 - Math.pow(1 + i, -n));
}

function sacLoan(loan: number, i: number, n: number): LoanSummary {
  if (loan <= 0) return { first_installment_minor: 0, last_installment_minor: 0, total_interest_minor: 0, total_paid_minor: 0 };
  const amort = loan / n;
  const interest = Math.round((i * loan * (n + 1)) / 2); // sum of i * outstanding balance each month
  return {
    first_installment_minor: Math.round(amort + loan * i),
    last_installment_minor: Math.round(amort + amort * i),
    total_interest_minor: interest,
    total_paid_minor: loan + interest,
  };
}

function priceLoan(loan: number, i: number, n: number): LoanSummary {
  if (loan <= 0) return { first_installment_minor: 0, last_installment_minor: 0, total_interest_minor: 0, total_paid_minor: 0 };
  const pmt = Math.round(loan * firstFactor('price', i, n));
  return { first_installment_minor: pmt, last_installment_minor: pmt, total_interest_minor: pmt * n - loan, total_paid_minor: pmt * n };
}

export function simulateHouse(inp: SimInput): HouseSimulation {
  return { ...simulateCore(inp), max_price_minor: inp.incomeMinor && inp.incomeMinor > 0 ? maxPrice(inp) : null };
}

/** 38 -> "38", 30.1 -> "30.1": never rounds a breach away. */
function pct(n: number, lang: Lang): string {
  const r = Math.round(n * 10) / 10;
  const s = Number.isInteger(r) ? String(r) : r.toFixed(1);
  return lang.uiLanguage === 'pt-BR' ? s.replace('.', ',') : s;
}

function simulateCore(inp: SimInput): HouseSimulation {
  const lang: Lang = inp.lang ?? { uiLanguage: 'en' };
  const price = Math.max(0, Math.round(inp.priceMinor));
  const n = inp.years * 12;
  const i = monthlyRate(inp.loanRateYear);
  const funds = inp.fundMinor + (inp.useFgts ? inp.fgtsMinor : 0);
  const closing = Math.round(price * inp.closingRate);
  const available = funds - closing;
  const down = Math.min(price, Math.max(0, available));
  const loan = price - down;
  const sac = sacLoan(loan, i, n), pr = priceLoan(loan, i, n);
  const chosen = inp.amortization === 'sac' ? sac : pr;
  const downShare = price > 0 ? down / price : 0;
  const incomeShare = inp.incomeMinor && inp.incomeMinor > 0 ? chosen.first_installment_minor / inp.incomeMinor : null;

  const problems: string[] = [];
  if (price > 0) {
    if (available < 0) problems.push(tr(lang, 'finance.problem_closing'));
    if (downShare + 1e-9 < inp.minDownShare) {
      problems.push(tr(lang, 'finance.problem_down', { share: pct(Math.floor(downShare * 1000 + 1e-6) / 10, lang), min: pct(inp.minDownShare * 100, lang) }));
    }
    if (incomeShare !== null && incomeShare > inp.maxIncomeShare + 1e-9) {
      problems.push(tr(lang, 'finance.problem_income', { share: pct(Math.ceil(incomeShare * 1000 - 1e-6) / 10, lang), max: pct(inp.maxIncomeShare * 100, lang) }));
    }
  }

  return {
    purchase_month: inp.purchaseMonth,
    price_minor: price,
    fund_at_purchase_minor: Math.round(inp.fundMinor),
    fgts_at_purchase_minor: Math.round(inp.fgtsMinor),
    closing_costs_minor: closing,
    down_payment_minor: down,
    down_share: downShare,
    loan_minor: loan,
    months: n,
    sac, price: pr,
    income_share: incomeShare,
    ok: problems.length === 0,
    problems,
    max_price_minor: null,
  };
}

/**
 * Highest price (whole centavos) that passes both the down-payment and the income rule: a closed-form estimate
 * first, then a binary search on simulateCore(...).ok so the answer is exact at the cent (max passes, max + 1 fails).
 */
function maxPrice(inp: SimInput): number {
  const funds = Math.max(0, inp.fundMinor + (inp.useFgts ? inp.fgtsMinor : 0));
  const i = monthlyRate(inp.loanRateYear), n = inp.years * 12;
  const byDown = inp.minDownShare + inp.closingRate > 0 ? funds / (inp.minDownShare + inp.closingRate) : Infinity;
  const maxLoan = (inp.maxIncomeShare * (inp.incomeMinor ?? 0)) / firstFactor(inp.amortization, i, n);
  const byIncome = (funds + maxLoan) / (1 + inp.closingRate);
  const estimate = Math.floor(Math.min(byDown, byIncome));
  const ok = (p: number): boolean => simulateCore({ ...inp, priceMinor: p }).ok;
  let lo = 0;
  let hi = Number.isFinite(estimate) && estimate > 0 ? estimate + 100 : 100;
  for (let k = 0; k < 40 && ok(hi); k++) { lo = hi; hi *= 2; }
  if (ok(hi)) return hi; // unbounded in practice
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2);
    if (ok(mid)) lo = mid; else hi = mid;
  }
  return lo;
}

/** FGTS grown at 3% a year (monthly (1.03)^(1/12) - 1) with the employer deposit added each month. Estimate. */
export function fgtsAtPurchase(balanceMinor: number, balanceMonth: string, monthlyMinor: number, purchaseMonth: string): number {
  const months = monthsBetweenInclusive(balanceMonth, purchaseMonth) - 1;
  const g = Math.pow(1 + FGTS_YEARLY, 1 / 12);
  let bal = balanceMinor;
  for (let k = 0; k < months; k++) bal = bal * g + monthlyMinor;
  return Math.round(bal);
}

/**
 * The goal's balance in a given month: logged months use the real balance; the others use the re-planned
 * "needed per month from now" deposit and the goal's return. After the deadline the money only earns the return.
 */
export function fundAtMonth(goal: Goal, plan: GoalPlan, month: string): number {
  const r = Number(plan.monthly_return_used ?? goal.monthly_return) || 0;
  const dep = plan.needed_per_month_from_now_minor;
  let bal = goal.start_minor;
  if (month < goal.start_month) return bal;
  for (const row of plan.rows) {
    if (row.month > month) break;
    bal = row.actual_balance_minor !== null ? row.actual_balance_minor : (bal + dep) * (1 + r);
  }
  const extra = month > goal.target_month ? monthsBetweenInclusive(goal.target_month, month) - 1 : 0;
  for (let k = 0; k < extra; k++) bal *= 1 + r;
  return Math.round(bal);
}

// ---------------------------------------------------------------- plan storage
const DEFAULT_PLAN: HousePlan = {
  price_minor: null, purchase_month: null, goal_id: null, fgts_balance_minor: 0, fgts_balance_date: null, fgts_monthly_minor: 0,
  use_fgts: 1, loan_rate_year: '0.115', loan_years: 30, amortization: 'sac', gross_income_minor: null,
  closing_costs_rate: '0.05', max_income_share: '0.3', min_down_share: '0.2', updated_at: null,
};

async function loadPlan(env: Env): Promise<HousePlan> {
  const row = await first<HousePlan & { id: string }>(env, "SELECT * FROM house_plan WHERE id = 'main'");
  if (!row) return { ...DEFAULT_PLAN };
  const { id: _id, ...plan } = row;
  return plan;
}

function decimal(b: Body, key: string, fallback: string, min: number, max: number): string {
  if (!(key in b)) return fallback;
  const v = b[key];
  if (typeof v !== 'string' || !/^\d+(\.\d+)?$/.test(v) || Number(v) < min || Number(v) > max) {
    throw badRequest(`${key} must be a decimal string between ${min} and ${max}`);
  }
  return v;
}

function parsePlan(b: Body, base: HousePlan, today: string): HousePlan {
  const has = (k: string): boolean => k in b;
  const p: HousePlan = { ...base };
  if (has('price_minor')) p.price_minor = int(b, 'price_minor', { required: false, min: 0, max: 100_000_000_000 });
  if (has('purchase_month')) {
    p.purchase_month = str(b, 'purchase_month', { required: false, max: 7 });
    if (p.purchase_month !== null && !isValidMonth(p.purchase_month)) throw badRequest('purchase_month must be YYYY-MM');
  }
  if (has('goal_id')) p.goal_id = str(b, 'goal_id', { required: false, max: 80 });
  if (has('fgts_balance_minor')) p.fgts_balance_minor = int(b, 'fgts_balance_minor', { min: 0, max: 100_000_000_000 });
  if (has('fgts_balance_date')) {
    p.fgts_balance_date = str(b, 'fgts_balance_date', { required: false, max: 10 });
    if (p.fgts_balance_date !== null && !isValidDate(p.fgts_balance_date)) throw badRequest('fgts_balance_date must be YYYY-MM-DD');
  } else if (has('fgts_balance_minor') || b.fgts_confirm === true) {
    p.fgts_balance_date = today; // a new balance is "as of today" unless the app says otherwise
  }
  if (has('fgts_monthly_minor')) p.fgts_monthly_minor = int(b, 'fgts_monthly_minor', { min: 0, max: 100_000_000 });
  if (has('use_fgts')) {
    const v = b.use_fgts;
    if (v !== 0 && v !== 1 && typeof v !== 'boolean') throw badRequest('use_fgts must be 0 or 1');
    p.use_fgts = v ? 1 : 0;
  }
  p.loan_rate_year = decimal(b, 'loan_rate_year', base.loan_rate_year, 0, 0.5);
  if (has('loan_years')) p.loan_years = int(b, 'loan_years', { min: 1, max: 35 });
  if (has('amortization')) p.amortization = oneOf(b, 'amortization', ['sac', 'price'] as const);
  if (has('gross_income_minor')) p.gross_income_minor = int(b, 'gross_income_minor', { required: false, min: 0, max: 100_000_000_000 });
  p.closing_costs_rate = decimal(b, 'closing_costs_rate', base.closing_costs_rate, 0, 0.3);
  p.max_income_share = decimal(b, 'max_income_share', base.max_income_share, 0.01, 1);
  p.min_down_share = decimal(b, 'min_down_share', base.min_down_share, 0, 1);
  return p;
}

/** The goal the house plan draws its fund from: the chosen one, else the first active goal. */
async function houseGoal(env: Env, plan: HousePlan, settings: Settings): Promise<GoalWithPlan | null> {
  const goal = plan.goal_id
    ? await first<Goal>(env, 'SELECT * FROM savings_goals WHERE id = ?', plan.goal_id)
    : await first<Goal>(env, "SELECT * FROM savings_goals WHERE status = 'active' ORDER BY created_at LIMIT 1");
  return goal ? withPlan(env, goal, settings) : null;
}

function inputsFor(plan: HousePlan, goal: GoalWithPlan | null, month: string, price: number, today: string): SimInput {
  const balanceMonth = (plan.fgts_balance_date ?? today).slice(0, 7);
  return {
    purchaseMonth: month,
    priceMinor: price,
    fundMinor: goal ? fundAtMonth(goal, goal.plan, month) : 0,
    fgtsMinor: fgtsAtPurchase(plan.fgts_balance_minor, balanceMonth, plan.fgts_monthly_minor, month),
    useFgts: !!plan.use_fgts,
    closingRate: Number(plan.closing_costs_rate),
    loanRateYear: Number(plan.loan_rate_year),
    years: plan.loan_years,
    incomeMinor: plan.gross_income_minor,
    maxIncomeShare: Number(plan.max_income_share),
    minDownShare: Number(plan.min_down_share),
    amortization: plan.amortization,
  };
}

function simulateFor(plan: HousePlan, goal: GoalWithPlan | null, today: string, lang: Lang): HouseSimulation | null {
  if (plan.price_minor === null || !plan.purchase_month) return null;
  return simulateHouse({ ...inputsFor(plan, goal, plan.purchase_month, plan.price_minor, today), lang });
}

function scenariosFor(plan: HousePlan, goal: GoalWithPlan | null, today: string): HouseScenario[] {
  if (!plan.purchase_month) return [];
  return SCENARIO_OFFSETS.map((offset) => {
    const month = addMonthsToKey(plan.purchase_month!, offset);
    const probe = simulateHouse(inputsFor(plan, goal, month, plan.price_minor ?? 0, today));
    // With income known, every column describes the highest affordable price; otherwise the saved price.
    const ref = probe.max_price_minor !== null ? probe.max_price_minor : plan.price_minor;
    if (ref === null || ref <= 0) {
      // No price and no income: an all-cash purchase, i.e. price P with P + closing costs = fund + FGTS.
      const funds = Math.max(0, probe.fund_at_purchase_minor + (plan.use_fgts ? probe.fgts_at_purchase_minor : 0));
      return { purchase_month: month, down_payment_minor: Math.floor(funds / (1 + Number(plan.closing_costs_rate))), max_price_minor: probe.max_price_minor, first_installment_minor: null };
    }
    const at = ref === (plan.price_minor ?? 0) ? probe : simulateHouse(inputsFor(plan, goal, month, ref, today));
    const chosen = plan.amortization === 'sac' ? at.sac : at.price;
    return { purchase_month: month, down_payment_minor: at.down_payment_minor, max_price_minor: probe.max_price_minor, first_installment_minor: chosen.first_installment_minor };
  });
}

async function view(env: Env, settings: Settings, plan: HousePlan): Promise<{ plan: HousePlan; simulation: HouseSimulation | null; scenarios: HouseScenario[]; cdi: RateInfo | null }> {
  const today = todayIn(settings.timezone);
  const goal = await houseGoal(env, plan, settings);
  return { plan, simulation: simulateFor(plan, goal, today, settings), scenarios: scenariosFor(plan, goal, today), cdi: await getRate(env, 'cdi_annual') };
}

// ---------------------------------------------------------------- v5: house hunting helpers
export interface DownPaymentInputs { fundMinor: number; fgtsMinor: number; useFgts: boolean; closingRate: number; minDownShare: number }

/** The simulator's down-payment rule for one price: down = min(price, fund + FGTS − closing costs); ok = down ≥ min share. */
export function downPaymentCheck(priceMinor: number, b: DownPaymentInputs): DownPaymentResult {
  const price = Math.max(0, Math.round(priceMinor));
  const funds = b.fundMinor + (b.useFgts ? b.fgtsMinor : 0);
  const down = Math.min(price, Math.max(0, funds - Math.round(price * b.closingRate)));
  const share = price > 0 ? down / price : 0;
  return {
    down_payment_minor: down,
    share,
    ok: price > 0 && share + 1e-9 >= b.minDownShare,
    shortfall_minor: Math.max(0, Math.ceil(price * b.minDownShare) - down),
  };
}

/** The purchase month: the House plan's, else the house goal's target month; null when neither exists. */
function purchaseMonth(plan: HousePlan, goal: GoalWithPlan | null): string | null {
  return plan.purchase_month ?? goal?.target_month ?? null;
}

/** Fund and FGTS at the purchase month, computed once for a whole list of listings. */
export async function houseBasis(env: Env, settings: Settings): Promise<DownPaymentBasis | null> {
  const plan = await loadPlan(env);
  const goal = await houseGoal(env, plan, settings);
  const month = purchaseMonth(plan, goal);
  if (!month) return null;
  const inp = inputsFor(plan, goal, month, 0, todayIn(settings.timezone));
  return { month, fund_minor: Math.round(inp.fundMinor), fgts_minor: Math.round(inp.fgtsMinor), use_fgts: inp.useFgts, closing_rate: inp.closingRate, min_down_share: inp.minDownShare };
}

/** The House plan's first loan instalment (its own system, SAC or Price) if this price were bought at the purchase month. */
export async function costAtPrice(env: Env, settings: Settings, priceMinor: number): Promise<{ system: 'sac' | 'price'; first_installment_minor: number } | null> {
  const plan = await loadPlan(env);
  const goal = await houseGoal(env, plan, settings);
  const month = purchaseMonth(plan, goal);
  if (!month) return null;
  const sim = simulateHouse(inputsFor(plan, goal, month, priceMinor, todayIn(settings.timezone)));
  const chosen = plan.amortization === 'sac' ? sim.sac : sim.price;
  return { system: plan.amortization, first_installment_minor: chosen.first_installment_minor };
}

export function register(router: Router): void {
  router.get('/api/rates', async ({ env }) => json({ cdi: await getRate(env, 'cdi_annual'), selic: await getRate(env, 'selic_annual') }));

  router.post('/api/rates/refresh', async ({ env }) => {
    const { updated } = await refreshRatesIfStale(env, new Date(), fetch, true);
    return json({ updated, cdi: await getRate(env, 'cdi_annual'), selic: await getRate(env, 'selic_annual') });
  });

  router.get('/api/house', async ({ env, settings }) => json(await view(env, settings, await loadPlan(env))));

  router.put('/api/house', async ({ request, env, settings }) => {
    const plan = parsePlan(await readJson(request), await loadPlan(env), todayIn(settings.timezone));
    if (plan.goal_id && !(await first(env, 'SELECT id FROM savings_goals WHERE id = ?', plan.goal_id))) throw badRequest('goal_id does not exist');
    plan.updated_at = nowIso();
    await run(env,
      `INSERT INTO house_plan (id, price_minor, purchase_month, goal_id, fgts_balance_minor, fgts_balance_date, fgts_monthly_minor, use_fgts,
         loan_rate_year, loan_years, amortization, gross_income_minor, closing_costs_rate, max_income_share, min_down_share, updated_at)
       VALUES ('main', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET price_minor = excluded.price_minor, purchase_month = excluded.purchase_month, goal_id = excluded.goal_id,
         fgts_balance_minor = excluded.fgts_balance_minor, fgts_balance_date = excluded.fgts_balance_date, fgts_monthly_minor = excluded.fgts_monthly_minor,
         use_fgts = excluded.use_fgts, loan_rate_year = excluded.loan_rate_year, loan_years = excluded.loan_years, amortization = excluded.amortization,
         gross_income_minor = excluded.gross_income_minor, closing_costs_rate = excluded.closing_costs_rate, max_income_share = excluded.max_income_share,
         min_down_share = excluded.min_down_share, updated_at = excluded.updated_at`,
      plan.price_minor, plan.purchase_month, plan.goal_id, plan.fgts_balance_minor, plan.fgts_balance_date, plan.fgts_monthly_minor, plan.use_fgts,
      plan.loan_rate_year, plan.loan_years, plan.amortization, plan.gross_income_minor, plan.closing_costs_rate, plan.max_income_share,
      plan.min_down_share, plan.updated_at);
    return json(await view(env, settings, plan));
  });

  /** What-if: overrides on top of the saved plan; nothing is stored. */
  router.post('/api/house/simulate', async ({ request, env, settings }) => {
    const today = todayIn(settings.timezone);
    const plan = parsePlan(await readJson(request), await loadPlan(env), today);
    if (plan.price_minor === null || !plan.purchase_month) throw badRequest('price_minor and purchase_month are needed to simulate');
    return json({ simulation: simulateFor(plan, await houseGoal(env, plan, settings), today, settings) });
  });
}

// ---------------------------------------------------------------- nudges
function brl(minor: number, settings: Settings): string {
  return new Intl.NumberFormat(settings.locale || 'pt-BR', { style: 'currency', currency: settings.currency || 'BRL', maximumFractionDigits: 0 }).format(minor / 100);
}

/** House nudges: refresh the FGTS balance once a month; tell when the house fund is behind plan. */
export const nudgeProvider: NudgeProvider = {
  module: 'house',
  async listNudges(env: Env, settings: Settings): Promise<Nudge[]> {
    const out: Nudge[] = [];
    const today = todayIn(settings.timezone);
    const plan = await loadPlan(env);

    if (plan.updated_at && plan.fgts_balance_date && (plan.fgts_balance_minor > 0 || plan.fgts_monthly_minor > 0) && diffDays(plan.fgts_balance_date, today) > 35) {
      out.push({
        id: `house:fgts_update:${today.slice(0, 7)}`,
        module: 'house', kind: 'fgts_update', severity: 'info',
        title: tr(settings, 'finance.fgts_title'),
        body: tr(settings, 'finance.fgts_body', { date: plan.fgts_balance_date }),
        push: false,
        actions: [{ label: tr(settings, 'finance.fgts_same'), method: 'PUT', path: '/api/house', body: { fgts_confirm: true }, dismisses: true, style: 'secondary' }],
      });
    }

    const goal = await houseGoal(env, plan, settings);
    if (goal && goal.status === 'active' && goal.plan.status === 'behind') {
      out.push({
        id: `house:goal_behind:${goal.id}:${today.slice(0, 7)}`,
        module: 'house', kind: 'goal_behind', severity: 'warn',
        title: tr(settings, 'finance.goal_behind_title', { name: goal.name, gap: brl(-goal.plan.gap_minor, settings) }),
        body: tr(settings, 'finance.goal_behind_body', { need: brl(goal.plan.needed_per_month_from_now_minor, settings), target: brl(goal.target_minor, settings), month: goal.target_month }),
        push: false,
        actions: [],
      });
    }
    return out;
  },
};
