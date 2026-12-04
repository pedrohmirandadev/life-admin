// Finance API tests on the real Worker handler + in-memory SQLite.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { handle } from '../worker/index.ts';
import { createD1, applyMigrations, createR2 } from '../scripts/shims.ts';
import { buildForecast, budgetStatuses, guessCategory } from '../worker/modules/finance.ts';
import { buildNudges, detectSubscriptions } from '../worker/modules/finance-insights.ts';
import { provider as goalProvider } from '../worker/modules/goals.ts';
import { DEFAULT_SETTINGS } from '../worker/core/db.ts';
import { addDays } from '../worker/core/dates.ts';
import type { Env } from '../worker/env.ts';

const ORIGIN = 'https://life.example.workers.dev';
let env: Env;
let cookie = '';
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;
const settings = DEFAULT_SETTINGS;

async function call(method: string, path: string, body?: object): Promise<{ status: number; data: Json }> {
  const init: RequestInit & { headers: Record<string, string> } = { method, headers: { origin: ORIGIN, cookie } };
  if (body !== undefined) { init.body = JSON.stringify(body); init.headers['content-type'] = 'application/json'; }
  const res = await handle(new Request(ORIGIN + path, init), env);
  const data: Json = (res.headers.get('content-type') || '').includes('json') ? await res.json() : null;
  return { status: res.status, data };
}

const NOW = new Date('2026-12-01T15:00:00Z'); // 2026-12-01 in Sao Paulo
const TODAY = '2026-12-01';

before(async () => {
  const DB = createD1();
  applyMigrations(DB);
  env = { DB, VAULT: createR2(), APP_PASSWORD: 'pw-for-tests-123', SESSION_SECRET: 'x'.repeat(40) };
  const r = await handle(new Request(ORIGIN + '/api/login', {
    method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify({ password: 'pw-for-tests-123' }),
  }), env);
  cookie = (r.headers.get('set-cookie') ?? '').split(';')[0]!;
});

const tx = (date: string, amount_minor: number, category_id: string, payee: string, account_id = 'acc_main') =>
  call('POST', '/api/transactions', { date, amount_minor, category_id, payee, account_id });

test('accounts: seeded, balance = anchor + later transactions, re-anchor', async () => {
  const { data } = await call('GET', '/api/accounts');
  assert.deepEqual(data.accounts.map((a: Json) => a.id), ['acc_main', 'acc_card']);
  assert.equal(data.accounts[1].card_closing_day, 3);
  assert.equal((await call('PUT', '/api/accounts/acc_main', { balance_minor: 100_000, balance_date: '2026-11-20' })).status, 200);
  await tx('2026-11-20', -5_000, 'cat_other', 'same day as anchor'); // already inside the anchor balance
  await tx('2026-11-21', -2_500, 'cat_other', 'after anchor');
  const a = (await call('GET', '/api/accounts')).data.accounts[0];
  assert.equal(a.balance_minor, 97_500);
  const made = await call('POST', '/api/accounts', { name: 'Wallet', type: 'cash', balance_minor: 1_000 });
  assert.equal(made.status, 201);
  assert.equal((await call('DELETE', `/api/accounts/${made.data.account.id}`)).data.archived, false);
  assert.equal((await call('DELETE', '/api/accounts/acc_main')).status, 400);
  await tx('2026-11-22', -100, 'cat_other', 'x', 'acc_card');
  assert.equal((await call('DELETE', '/api/accounts/acc_card')).data.archived, true);
  await call('PUT', '/api/accounts/acc_card', { archived: false });
});

const ACCOUNT_CSV = [
  'Data,Valor,Identificador,Descrição',
  '03/11/2026,-45.90,id-1,Compra no débito - Padaria Exemplo',
  '04/11/2026,3500.00,id-2,Transferência recebida pelo Pix - Empresa Ficticia SA - 00.000.000/0001-00',
  '05/11/2026,-1200.00,id-3,Pagamento de fatura',
].join('\n');

test('import: preview → commit with override → re-import is all duplicates → undo → re-import works', async () => {
  const body = { account_id: 'acc_main', content: ACCOUNT_CSV, file_name: 'nu.csv' };
  const pv = await call('POST', '/api/import/preview', body);
  assert.equal(pv.status, 200);
  assert.equal(pv.data.source, 'nubank_account_csv');
  assert.deepEqual(pv.data.counts, { new: 3, duplicate: 0, error: 0 });
  assert.equal(pv.data.rows[2].category_id, 'cat_card_payment');
  assert.equal(pv.data.rows[1].category_id, 'cat_income');

  const c1 = await call('POST', '/api/import/commit', { ...body, overrides: [{ line: 2, category_id: 'cat_groceries' }] });
  assert.equal(c1.status, 201);
  assert.equal(c1.data.batch.rows_new, 3);
  const month = (await call('GET', '/api/transactions?month=2026-11&account_id=acc_main')).data.transactions;
  assert.equal(month.find((t: Json) => t.payee === 'Padaria Exemplo').category_id, 'cat_groceries');

  const c2 = await call('POST', '/api/import/commit', body);
  assert.equal(c2.data.batch.rows_new, 0);
  assert.equal(c2.data.batch.rows_duplicate, 3);

  // card payment is a transfer: not an expense, not savings
  const s = (await call('GET', '/api/finance/summary?month=2026-11')).data;
  assert.equal(s.savings_minor, 0);
  assert.ok(!s.by_category.some((c: Json) => c.category === 'Card bill payment'));
  assert.equal(s.income_minor, 350_000);

  assert.equal((await call('DELETE', `/api/import/batches/${c1.data.batch.id}`)).status, 200);
  assert.equal((await call('GET', '/api/transactions?month=2026-11&account_id=acc_main')).data.transactions.filter((t: Json) => t.import_batch_id).length, 0);
  assert.equal((await call('POST', '/api/import/commit', body)).data.batch.rows_new, 3);
  const batches = (await call('GET', '/api/import/batches')).data.batches;
  assert.ok(batches.some((b: Json) => b.undone_at));
});

test('import: card CSV hashes refs per n-th occurrence; OFX sets balance; size cap', async () => {
  const card = 'date,title,amount\n2026-11-02,Mercado Exemplo,10.00\n2026-11-02,Mercado Exemplo,10.00\n';
  const a = await call('POST', '/api/import/commit', { account_id: 'acc_card', content: card });
  assert.equal(a.data.batch.rows_new, 2); // two identical purchases are both kept
  const b = await call('POST', '/api/import/commit', { account_id: 'acc_card', content: card });
  assert.equal(b.data.batch.rows_new, 0);
  const ofx = (date: string) => `OFXHEADER:100\n<OFX><STMTTRN><DTPOSTED>${date}<TRNAMT>-5,00<FITID>Z${date}<NAME>Loja</STMTTRN><LEDGERBAL><BALAMT>777.00<DTASOF>${date}</LEDGERBAL></OFX>`;
  // An older statement must not overwrite the newer balance (anchor is 2026-11-20 from the first test).
  const older = await call('POST', '/api/import/commit', { account_id: 'acc_main', content: ofx('20261110'), set_balance: true });
  assert.equal(older.data.account.balance_minor, 97_500);
  assert.equal(older.data.account.anchor_date, '2026-11-20');
  assert.equal((await call('POST', '/api/import/preview', { account_id: 'acc_main', content: ofx('20261110') })).data.balance_applies, false);
  const c = await call('POST', '/api/import/commit', { account_id: 'acc_main', content: ofx('20261125'), set_balance: true });
  assert.equal(c.data.account.balance_minor, 77_700);
  assert.equal(c.data.account.anchor_date, '2026-11-25');
  const big = 'date,title,amount\n' + 'x'.repeat(2 * 1024 * 1024 + 10);
  assert.equal((await call('POST', '/api/import/preview', { account_id: 'acc_card', content: big })).status, 413);
  assert.equal((await call('POST', '/api/import/preview', { account_id: 'acc_card', content: 'nope' })).status, 400);
});

test('guessCategory: learned rules beat keywords; PUT /transactions learns', async () => {
  assert.equal(await guessCategory(env, 'IFD*Lanchonete do Zé', -3000), 'cat_eating_out');
  const t = (await tx('2026-12-01', -3000, 'cat_eating_out', 'Lanchonete do Zé')).data.transaction;
  const put = await call('PUT', `/api/transactions/${t.id}`, { category_id: 'cat_health' });
  assert.equal(put.data.learned, true);
  assert.equal(await guessCategory(env, 'LANCHONETE DO ZE 123', -1000), 'cat_health');
  // longest pattern wins
  await call('PUT', `/api/transactions/${t.id}`, { category_id: 'cat_travel', payee: 'Lanchonete do Ze Centro' });
  assert.equal(await guessCategory(env, 'Lanchonete do Ze Centro SP', -1000), 'cat_travel');
  assert.equal(await guessCategory(env, 'Lanchonete do Ze', -1000), 'cat_health');
  const t2 = (await tx('2026-12-01', -100, 'cat_other', 'Banca Nova')).data.transaction;
  await call('PUT', `/api/transactions/${t2.id}`, { category_id: 'cat_shopping', learn: false });
  assert.equal(await guessCategory(env, 'Banca Nova', -100), 'cat_other');
});

test('budgets: standing limit, rollover carries unspent and overspent', async () => {
  assert.equal((await call('PUT', '/api/budgets/cat_gifts', { limit_minor: 50_000, rollover: true, start_month: '2026-09' })).status, 200);
  assert.equal((await call('PUT', '/api/budgets/cat_income', { limit_minor: 5 })).status, 400);
  await tx('2026-09-10', -30_000, 'cat_gifts', 'a');
  await tx('2026-10-10', -80_000, 'cat_gifts', 'b'); // 30k over the 70k available
  await tx('2026-11-10', -10_000, 'cat_gifts', 'c');
  const get = async (m: string) => (await budgetStatuses(env, settings, m)).find((s) => s.category_id === 'cat_gifts')!;
  const sep = await get('2026-09');
  assert.deepEqual([sep.carried_minor, sep.available_minor, sep.remaining_minor, sep.status], [0, 50_000, 20_000, 'ok']);
  const oct = await get('2026-10');
  assert.deepEqual([oct.carried_minor, oct.available_minor, oct.status], [20_000, 70_000, 'over']);
  const nov = await get('2026-11');
  assert.deepEqual([nov.carried_minor, nov.available_minor, nov.remaining_minor], [-10_000, 40_000, 30_000]);
  // without rollover nothing carries
  await call('PUT', '/api/budgets/cat_gifts', { limit_minor: 50_000, rollover: false });
  assert.equal((await get('2026-11')).carried_minor, 0);
  const near = await call('GET', '/api/budgets?month=2026-10');
  assert.equal(near.data.budgets[0].status, 'over');
  await call('PUT', '/api/budgets/cat_gifts', { limit_minor: 11_000 });
  assert.equal((await get('2026-11')).status, 'near'); // 10k of 11k
  assert.equal((await call('DELETE', '/api/budgets/cat_gifts')).status, 200);
});

test('subscription detection: positive and negative cases', () => {
  const m = (d: string, a: number, p = 'Streaming Exemplo') => ({ date: d, amount_minor: a, payee: p, account_id: 'acc_card' });
  const monthly = [m('2026-09-05', -4490), m('2026-10-06', -4490), m('2026-11-05', -4590)];
  const found = detectSubscriptions(monthly, [], '2026-11-20');
  assert.equal(found.length, 1);
  assert.deepEqual([found[0]!.intervalMonths, found[0]!.amountMinor, found[0]!.count], [1, 4590, 3]);
  // only two charges
  assert.equal(detectSubscriptions(monthly.slice(1), [], '2026-11-20').length, 0);
  // amount varies by more than 10%
  assert.equal(detectSubscriptions([m('2026-09-05', -4490), m('2026-10-06', -9990), m('2026-11-05', -4490)], [], '2026-11-20').length, 0);
  // irregular interval (groceries)
  assert.equal(detectSubscriptions([m('2026-09-05', -4490), m('2026-09-19', -4490), m('2026-11-05', -4490)], [], '2026-11-20').length, 0);
  // income is never a subscription
  assert.equal(detectSubscriptions(monthly.map((t) => ({ ...t, amount_minor: -t.amount_minor })), [], '2026-11-20').length, 0);
  // already tracked
  assert.equal(detectSubscriptions(monthly, [{ payee: 'Streaming Exemplo', match_pattern: null }], '2026-11-20').length, 0);
  // stale (stopped long ago)
  assert.equal(detectSubscriptions(monthly, [], '2027-03-20').length, 0);
  // yearly
  const yearly = [m('2024-03-10', -12000, 'Seguro Exemplo'), m('2025-03-10', -12000, 'Seguro Exemplo'), m('2026-03-10', -12500, 'Seguro Exemplo')];
  assert.equal(detectSubscriptions(yearly, [], '2026-11-20')[0]!.intervalMonths, 12);
});

test('bills: yearly + income + next_date; price increase nudge id is stable and carries the new price', async () => {
  const yearly = await call('POST', '/api/bills', { payee: 'Seguro Casa', amount_minor: 120_000, kind: 'subscription', day_of_month: 15, interval_months: 12, start_date: '2026-03-15' });
  assert.equal(yearly.status, 201);
  assert.equal(yearly.data.bill.interval_months, 12);
  assert.match(yearly.data.bill.next_date, /^\d{4}-03-15$/);
  const salary = await call('POST', '/api/bills', { payee: 'Salario', amount_minor: 500_000, kind: 'income', day_of_month: 5, start_date: '2026-12-01', match_pattern: 'Empresa Ficticia' });
  assert.equal(salary.data.bill.match_pattern, 'empresa ficticia');
  assert.equal((await call('POST', '/api/bills', { payee: 'x', amount_minor: 1, kind: 'bill', day_of_month: 1, interval_months: 6 })).status, 400);

  const nf = await call('POST', '/api/bills', { payee: 'Netflix', amount_minor: 4_490, kind: 'subscription', day_of_month: 5, start_date: '2026-06-05', account_id: 'acc_card' });
  await tx('2026-11-20', -5_990, 'cat_subscriptions', 'Netflix.com', 'acc_card');
  const a = (await buildNudges(env, settings, NOW)).find((n) => n.kind === 'price_increase')!;
  const b = (await buildNudges(env, settings, NOW)).find((n) => n.kind === 'price_increase')!;
  assert.equal(a.id, `finance:price_increase:${nf.data.bill.id}:5990`);
  assert.equal(a.id, b.id);
  assert.match(a.title, /Netflix went up to R\$ 59,90/);
  assert.match(a.body ?? '', /Was R\$ 44,90 — R\$ 180 more a year/);
  assert.equal(a.push, true);
  assert.deepEqual(a.actions[0]!.body, { amount_minor: 5990 });
  // keeping the new price removes the nudge; a later increase gets a new id
  await call('PUT', `/api/bills/${nf.data.bill.id}`, { amount_minor: 5_990 });
  assert.ok(!(await buildNudges(env, settings, NOW)).some((n) => n.kind === 'price_increase'));
  await tx('2026-11-28', -6_990, 'cat_subscriptions', 'Netflix.com', 'acc_card');
  assert.ok((await buildNudges(env, settings, NOW)).some((n) => n.id.endsWith(':6990')));
  // renewal in <= 7 days
  const sp = await call('POST', '/api/bills', { payee: 'Spotify', amount_minor: 2_190, kind: 'subscription', day_of_month: 5, start_date: '2026-06-05' });
  const soon = (await buildNudges(env, settings, new Date('2026-12-02T15:00:00Z'))).find((n) => n.kind === 'renewal_soon' && n.title.startsWith('Spotify'));
  assert.ok(soon);
  assert.equal(soon.id, `finance:renewal_soon:${sp.data.bill.id}:2026-12-05`);
  assert.equal(soon.title, 'Spotify renews in 3 days');
  assert.equal(soon.actions[1]!.path, `/api/bills/${sp.data.bill.id}`);
  for (const id of [yearly, salary, nf, sp]) await call('DELETE', `/api/bills/${id.data.bill.id}`);
});

test('TimedItem ids for bills stay stable after edits; income emits none', async () => {
  const mk = await call('POST', '/api/bills', { payee: 'Aluguel', amount_minor: 100_000, kind: 'bill', day_of_month: 31, start_date: '2026-12-01' });
  const inc = await call('POST', '/api/bills', { payee: 'Pay', amount_minor: 100_000, kind: 'income', day_of_month: 5 });
  const items = async () => (await call('GET', '/api/agenda?from=2026-12-01&days=100')).data.items.filter((i: Json) => i.module === 'finance');
  const before = (await items()).map((i: Json) => i.id);
  assert.ok(before.some((i: string) => i.startsWith(`finance:${mk.data.bill.id}:bill_due`)));
  assert.ok(!before.some((i: string) => i.includes(inc.data.bill.id)));
  await call('PUT', `/api/bills/${mk.data.bill.id}`, { amount_minor: 120_000 });
  assert.deepEqual((await items()).map((i: Json) => i.id), before);
  await call('DELETE', `/api/bills/${mk.data.bill.id}`);
  await call('DELETE', `/api/bills/${inc.data.bill.id}`);
});

// Forecast scenarios run on a fresh database so earlier tests do not leak in.
async function freshEnv(): Promise<Env> {
  const DB = createD1();
  applyMigrations(DB);
  return { DB, VAULT: createR2(), APP_PASSWORD: 'x', SESSION_SECRET: 'x'.repeat(40) };
}
async function exec(e: Env, sql: string, ...p: unknown[]): Promise<void> { await e.DB.prepare(sql).bind(...p).run(); }
const bill = (e: Env, id: string, payee: string, amount: number, kind: string, day: number, account: string | null, start = '2026-01-01') =>
  exec(e, `INSERT INTO recurring_bills (id, payee, amount_minor, currency, kind, day_of_month, interval_months, start_date, category_id, account_id, autopay, active, created_at, updated_at)
           VALUES (?, ?, ?, 'BRL', ?, ?, 1, ?, 'cat_other', ?, 0, 1, 'x', 'x')`, id, payee, amount, kind, day, start, account);

test('forecast: lowest point, income, bills, card bill once (not double counted)', async () => {
  const e = await freshEnv();
  await exec(e, "UPDATE accounts SET anchor_balance_minor = 100000, anchor_date = ? WHERE id = 'acc_main'", TODAY);
  // card owes 30,000 now
  await exec(e, "UPDATE accounts SET anchor_balance_minor = -30000, anchor_date = ? WHERE id = 'acc_card'", TODAY);
  await bill(e, 'b1', 'Aluguel', 80_000, 'bill', 5, null);
  await bill(e, 'b2', 'Salario', 200_000, 'income', 20, null);
  await bill(e, 'b3', 'Streaming', 5_000, 'subscription', 2, 'acc_card'); // dated before card closing (Dec 3) -> in the Dec 10 card bill
  await bill(e, 'b4', 'Gym', 7_000, 'subscription', 15, 'acc_card');      // after closing -> next card bill, outside 30 days
  const f = await buildForecast(e, settings, 30, NOW);
  assert.equal(f.from, TODAY);
  assert.equal(f.days.length, 30);
  assert.equal(f.start_balance_minor, 100_000);
  const events = f.days.flatMap((d) => d.events);
  assert.deepEqual(events.filter((x) => x.kind === 'card_bill').map((x) => [x.date, x.amount_minor]), [['2026-12-10', -35_000]]);
  assert.ok(!events.some((x) => x.kind === 'subscription'), 'card-paid subscriptions only appear inside the card bill');
  // Dec 5 rent -> 20,000; Dec 10 card -> -15,000 (lowest); Dec 20 salary -> 185,000
  assert.deepEqual(f.lowest, { date: '2026-12-10', balance_minor: -15_000 });
  assert.equal(f.days.find((d) => d.date === '2026-12-20')!.balance_minor, 185_000);
  assert.equal(f.end_balance_minor, 185_000);
  assert.deepEqual(f.stale_accounts, []);
  const nudges = await buildNudges(e, settings, NOW);
  const low = nudges.find((n) => n.kind === 'low_balance')!;
  assert.equal(low.id, 'finance:low_balance:2026-12-10');
  assert.equal(low.push, true);
});

test('forecast: skips occurrences already matched by a transaction; ties pick earliest; stale accounts listed', async () => {
  const e = await freshEnv();
  await exec(e, "UPDATE accounts SET anchor_balance_minor = 50000, anchor_date = ? WHERE id = 'acc_main'", '2026-11-01');
  await bill(e, 'b1', 'Energia Exemplo', 10_000, 'bill', 3, null);
  await exec(e, `INSERT INTO transactions (id, date, amount_minor, currency, category_id, payee, created_at, account_id)
                 VALUES ('t1', '2026-12-01', -10000, 'BRL', 'cat_utilities', 'ENERGIA EXEMPLO S/A', 'x', 'acc_main')`);
  const f = await buildForecast(e, settings, 10, NOW);
  assert.equal(f.days.flatMap((d) => d.events).length, 0);
  assert.equal(f.start_balance_minor, 40_000);
  assert.deepEqual(f.lowest, { date: '2026-12-01', balance_minor: 40_000 }); // flat -> earliest day
  assert.deepEqual(f.stale_accounts, ['Nubank account']);
  // today's unpaid bill still counts
  await bill(e, 'b2', 'Hoje', 1_000, 'bill', 1, null);
  assert.equal((await buildForecast(e, settings, 3, NOW)).days[0]!.balance_minor, 39_000);
  assert.ok((await buildNudges(e, settings, NOW)).some((n) => n.kind === 'stale_balance'));
});

test('GET /api/forecast validates days', async () => {
  assert.equal((await call('GET', '/api/forecast?days=0')).status, 400);
  assert.equal((await call('GET', '/api/forecast?days=91')).status, 400);
  const f = await call('GET', '/api/forecast?days=7');
  assert.equal(f.status, 200);
  assert.equal(f.data.days.length, 7);
  assert.equal(addDays(f.data.from, 6), f.data.to);
});

test('budget nudges: near at 85%, over pushes', async () => {
  const e = await freshEnv();
  await exec(e, "INSERT INTO budgets (id, category_id, limit_minor, currency, rollover, start_month, created_at, updated_at) VALUES ('g','cat_groceries',100000,'BRL',0,'2026-12','x','x')");
  await exec(e, "INSERT INTO budgets (id, category_id, limit_minor, currency, rollover, start_month, created_at, updated_at) VALUES ('h','cat_health',10000,'BRL',0,'2026-12','x','x')");
  const ins = (id: string, amt: number, cat: string) => exec(e, `INSERT INTO transactions (id, date, amount_minor, currency, category_id, created_at, account_id) VALUES (?, '2026-12-01', ?, 'BRL', ?, 'x', 'acc_main')`, id, amt, cat);
  await ins('a', -86_000, 'cat_groceries');
  await ins('b', -12_000, 'cat_health');
  const n = await buildNudges(e, settings, NOW);
  const near = n.find((x) => x.kind === 'budget_near')!, over = n.find((x) => x.kind === 'budget_over')!;
  assert.equal(near.id, 'finance:budget_near:cat_groceries:2026-12');
  assert.equal(near.push, false);
  assert.equal(over.id, 'finance:budget_over:cat_health:2026-12');
  assert.equal(over.push, true);
});

test('import: instalments with different numbers are different rows; re-import adds none', async () => {
  const oct = 'date,title,amount\n2026-10-05,Amazon - Parcela 4/10,100.00\n';
  const nov = 'date,title,amount\n2026-11-05,Amazon - Parcela 5/10,100.00\n2026-10-05,Amazon - Parcela 4/10,100.00\n';
  const same = 'date,title,amount\n2026-11-05,Amazon - Parcela 4/10,100.00\n2026-11-05,Amazon - Parcela 5/10,100.00\n';
  assert.equal((await call('POST', '/api/import/commit', { account_id: 'acc_card', content: oct })).data.batch.rows_new, 1);
  assert.equal((await call('POST', '/api/import/commit', { account_id: 'acc_card', content: nov })).data.batch.rows_new, 1);
  assert.equal((await call('POST', '/api/import/commit', { account_id: 'acc_card', content: nov })).data.batch.rows_new, 0);
  assert.equal((await call('POST', '/api/import/commit', { account_id: 'acc_card', content: same })).data.batch.rows_new, 1);
});

test('import: repeated FITID in one file is an error row', async () => {
  const ofx = '<OFX><STMTTRN><DTPOSTED>20261101<TRNAMT>-1.00<FITID>R1<NAME>A</STMTTRN><STMTTRN><DTPOSTED>20261102<TRNAMT>-2.00<FITID>R1<NAME>B</STMTTRN></OFX>';
  const p = (await call('POST', '/api/import/preview', { account_id: 'acc_main', content: ofx })).data;
  assert.deepEqual(p.counts, { new: 1, duplicate: 0, error: 1 });
  assert.equal(p.rows[1].error, 'Repeated id in this file');
});

test('import: undo is a soft delete; re-import restores undone rows but not hand-deleted ones', async () => {
  const csv = 'date,title,amount\n2026-08-01,Loja Alfa,10.00\n2026-08-02,Loja Beta,20.00\n';
  const c1 = await call('POST', '/api/import/commit', { account_id: 'acc_card', content: csv });
  const rows = (await call('GET', '/api/transactions?month=2026-08&account_id=acc_card')).data.transactions;
  assert.equal(rows.length, 2);
  await call('DELETE', `/api/transactions/${rows.find((t: Json) => t.payee === 'Loja Beta').id}`); // by hand
  await call('DELETE', `/api/import/batches/${c1.data.batch.id}`);
  const raw = (e: Env) => (e.DB as unknown as { raw: { prepare(s: string): { all(): Json[] } } }).raw.prepare("SELECT payee, deleted_at, import_batch_id FROM transactions WHERE date LIKE '2026-08%'").all();
  assert.equal(raw(env).length, 2); // nothing was physically deleted
  const c2 = await call('POST', '/api/import/commit', { account_id: 'acc_card', content: csv });
  assert.equal(c2.data.batch.rows_new, 1); // Alfa restored
  assert.equal(c2.data.batch.rows_duplicate, 1); // Beta was deleted by hand: stays deleted
  const after = (await call('GET', '/api/transactions?month=2026-08&account_id=acc_card')).data.transactions;
  assert.deepEqual(after.map((t: Json) => t.payee), ['Loja Alfa']);
  assert.equal(after[0].import_batch_id, c2.data.batch.id);
  assert.equal(raw(env).length, 2);
});

test('import: 2,000 rows + 50 overrides stay within the D1 query budget; more than 2,000 rows is refused', async () => {
  let queries = 0;
  const counting = { ...env, DB: { prepare: (sql: string) => { queries++; return env.DB.prepare(sql); } } } as Env;
  const lines = ['date,title,amount'];
  for (let i = 0; i < 2000; i++) lines.push(`2025-01-${String((i % 28) + 1).padStart(2, '0')},Loja ${i % 40} ${i},${(i % 90) + 1}.50`);
  const overrides = Array.from({ length: 50 }, (_, i) => ({ line: i + 2, category_id: 'cat_shopping' }));
  const res = await handle(new Request(ORIGIN + '/api/import/commit', {
    method: 'POST', headers: { origin: ORIGIN, cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ account_id: 'acc_card', content: lines.join('\n'), overrides }),
  }), counting);
  assert.equal(res.status, 201);
  const data: Json = await res.json();
  assert.equal(data.batch.rows_new, 2000);
  assert.ok(queries <= 40, `used ${queries} queries`);
  lines.push('2025-02-01,One too many,1.00');
  const big = await call('POST', '/api/import/preview', { account_id: 'acc_card', content: lines.join('\n') });
  assert.equal(big.status, 413);
  assert.match(big.data.error, /more than 2,000 lines/);
});

test('word matching: "Gas" bill is neither paid nor raised by "Posto Gasolina"', async () => {
  const e = await freshEnv();
  await exec(e, "UPDATE accounts SET anchor_balance_minor = 100000, anchor_date = ? WHERE id = 'acc_main'", TODAY);
  await bill(e, 'g1', 'Gás', 10_000, 'subscription', 3, null);
  await exec(e, `INSERT INTO transactions (id, date, amount_minor, currency, category_id, payee, created_at, account_id)
                 VALUES ('t1', '2026-11-30', -25000, 'BRL', 'cat_transport', 'Posto Gasolina', 'x', 'acc_main')`);
  assert.ok(!(await buildNudges(e, settings, NOW)).some((n) => n.kind === 'price_increase'));
  const f = await buildForecast(e, settings, 5, NOW);
  assert.equal(f.days.flatMap((d) => d.events).length, 1, 'the Gás bill is still expected');
  // a real "Gas" charge does count
  await exec(e, `INSERT INTO transactions (id, date, amount_minor, currency, category_id, payee, created_at, account_id)
                 VALUES ('t2', '2026-11-30', -12000, 'BRL', 'cat_utilities', 'GAS NATURAL', 'x', 'acc_main')`);
  assert.ok((await buildNudges(e, settings, NOW)).some((n) => n.kind === 'price_increase'));
});

test('price_increase is for subscriptions only; suggestion day is the last charge day', async () => {
  const e = await freshEnv();
  await bill(e, 'x1', 'Luz Exemplo', 10_000, 'bill', 3, null);
  await exec(e, `INSERT INTO transactions (id, date, amount_minor, currency, category_id, payee, created_at, account_id)
                 VALUES ('t1', '2026-11-25', -19000, 'BRL', 'cat_utilities', 'LUZ EXEMPLO', 'x', 'acc_main')`);
  assert.ok(!(await buildNudges(e, settings, NOW)).some((n) => n.kind === 'price_increase'));
  for (const d of ['2026-09-17', '2026-10-17', '2026-11-17']) {
    await exec(e, `INSERT INTO transactions (id, date, amount_minor, currency, category_id, payee, created_at, account_id)
                   VALUES (?, ?, -3990, 'BRL', 'cat_subscriptions', 'Streaming Novo', 'x', 'acc_card')`, 'n' + d, d);
  }
  const s = (await buildNudges(e, settings, NOW)).find((n) => n.kind === 'subscription_suggest')!;
  assert.equal(s.actions[0]!.body!.day_of_month, 17);
});

test('forecast: no balance ever set → empty forecast; never-set nudge; main account stays checking', async () => {
  const e = await freshEnv();
  const f = await buildForecast(e, settings, 30, NOW);
  assert.deepEqual([f.days.length, f.stale_accounts], [0, ['Nubank account']]);
  const n = (await buildNudges(e, settings, NOW)).find((x) => x.kind === 'stale_balance')!;
  assert.equal(n.push, false);
  assert.match(n.title, /Set your Nubank account balance/);
  assert.equal((await call('PUT', '/api/accounts/acc_main', { type: 'cash' })).status, 400);
});

test('budgets: not reported before start_month; rollover kept when absent from PUT', async () => {
  await call('PUT', '/api/budgets/cat_travel', { limit_minor: 10_000, rollover: true, start_month: '2026-06' });
  assert.ok(!(await budgetStatuses(env, settings, '2026-05')).some((s) => s.category_id === 'cat_travel'));
  await call('PUT', '/api/budgets/cat_travel', { limit_minor: 20_000 });
  const list = (await call('GET', '/api/budgets?month=2026-07')).data.budgets.find((b: Json) => b.category_id === 'cat_travel');
  assert.equal(list.rollover, 1);
  assert.equal(list.limit_minor, 20_000);
});

const ptSettings = { ...DEFAULT_SETTINGS, uiLanguage: 'pt-BR' as const };

test('finance nudge titles in pt-BR', async () => {
  const e = await freshEnv();
  // budget_over
  await exec(e, "INSERT INTO budgets (id, category_id, limit_minor, currency, rollover, start_month, created_at, updated_at) VALUES ('h','cat_health',10000,'BRL',0,'2026-12','x','x')");
  await exec(e, "INSERT INTO transactions (id, date, amount_minor, currency, category_id, created_at, account_id) VALUES ('b', '2026-12-01', -12000, 'BRL', 'cat_health', 'x', 'acc_main')");
  // low_balance
  await exec(e, "UPDATE accounts SET anchor_balance_minor = 1000, anchor_date = ? WHERE id = 'acc_main'", TODAY);
  await bill(e, 'b1', 'Aluguel', 80_000, 'bill', 5, null);
  // subscription_suggest
  for (const d of ['2026-09-05', '2026-10-05', '2026-11-05']) {
    await exec(e, `INSERT INTO transactions (id, date, amount_minor, currency, category_id, payee, created_at, account_id) VALUES (?, ?, -4490, 'BRL', 'cat_subscriptions', 'Streaming Exemplo', 'x', 'acc_card')`, `s${d}`, d);
  }
  const n = await buildNudges(e, ptSettings, NOW);
  assert.match(n.find((x) => x.kind === 'budget_over')!.title, /estourou o orçamento/);
  assert.match(n.find((x) => x.kind === 'low_balance')!.title, /^O saldo pode ficar negativo (hoje|amanhã|em \d+ dias)$/);
  const sub = n.find((x) => x.kind === 'subscription_suggest')!;
  assert.equal(sub.title, 'Streaming Exemplo é uma assinatura?');
  assert.equal(sub.actions[0]!.label, 'Adicionar como assinatura');
  const en = await buildNudges(e, settings, NOW);
  assert.equal(en.find((x) => x.kind === 'subscription_suggest')!.title, 'Is Streaming Exemplo a subscription?');
});

test('budget_over title uses the translated built-in category name', async () => {
  const e = await freshEnv();
  await exec(e, "INSERT INTO budgets (id, category_id, limit_minor, currency, rollover, start_month, created_at, updated_at) VALUES ('g','cat_groceries',10000,'BRL',0,'2026-12','x','x')");
  await exec(e, "INSERT INTO transactions (id, date, amount_minor, currency, category_id, created_at, account_id) VALUES ('a', '2026-12-01', -12000, 'BRL', 'cat_groceries', 'x', 'acc_main')");
  assert.equal((await buildNudges(e, ptSettings, NOW)).find((x) => x.kind === 'budget_over')!.title, 'Mercado estourou o orçamento');
  assert.equal((await buildNudges(e, settings, NOW)).find((x) => x.kind === 'budget_over')!.title, 'Groceries is over budget');
});

test('goal deposit TimedItem title in pt-BR', async () => {
  const e = await freshEnv();
  await exec(e, `INSERT INTO savings_goals (id, name, target_minor, currency, start_month, target_month, start_minor, monthly_return, deposit_day, status, created_at, updated_at)
                 VALUES ('g1', 'Casa', 10000000, 'BRL', '2026-12', '2027-12', 5500000, '0.0075', 5, 'active', 'x', 'x')`);
  const items = await goalProvider.listTimedItems(e, ptSettings);
  assert.equal(items.find((i) => i.kind === 'goal_deposit')!.title, 'Guardar para Casa');
  assert.equal(items.find((i) => i.kind === 'goal_checkin')!.title, 'Registrar o aporte do mês: Casa');
  const en = await goalProvider.listTimedItems(e, settings);
  assert.equal(en.find((i) => i.kind === 'goal_deposit')!.title, 'Save for Casa');
  assert.equal(en.find((i) => i.kind === 'goal_deposit')!.id, items.find((i) => i.kind === 'goal_deposit')!.id);
});
