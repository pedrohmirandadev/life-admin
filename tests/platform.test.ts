// Core v2 platform: nudges (collect + dismiss/snooze), Shortcuts bearer keys, scheduled jobs, payee normalizing.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { handle, runScheduled } from '../worker/index.ts';
import { collectNudges, collectNudgesDetailed, type NudgeProvider } from '../worker/core/nudges.ts';
import { normalizePayee } from '../worker/core/text.ts';
import { randomToken, sha256Hex } from '../worker/core/auth.ts';
import { getSettings } from '../worker/core/db.ts';
import { readFileSync } from 'node:fs';
import { createD1, applyMigrations, createR2 } from '../scripts/shims.ts';
import type { Env } from '../worker/env.ts';
import type { Nudge } from '../shared/types.ts';

const ORIGIN = 'https://life.example.workers.dev';
let env: Env;
let cookie = '';
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

async function call(method: string, path: string, body?: object, headers: Record<string, string> = {}): Promise<{ status: number; data: Json }> {
  const init: RequestInit & { headers: Record<string, string> } = { method, headers: { origin: ORIGIN, cookie, ...headers } };
  if (body !== undefined) {
    init.body = JSON.stringify(body);
    init.headers['content-type'] = 'application/json';
  }
  const res = await handle(new Request(ORIGIN + path, init), env);
  return { status: res.status, data: (res.headers.get('content-type') || '').includes('json') ? await res.json() : null };
}

const nudge = (id: string, severity: Nudge['severity'] = 'info'): Nudge =>
  ({ id, module: 'test', kind: 'other', severity, title: id, body: null, push: false, actions: [] });

before(async () => {
  const DB = createD1();
  applyMigrations(DB);
  env = { DB, VAULT: createR2(), APP_PASSWORD: 'pw-for-tests', SESSION_SECRET: 'y'.repeat(40) };
  const res = await handle(new Request(`${ORIGIN}/api/login`, {
    method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify({ password: 'pw-for-tests' }),
  }), env);
  cookie = (res.headers.get('set-cookie') ?? '').split(';')[0]!;
});

test('migration v2: seeded accounts, new categories, recurring income allowed', async () => {
  const accounts = await env.DB.prepare('SELECT id, type FROM accounts ORDER BY id').bind().all<{ id: string; type: string }>();
  assert.deepEqual(accounts.results?.map((a) => `${a.id}:${a.type}`), ['acc_card:credit', 'acc_main:checking']);
  const cat = await env.DB.prepare("SELECT kind FROM categories WHERE id = 'cat_card_payment'").bind().first<{ kind: string }>();
  assert.equal(cat?.kind, 'transfer');
  await env.DB.prepare(`INSERT INTO recurring_bills (id, payee, amount_minor, currency, kind, day_of_month, start_date, category_id, created_at, updated_at)
    VALUES ('inc1', 'Salary', 600000, 'BRL', 'income', 5, '2026-12-01', 'cat_income', 'x', 'x')`).bind().run();
});

test('nudges: collect sorts by severity, dedupes ids and survives a failing provider', async () => {
  const providers: NudgeProvider[] = [
    { module: 'a', listNudges: async () => [nudge('a1'), nudge('a2', 'bad')] },
    { module: 'b', listNudges: async () => { throw new Error('boom'); } },
    { module: 'c', listNudges: async () => [nudge('a1'), nudge('c1', 'warn')] },
  ];
  const list = await collectNudges(providers, env, await getSettings(env));
  assert.deepEqual(list.map((n) => n.id), ['a2', 'c1', 'a1']);
  const detailed = await collectNudgesDetailed(providers, env, await getSettings(env));
  assert.deepEqual(detailed.failedModules, ['b']);
});

test('nudges: dismiss hides for good, snooze hides until the date, undo brings it back', async () => {
  const providers: NudgeProvider[] = [{ module: 'a', listNudges: async () => [nudge('x1'), nudge('x2'), nudge('x3')] }];
  const settings = await getSettings(env);
  assert.equal((await call('POST', '/api/nudges/x1/dismiss', {})).status, 200);
  assert.equal((await call('POST', '/api/nudges/x2/dismiss', { snooze_days: 3 })).status, 200);
  assert.deepEqual((await collectNudges(providers, env, settings)).map((n) => n.id), ['x3']);
  const later = new Date(Date.now() + 4 * 86400000);
  assert.deepEqual((await collectNudges(providers, env, settings, later)).map((n) => n.id), ['x2', 'x3']);
  assert.equal((await call('DELETE', '/api/nudges/x1/dismiss')).status, 200);
  assert.deepEqual((await collectNudges(providers, env, settings)).map((n) => n.id), ['x1', 'x3']);
  assert.equal((await call('POST', '/api/nudges/x1/dismiss', { snooze_days: 0 })).status, 400);
  const res = await call('GET', '/api/nudges');
  assert.equal(res.status, 200);
  assert.ok(Array.isArray(res.data.nudges));
});

test('siri: /api/siri needs a live bearer key; cookies alone are not enough', async () => {
  const token = randomToken();
  await env.DB.prepare('INSERT INTO api_tokens (id, name, token_hash, created_at) VALUES (?, ?, ?, ?)')
    .bind('t1', 'iPhone', await sha256Hex(token), new Date().toISOString()).run();
  // Unknown route but authenticated → 404 proves the key was accepted.
  const ok = await call('GET', '/api/siri/does-not-exist', undefined, { cookie: '', origin: '', authorization: `Bearer ${token}` });
  assert.equal(ok.status, 404);
  const used = await env.DB.prepare("SELECT last_used_at FROM api_tokens WHERE id = 't1'").bind().first<{ last_used_at: string | null }>();
  assert.ok(used?.last_used_at);
  const noKey = await call('GET', '/api/siri/does-not-exist');
  assert.equal(noKey.status, 401);
  assert.equal(noKey.data.ok, false);
  assert.match(noKey.data.speech, /key/);
  assert.equal((await call('GET', '/api/siri/x', undefined, { cookie: '', authorization: 'Bearer wrong-token-wrong-token-123' })).status, 401);
  await env.DB.prepare("UPDATE api_tokens SET revoked_at = 'now' WHERE id = 't1'").bind().run();
  assert.equal((await call('GET', '/api/siri/x', undefined, { cookie: '', authorization: `Bearer ${token}` })).status, 401);
  // A Shortcuts key never opens the normal API.
  assert.equal((await call('GET', '/api/goals', undefined, { cookie: '', authorization: `Bearer ${token}` })).status, 401);
});

test('scheduled: the hourly job runs and reports each task without throwing', async () => {
  const r = await runScheduled(env, new Date('2026-12-01T12:05:00Z'));
  assert.ok('rates' in r && 'push' in r);
  const manual = await call('POST', '/api/system/run-jobs', {});
  assert.equal(manual.status, 200);
});

test('text: normalizePayee makes statement names comparable', () => {
  assert.equal(normalizePayee('NETFLIX.COM  *Assinatura 12/2026'), 'netflix com assinatura');
  assert.equal(normalizePayee('Pão de Açúcar - Loja 123'), 'pao de acucar loja');
  assert.equal(normalizePayee('IFD*iFood   '), 'ifood');
  assert.equal(normalizePayee('PG *Spotify'), 'spotify');
  assert.equal(normalizePayee('Uber *Trip HELP.UBER.COM'), 'uber trip help uber com');
  assert.equal(normalizePayee(''), '');
});

test('outdated database: a missing table/column answers 503 with the migrate command, not a generic 500', async () => {
  const DB = createD1();
  DB.raw.exec(readFileSync(new URL('../migrations/0001_init.sql', import.meta.url), 'utf8')); // only v1 applied
  const old: Env = { DB, VAULT: createR2(), APP_PASSWORD: 'pw-for-tests', SESSION_SECRET: 'y'.repeat(40) };
  const login = await handle(new Request(`${ORIGIN}/api/login`, {
    method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify({ password: 'pw-for-tests' }),
  }), old);
  const c = (login.headers.get('set-cookie') ?? '').split(';')[0]!;
  const res = await handle(new Request(`${ORIGIN}/api/accounts`, { headers: { origin: ORIGIN, cookie: c } }), old);
  assert.equal(res.status, 503);
  const body = await res.json() as { error: string };
  assert.match(body.error, /database/i);
  assert.match(body.error, /migrations apply life-admin --remote/);
});
