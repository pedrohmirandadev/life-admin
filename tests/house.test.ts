// House: goals with CDI return, BCB rates, the pure house simulator and the House API.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { handle } from '../worker/index.ts';
import { createD1, applyMigrations, createR2 } from '../scripts/shims.ts';
import { computePlan, netMonthlyReturn, irRate } from '../worker/modules/goals.ts';
import { refreshRatesIfStale, getRate, parseSgsValue, parseSgsDate } from '../worker/integrations/bcb.ts';
import { simulateHouse, fgtsAtPurchase, fundAtMonth, monthlyRate, type SimInput } from '../worker/modules/house.ts';
import type { Env } from '../worker/env.ts';
import { addMonthsToKey } from '../worker/core/dates.ts';
import type { Goal } from '../shared/types.ts';

const ORIGIN = 'https://life.example.workers.dev';
let env: Env;
let cookie = '';
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

async function call(method: string, path: string, body?: object): Promise<{ status: number; data: Json; res: Response }> {
  const init: RequestInit & { headers: Record<string, string> } = { method, headers: { origin: ORIGIN, cookie } };
  if (body !== undefined) { init.body = JSON.stringify(body); init.headers['content-type'] = 'application/json'; }
  const res = await handle(new Request(ORIGIN + path, init), env);
  const data: Json = (res.headers.get('content-type') || '').includes('json') ? await res.json() : null;
  return { status: res.status, data, res };
}

before(async () => {
  const DB = createD1();
  applyMigrations(DB);
  env = { DB, VAULT: createR2(), APP_PASSWORD: 'correct horse battery', SESSION_SECRET: 'x'.repeat(40) };
  const ok = await call('POST', '/api/login', { password: 'correct horse battery' });
  cookie = (ok.res.headers.get('set-cookie') ?? '').split(';')[0]!;
});

// ---------------------------------------------------------------- goals: CDI return
test('irRate: IR by average holding time (months remaining / 2)', () => {
  assert.equal(irRate('taxed', 12), 0.225); // 6 months average
  assert.equal(irRate('taxed', 13), 0.2);
  assert.equal(irRate('taxed', 24), 0.2);
  assert.equal(irRate('taxed', 25), 0.175);
  assert.equal(irRate('taxed', 48), 0.175);
  assert.equal(irRate('taxed', 49), 0.15);
  assert.equal(irRate('exempt', 3), 0);
});

test('netMonthlyReturn matches an independent calculation', () => {
  const monthly = Math.pow(1.149, 1 / 12) - 1;
  assert.ok(Math.abs(netMonthlyReturn(0.149, 1, 'taxed', 24) - monthly * 0.8) < 1e-12);
  assert.ok(Math.abs(netMonthlyReturn(0.149, 0.9, 'taxed', 60) - monthly * 0.9 * 0.85) < 1e-12);
  assert.ok(Math.abs(netMonthlyReturn(0.149, 1, 'exempt', 24) - monthly) < 1e-12);
});

const baseGoal: Goal = {  // R$100k in 13 months from zero: the skill's reference case
  id: 'g1', name: 'House fund', target_minor: 10_000_000, currency: 'BRL', start_month: '2026-12', target_month: '2027-12',
  start_minor: 0, monthly_return: '0.0075', deposit_day: 5, where_kept: null, status: 'active',
  return_mode: 'fixed', cdi_percent: '1', tax_mode: 'taxed', updated_at: '2026-11-29T00:00:00.000Z',
};

test('computePlan: fixed mode keeps the reference PMT (R$7,297.46)', () => {
  const p = computePlan(baseGoal, [], '2026-12');
  assert.equal(p.plan_deposit_minor, 729_746);
  assert.equal(p.rate_source, 'fixed');
  assert.equal(p.monthly_return_used, '0.0075');
});

test('computePlan: cdi mode uses the CDI rate; falls back to the stored return without one', () => {
  const g: Goal = { ...baseGoal, return_mode: 'cdi' };
  const none = computePlan(g, [], '2026-12', null);
  assert.equal(none.rate_source, 'cdi_unavailable');
  assert.equal(none.plan_deposit_minor, 729_746);
  const withRate = computePlan(g, [], '2026-12', 0.149);
  assert.equal(withRate.rate_source, 'cdi');
  const r = netMonthlyReturn(0.149, 1, 'taxed', 13);
  assert.ok(Math.abs(Number(withRate.monthly_return_used) - r) < 1e-7);
  assert.notEqual(withRate.plan_deposit_minor, 729_746);
});

// ---------------------------------------------------------------- BCB rates
test('parseSgsValue: comma and dot decimals become decimal fractions', () => {
  assert.equal(parseSgsValue('14,90'), '0.149');
  assert.equal(parseSgsValue('14.90'), '0.149');
  assert.equal(parseSgsValue('10.5'), '0.105');
  assert.equal(parseSgsValue('0,05'), '0.0005');
  assert.equal(parseSgsValue('100'), '1');
  assert.equal(parseSgsValue('abc'), null);
  assert.equal(parseSgsValue(''), null);
  assert.equal(parseSgsValue('-1'), null);
  assert.equal(parseSgsValue(14.9), null);
  assert.equal(parseSgsValue('0'), null);
  assert.equal(parseSgsValue('0,00'), null);
  assert.equal(parseSgsDate('27/11/2026'), '2026-11-27');
  assert.equal(parseSgsDate('99/99/2026'), null);
  assert.equal(parseSgsDate('31/02/2026'), null);
});

test('forced refresh: rate-limited by attempt time even when BCB is down', async () => {
  const DB = createD1(); applyMigrations(DB);
  const e: Env = { ...env, DB };
  const calls: string[] = [];
  const t0 = new Date('2026-11-27T12:00:00Z');
  await refreshRatesIfStale(e, t0, fakeFetch(calls, true), true);
  assert.equal(calls.length, 2);
  await refreshRatesIfStale(e, new Date(t0.getTime() + 60_000), fakeFetch(calls, true), true);
  assert.equal(calls.length, 2, 'second tap within 5 minutes makes no requests');
  await refreshRatesIfStale(e, new Date(t0.getTime() + 6 * 60_000), fakeFetch(calls, true), true);
  assert.equal(calls.length, 4);
});

function fakeFetch(calls: string[], fail = false): typeof fetch {
  return (async (url: string | URL | Request) => {
    const u = String(url);
    calls.push(u);
    if (fail) throw new Error('network down');
    const value = u.includes('sgs.4389/') ? '14,90' : '15.00';
    return new Response(JSON.stringify([{ data: '27/11/2026', valor: value }]), { status: 200 });
  }) as typeof fetch;
}

test('refreshRatesIfStale: stores both series, once a day, never throws', async () => {
  const calls: string[] = [];
  const now = new Date('2026-11-27T12:00:00Z');
  assert.deepEqual(await refreshRatesIfStale(env, now, fakeFetch(calls, true)), { updated: false });
  assert.equal(await getRate(env, 'cdi_annual'), null);

  const later = new Date('2026-11-27T14:00:00Z'); // a failed attempt blocks retries for 1 hour
  const blocked = calls.length;
  assert.deepEqual(await refreshRatesIfStale(env, new Date('2026-11-27T12:30:00Z'), fakeFetch(calls)), { updated: false });
  assert.equal(calls.length, blocked, 'no outbound request within 1 h of a failed attempt');
  const r = await refreshRatesIfStale(env, later, fakeFetch(calls));
  assert.equal(r.updated, true);
  const cdi = await getRate(env, 'cdi_annual');
  assert.equal(cdi?.value, '0.149');
  assert.equal(cdi?.date, '2026-11-27');
  assert.equal((await getRate(env, 'selic_annual'))?.value, '0.15');
  assert.ok(calls.some((c) => c.includes('bcdata.sgs.4389/dados/ultimos/1?formato=json')));
  assert.ok(calls.some((c) => c.includes('bcdata.sgs.432/dados/ultimos/1?formato=json')));

  const before = calls.length;
  assert.deepEqual(await refreshRatesIfStale(env, new Date('2026-11-27T20:00:00Z'), fakeFetch(calls)), { updated: false });
  assert.equal(calls.length, before);
  assert.equal((await refreshRatesIfStale(env, new Date('2026-11-28T15:00:00Z'), fakeFetch(calls))).updated, true);
});

test('refreshRatesIfStale: bad payloads are ignored', async () => {
  const DB = createD1(); applyMigrations(DB);
  const e: Env = { ...env, DB };
  const bad = (async () => new Response('<html>oops</html>', { status: 200 })) as unknown as typeof fetch;
  assert.deepEqual(await refreshRatesIfStale(e, new Date(), bad), { updated: false });
  const err = (async () => new Response('x', { status: 500 })) as unknown as typeof fetch;
  assert.deepEqual(await refreshRatesIfStale(e, new Date(), err), { updated: false });
  assert.equal(await getRate(e, 'cdi_annual'), null);
});

// ---------------------------------------------------------------- simulator
/** Independent references: month-by-month balance walk, no closed-form shortcuts. */
function sacReference(loan: number, annual: number, years: number) {
  const i = Math.pow(1 + annual, 1 / 12) - 1, n = years * 12, amort = loan / n;
  let balance = loan, interest = 0, first = 0, last = 0;
  for (let k = 0; k < n; k++) {
    const inst = amort + balance * i;
    interest += balance * i;
    if (k === 0) first = inst;
    if (k === n - 1) last = inst;
    balance -= amort;
  }
  return { first, last, interest };
}
function priceReference(loan: number, annual: number, years: number) {
  const i = Math.pow(1 + annual, 1 / 12) - 1, n = years * 12;
  let lo = 0, hi = loan;
  for (let it = 0; it < 200; it++) {
    const mid = (lo + hi) / 2;
    let b = loan;
    for (let k = 0; k < n; k++) b = b * (1 + i) - mid;
    if (b > 0) lo = mid; else hi = mid;
  }
  return lo;
}

const baseSim: SimInput = {
  purchaseMonth: '2027-12', priceMinor: 50_000_000, fundMinor: 10_000_000, fgtsMinor: 4_000_000, useFgts: true,
  closingRate: 0.05, loanRateYear: 0.115, years: 30, incomeMinor: 1_500_000, maxIncomeShare: 0.3, minDownShare: 0.2,
  amortization: 'sac',
};

test('monthlyRate: (1+annual)^(1/12) - 1', () => {
  assert.ok(Math.abs(monthlyRate(0.12) - 0.009488792934583046) < 1e-12);
  assert.equal(monthlyRate(0), 0);
});

test('simulator: SAC and Price match independent references for a R$400,000 loan at 11.5% for 30 years', () => {
  // price 500k, closing 5% = 25k, fund 80k + FGTS 20k = 100k -> down 75k... choose so loan is exactly 400k:
  // down = 100k - 0.05*price; price - down = 400k -> 1.05*price = 500k -> price = 476,190.47...; use closing 0 instead.
  const s = simulateHouse({ ...baseSim, priceMinor: 50_000_000, fundMinor: 8_000_000, fgtsMinor: 2_000_000, closingRate: 0, incomeMinor: null });
  assert.equal(s.loan_minor, 40_000_000);
  const sac = sacReference(40_000_000, 0.115, 30);
  assert.ok(Math.abs(s.sac.first_installment_minor - sac.first) <= 1, `${s.sac.first_installment_minor} vs ${sac.first}`);
  assert.ok(Math.abs(s.sac.last_installment_minor - sac.last) <= 1);
  assert.ok(Math.abs(s.sac.total_interest_minor - sac.interest) <= 2);
  assert.equal(s.sac.total_paid_minor, s.loan_minor + s.sac.total_interest_minor);
  const pmt = priceReference(40_000_000, 0.115, 30);
  assert.ok(Math.abs(s.price.first_installment_minor - pmt) <= 1, `${s.price.first_installment_minor} vs ${pmt}`);
  assert.equal(s.price.first_installment_minor, s.price.last_installment_minor);
  assert.ok(Math.abs(s.price.total_interest_minor - (pmt * 360 - 40_000_000)) <= 360);
  assert.ok(s.sac.first_installment_minor > s.price.first_installment_minor);
  assert.ok(s.sac.total_interest_minor < s.price.total_interest_minor);
  for (const v of [s.loan_minor, s.sac.first_installment_minor, s.price.total_paid_minor, s.max_price_minor ?? 0]) assert.ok(Number.isInteger(v));
});

test('simulator: down payment = fund + FGTS - closing costs; FGTS not used when off', () => {
  const s = simulateHouse({ ...baseSim });
  assert.equal(s.closing_costs_minor, 2_500_000);
  assert.equal(s.down_payment_minor, 10_000_000 + 4_000_000 - 2_500_000);
  assert.equal(s.loan_minor, 50_000_000 - s.down_payment_minor);
  assert.equal(s.fgts_at_purchase_minor, 4_000_000);
  const noFgts = simulateHouse({ ...baseSim, useFgts: false });
  assert.equal(noFgts.down_payment_minor, 10_000_000 - 2_500_000);
});

test('simulator: down payment never exceeds the price; no loan then', () => {
  const s = simulateHouse({ ...baseSim, priceMinor: 5_000_000, fundMinor: 90_000_000 });
  assert.equal(s.down_payment_minor, 5_000_000);
  assert.equal(s.loan_minor, 0);
  assert.equal(s.sac.first_installment_minor, 0);
  assert.equal(s.price.total_interest_minor, 0);
  assert.equal(s.ok, true);
});

test('simulator: problems follow the UI language (pt-BR uses decimal commas)', () => {
  const s = simulateHouse({ ...baseSim, priceMinor: 100_000_000, fundMinor: 11_000_000, fgtsMinor: 4_000_000, closingRate: 0.05, lang: { uiLanguage: 'pt-BR' } });
  assert.ok(s.problems.includes('A entrada é de 10%; os bancos costumam pedir pelo menos 20%'), s.problems.join('|'));
  assert.ok(s.problems.some((p) => p.startsWith('A primeira parcela é ')), s.problems.join('|'));
});

test('simulator: problems in plain English', () => {
  const s = simulateHouse({ ...baseSim, priceMinor: 100_000_000, fundMinor: 11_000_000, fgtsMinor: 4_000_000, closingRate: 0.05 });
  // down = 15M - 5M = 10M -> 10%
  assert.equal(s.ok, false);
  assert.ok(s.problems.includes('Down payment is 10%; banks usually ask for at least 20%'), s.problems.join('|'));
  const incomeProblem = s.problems.find((p) => p.startsWith('First installment is'));
  assert.ok(incomeProblem?.endsWith('of income; banks allow up to 30%'), s.problems.join('|'));
  const tiny = simulateHouse({ ...baseSim, priceMinor: 100_000_000, fundMinor: 100_000, fgtsMinor: 0, useFgts: false });
  assert.ok(tiny.problems.some((p) => p.includes('closing costs')));
  assert.equal(tiny.down_payment_minor, 0);
});

test('simulator: max_price satisfies both rules and +1% breaks one', () => {
  const s = simulateHouse({ ...baseSim });
  assert.ok(s.max_price_minor !== null && s.max_price_minor > 0);
  const at = simulateHouse({ ...baseSim, priceMinor: s.max_price_minor! });
  assert.equal(at.ok, true, at.problems.join('|'));
  const over = simulateHouse({ ...baseSim, priceMinor: Math.round(s.max_price_minor! * 1.01) });
  assert.equal(over.ok, false);
  assert.equal(simulateHouse({ ...baseSim, incomeMinor: null }).max_price_minor, null);
  assert.equal(simulateHouse({ ...baseSim, fundMinor: 0, fgtsMinor: 0 }).max_price_minor, 0);
});

test('simulator: max_price works for the Price system too', () => {
  const s = simulateHouse({ ...baseSim, amortization: 'price', incomeMinor: 400_000 });
  const at = simulateHouse({ ...baseSim, amortization: 'price', incomeMinor: 400_000, priceMinor: s.max_price_minor! });
  assert.equal(at.ok, true, at.problems.join('|'));
  assert.ok(at.income_share !== null && at.income_share <= 0.3 + 1e-9);
});

test('fgtsAtPurchase: 3% a year plus monthly deposits', () => {
  const g = Math.pow(1.03, 1 / 12);
  const expected = 1_000_000 * Math.pow(g, 12) + 50_000 * ((Math.pow(g, 12) - 1) / (g - 1));
  const got = fgtsAtPurchase(1_000_000, '2026-11', 50_000, '2027-11');
  assert.ok(Math.abs(got - expected) <= 1, `${got} vs ${expected}`);
  assert.equal(fgtsAtPurchase(1_000_000, '2026-11', 50_000, '2026-11'), 1_000_000);
  assert.equal(fgtsAtPurchase(1_000_000, '2026-11', 50_000, '2026-01'), 1_000_000);
});

test('fundAtMonth: actual balance so far plus planned deposits after', () => {
  const g: Goal = { ...baseGoal, start_minor: 1_000_000, target_minor: 2_200_000, monthly_return: '0', start_month: '2026-12', target_month: '2027-11' };
  const plan = computePlan(g, [{ month: '2026-12', amount_minor: 100_000 }], '2027-01');
  assert.equal(fundAtMonth(g, plan, '2026-12'), 1_100_000);
  assert.equal(fundAtMonth(g, plan, '2027-05'), 1_600_000);
  assert.equal(fundAtMonth(g, plan, '2027-11'), 2_200_000);
  assert.equal(fundAtMonth(g, plan, '2028-03'), 2_200_000); // after the goal: no more deposits, 0% return
  assert.equal(fundAtMonth(g, plan, '2026-10'), 1_000_000);
});

// ---------------------------------------------------------------- API
test('rates API: empty, then refresh with stored values', async () => {
  const DB = createD1(); applyMigrations(DB);
  const saved = env; env = { ...env, DB };
  try {
    assert.deepEqual((await call('GET', '/api/rates')).data, { cdi: null, selic: null });
    await DB.prepare("INSERT INTO rates (key, value, date, source, fetched_at) VALUES ('cdi_annual','0.149','2026-11-27','bcb-sgs-4389','2026-11-27T12:00:00.000Z')").run();
    const r = (await call('GET', '/api/rates')).data;
    assert.equal(r.cdi.value, '0.149');
    assert.equal(r.selic, null);
    assert.equal((await call('POST', '/api/rates/refresh', {})).status, 200);
  } finally { env = saved; }
});

test('goals API: return_mode, cdi_percent and tax_mode round-trip and validate', async () => {
  const created = await call('POST', '/api/goals', {
    name: 'House fund', target_minor: 10_000_000, start_minor: 5_500_000, start_month: '2026-12', target_month: '2027-12',
    monthly_return: '0.0075', return_mode: 'cdi', cdi_percent: '1.1', tax_mode: 'exempt',
  });
  assert.equal(created.status, 201);
  const g = created.data.goal;
  assert.equal(g.return_mode, 'cdi');
  assert.equal(g.cdi_percent, '1.1');
  assert.equal(g.tax_mode, 'exempt');
  assert.ok(['cdi', 'cdi_unavailable'].includes(g.plan.rate_source));
  assert.equal((await call('POST', '/api/goals', { name: 'x', target_minor: 100, start_month: '2026-12', target_month: '2027-12', return_mode: 'bogus' })).status, 400);
  assert.equal((await call('POST', '/api/goals', { name: 'x', target_minor: 100, start_month: '2026-12', target_month: '2027-12', cdi_percent: '9' })).status, 400);
  const upd = await call('PUT', `/api/goals/${g.id}`, { return_mode: 'fixed' });
  assert.equal(upd.data.goal.return_mode, 'fixed');
  assert.equal(upd.data.goal.plan.rate_source, 'fixed');
  await call('PUT', `/api/goals/${g.id}`, { return_mode: 'cdi', tax_mode: 'taxed', cdi_percent: '1' });
  await env.DB.prepare("INSERT INTO rates (key, value, date, source, fetched_at) VALUES ('cdi_annual','0.149','2026-11-27','bcb','2026-11-27T12:00:00.000Z') ON CONFLICT(key) DO NOTHING").run();
  const withRate = (await call('GET', '/api/goals')).data.goals.find((x: Json) => x.id === g.id);
  assert.equal(withRate.plan.rate_source, 'cdi');
});

test('house API: defaults, save plan, simulate, scenarios, validation', async () => {
  const empty = await call('GET', '/api/house');
  assert.equal(empty.status, 200);
  assert.equal(empty.data.plan.loan_years, 30);
  assert.equal(empty.data.simulation, null);
  assert.deepEqual(empty.data.scenarios, []);

  const saved = await call('PUT', '/api/house', {
    price_minor: 40_000_000, purchase_month: '2027-12', fgts_balance_minor: 2_000_000, fgts_monthly_minor: 40_000,
    gross_income_minor: 1_200_000, amortization: 'price',
  });
  assert.equal(saved.status, 200);
  assert.ok(saved.data.plan.fgts_balance_date, 'balance date is stamped when the balance changes');
  assert.equal(saved.data.plan.updated_at !== null, true);
  const sim = saved.data.simulation;
  assert.equal(sim.purchase_month, '2027-12');
  assert.ok(sim.fund_at_purchase_minor > 0);
  assert.ok(sim.fgts_at_purchase_minor > 2_000_000);
  assert.equal(saved.data.scenarios.length, 5);
  assert.deepEqual(saved.data.scenarios.map((s: Json) => s.purchase_month), ['2027-12', '2028-06', '2028-12', '2029-06', '2029-12']);
  const downs = saved.data.scenarios.map((s: Json) => s.down_payment_minor);
  assert.ok(downs.every((d: number) => Number.isInteger(d)));

  const again = (await call('GET', '/api/house')).data;
  assert.equal(again.plan.price_minor, 40_000_000);

  const over = await call('POST', '/api/house/simulate', { price_minor: 60_000_000, use_fgts: 0 });
  assert.equal(over.status, 200);
  assert.equal(over.data.simulation.price_minor, 60_000_000);
  assert.equal((await call('GET', '/api/house')).data.plan.price_minor, 40_000_000, 'simulate saves nothing');

  assert.equal((await call('PUT', '/api/house', { loan_years: 50 })).status, 400);
  assert.equal((await call('PUT', '/api/house', { loan_rate_year: '1.5' })).status, 400);
  assert.equal((await call('PUT', '/api/house', { amortization: 'x' })).status, 400);
  assert.equal((await call('PUT', '/api/house', { purchase_month: '2027-13' })).status, 400);
});

test('house nudges: fgts_update after 35 days; goal_behind; ids are stable', async () => {
  const { nudgeProvider } = await import('../worker/modules/house.ts');
  const settings = { currency: 'BRL', locale: 'pt-BR', timezone: 'America/Sao_Paulo', privacyMode: false, lockAfterMinutes: 5, uiLanguage: 'en' as const, allowanceCushionMinor: 0, reviewHour: 18, showAllowanceOnHome: true };
  await env.DB.prepare("UPDATE house_plan SET fgts_balance_date = '2020-01-01' WHERE id = 'main'").run();
  const a = await nudgeProvider.listNudges(env, settings);
  const b = await nudgeProvider.listNudges(env, settings);
  const f = a.find((n) => n.kind === 'fgts_update');
  assert.ok(f);
  assert.equal(f!.id, b.find((n) => n.kind === 'fgts_update')!.id);
  assert.ok(f!.actions.every((x) => x.path === '/api/house' && x.method === 'PUT'));
  await env.DB.prepare("UPDATE house_plan SET fgts_balance_date = ?").bind(new Date().toISOString().slice(0, 10)).run();
  assert.equal((await nudgeProvider.listNudges(env, settings)).some((n) => n.kind === 'fgts_update'), false);
});

// ---------------------------------------------------------------- review fixes
const cdiGoal: Goal = { ...baseGoal, start_minor: 5_500_000, start_month: '2026-12', target_month: '2029-12', return_mode: 'cdi', cdi_percent: '1', tax_mode: 'taxed' };

test('cdi mode: the IR bracket follows the goal length, so the rate is constant over its life', () => {
  const a = computePlan(cdiGoal, [], '2026-12', 0.149).monthly_return_used;
  const b = computePlan(cdiGoal, [], '2028-10', 0.149).monthly_return_used;
  const c = computePlan(cdiGoal, [], '2029-11', 0.149).monthly_return_used;
  assert.equal(a, b);
  assert.equal(b, c);
  // 37 months -> 18.5 average -> 17.5%
  assert.ok(Math.abs(Number(a) - netMonthlyReturn(0.149, 1, 'taxed', 37)) < 1e-7);
});

function follow(goal: Goal, cdis: number[], skip: number | null): { statuses: string[] } {
  const contribs: { month: string; amount_minor: number }[] = [];
  const statuses: string[] = [];
  const n = 37;
  for (let k = 0; k < n; k++) {
    const month = addMonthsToKey(goal.start_month, k);
    const cdi = cdis[k % cdis.length]!;
    const dep = k === skip ? 0 : computePlan(goal, contribs, month, cdi).needed_per_month_from_now_minor;
    contribs.push({ month, amount_minor: dep });
    statuses.push(computePlan(goal, contribs, month, cdi).status);
  }
  return { statuses };
}

test('status: depositing exactly what is asked never flips to behind (bracket edges, CDI moves of 0.5 pp)', () => {
  for (const g of [cdiGoal, { ...cdiGoal, return_mode: 'fixed' as const }, { ...cdiGoal, target_month: '2028-06' }]) {
    for (const after of [0.149, 0.154, 0.144]) {
      const { statuses } = follow(g, [...Array(12).fill(0.149), ...Array(25).fill(after)], null);
      assert.ok(!statuses.includes('behind'), `${after}: ${statuses.join(',')}`);
    }
  }
});

test('status: a skipped month still shows behind', () => {
  const { statuses } = follow(cdiGoal, [0.149], 3);
  assert.equal(statuses[3], 'behind');
  const fixed = follow({ ...cdiGoal, return_mode: 'fixed' }, [0.149], 3);
  assert.equal(fixed.statuses[3], 'behind');
});

// max price: binary-searched on whole centavos
test('max_price is the exact boundary: passes at max, fails at max + 1 centavo', () => {
  const cases: Partial<SimInput>[] = [
    {},
    { loanRateYear: 0 },
    { loanRateYear: 0, amortization: 'price', incomeMinor: 200_000 },
    { loanRateYear: 0.115, years: 30, incomeMinor: 1_200_000, fundMinor: 9_000_000, fgtsMinor: 3_000_000 },
    { amortization: 'price', loanRateYear: 0.115, years: 30, incomeMinor: 1_200_000 },
    { closingRate: 0, minDownShare: 0.1, loanRateYear: 0.01 },
    { useFgts: false, incomeMinor: 5_000_000 },
  ];
  for (const c of cases) {
    const inp: SimInput = { ...baseSim, ...c };
    const max = simulateHouse(inp).max_price_minor!;
    assert.ok(max > 0, JSON.stringify(c));
    assert.equal(simulateHouse({ ...inp, priceMinor: max }).ok, true, `max passes ${JSON.stringify(c)}`);
    assert.equal(simulateHouse({ ...inp, priceMinor: max + 1 }).ok, false, `max+1 fails ${JSON.stringify(c)}`);
  }
});

test('problem messages do not round a breach away (30.0002% is not "31%")', () => {
  // choose income so the SAC first installment is just above 30%
  const base = simulateHouse({ ...baseSim, incomeMinor: null });
  const income = Math.floor(base.sac.first_installment_minor / 0.300002);
  const s = simulateHouse({ ...baseSim, incomeMinor: income });
  const msg = s.problems.find((p) => p.startsWith('First installment'))!;
  assert.match(msg, /^First installment is 30\.\d% of income; banks allow up to 30%$/, msg);
});

// ---------------------------------------------------------------- house API: fixes
test('house API: scenarios and "what you can buy" are computed at the max price; fgts_confirm re-stamps the date', async () => {
  const DB = createD1(); applyMigrations(DB);
  const saved = env; env = { ...env, DB };
  try {
    const g = (await call('POST', '/api/goals', { name: 'House fund', target_minor: 10_000_000, start_minor: 5_500_000, start_month: '2026-12', target_month: '2027-12', monthly_return: '0.0075' })).data.goal;
    const r = (await call('PUT', '/api/house', { price_minor: 20_000_000, purchase_month: '2027-12', gross_income_minor: 1_500_000, fgts_balance_minor: 1_000_000, goal_id: g.id })).data;
    const first = r.scenarios[0];
    assert.ok(first.max_price_minor > 20_000_000);
    const atMax = (await call('POST', '/api/house/simulate', { price_minor: first.max_price_minor, purchase_month: first.purchase_month })).data.simulation;
    assert.equal(first.down_payment_minor, atMax.down_payment_minor);
    assert.equal(first.first_installment_minor, atMax.sac.first_installment_minor);
    // no price, no income: all-cash price net of closing costs
    const none = (await call('PUT', '/api/house', { price_minor: null, gross_income_minor: null })).data;
    const sc = none.scenarios[0];
    const funds = atMax.fund_at_purchase_minor + atMax.fgts_at_purchase_minor;
    assert.ok(sc.down_payment_minor <= Math.floor(funds / 1.05) + 1 && sc.down_payment_minor >= Math.floor(funds / 1.05) - 1, `${sc.down_payment_minor} vs ${funds / 1.05}`);

    await DB.prepare("UPDATE house_plan SET fgts_balance_date = '2020-01-01'").run();
    const conf = (await call('PUT', '/api/house', { fgts_confirm: true })).data.plan;
    assert.equal(conf.fgts_balance_minor, 1_000_000);
    assert.notEqual(conf.fgts_balance_date, '2020-01-01');
  } finally { env = saved; }
});

test('goal_behind: only for the house goal, stable id, not for a user following the plan', async () => {
  const DB = createD1(); applyMigrations(DB);
  const saved = env; env = { ...env, DB };
  try {
    const { nudgeProvider } = await import('../worker/modules/house.ts');
    const settings = { currency: 'BRL', locale: 'pt-BR', timezone: 'America/Sao_Paulo', privacyMode: false, lockAfterMinutes: 5, uiLanguage: 'en' as const, allowanceCushionMinor: 0, reviewHour: 18, showAllowanceOnHome: true };
    const month = new Intl.DateTimeFormat('en-CA', { timeZone: settings.timezone, year: 'numeric', month: '2-digit' }).format(new Date()).slice(0, 7);
    const mk = async (name: string, deposit: 'needed' | 0): Promise<string> => {
      const g = (await call('POST', '/api/goals', { name, target_minor: 10_000_000, start_minor: 0, start_month: month, target_month: addMonthsToKey(month, 11), monthly_return: '0.01' })).data.goal;
      const amount = deposit === 0 ? 0 : g.plan.plan_deposit_minor;
      await call('PUT', `/api/goals/${g.id}/contributions/${month}`, { amount_minor: amount });
      return g.id as string;
    };
    const good = await mk('On plan', 'needed');
    const bad = await mk('Skipped', 0);
    // house goal defaults to the first active goal: following the plan, so no nudge
    assert.equal((await nudgeProvider.listNudges(env, settings)).some((n) => n.kind === 'goal_behind'), false);
    await call('PUT', '/api/house', { goal_id: bad });
    const a = (await nudgeProvider.listNudges(env, settings)).filter((n) => n.kind === 'goal_behind');
    assert.equal(a.length, 1);
    assert.ok(a[0]!.id.includes(bad));
    assert.equal(a[0]!.id, (await nudgeProvider.listNudges(env, settings)).find((n) => n.kind === 'goal_behind')!.id);
    await call('PUT', '/api/house', { goal_id: good });
    assert.equal((await nudgeProvider.listNudges(env, settings)).some((n) => n.kind === 'goal_behind'), false);
    const n = (await nudgeProvider.listNudges(env, settings));
    void n;
  } finally { env = saved; }
});

test('fgts_update action only re-stamps the date (no stale balance sent)', async () => {
  const { nudgeProvider } = await import('../worker/modules/house.ts');
  const settings = { currency: 'BRL', locale: 'pt-BR', timezone: 'America/Sao_Paulo', privacyMode: false, lockAfterMinutes: 5, uiLanguage: 'en' as const, allowanceCushionMinor: 0, reviewHour: 18, showAllowanceOnHome: true };
  await env.DB.prepare("UPDATE house_plan SET fgts_balance_date = '2020-01-01' WHERE id = 'main'").run();
  const f = (await nudgeProvider.listNudges(env, settings)).find((n) => n.kind === 'fgts_update')!;
  assert.deepEqual(f.actions[0]!.body, { fgts_confirm: true });
});

test('deadline guard: 90% of the plan every month ends behind; following the plan ends on track or reached', () => {
  const g = baseGoal; // R$100k from zero in 13 months
  const dep = computePlan(g, [], g.start_month).plan_deposit_minor;
  const months = Array.from({ length: 13 }, (_, k) => addMonthsToKey(g.start_month, k));
  const ninety = computePlan(g, months.map((month) => ({ month, amount_minor: Math.round(dep * 0.9) })), g.target_month);
  assert.equal(ninety.months_remaining, 0);
  assert.equal(ninety.status, 'behind');
  const exact = computePlan(g, months.map((month) => ({ month, amount_minor: dep })), g.target_month);
  assert.ok(exact.status === 'on_track' || exact.status === 'reached', exact.status);
});

// ---- v5: helpers for the house-hunting list (downPaymentCheck, houseBasis, costAtPrice)
import { downPaymentCheck, houseBasis, costAtPrice } from '../worker/modules/house.ts';
import { getSettings } from '../worker/core/db.ts';

test('downPaymentCheck: fund + FGTS minus closing costs covers 20%', () => {
  const r = downPaymentCheck(45_000_000, { fundMinor: 10_000_000, fgtsMinor: 2_000_000, useFgts: true, closingRate: 0.05, minDownShare: 0.2 });
  assert.equal(r.down_payment_minor, 9_750_000);
  assert.equal(r.ok, true);
  assert.equal(r.shortfall_minor, 0);
  assert.ok(Math.abs(r.share - 0.21667) < 0.0001);
});

test('downPaymentCheck: short of 20% reports the shortfall', () => {
  const r = downPaymentCheck(50_000_000, { fundMinor: 10_000_000, fgtsMinor: 0, useFgts: true, closingRate: 0.05, minDownShare: 0.2 });
  assert.deepEqual({ down: r.down_payment_minor, ok: r.ok, short: r.shortfall_minor }, { down: 7_500_000, ok: false, short: 2_500_000 });
});

test('downPaymentCheck: FGTS ignored when not used', () => {
  const r = downPaymentCheck(45_000_000, { fundMinor: 10_000_000, fgtsMinor: 2_000_000, useFgts: false, closingRate: 0.05, minDownShare: 0.2 });
  assert.equal(r.down_payment_minor, 7_750_000);
  assert.equal(r.ok, false);
  assert.equal(r.shortfall_minor, 1_250_000);
});

test('houseBasis and costAtPrice are null without a goal or a purchase month', async () => {
  const DB = createD1();
  applyMigrations(DB);
  const e: Env = { DB, VAULT: createR2() };
  const s = await getSettings(e);
  assert.equal(await houseBasis(e, s), null);
  assert.equal(await costAtPrice(e, s, 40_000_000), null);
});
