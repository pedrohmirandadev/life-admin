// QA regressions: over-committed weeks, income rule with yearly income, CPU budget of the pure maths.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { allowanceFor, computeAllowance, monthCommitments } from '../worker/modules/review-allowance.ts';
import { makeEnv, settingsOf, addBill, addTx } from './review-helpers.ts';
import type { Bill } from '../shared/types.ts';
import type { SpendTx } from '../worker/modules/review-allowance.ts';

const bill = (over: Partial<Bill> & { id: string; payee: string; amount_minor: number }): Bill => ({
  currency: 'BRL', kind: 'bill', day_of_month: 1, interval_months: 1, start_date: '2024-01-01', category_id: 'cat_utilities',
  account_id: null, autopay: 0, active: 1, match_pattern: null, updated_at: '', ...over,
});

test('over-committed: week 2 with spending stays at 0 (no carry, no negative allowance)', async () => {
  const env = makeEnv();
  addBill(env, { payee: 'Aluguel', amount: 501580 });
  const s = await settingsOf(env, { monthlyIncomeMinor: 300000 });
  addTx(env, { date: '2025-12-02', amount: -38950, payee: 'Mercado', category: 'cat_groceries' });
  addTx(env, { date: '2025-12-09', amount: -5000, payee: 'Padaria', category: 'cat_eating_out' });
  const w2 = await allowanceFor(env, s, '2025-12-08');
  assert.equal(w2.status, 'over_committed');
  assert.equal(w2.carry_minor, 0);
  assert.equal(w2.available_minor, 0);
  assert.equal(w2.left_minor, 0);
  assert.equal(w2.gap_minor, 201580);
  assert.equal(w2.spent_minor, 5000);
});

test('a yearly-only income bill (13th salary) does not disable the settings income', async () => {
  const env = makeEnv();
  addBill(env, { payee: '13o salario', amount: 1200001, kind: 'income', every: 12, day: 20, start: '2024-12-20' });
  const s = await settingsOf(env, { monthlyIncomeMinor: 300000 });
  assert.equal((await monthCommitments(env, s, '2026-03')).income_minor, 300000 + 100000);
  const s2 = await settingsOf(env, { monthlyIncomeMinor: null });
  assert.equal((await monthCommitments(env, s2, '2026-03')).income_minor, 100000);
});

test('performance: week and month maths stay far under the free-tier CPU budget', () => {
  const bills: Bill[] = Array.from({ length: 20 }, (_, i) => bill({
    id: `b${i}`, payee: `Payee ${String.fromCharCode(97 + i)}`, amount_minor: 10000 + i * 500, day_of_month: 1 + i, kind: i % 5 === 0 ? 'subscription' : 'bill',
  }));
  bills.push(bill({ id: 'inc', payee: 'Empresa', amount_minor: 900000, kind: 'income', day_of_month: 5 }));
  const txs: SpendTx[] = [];
  for (let d = 0; d < 110; d++) {
    const day = new Date(Date.UTC(2025, 9, 1 + d)).toISOString().slice(0, 10);
    for (let k = 0; k < 10; k++) {
      txs.push({
        id: `t${d}_${k}`, date: day, amount_minor: -(500 + k * 137), payee: k === 0 ? `Payee ${String.fromCharCode(97 + (d % 20))}` : `Loja ${k}`,
        category_id: 'cat_other', category: 'Other', kind: 'expense',
      });
    }
  }
  const mk = () => ({ monthlyIncomeMinor: null, bills, goals: [], contributions: new Map(), cdi: null, txs });
  computeAllowance(mk(), '2025-11-24'); // warm-up
  // A guard against the old pairwise blow-up, not a CPU budget: the median of 5 runs, generous bound.
  const median = (xs: number[]): number => [...xs].sort((x, y) => x - y)[Math.floor(xs.length / 2)]!;
  const weeks: number[] = [], months: number[] = [];
  let week = computeAllowance(mk(), '2025-11-24');
  for (let i = 0; i < 5; i++) {
    const t0 = performance.now();
    week = computeAllowance(mk(), '2025-11-24'); // last Monday of the month: the most carry
    weeks.push(performance.now() - t0);
    const data = mk();
    const t1 = performance.now();
    for (const monday of ['2025-11-03', '2025-11-10', '2025-11-17', '2025-11-24']) computeAllowance(data, monday); // a month review
    months.push(performance.now() - t1);
  }
  const weekMs = median(weeks), monthMs = median(months);
  assert.equal(week.status, 'ok');
  assert.ok(weekMs < 50, `week ${weekMs.toFixed(2)} ms`);
  assert.ok(monthMs < 50, `month ${monthMs.toFixed(2)} ms`);
  console.log(`review maths: week ${weekMs.toFixed(2)} ms, month ${monthMs.toFixed(2)} ms`);
});
