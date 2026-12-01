// Gifts: people kinds (person / pet), species, and translated occasion titles.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { Router } from '../worker/core/router.ts';
import { HttpError, json } from '../worker/core/http.ts';
import { getSettings } from '../worker/core/db.ts';
import { collectItems } from '../worker/core/timed-items.ts';
import { createD1, applyMigrations, createR2 } from '../scripts/shims.ts';
import * as gifts from '../worker/modules/gifts.ts';
import type { Env } from '../worker/env.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;
let env: Env;
let router: Router;
const ORIGIN = 'https://life.example.workers.dev';

beforeEach(() => {
  const DB = createD1();
  applyMigrations(DB);
  env = { DB, VAULT: createR2(), APP_PASSWORD: 'x', SESSION_SECRET: 'x'.repeat(40) };
  router = new Router();
  gifts.register(router);
});

async function call(method: string, path: string, body?: object): Promise<{ status: number; data: Json }> {
  const url = new URL(ORIGIN + path);
  const m = router.match(method, url.pathname);
  if (!m || 'methodNotAllowed' in m) return { status: 404, data: null };
  const request = new Request(url, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  try {
    const res = await m.handler({ request, env, url, params: m.params, settings: await getSettings(env) });
    return { status: res.status, data: await res.json() };
  } catch (e) {
    if (e instanceof HttpError) { const res = json({ error: e.message }, e.status); return { status: res.status, data: await res.json() }; }
    throw e;
  }
}

test('pet kind and species round-trip', async () => {
  const c = await call('POST', '/api/people', { name: 'Thor', kind: 'pet', species: 'dog' });
  assert.equal(c.status, 201);
  assert.equal(c.data.person.kind, 'pet');
  assert.equal(c.data.person.species, 'dog');
  const list = await call('GET', '/api/people');
  assert.equal(list.data.people[0].kind, 'pet');
  assert.equal(list.data.people[0].species, 'dog');
  const u = await call('PUT', `/api/people/${c.data.person.id}`, { species: 'cat' });
  assert.equal(u.data.person.species, 'cat');
  assert.equal(u.data.person.kind, 'pet');
  const back = await call('PUT', `/api/people/${c.data.person.id}`, { kind: 'person' });
  assert.equal(back.data.person.kind, 'person');
  assert.equal(back.data.person.species, null);
});

test('species ignored for people; default kind is person; species max 30', async () => {
  const c = await call('POST', '/api/people', { name: 'Ana', species: 'dog' });
  assert.equal(c.data.person.kind, 'person');
  assert.equal(c.data.person.species, null);
  const long = await call('POST', '/api/people', { name: 'Rex', kind: 'pet', species: 'x'.repeat(31) });
  assert.equal(long.status, 400);
});

test('invalid kind -> 400', async () => {
  assert.equal((await call('POST', '/api/people', { name: 'X', kind: 'robot' })).status, 400);
  const c = await call('POST', '/api/people', { name: 'Y' });
  assert.equal((await call('PUT', `/api/people/${c.data.person.id}`, { kind: 'robot' })).status, 400);
});

test('pet birthday appears in agenda with translated title', async () => {
  const c = await call('POST', '/api/people', { name: 'Thor', kind: 'pet', species: 'dog' });
  await call('POST', `/api/people/${c.data.person.id}/occasions`, { type: 'birthday', month: 3, day: 9, year: 2020 });
  const settings = await getSettings(env);
  const titles = async (uiLanguage: 'en' | 'pt-BR'): Promise<string[]> =>
    (await collectItems([gifts.provider], env, { ...settings, uiLanguage })).map((i) => i.title);
  const en = await titles('en');
  assert.ok(en.includes("Thor's birthday"), en.join('|'));
  assert.ok(en.includes('Buy gift for Thor'));
  const pt = await titles('pt-BR');
  assert.ok(pt.includes('Aniversário de Thor'), pt.join('|'));
  assert.ok(pt.includes('Comprar presente para Thor'));
});
