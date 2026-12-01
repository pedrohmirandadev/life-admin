// Weekly allowance + bill-payment matching. Money is integer minor units (centavos).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { todayIn } from '../worker/core/dates.ts';
import { allowanceFor, monthCommitments, mondayOf, mondaysOfMonth } from '../worker/modules/review-allowance.ts';
import { matchBillPayments, amountFits } from '../worker/modules/review-match.ts';
import { listBills } from '../worker/modules/finance-data.ts';
import { makeEnv, settingsOf, addBill, addTx, addGoal, contribute } from './review-helpers.ts';
import type { Bill } from '../shared/types.ts';

const bill = (over: Partial<Bill> & { id: string; payee: string; amount_minor: number }): Bill => ({
  currency: 'BRL', kind: 'bill', day_of_month: 1, interval_months: 1, start_date: '2024-01-01', category_id: 'cat_utilities',
  account_id: null, autopay: 0, active: 1, match_pattern: null, updated_at: '', ...over,
});

// ---------------------------------------------------------------- helpers
test('weeks are Monday-Sunday and belong to the month of their Monday', () => {
  assert.equal(mondayOf('2025-12-07'), '2025-12-01'); // Sunday
  assert.equal(mondayOf('2025-12-08'), '2025-12-08'); // Monday
  assert.deepEqual(mondaysOfMonth('2026-01'), ['2026-01-05', '2026-01-12', '2026-01-19', '2026-01-26']);
  assert.equal(mondaysOfMonth('2025-12').at(-1), '2025-12-29');
});

// ---------------------------------------------------------------- allowance maths
test('week spanning two months: floor per month, summed', async () => {
  const env = makeEnv();
  const s = await settingsOf(env, { monthlyIncomeMinor: 300000 });
  const a = await allowanceFor(env, s, '2025-12-29'); // Mon 29 Dec - Sun 4 Jan: 3 days of Dec, 4 of Jan
  assert.equal(a.month, '2025-12');
  assert.equal(a.week_end, '2026-01-04');
  assert.equal(a.base_minor, Math.floor(300000 * 3 / 31) + Math.floor(300000 * 4 / 31));
  assert.equal(a.base_minor, 29032 + 38709);
  assert.equal(a.status, 'ok');
});

test('leap February uses 29 days', async () => {
  const env = makeEnv();
  const s = await settingsOf(env, { monthlyIncomeMinor: 290000 });
  const leap = await allowanceFor(env, s, '2028-02-07'); // all 7 days in Feb 2028 (29 days)
  assert.equal(leap.base_minor, 70000);
  const plain = await allowanceFor(env, s, '2027-02-08'); // Feb 2027 has 28 days
  assert.equal(plain.base_minor, 72500);
});

test('yearly bill is spread 1/12 (floor) and yearly income too', async () => {
  const env = makeEnv();
  addBill(env, { payee: 'IPVA', amount: 100001, every: 12, start: '2025-01-10' });
  addBill(env, { payee: 'Salary', amount: 500000, kind: 'income', day: 5 });
  addBill(env, { payee: '13th salary', amount: 500001, kind: 'income', every: 12, day: 20, start: '2024-12-20' });
  const s = await settingsOf(env);
  const c = await monthCommitments(env, s, '2026-03');
  assert.equal(c.income_minor, 500000 + 41666);
  assert.deepEqual(c.lines.map((l) => [l.label_key, l.label_vars?.name, l.amount_minor]), [['review.line.yearly', 'IPVA', 8333]]);
  assert.equal(c.committed_minor, 8333);
});

test('bills starting later do not count in earlier months; inactive never', async () => {
  const env = makeEnv();
  addBill(env, { payee: 'Gym', amount: 10000, kind: 'subscription', start: '2026-03-10' });
  addBill(env, { payee: 'Old', amount: 5000, active: 0 });
  const s = await settingsOf(env, { monthlyIncomeMinor: 100000 });
  assert.equal((await monthCommitments(env, s, '2026-02')).committed_minor, 0);
  assert.equal((await monthCommitments(env, s, '2026-03')).committed_minor, 10000);
});

test("goal behind raises next month's deposit", async () => {
  const env = makeEnv();
  const g = addGoal(env, { target: 1200000, startMonth: '2026-01', targetMonth: '2026-12' }); // 12 x 100000
  contribute(env, g, '2026-01', 100000);
  const s = await settingsOf(env, { monthlyIncomeMinor: 500000 });
  const feb = await monthCommitments(env, s, '2026-02');
  assert.equal(feb.lines.find((l) => l.label_key === 'review.line.goal')!.amount_minor, 100000); // on plan
  contribute(env, g, '2026-02', 20000); // short by 80000
  const mar = await monthCommitments(env, s, '2026-03');
  const dep = mar.lines.find((l) => l.label_key === 'review.line.goal')!.amount_minor;
  assert.equal(dep, Math.ceil((1200000 - 120000) / 10));
  assert.ok(dep > 100000);
});

test("logging this month's deposit does not change this month's allowance", async () => {
  const env = makeEnv();
  const g = addGoal(env, { target: 1200000, startMonth: '2026-01', targetMonth: '2026-12' });
  const s = await settingsOf(env, { monthlyIncomeMinor: 500000 });
  const before = await allowanceFor(env, s, '2026-03-02');
  contribute(env, g, '2026-03', 1); // tiny deposit logged in March
  const after = await allowanceFor(env, s, '2026-03-02');
  assert.deepEqual(after, before);
  assert.ok(before.committed.some((l) => l.label_key === 'review.line.goal'));
});

test('paused and reached goals add nothing', async () => {
  const env = makeEnv();
  addGoal(env, { target: 1200000, startMonth: '2026-01', targetMonth: '2026-12', status: 'paused' });
  addGoal(env, { target: 1200000, startMonth: '2026-01', targetMonth: '2026-12', status: 'reached' });
  const s = await settingsOf(env, { monthlyIncomeMinor: 500000 });
  assert.equal((await monthCommitments(env, s, '2026-03')).committed_minor, 0);
});

test('no income -> null numbers and status no_income', async () => {
  const env = makeEnv();
  addBill(env, { payee: 'Rent', amount: 100000 });
  const s = await settingsOf(env);
  const a = await allowanceFor(env, s, '2025-12-01');
  assert.equal(a.status, 'no_income');
  assert.equal(a.income_minor, null);
  assert.equal(a.free_month_minor, null);
  assert.equal(a.base_minor, null);
  assert.equal(a.available_minor, null);
  assert.equal(a.left_minor, null);
  assert.equal(a.committed.length, 1);
});

test('income falls back to settings.monthlyIncomeMinor only without income bills', async () => {
  const env = makeEnv();
  const s = await settingsOf(env, { monthlyIncomeMinor: 100000 });
  assert.equal((await monthCommitments(env, s, '2025-12')).income_minor, 100000);
  addBill(env, { payee: 'Salary', amount: 400000, kind: 'income' });
  assert.equal((await monthCommitments(env, s, '2025-12')).income_minor, 400000);
});

test('over-committed -> allowance 0 + gap, never negative', async () => {
  const env = makeEnv();
  addBill(env, { payee: 'Rent', amount: 150000 });
  const s = await settingsOf(env, { monthlyIncomeMinor: 100000 });
  const a = await allowanceFor(env, s, '2025-12-01');
  assert.equal(a.status, 'over_committed');
  assert.equal(a.base_minor, 0);
  assert.equal(a.gap_minor, 50000);
  assert.equal(a.free_month_minor, -50000);
  assert.equal(a.available_minor, 0);
});

test('carry accumulates within a month and resets at month start', async () => {
  const env = makeEnv();
  const s = await settingsOf(env, { monthlyIncomeMinor: 310000 }); // 10000 a day in a 31-day month
  addTx(env, { date: '2025-12-03', amount: -50000, payee: 'Mercado' }); // week 1 (Dec 1): base 70000, spent 50000
  const w1 = await allowanceFor(env, s, '2025-12-01');
  assert.equal(w1.base_minor, 70000);
  assert.equal(w1.carry_minor, 0);
  assert.equal(w1.left_minor, 20000);
  const w2 = await allowanceFor(env, s, '2025-12-08');
  assert.equal(w2.carry_minor, 20000);
  assert.equal(w2.available_minor, 90000);
  addTx(env, { date: '2025-12-10', amount: -100000, payee: 'Loja' });
  const w3 = await allowanceFor(env, s, '2025-12-15');
  assert.equal(w3.carry_minor, 20000 + 70000 - 100000); // overspending carries as a negative
  // The week of 29 Dec belongs to December (carry from Dec's earlier weeks) ...
  const dec29 = await allowanceFor(env, s, '2025-12-29');
  assert.equal(dec29.carry_minor, 20000 + (70000 - 100000) + 70000 + 70000);
  // ... and the first week of January starts from zero again.
  const jan5 = await allowanceFor(env, s, '2026-01-05');
  assert.equal(jan5.carry_minor, 0);
});

// ---------------------------------------------------------------- what counts as spending
test('bill paid late is matched once (not counted as spending)', async () => {
  const env = makeEnv();
  addBill(env, { payee: 'Aluguel', amount: 100000, day: 1 });
  addTx(env, { date: '2025-12-03', amount: -100000, payee: 'PIX Aluguel Silva', category: 'cat_housing' }); // paid on the 3rd
  const s = await settingsOf(env, { monthlyIncomeMinor: 500000 });
  assert.equal((await allowanceFor(env, s, '2025-12-01')).spent_minor, 0);
  // a second, similar payment is NOT excluded again: one transaction per occurrence
  addTx(env, { date: '2025-12-04', amount: -100000, payee: 'PIX Aluguel Silva', category: 'cat_housing' });
  assert.equal((await allowanceFor(env, s, '2025-12-01')).spent_minor, 100000);
});

test('an unmatched bill counts as spent as well as committed', async () => {
  const env = makeEnv();
  addBill(env, { payee: 'Energia', amount: 20000, day: 3 });
  addTx(env, { date: '2025-12-03', amount: -90000, payee: 'Energia', category: 'cat_utilities' }); // amount off by far more than 25%
  const s = await settingsOf(env, { monthlyIncomeMinor: 500000 });
  assert.equal((await allowanceFor(env, s, '2025-12-01')).spent_minor, 90000);
});

test('same-payee purchases still count (Uber One + rides)', async () => {
  const env = makeEnv();
  addBill(env, { payee: 'Uber One', amount: 990, kind: 'subscription', day: 3 });
  addTx(env, { date: '2025-12-03', amount: -990, payee: 'Uber One', category: 'cat_subscriptions' });
  for (let i = 0; i < 6; i++) addTx(env, { date: `2025-12-0${i + 1}`, amount: -1500, payee: 'Uber', category: 'cat_transport' });
  const s = await settingsOf(env, { monthlyIncomeMinor: 500000 });
  const a = await allowanceFor(env, s, '2025-12-01');
  assert.equal(a.spent_minor, 6 * 1500); // subscription charge excluded, every ride counted
});

test('card bill payment and savings transfers never count; income never counts', async () => {
  const env = makeEnv();
  addTx(env, { date: '2025-12-02', amount: -300000, payee: 'Pagamento de fatura', category: 'cat_card_payment' });
  addTx(env, { date: '2025-12-03', amount: -200000, payee: 'Caixinha', category: 'cat_savings' });
  addTx(env, { date: '2025-12-04', amount: -100000, payee: 'Pix amigo', category: 'cat_transfer' });
  addTx(env, { date: '2025-12-05', amount: 800000, payee: 'Salario', category: 'cat_income' });
  addTx(env, { date: '2025-12-05', amount: -7000, payee: 'Padaria', category: 'cat_eating_out' }); // a card purchase counts once, on its date
  const s = await settingsOf(env, { monthlyIncomeMinor: 500000 });
  assert.equal((await allowanceFor(env, s, '2025-12-01')).spent_minor, 7000);
});

test('refund reduces spending', async () => {
  const env = makeEnv();
  addTx(env, { date: '2025-12-02', amount: -50000, payee: 'Magalu', category: 'cat_shopping' });
  addTx(env, { date: '2025-12-04', amount: 20000, payee: 'Estorno Magalu', category: 'cat_shopping' });
  const s = await settingsOf(env, { monthlyIncomeMinor: 500000 });
  assert.equal((await allowanceFor(env, s, '2025-12-01')).spent_minor, 30000);
});

test('timezone edge: Sunday 23:30 and Monday 00:30 in America/Sao_Paulo', async () => {
  const tz = 'America/Sao_Paulo';
  const sunday = todayIn(tz, new Date('2025-12-08T02:30:00Z')); // 23:30 local on Sunday 7 Dec
  const monday = todayIn(tz, new Date('2025-12-08T03:30:00Z')); // 00:30 local on Monday 8 Dec
  assert.equal(sunday, '2025-12-07');
  assert.equal(monday, '2025-12-08');
  assert.equal(mondayOf(sunday), '2025-12-01');
  assert.equal(mondayOf(monday), '2025-12-08');
  const env = makeEnv();
  addTx(env, { date: sunday, amount: -1000, payee: 'Bar' });
  addTx(env, { date: monday, amount: -2500, payee: 'Cafe' });
  const s = await settingsOf(env, { monthlyIncomeMinor: 310000 });
  assert.equal((await allowanceFor(env, s, mondayOf(sunday))).spent_minor, 1000);
  assert.equal((await allowanceFor(env, s, mondayOf(monday))).spent_minor, 2500);
});

test('deleted transactions are ignored', async () => {
  const env = makeEnv();
  const t = addTx(env, { date: '2025-12-02', amount: -50000, payee: 'Loja' });
  env.DB.raw.prepare("UPDATE transactions SET deleted_at = '2025-12-03T00:00:00Z' WHERE id = ?").run(t);
  const s = await settingsOf(env, { monthlyIncomeMinor: 500000 });
  assert.equal((await allowanceFor(env, s, '2025-12-01')).spent_minor, 0);
});

// ---------------------------------------------------------------- matchBillPayments (pure)
test('match: amount band is ±25% in integers', () => {
  assert.ok(amountFits(-7500, 10000));
  assert.ok(amountFits(12500, 10000));
  assert.ok(!amountFits(-7499, 10000));
  assert.ok(!amountFits(-12501, 10000));
});

test('match: nearest date wins, then nearest amount; one tx per occurrence; a tx is never matched twice', () => {
  const rent = bill({ id: 'b1', payee: 'Aluguel', amount_minor: 100000, day_of_month: 10 });
  const txs = [
    { id: 'far', date: '2025-12-02', amount_minor: -100000, payee: 'Aluguel' },
    { id: 'near-off', date: '2025-12-09', amount_minor: -90000, payee: 'Aluguel' },
    { id: 'near-exact', date: '2025-12-09', amount_minor: -100000, payee: 'Aluguel' },
  ];
  const r = matchBillPayments([rent], txs, '2025-12-01', '2025-12-31');
  assert.deepEqual([...r.matched], ['near-exact']);
  assert.deepEqual(r.unmatched, []);
  // two bills with the same statement name share one payment: only one of them gets it
  const twin = bill({ id: 'b2', payee: 'Aluguel', amount_minor: 100000, day_of_month: 10 });
  const two = matchBillPayments([rent, twin], [txs[2]!], '2025-12-01', '2025-12-31');
  assert.equal(two.matched.size, 1);
  assert.equal(two.unmatched.length, 1);
});

test('match: yearly bills use a ±30 day window, monthly ±12; income bills never match', () => {
  const yearly = bill({ id: 'y', payee: 'IPVA', amount_minor: 200000, interval_months: 12, day_of_month: 15, start_date: '2025-01-15' });
  const monthly = bill({ id: 'm', payee: 'Net', amount_minor: 10000, day_of_month: 15 });
  const salary = bill({ id: 's', payee: 'Empresa', amount_minor: 500000, kind: 'income', day_of_month: 5 });
  const txs = [
    { id: 'ipva', date: '2026-02-10', amount_minor: -200000, payee: 'IPVA SP' },
    { id: 'net', date: '2026-01-29', amount_minor: -10000, payee: 'Net' }, // 14 days late: outside ±12
    { id: 'pay', date: '2026-01-05', amount_minor: -500000, payee: 'Empresa' },
  ];
  const r = matchBillPayments([yearly, monthly, salary], txs, '2026-01-01', '2026-01-31');
  assert.ok(r.matched.has('ipva'));
  assert.ok(!r.matched.has('net'));
  assert.ok(!r.matched.has('pay'));
  assert.deepEqual(r.unmatched.map((u) => u.id), ['m']);
});

test('match: bills come back from the DB with active/kind intact', async () => {
  const env = makeEnv();
  addBill(env, { payee: 'Net', amount: 10000, day: 15 });
  const bills = await listBills(env, '2026-01-01');
  const r = matchBillPayments(bills, [], '2026-01-01', '2026-01-31');
  assert.deepEqual(r.unmatched.map((u) => [u.payee, u.due]), [['Net', '2026-01-15']]);
});
