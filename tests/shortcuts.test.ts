// Siri / Shortcuts: pure parsers + the real Worker handler on an in-memory D1.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { handle } from '../worker/index.ts';
import { createD1, applyMigrations, createR2 } from '../scripts/shims.ts';
import { parseAmountToken, parseExpenseText, parseReminderText } from '../worker/integrations/shortcuts-parse.ts';
import { speakMoney } from '../worker/integrations/shortcuts.ts';
import { DEFAULT_SETTINGS } from '../worker/core/db.ts';
import { addDays, todayIn, weekday } from '../worker/core/dates.ts';
import type { Env } from '../worker/env.ts';

const ORIGIN = 'https://life.example.workers.dev';
let env: Env;
let cookie = '';
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

async function call(method: string, path: string, body?: object, headers: Record<string, string> = {}): Promise<{ status: number; data: Json }> {
  const init: RequestInit & { headers: Record<string, string> } = { method, headers: { origin: ORIGIN, ...headers } };
  if (body !== undefined) { init.body = JSON.stringify(body); init.headers['content-type'] = 'application/json'; }
  const res = await handle(new Request(ORIGIN + path, init), env);
  return { status: res.status, data: await res.json() };
}
const cookied = (m: string, p: string, b?: object) => call(m, p, b, { cookie });
const siri = (key: string, m: string, p: string, b?: object) => call(m, p, b, { authorization: `Bearer ${key}` });

let key = '';
let keyId = '';

before(async () => {
  const DB = createD1();
  applyMigrations(DB);
  env = { DB, VAULT: createR2(), APP_PASSWORD: 'correct horse battery', SESSION_SECRET: 'x'.repeat(40) };
  const r = await handle(new Request(ORIGIN + '/api/login', {
    method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify({ password: 'correct horse battery' }),
  }), env);
  cookie = (r.headers.get('set-cookie') ?? '').split(';')[0]!;
  const k = await cookied('POST', '/api/shortcuts/tokens', { name: 'iPhone' });
  key = k.data.token;
  keyId = k.data.api_token.id;
});

// ---- parsers
test('amount parsing table', () => {
  const ok: [string, number][] = [
    ['45,90', 4590], ['45.90', 4590], ['R$ 1.234,56', 123456], ['1,234.56', 123456], ['120', 12000],
    ['1.234', 123400], ['0,5', 50], ['R$45', 4500], ['1.234.567', 123456700], ['1234,56', 123456], ['0,99', 99],
  ];
  for (const [s, n] of ok) assert.equal(parseAmountToken(s), n, s);
  for (const bad of ['12.34.56', '1,2,3', '1234,5678', '12.3456', '1.23.456', 'abc', '1.234,567', '0,500', '0.999', '1,234.5.6', '1.2,345']) {
    assert.throws(() => parseAmountToken(bad), /./, bad);
  }
});

test('expense phrases', () => {
  assert.deepEqual(parseExpenseText('45,90 mercado'), { amountMinor: 4590, accountId: 'acc_main', payee: 'mercado' });
  assert.deepEqual(parseExpenseText('mercado 45.90'), { amountMinor: 4590, accountId: 'acc_main', payee: 'mercado' });
  assert.deepEqual(parseExpenseText('card 120 uber'), { amountMinor: 12000, accountId: 'acc_card', payee: 'uber' });
  assert.deepEqual(parseExpenseText('R$ 1.234,56 aluguel'), { amountMinor: 123456, accountId: 'acc_main', payee: 'aluguel' });
  assert.equal(parseExpenseText('50 reais no cartão de crédito padaria').accountId, 'acc_card');
  assert.equal(parseExpenseText('5 mercado.').payee, 'mercado');
  assert.deepEqual(parseExpenseText('-45 mercado'), { amountMinor: 4500, accountId: 'acc_main', payee: 'mercado' });
  assert.equal(parseExpenseText('45,90 mercado.').payee, 'mercado');
  assert.deepEqual(parseExpenseText('débito 30 padaria'), { amountMinor: 3000, accountId: 'acc_main', payee: 'padaria' });
  assert.deepEqual(parseExpenseText('30 cartão débito padaria'), { amountMinor: 3000, accountId: 'acc_main', payee: 'padaria' });
  assert.equal(parseExpenseText('30 nubank padaria').payee, 'nubank padaria');
  assert.throws(() => parseExpenseText('mercado'), /amount/);
  assert.throws(() => parseExpenseText('12 uber 30'), /more than one/);
  assert.throws(() => parseExpenseText('12.34.56 mercado'), /ambiguous/);
  assert.throws(() => parseExpenseText('0 mercado'), /more than zero/);
});

test('reminder dates (today = Sunday 2026-11-29)', () => {
  const today = '2026-11-29';
  assert.equal(weekday(today), 0);
  assert.deepEqual(parseReminderText('pagar IPTU amanhã', today), { title: 'pagar IPTU', date: '2026-11-30', matched: true });
  assert.equal(parseReminderText('call mom tomorrow', today).title, 'call mom');
  assert.equal(parseReminderText('hoje comprar pão', today).date, today);
  assert.equal(parseReminderText('renew passport on friday', today).date, '2026-12-04');
  assert.equal(parseReminderText('renew passport on friday', today).title, 'renew passport');
  assert.equal(parseReminderText('dentista na sexta', today).date, '2026-12-04');
  assert.equal(parseReminderText('reunião terça-feira', today).date, '2026-12-01');
  assert.equal(parseReminderText('médico sábado', today).date, '2026-12-05');
  assert.equal(parseReminderText('ligar domingo', today).date, '2026-12-06'); // same weekday = next week
  assert.equal(parseReminderText('aniversário 15/12', today).date, '2026-12-15');
  assert.equal(parseReminderText('aniversário 15/03', today).date, '2027-03-15'); // already past → next year
  assert.equal(parseReminderText('viagem 05/01/2027', today).date, '2027-01-05');
  assert.equal(parseReminderText('lembrar de pagar luz', today).date, '2026-11-30'); // default tomorrow
  assert.equal(parseReminderText('lembrar de pagar luz', today).title, 'pagar luz');
  assert.throws(() => parseReminderText('x 31/02', today), /exist/);
  // relative words and explicit dates beat weekdays; "segunda via" is not Monday
  assert.deepEqual(parseReminderText('pedir segunda via do boleto amanhã', today),
    { title: 'pedir segunda via do boleto', date: '2026-11-30', matched: true });
  assert.deepEqual(parseReminderText('pedir segunda via do boleto 10/12', today),
    { title: 'pedir segunda via do boleto', date: '2026-12-10', matched: true });
  assert.equal(parseReminderText('reunião segunda feira', today).date, '2026-11-30');
  assert.equal(parseReminderText('reunião sexta amanhã', today).date, '2026-11-30');
  assert.equal(parseReminderText('reunião sexta 15/12', today).date, '2026-12-15');
  // month names, pt and en
  for (const t of ['pagar 15 de dezembro', 'pagar 15 dezembro', 'pay december 15', 'pay 15 of dec', 'pagar dia 15 de dez']) {
    const r = parseReminderText(t, today);
    assert.equal(r.date, '2026-12-15', t);
    assert.ok(/^pagar$|^pay$/.test(r.title), `${t} → ${r.title}`);
  }
  assert.equal(parseReminderText('viagem 3 de março de 2027', today).date, '2027-03-03');
  assert.equal(parseReminderText('trip march 3', today).date, '2027-03-03');
  // everyday words that look like month abbreviations must not steal the date
  const tomorrow = '2026-11-30';
  for (const t of ['set 10 alarms tomorrow', 'take 2 out of the freezer tomorrow', 'set 3 goals for 2027 tomorrow', 'pay 2 ago tomorrow', 'ligar 2 mar amanhã']) {
    assert.equal(parseReminderText(t, today).date, tomorrow, t);
  }
  assert.equal(parseReminderText('set 3 goals for 2027 on monday', today).date, '2026-11-30');
  assert.equal(parseReminderText('trip dec 15, 2027', today).date, '2027-12-15');
  assert.equal(parseReminderText('pagar 10 de dez', today).date, '2026-12-10');
  assert.equal(parseReminderText('pagar 1º de dezembro de 2027', today).date, '2027-12-01');
  assert.equal(parseReminderText('festa 1ª dezembro', today).date, '2026-12-01');
  assert.deepEqual(parseReminderText('comprar 1/2 kg de café amanhã', today),
    { title: 'comprar 1/2 kg de café', date: tomorrow, matched: true });
  // invalid / past
  assert.throws(() => parseReminderText('x 29/02/2027', today), /exist/);
  assert.throws(() => parseReminderText('x 29/02', today), /exist/);
  assert.throws(() => parseReminderText('x 01/01/2026', today), /past/);
  assert.throws(() => parseReminderText('x 10 de janeiro de 2025', today), /past/);
});

test('speech money is pt-BR', () => {
  assert.equal(speakMoney(4590, DEFAULT_SETTINGS), 'R$ 45,90');
  assert.equal(speakMoney(31200, DEFAULT_SETTINGS), 'R$ 312');
  assert.equal(speakMoney(6342000, DEFAULT_SETTINGS), 'R$ 63.420');
});

// ---- keys
test('keys: create shows the token once, stores only a hash, list never returns it', async () => {
  const list = await cookied('GET', '/api/shortcuts/tokens');
  assert.equal(list.status, 200);
  assert.equal(list.data.tokens.length, 1);
  assert.equal(list.data.tokens[0].name, 'iPhone');
  assert.ok(!JSON.stringify(list.data).includes(key));
  const row = await env.DB.prepare('SELECT token_hash FROM api_tokens WHERE id = ?').bind(keyId).first<{ token_hash: string }>();
  assert.notEqual(row?.token_hash, key);
  assert.match(row!.token_hash, /^[0-9a-f]{64}$/);
  assert.equal((await cookied('POST', '/api/shortcuts/tokens', { name: 'x'.repeat(61) })).status, 400);
  assert.equal((await cookied('POST', '/api/shortcuts/tokens', {})).status, 400);
  assert.equal((await call('GET', '/api/shortcuts/tokens')).status, 401); // cookie needed
  assert.equal((await siri(key, 'GET', '/api/shortcuts/tokens')).status, 401); // a key can't manage keys
});

test('keys: a key opens /api/siri only, not the rest of the API', async () => {
  assert.equal((await siri(key, 'GET', '/api/goals')).status, 401);
  assert.equal((await siri(key, 'GET', '/api/transactions')).status, 401);
  assert.equal((await call('GET', '/api/siri/house')).status, 401);
  assert.equal((await siri('A'.repeat(40), 'GET', '/api/siri/house')).status, 401);
  const used = await cookied('GET', '/api/shortcuts/tokens');
  assert.equal(used.data.tokens[0].last_used_at, null); // failed calls don't count... until a good one:
  assert.equal((await siri(key, 'GET', '/api/siri/summary')).status, 200);
  assert.ok((await cookied('GET', '/api/shortcuts/tokens')).data.tokens[0].last_used_at);
});

test('keys: max 10 active, revoke frees a slot and kills the key', async () => {
  const extra: string[] = [];
  for (let i = 0; i < 9; i++) extra.push((await cookied('POST', '/api/shortcuts/tokens', { name: `k${i}` })).data.api_token.id);
  assert.equal((await cookied('POST', '/api/shortcuts/tokens', { name: 'eleventh' })).status, 400);
  assert.equal((await cookied('DELETE', `/api/shortcuts/tokens/${extra[0]}`)).status, 200);
  const fresh = await cookied('POST', '/api/shortcuts/tokens', { name: 'victim' });
  assert.equal(fresh.status, 201);
  assert.equal((await siri(fresh.data.token, 'GET', '/api/siri/summary')).status, 200);
  assert.equal((await cookied('DELETE', `/api/shortcuts/tokens/${fresh.data.api_token.id}`)).status, 200);
  assert.equal((await siri(fresh.data.token, 'GET', '/api/siri/summary')).status, 401);
  assert.equal((await cookied('DELETE', `/api/shortcuts/tokens/${fresh.data.api_token.id}`)).status, 404);
  for (const id of extra.slice(1)) await cookied('DELETE', `/api/shortcuts/tokens/${id}`);
});

// ---- siri endpoints
test('siri expense: lands as a negative transaction on the right account', async () => {
  const r = await siri(key, 'POST', '/api/siri/expense', { text: '45,90 mercado' });
  assert.equal(r.status, 200);
  assert.equal(r.data.ok, true);
  assert.match(r.data.speech, /^Saved R\$ 45,90 for /);
  const tx = await env.DB.prepare('SELECT * FROM transactions WHERE id = ?').bind(r.data.data.transaction_id).first<Json>();
  assert.equal(tx.amount_minor, -4590);
  assert.equal(tx.account_id, 'acc_main');
  assert.equal(tx.payee, 'mercado');
  assert.equal(tx.date, todayIn(DEFAULT_SETTINGS.timezone));
  const card = await siri(key, 'POST', '/api/siri/expense', { text: 'card 120 uber' });
  const tx2 = await env.DB.prepare('SELECT * FROM transactions WHERE id = ?').bind(card.data.data.transaction_id).first<Json>();
  assert.equal(tx2.account_id, 'acc_card');
  assert.equal(tx2.amount_minor, -12000);
});

test('siri expense: ambiguous or missing amount is refused and nothing is saved', async () => {
  const before = (await env.DB.prepare('SELECT COUNT(*) AS n FROM transactions').first<{ n: number }>())!.n;
  for (const text of ['12.34.56 mercado', 'mercado', '10 uber 20']) {
    const r = await siri(key, 'POST', '/api/siri/expense', { text });
    assert.equal(r.status, 200);
    assert.equal(r.data.ok, false, text);
    assert.ok(r.data.speech.length > 5);
  }
  assert.equal((await siri(key, 'POST', '/api/siri/expense', {})).status, 400);
  assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM transactions').first<{ n: number }>())!.n, before);
});

test('siri summary: spent this month', async () => {
  const r = await siri(key, 'GET', '/api/siri/summary');
  assert.equal(r.status, 200);
  assert.match(r.data.speech, /You spent R\$ 165,90 this month/);
  assert.equal(r.data.data.spent_minor, 16590);
});

test('siri reminder: Portuguese weekday, dd/mm, default tomorrow', async () => {
  const today = todayIn(DEFAULT_SETTINGS.timezone);
  const a = await siri(key, 'POST', '/api/siri/reminder', { text: 'pagar condomínio' });
  assert.equal(a.data.data.date, addDays(today, 1));
  assert.match(a.data.speech, /tomorrow/);
  const b = await siri(key, 'POST', '/api/siri/reminder', { text: 'dentista na sexta' });
  assert.equal(weekday(b.data.data.date), 5);
  assert.equal(b.data.data.title, 'dentista');
  const c = await siri(key, 'POST', '/api/siri/reminder', { text: 'viagem 05/01/2030' });
  assert.equal(c.data.data.date, '2030-01-05');
  const list = await cookied('GET', '/api/reminders');
  const titles = list.data.reminders.map((x: Json) => x.title);
  assert.ok(titles.includes('dentista') && titles.includes('viagem') && titles.includes('pagar condomínio'));
  const bad = await siri(key, 'POST', '/api/siri/reminder', { text: 'x 31/02' });
  assert.equal(bad.data.ok, false);
});

test('siri gift: saved, and the 409 cases become friendly speech', async () => {
  const unknown = await siri(key, 'POST', '/api/siri/gift', { text: 'Mãe: perfume' });
  assert.equal(unknown.status, 200);
  assert.equal(unknown.data.ok, false);
  assert.match(unknown.data.speech, /don't know anyone called Mãe yet/);
  assert.match(unknown.data.speech, /add them in the app first/i);
  await cookied('POST', '/api/people', { name: 'Mãe' });
  const ok = await siri(key, 'POST', '/api/siri/gift', { text: 'Mãe: perfume' });
  assert.equal(ok.data.ok, true);
  assert.match(ok.data.speech, /perfume/);
  const ideas = await cookied('GET', '/api/gifts/ideas');
  assert.ok(ideas.data.ideas.some((i: Json) => i.text === 'perfume'));
  await cookied('POST', '/api/people', { name: 'Ana Paula' });
  await cookied('POST', '/api/people', { name: 'Ana Souza' });
  const amb = await siri(key, 'POST', '/api/siri/gift', { text: 'Ana: livro' });
  assert.equal(amb.data.ok, false);
  assert.match(amb.data.speech, /Ana Paula or Ana Souza/);
  const noColon = await siri(key, 'POST', '/api/siri/gift', { text: 'perfume' });
  assert.equal(noColon.data.ok, false);
});

test('siri house: first active goal progress', async () => {
  const none = await siri(key, 'GET', '/api/siri/house');
  assert.equal(none.data.ok, false);
  await cookied('POST', '/api/goals', {
    name: 'House fund', target_minor: 10_000_000, start_minor: 5_500_000,
    start_month: '2026-11', target_month: '2027-12', monthly_return: '0.0075', deposit_day: 5,
  });
  const r = await siri(key, 'GET', '/api/siri/house');
  assert.equal(r.data.ok, true);
  assert.match(r.data.speech, /^Your house fund has R\$ 55\.000, 55% of R\$ 100\.000\./);
});

test('revoked key: every siri endpoint answers 401', async () => {
  const k = await cookied('POST', '/api/shortcuts/tokens', { name: 'temp' });
  await cookied('DELETE', `/api/shortcuts/tokens/${k.data.api_token.id}`);
  for (const [m, p] of [['GET', '/api/siri/summary'], ['GET', '/api/siri/house'], ['POST', '/api/siri/expense'], ['POST', '/api/siri/reminder'], ['POST', '/api/siri/gift']] as const) {
    assert.equal((await siri(k.data.token, m, p, m === 'POST' ? { text: 'x' } : undefined)).status, 401, p);
  }
});

test('siri summary: ignores deleted rows, savings and card payments; house uses house_plan goal', async () => {
  const today = todayIn(DEFAULT_SETTINGS.timezone);
  const ins = (id: string, cat: string, amt: number, deleted: string | null) => env.DB.prepare(
    `INSERT INTO transactions (id, date, amount_minor, currency, category_id, payee, created_at, deleted_at, account_id) VALUES (?, ?, ?, 'BRL', ?, 'x', ?, ?, 'acc_main')`)
    .bind(id, today, amt, cat, new Date().toISOString(), deleted).run();
  await ins('t_del', 'cat_other', -99900, new Date().toISOString());
  await ins('t_sav', 'cat_savings', -50000, null);
  await ins('t_card', 'cat_card_payment', -70000, null);
  const r = await siri(key, 'GET', '/api/siri/summary');
  assert.equal(r.data.data.spent_minor, 16590);
});

test('siri house: house_plan.goal_id wins over the first active goal', async () => {
  const g2 = await cookied('POST', '/api/goals', {
    name: 'Trip', target_minor: 1_000_000, start_minor: 100_000,
    start_month: '2026-11', target_month: '2027-12', monthly_return: '0.0075', deposit_day: 5,
  });
  await env.DB.prepare("INSERT OR REPLACE INTO house_plan (id, goal_id, updated_at) VALUES ('main', ?, ?)").bind(g2.data.goal.id, new Date().toISOString()).run();
  const r = await siri(key, 'GET', '/api/siri/house');
  assert.match(r.data.speech, /^Your trip has R\$ 1\.000, 10% of R\$ 10\.000/);
});

test('siri expense: missing/archived account is refused without saving', async () => {
  await env.DB.prepare("UPDATE accounts SET archived = 1 WHERE id = 'acc_card'").run();
  const n = (await env.DB.prepare('SELECT COUNT(*) AS n FROM transactions').first<{ n: number }>())!.n;
  const r = await siri(key, 'POST', '/api/siri/expense', { text: 'card 10 uber' });
  assert.equal(r.data.ok, false);
  assert.equal(r.data.speech, "I don't have a card account in Life Admin.");
  assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM transactions').first<{ n: number }>())!.n, n);
  await env.DB.prepare("UPDATE accounts SET archived = 0 WHERE id = 'acc_card'").run();
});

test('siri: unexpected failures are still a ShortcutReply', async () => {
  const saved = env.DB;
  env.DB = new Proxy(saved, { get: (t, k) => (k === 'prepare' ? (sql: string) => { if (sql.includes('INSERT INTO reminders')) throw new Error('boom'); return t.prepare(sql); } : (t as never)[k]) }) as typeof saved;
  const r = await siri(key, 'POST', '/api/siri/reminder', { text: 'x amanhã' });
  env.DB = saved;
  assert.equal(r.data.ok, false);
  assert.match(r.data.speech, /Something went wrong/);
});
