// Apple Pay (Wallet automation) → POST /api/siri/wallet: pure helpers + the real Worker handler on an in-memory D1.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { handle } from '../worker/index.ts';
import { createD1, applyMigrations, createR2 } from '../scripts/shims.ts';
import { parseWalletAmount, walletAccount, cleanWalletText } from '../worker/integrations/shortcuts-parse.ts';
import { learnRule } from '../worker/modules/finance-categorize.ts';
import { todayIn } from '../worker/core/dates.ts';
import type { Env } from '../worker/env.ts';

const ORIGIN = 'https://life.example.workers.dev';
let env: Env;
let cookie = '';
let key = '';
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

async function call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; data: Json }> {
  const init: RequestInit & { headers: Record<string, string> } = { method, headers: { origin: ORIGIN, ...headers } };
  if (body !== undefined) { init.body = typeof body === 'string' ? body : JSON.stringify(body); init.headers['content-type'] = 'application/json'; }
  const res = await handle(new Request(ORIGIN + path, init), env);
  return { status: res.status, data: await res.json() };
}
const cookied = (m: string, p: string, b?: unknown) => call(m, p, b, { cookie });
const wallet = (b: unknown) => call('POST', '/api/siri/wallet', b, { authorization: `Bearer ${key}` });
const count = async (): Promise<number> => (await env.DB.prepare('SELECT COUNT(*) AS n FROM transactions').first<{ n: number }>())!.n;
const lastTx = async (): Promise<Json> => env.DB.prepare('SELECT * FROM transactions ORDER BY created_at DESC, rowid DESC LIMIT 1').first();
const lang = async (uiLanguage: 'en' | 'pt-BR'): Promise<void> => { assert.equal((await cookied('PUT', '/api/settings', { uiLanguage })).status, 200); };

before(async () => {
  const DB = createD1();
  applyMigrations(DB);
  env = { DB, VAULT: createR2(), APP_PASSWORD: 'correct horse battery', SESSION_SECRET: 'x'.repeat(40) };
  const r = await handle(new Request(ORIGIN + '/api/login', {
    method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify({ password: 'correct horse battery' }),
  }), env);
  cookie = (r.headers.get('set-cookie') ?? '').split(';')[0]!;
  key = (await cookied('POST', '/api/shortcuts/tokens', { name: 'iPhone' })).data.token;
});

test('wallet amounts', () => {
  const ok: [unknown, number][] = [
    ['R$ 1.234,56', 123456], ['R$ 1.234,56', 123456], ['R$45.90', 4590], ['R$ 45,90', 4590], ['45,90', 4590],
    ['R$ 0,50', 50], [45.9, 4590], [1234.56, 123456], [0.5, 50], [12, 1200], ['  R$ 10 BRL ', 1000],
  ];
  for (const [i, n] of ok) assert.deepEqual(parseWalletAmount(i), { ok: true, minor: n }, String(i));
  const bad: [unknown, string][] = [
    ['', 'missing'], ['   ', 'missing'], [undefined, 'missing'], [null, 'missing'], [{}, 'missing'], [true, 'missing'],
    [0, 'zero'], [-5, 'invalid'], [1.234, 'invalid'], [45.999, 'invalid'], [3.125, 'invalid'], [1e-7, 'invalid'], ['R$ 0,00', 'zero'], [NaN, 'invalid'], [Infinity, 'invalid'], ['abc', 'invalid'], ['R$ 1,2,3', 'invalid'],
    ['US$ 10,00', 'foreign'], ['$10.00', 'foreign'], ['€ 5,00', 'foreign'], ['EUR 5,00', 'foreign'], ['£3', 'foreign'], ['¥100', 'foreign'],
  ];
  for (const [i, reason] of bad) assert.deepEqual(parseWalletAmount(i), { ok: false, reason }, String(i));
});

test('wallet helpers: account and text', () => {
  for (const a of [undefined, null, '', 'credito', 'Crédito', 'CARD', 'cartão', ' credito ', '\tCrédito\n']) assert.equal(walletAccount(a), 'acc_card', String(a));
  for (const a of ['debito', 'débito', 'Debit', 'main', 'Conta']) assert.equal(walletAccount(a), 'acc_main', a);
  for (const a of ['poupança', 'x', 5, {}]) assert.equal(walletAccount(a), null, String(a));
  assert.equal(cleanWalletText('  POSTO   7\n IPIRANGA ', 120), 'POSTO 7 IPIRANGA');
  assert.equal(cleanWalletText('abcdef', 3), 'abc');
  assert.equal(cleanWalletText('a😀b😀c', 3), 'a😀b');
  assert.equal(cleanWalletText('   ', 10), null);
  assert.equal(cleanWalletText(5, 10), null);
  assert.equal(cleanWalletText(undefined, 10), null);
});

test('merchant kept verbatim', async () => {
  for (const m of ['POSTO 7 IPIRANGA', '99FOOD', 'PADARIA REAL', 'CASA DE CARNES']) {
    const r = await wallet({ amount: 'R$ 10,00', merchant: m });
    assert.equal(r.data.ok, true, m);
    assert.equal((await lastTx()).payee, m);
  }
  await wallet({ amount: 'R$ 11,00', merchant: '  A   B  ' });
  assert.equal((await lastTx()).payee, 'A B');
  await wallet({ amount: 'R$ 12,00', merchant: 'x'.repeat(200) });
  assert.equal((await lastTx()).payee.length, 120);
  // an empty merchant with a valid amount is saved with a null payee
  const r = await wallet({ amount: 'R$ 13,00', merchant: '' });
  assert.equal(r.data.ok, true);
  assert.equal((await lastTx()).payee, null);
  const r2 = await wallet({ amount: 'R$ 14,00' });
  assert.equal(r2.data.ok, true);
  assert.equal((await lastTx()).payee, null);
});

test('foreign currency is not saved', async () => {
  await lang('pt-BR');
  const before = await count();
  for (const amount of ['US$ 10,00', '$10.00', '€ 5,00', 'EUR 5,00']) {
    const r = await wallet({ amount, merchant: 'AMAZON' });
    assert.equal(r.status, 200);
    assert.equal(r.data.ok, false, amount);
    assert.match(r.data.speech, /outra moeda/);
  }
  assert.equal(await count(), before);
  await lang('en');
  const r = await wallet({ amount: '€ 5,00', merchant: 'AMAZON' });
  assert.equal(r.data.ok, false);
  assert.match(r.data.speech, /another currency/i);
  assert.equal(await count(), before);
});

test('zero or missing amount', async () => {
  const before = await count();
  await lang('pt-BR');
  for (const body of [{ amount: '', merchant: '' }, { amount: 'R$ 0,00', merchant: '' }, { amount: 0, merchant: 'X' }, { merchant: 'X' }, { amount: 'R$ 0,00', merchant: 'LOJA' }]) {
    const r = await wallet(body);
    assert.equal(r.status, 200);
    assert.equal(r.data.ok, false, JSON.stringify(body));
  }
  assert.match((await wallet({ amount: 0 })).data.speech, /zerado; nada foi salvo/);
  assert.equal((await wallet({ amount: 'abc' })).data.ok, false);
  assert.equal(await count(), before);
  await lang('en');
  const bad = await call('POST', '/api/siri/wallet', 'not json', { authorization: `Bearer ${key}` });
  assert.equal(bad.status, 200);
  assert.equal(bad.data.ok, false);
  const big = await wallet({ amount: '5', merchant: 'x'.repeat(11_000) });
  assert.equal(big.data.ok, false);
  assert.equal(await count(), before);
});

test('account mapping', async () => {
  let r = await wallet({ amount: 'R$ 20,01', merchant: 'ACC A' });
  assert.equal(r.data.data.account_id, 'acc_card');
  assert.equal((await lastTx()).account_id, 'acc_card');
  r = await wallet({ amount: 'R$ 20,02', merchant: 'ACC B', account: 'débito' });
  assert.equal(r.data.data.account_id, 'acc_main');
  r = await wallet({ amount: 'R$ 20,03', merchant: 'ACC C', account: 'Crédito' });
  assert.equal(r.data.data.account_id, 'acc_card');
  const before = await count();
  r = await wallet({ amount: 'R$ 20,04', account: 'poupança' });
  assert.equal(r.data.ok, false);
  await lang('pt-BR');
  assert.match((await wallet({ amount: 'R$ 20,04', account: 'poupança' })).data.speech, /use credito ou debito/);
  await env.DB.prepare("UPDATE accounts SET archived = 1 WHERE id = 'acc_card'").run();
  r = await wallet({ amount: 'R$ 20,05', merchant: 'ARCH' });
  assert.equal(r.data.ok, false);
  assert.match(r.data.speech, /Não encontrei essa conta no app/);
  assert.equal((await wallet({ amount: 'R$ 20,05', merchant: 'ARCH', account: 'debito' })).data.ok, true);
  await env.DB.prepare("UPDATE accounts SET archived = 0 WHERE id = 'acc_card'").run();
  await lang('en');
  assert.equal(await count(), before + 1);
});

test('dedupe window', async () => {
  const before = await count();
  const body = { amount: 'R$ 77,77', merchant: 'DEDUPE SHOP', card: 'Nubank' };
  const a = await wallet(body);
  const b = await wallet(body);
  assert.equal(a.data.ok, true);
  assert.equal(a.data.data.duplicate, false);
  assert.equal(b.data.ok, true);
  assert.equal(b.data.data.duplicate, true);
  assert.equal(b.data.data.transaction_id, a.data.data.transaction_id);
  assert.match(b.data.speech, /Already recorded a moment ago: R\$ 77,77/);
  assert.doesNotMatch(b.data.speech, /Saved|left|spend/);
  assert.equal(await count(), before + 1);
  // different amount / merchant / account is not a duplicate
  assert.equal((await wallet({ ...body, amount: 'R$ 77,78' })).data.data.duplicate, false);
  assert.equal((await wallet({ ...body, merchant: 'OTHER' })).data.data.duplicate, false);
  assert.equal((await wallet({ ...body, account: 'debito' })).data.data.duplicate, false);
  // a genuine identical purchase 4 minutes later is a new row
  const old = new Date(Date.now() - 240_000).toISOString();
  await env.DB.prepare('UPDATE transactions SET created_at = ?, linked_ref = NULL WHERE payee = ?').bind(old, 'DEDUPE SHOP').run();
  const c = await wallet(body);
  assert.equal(c.data.data.duplicate, false);
  assert.notEqual(c.data.data.transaction_id, a.data.data.transaction_id);
  // 2 minutes old still counts
  await env.DB.prepare('UPDATE transactions SET created_at = ? WHERE id = ?').bind(new Date(Date.now() - 120_000).toISOString(), c.data.data.transaction_id).run();
  assert.equal((await wallet(body)).data.data.duplicate, true);
  // a deleted row or a non-Apple-Pay row never matches
  await env.DB.prepare('UPDATE transactions SET deleted_at = ? WHERE id = ?').bind(new Date().toISOString(), c.data.data.transaction_id).run();
  await env.DB.prepare("UPDATE transactions SET note = 'Siri', linked_ref = NULL WHERE payee = 'DEDUPE SHOP'").run();
  assert.equal((await wallet(body)).data.data.duplicate, false);
});

test('note and category', async () => {
  await learnRule(env, 'TOKSTOK ATACADO', 'cat_groceries');
  const s = (await cookied('GET', '/api/settings')).data.settings;
  let r = await wallet({ amount: 45.9, merchant: 'TOKSTOK ATACADO', card: 'Nubank' });
  assert.equal(r.data.data.category_id, 'cat_groceries');
  assert.equal(r.data.data.amount_minor, -4590);
  let tx = await lastTx();
  assert.equal(tx.note, 'Apple Pay · Nubank');
  assert.equal(tx.amount_minor, -4590);
  assert.equal(tx.date, todayIn(s.timezone));
  r = await wallet({ amount: 'R$ 5,00', merchant: 'TOKSTOK ATACADO' });
  tx = await lastTx();
  assert.equal(tx.note, 'Apple Pay');
  r = await wallet({ amount: 'R$ 6,00', merchant: 'N', card: 'c'.repeat(100) });
  assert.equal((await lastTx()).note, `Apple Pay · ${'c'.repeat(60)}`);
  // the date follows settings.timezone
  assert.equal((await cookied('PUT', '/api/settings', { timezone: 'Pacific/Kiritimati' })).status, 200);
  await wallet({ amount: 'R$ 7,00', merchant: 'TZ' });
  assert.equal((await lastTx()).date, todayIn('Pacific/Kiritimati'));
  await cookied('PUT', '/api/settings', { timezone: 'America/Sao_Paulo' });
});

test('reply speech and allowance', async () => {
  await cookied('PUT', '/api/settings', { monthlyIncomeMinor: null });
  await lang('en');
  let r = await wallet({ amount: 'R$ 31,00', merchant: 'NOINCOME SHOP' });
  assert.match(r.data.speech, /^Saved: R\$ 31 · /);
  assert.doesNotMatch(r.data.speech, /left|over/i);
  assert.equal(r.data.data.left_minor, undefined);

  await cookied('PUT', '/api/settings', { monthlyIncomeMinor: 500000 });
  await lang('pt-BR');
  r = await wallet({ amount: 'R$ 32,50', merchant: 'INCOME SHOP' });
  assert.equal(r.data.ok, true);
  assert.match(r.data.speech, /Salvo: R\$ 32,50 · /);
  assert.match(r.data.speech, /Ainda pode gastar R\$ [\d.,]+ nesta semana\./);
  assert.equal(typeof r.data.data.left_minor, 'number');

  await lang('en');
  r = await wallet({ amount: 'R$ 33,00', merchant: 'INCOME SHOP 2' });
  assert.match(r.data.speech, /^Saved: R\$ 33 · /);
  assert.match(r.data.speech, /You can still spend/);

  // overspending the week
  await lang('pt-BR');
  r = await wallet({ amount: 'R$ 9.000,00', merchant: 'BIG ONE' });
  assert.ok(r.data.data.left_minor < 0);
  assert.match(r.data.speech, /Passou R\$ [\d.,]+ do limite desta semana\./);
  await cookied('PUT', '/api/settings', { monthlyIncomeMinor: null });
  await lang('en');
});

test('overlapping firings insert exactly one row', async () => {
  for (const [lo, hi, gap] of [[1, 5, 0], [20, 40, 0], [20, 40, 30]] as const) {
    const raw = createD1();
    applyMigrations(raw);
    const sleep = () => new Promise((r) => setTimeout(r, lo + Math.floor(Math.random() * (hi - lo + 1))));
    let delay = false;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const wrap = (st: any): any => ({
      bind: (...v: unknown[]) => wrap(st.bind(...v)),
      first: async () => { if (delay) await sleep(); return st.first(); },
      all: async () => { if (delay) await sleep(); return st.all(); },
      run: async () => { if (delay) await sleep(); return st.run(); },
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const DB: any = { ...raw, prepare: (sql: string) => wrap(raw.prepare(sql)) };
    const e: Env = { DB, VAULT: createR2(), APP_PASSWORD: 'correct horse battery', SESSION_SECRET: 'x'.repeat(40) };
    const lr = await handle(new Request(ORIGIN + '/api/login', {
      method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify({ password: 'correct horse battery' }),
    }), e);
    const ck = (lr.headers.get('set-cookie') ?? '').split(';')[0]!;
    const kr = await handle(new Request(ORIGIN + '/api/shortcuts/tokens', {
      method: 'POST', headers: { origin: ORIGIN, cookie: ck, 'content-type': 'application/json' }, body: JSON.stringify({ name: 'k' }),
    }), e);
    const k = ((await kr.json()) as Json).token;
    const fire = async (): Promise<Json> => (await handle(new Request(ORIGIN + '/api/siri/wallet', {
      method: 'POST', headers: { authorization: `Bearer ${k}`, 'content-type': 'application/json' },
      body: JSON.stringify({ amount: 'R$ 88,88', merchant: 'RACE', card: 'Nubank' }),
    }), e)).json();
    delay = true;
    const firstFire = fire();
    if (gap) await new Promise((r) => setTimeout(r, gap));
    const [a, b] = await Promise.all([firstFire, fire()]);
    delay = false;
    const n = (await raw.prepare('SELECT COUNT(*) AS n FROM transactions').first<{ n: number }>())!.n;
    assert.equal(n, 1, `latency ${lo}-${hi}, gap ${gap}`);
    assert.deepEqual([a.data.duplicate, b.data.duplicate].sort(), [false, true]);
    assert.equal(a.data.transaction_id, b.data.transaction_id);
  }
});

test('requires the Siri key', async () => {
  const before = await count();
  assert.equal((await call('POST', '/api/siri/wallet', { amount: 'R$ 9,00' })).status, 401);
  assert.equal((await cookied('POST', '/api/siri/wallet', { amount: 'R$ 9,00' })).status, 401);
  assert.equal((await call('POST', '/api/siri/wallet', { amount: 'R$ 9,00' }, { authorization: 'Bearer nope' })).status, 401);
  assert.equal(await count(), before);
});
