// Task 8 + server half of Task 9: passkey routes, Face ID login, challenge rules, vault PRF routes.
// Builds its own Router and calls passkeys.handlePublic directly on the in-memory D1 shim.
import { test, before, mock } from 'node:test';
import assert from 'node:assert/strict';
import { createD1, applyMigrations, createR2 } from '../scripts/shims.ts';
import { Router } from '../worker/core/router.ts';
import { getSettings } from '../worker/core/db.ts';
import { createSessionCookie, sessionState, type ConfiguredEnv } from '../worker/core/auth.ts';
import * as passkeys from '../worker/integrations/passkeys.ts';
import * as vault from '../worker/modules/vault.ts';
import type { Env } from '../worker/env.ts';
import { assertionCredential, newAuthenticator, registrationCredential, b64u, type Authenticator } from './fixtures/webauthn.ts';

const ORIGIN = 'https://life.example.workers.dev';
const HOST = 'life.example.workers.dev';
let env: Env;
let cookie = '';
const router = new Router();
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

async function api(method: string, path: string, body?: object, ck = cookie): Promise<{ status: number; data: Json; res: Response }> {
  const url = new URL(ORIGIN + path);
  const init: RequestInit = { method, headers: { origin: ORIGIN, cookie: ck, ...(body ? { 'content-type': 'application/json' } : {}) } };
  if (body) init.body = JSON.stringify(body);
  const request = new Request(url, init);
  const pub = await passkeys.handlePublic(request, env, url);
  let res: Response;
  if (pub) res = pub;
  else {
    const m = router.match(method, url.pathname);
    if (!m || 'methodNotAllowed' in m) return { status: 404, data: null, res: new Response(null, { status: 404 }) };
    try {
      res = await m.handler({ request, env, url, params: m.params, settings: await getSettings(env) });
    } catch (e) {
      const err = e as { status?: number; message: string };
      res = new Response(JSON.stringify({ error: err.message }), { status: err.status ?? 500, headers: { 'content-type': 'application/json' } });
    }
  }
  const data: Json = (res.headers.get('content-type') || '').includes('json') ? await res.json() : null;
  return { status: res.status, data, res };
}

before(async () => {
  const DB = createD1();
  applyMigrations(DB);
  env = { DB, VAULT: createR2(), APP_PASSWORD: 'correct horse battery', SESSION_SECRET: 'x'.repeat(40) };
  passkeys.register(router);
  vault.register(router);
  cookie = (await createSessionCookie(env as ConfiguredEnv, new URL(ORIGIN))).split(';')[0]!;
});

async function addPasskey(label = 'iPhone', prf = true): Promise<{ a: Authenticator; id: string }> {
  const a = await newAuthenticator(HOST, ORIGIN);
  const o = await api('POST', '/api/passkeys/register/options', {});
  assert.equal(o.status, 200);
  const r = await api('POST', '/api/passkeys/register/verify', {
    challenge_id: o.data.challenge_id, credential: await registrationCredential(a, o.data.options.challenge), label, prf_enabled: prf,
  });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  return { a, id: r.data.passkey.id };
}

async function login(a: Authenticator, over: Record<string, unknown> = {}, signCount = 1) {
  const o = await api('POST', '/api/login/passkey/options', {}, '');
  assert.equal(o.status, 200);
  return api('POST', '/api/login/passkey/verify', {
    challenge_id: o.data.challenge_id, credential: await assertionCredential(a, o.data.options.challenge, { signCount }), ...over,
  }, '');
}

test('register options: shape follows the contract', async () => {
  const o = await api('POST', '/api/passkeys/register/options', {});
  const opt = o.data.options;
  assert.deepEqual(opt.rp, { id: HOST, name: 'Life Admin' });
  assert.equal(opt.attestation, 'none');
  assert.equal(opt.authenticatorSelection.residentKey, 'required');
  assert.equal(opt.authenticatorSelection.userVerification, 'required');
  assert.deepEqual(opt.pubKeyCredParams.map((p: { alg: number }) => p.alg), [-7, -257]);
  assert.deepEqual(opt.extensions, { prf: {} });
  assert.equal(unb(opt.challenge).length, 32);
  assert.equal(opt.user.name, 'Life Admin');
});
const unb = (s: string) => Buffer.from(s, 'base64url');

test('register then login sets a session cookie', async () => {
  const { a, id } = await addPasskey('My iPhone');
  const list = await api('GET', '/api/passkeys');
  assert.equal(list.data.passkeys.length, 1);
  assert.equal(list.data.passkeys[0].label, 'My iPhone');
  assert.equal(list.data.passkeys[0].prf_enabled, true);
  assert.equal(list.data.passkeys[0].id, id);
  assert.ok(!JSON.stringify(list.data).includes('public_key'));
  const r = await login(a);
  assert.equal(r.status, 200);
  const sc = r.res.headers.get('set-cookie') ?? '';
  assert.match(sc, /^la_s=v2\./);
  assert.match(sc, /HttpOnly/);
  assert.equal(await sessionState(new Request(ORIGIN, { headers: { cookie: sc.split(';')[0]! } }), env as never, 5), 'ok');
  const after = await api('GET', '/api/passkeys');
  assert.ok(after.data.passkeys[0].last_used_at);
});

test('challenge is single-use', async () => {
  const { a } = await addPasskey('replay');
  const o = await api('POST', '/api/login/passkey/options', {}, '');
  const body = { challenge_id: o.data.challenge_id, credential: await assertionCredential(a, o.data.options.challenge, { signCount: 50 }) };
  assert.equal((await api('POST', '/api/login/passkey/verify', body, '')).status, 200);
  const again = await api('POST', '/api/login/passkey/verify', body, '');
  assert.equal(again.status, 401);
  assert.equal(again.data.error, 'Face ID sign-in failed');
  assert.ok(!again.res.headers.get('set-cookie'));
});

async function forgeToken(challenge: string, expiresAt: number): Promise<string> {
  const payload = `${challenge}.${expiresAt}`;
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(env.SESSION_SECRET!), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode('webauthn-login:' + payload));
  return `${b64u(new TextEncoder().encode(payload))}.${b64u(mac)}`;
}
const verifyBody = async (a: Authenticator, challenge_id: string, challenge: string, signCount: number) =>
  ({ challenge_id, credential: await assertionCredential(a, challenge, { signCount }) });

test('expired login token -> 401 (even with a valid signature and a valid assertion)', async () => {
  const { a } = await addPasskey('expiry');
  const token = await forgeToken('expiredchallenge', Date.now() - 1);
  assert.equal((await api('POST', '/api/login/passkey/verify', await verifyBody(a, token, 'expiredchallenge', 60), '')).status, 401);
  const live = await forgeToken('livechallenge', Date.now() + 60_000);
  assert.equal((await api('POST', '/api/login/passkey/verify', await verifyBody(a, live, 'livechallenge', 61), '')).status, 200);
});

test('tampered login token -> 401', async () => {
  const { a } = await addPasskey('tamper-token');
  const o = await api('POST', '/api/login/passkey/options', {}, '');
  const [pl, mac] = (o.data.challenge_id as string).split('.');
  const bad = [
    `${pl}.${mac!.slice(0, -2)}AA`,
    `${b64u(new TextEncoder().encode(`${o.data.options.challenge}.${Date.now() + 3_600_000}`))}.${mac}`, // extended expiry
    `${pl}`, `${pl}.${mac}.x`, '', 'a.b',
  ];
  for (const t of bad) assert.equal((await api('POST', '/api/login/passkey/verify', await verifyBody(a, t, o.data.options.challenge, 70), '')).status, 401, t);
  assert.equal((await api('POST', '/api/login/passkey/verify', await verifyBody(a, o.data.challenge_id, o.data.options.challenge, 70), '')).status, 200);
});

test('login options write nothing to D1; the token lasts 5 minutes', async () => {
  const count = async () => (await env.DB.prepare('SELECT COUNT(*) AS n FROM webauthn_challenges').first<{ n: number }>())!.n;
  const before = await count();
  const o = await api('POST', '/api/login/passkey/options', {}, '');
  for (let i = 0; i < 100; i++) await api('POST', '/api/login/passkey/options', {}, '');
  assert.equal(await count(), before);
  const payload = new TextDecoder().decode(unb(o.data.challenge_id.split('.')[0]));
  const ttl = Number(payload.split('.')[1]) - Date.now();
  assert.ok(ttl > 4.9 * 60_000 && ttl <= 5 * 60_000, String(ttl));
});

test('100 options calls do not break a prepared login; replay of a used token fails; used markers are purged', async () => {
  const { a } = await addPasskey('prepared');
  const prepared = await api('POST', '/api/login/passkey/options', {}, '');
  for (let i = 0; i < 100; i++) await api('POST', '/api/login/passkey/options', {}, '');
  await env.DB.prepare("INSERT INTO webauthn_challenges (id, challenge, purpose, expires_at) VALUES ('used:old', 'old', 'login_used', 1)").run();
  const body = await verifyBody(a, prepared.data.challenge_id, prepared.data.options.challenge, 80);
  assert.equal((await api('POST', '/api/login/passkey/verify', body, '')).status, 200);
  assert.equal((await api('POST', '/api/login/passkey/verify', body, '')).status, 401);
  const rows = await env.DB.prepare("SELECT id FROM webauthn_challenges WHERE purpose = 'login_used'").all<{ id: string }>();
  const ids = (rows.results ?? []).map((r) => r.id);
  assert.ok(!ids.includes('used:old'), 'expired marker purged');
  assert.equal(ids.filter((i) => i === `used:${prepared.data.options.challenge}`).length, 1);
});

test('a failed assertion does not burn the token (no writes before the signature verifies)', async () => {
  const { a } = await addPasskey('noburn');
  const used = async () => (await env.DB.prepare("SELECT COUNT(*) AS n FROM webauthn_challenges WHERE purpose = 'login_used'").first<{ n: number }>())!.n;
  const before = await used();
  const o = await api('POST', '/api/login/passkey/options', {}, '');
  const bad = await verifyBody(a, o.data.challenge_id, o.data.options.challenge, 90);
  bad.credential.response.signature = bad.credential.response.signature.slice(0, -4) + 'AAAA';
  assert.equal((await api('POST', '/api/login/passkey/verify', bad, '')).status, 401);
  assert.equal(await used(), before);
});

test('register requires session (401 without a cookie, 401 locked when idle)', async () => {
  for (const [m, p] of [['POST', '/api/passkeys/register/options'], ['GET', '/api/passkeys'], ['POST', '/api/passkeys/register/verify']] as const) {
    assert.equal((await api(m, p, m === 'POST' ? {} : undefined, '')).status, 401, p);
  }
  const old = await createSessionCookie(env as ConfiguredEnv, new URL(ORIGIN), Date.now() - 10 * 60_000);
  const locked = await api('GET', '/api/passkeys', undefined, old.split(';')[0]!);
  assert.equal(locked.status, 401);
  assert.equal((await api('GET', '/api/passkeys', undefined, 'la_s=v2.1.2.bad')).status, 401);
});

test('unknown credential -> 401', async () => {
  const stranger = await newAuthenticator(HOST, ORIGIN);
  const r = await login(stranger);
  assert.equal(r.status, 401);
  assert.equal(r.data.error, 'Face ID sign-in failed');
  assert.ok(!r.res.headers.get('set-cookie'));
});

test("register challenge can't be used for login", async () => {
  const { a } = await addPasskey('purpose');
  const o = await api('POST', '/api/passkeys/register/options', {});
  const r = await api('POST', '/api/login/passkey/verify', { challenge_id: o.data.challenge_id, credential: await assertionCredential(a, o.data.options.challenge, { signCount: 70 }) }, '');
  assert.equal(r.status, 401);
  // and a login challenge can't be used to register
  const l = await api('POST', '/api/login/passkey/options', {}, '');
  const b = await newAuthenticator(HOST, ORIGIN);
  const reg = await api('POST', '/api/passkeys/register/verify', { challenge_id: l.data.challenge_id, credential: await registrationCredential(b, l.data.options.challenge), label: 'x', prf_enabled: false });
  assert.equal(reg.status, 400);
});

test('login failures: wrong origin, wrong rpId, cleared UV, sign count backwards all 401', async () => {
  const { a } = await addPasskey('tamper');
  assert.equal((await login(a, {}, 100)).status, 200);
  const cases: [string, (o: { challenge: string }) => Promise<unknown>][] = [
    ['origin', (o) => assertionCredential(a, o.challenge, { origin: 'https://evil.example', signCount: 101 })],
    ['rpId', (o) => assertionCredential(a, o.challenge, { rpId: 'evil.example', signCount: 101 })],
    ['uv', (o) => assertionCredential(a, o.challenge, { flags: 1, signCount: 101 })],
    ['counter', (o) => assertionCredential(a, o.challenge, { signCount: 99 })],
  ];
  for (const [name, mk] of cases) {
    const o = await api('POST', '/api/login/passkey/options', {}, '');
    const r = await api('POST', '/api/login/passkey/verify', { challenge_id: o.data.challenge_id, credential: await mk(o.data.options) }, '');
    assert.equal(r.status, 401, name);
  }
});

test('register rejects a credential from a wrong origin and a duplicate', async () => {
  const a = await newAuthenticator(HOST, ORIGIN);
  const o = await api('POST', '/api/passkeys/register/options', {});
  const bad = await api('POST', '/api/passkeys/register/verify', { challenge_id: o.data.challenge_id, credential: await registrationCredential(a, o.data.options.challenge, { origin: 'https://evil.example' }), label: 'x', prf_enabled: false });
  assert.equal(bad.status, 400);
  const o2 = await api('POST', '/api/passkeys/register/options', {});
  const ok = await api('POST', '/api/passkeys/register/verify', { challenge_id: o2.data.challenge_id, credential: await registrationCredential(a, o2.data.options.challenge), label: 'x', prf_enabled: false });
  assert.equal(ok.status, 201);
  const o3 = await api('POST', '/api/passkeys/register/options', {});
  assert.ok(o3.data.options.excludeCredentials.some((e: { id: string }) => e.id === b64u(a.credentialId)));
  const dup = await api('POST', '/api/passkeys/register/verify', { challenge_id: o3.data.challenge_id, credential: await registrationCredential(a, o3.data.options.challenge), label: 'x', prf_enabled: false });
  assert.equal(dup.status, 409);
});

test('DEV_ALLOWED_ORIGIN is accepted as an extra origin', async () => {
  env.DEV_ALLOWED_ORIGIN = 'http://localhost:3000';
  try {
    const a = await newAuthenticator(HOST, 'http://localhost:3000');
    const o = await api('POST', '/api/passkeys/register/options', {});
    const r = await api('POST', '/api/passkeys/register/verify', { challenge_id: o.data.challenge_id, credential: await registrationCredential(a, o.data.options.challenge), label: 'dev', prf_enabled: false });
    assert.equal(r.status, 201);
  } finally { delete env.DEV_ALLOWED_ORIGIN; }
});

test('handlePublic returns null for other paths and methods', async () => {
  const u = new URL(ORIGIN + '/api/goals');
  assert.equal(await passkeys.handlePublic(new Request(u, { method: 'POST' }), env, u), null);
  const u2 = new URL(ORIGIN + '/api/login/passkey/options');
  assert.equal(await passkeys.handlePublic(new Request(u2, { method: 'GET' }), env, u2), null);
});

test('rename passkey; unknown id -> 404', async () => {
  const { id } = await addPasskey('old name');
  const r = await api('PUT', `/api/passkeys/${id}`, { label: 'New name' });
  assert.equal(r.data.passkey.label, 'New name');
  assert.equal((await api('PUT', `/api/passkeys/${id}`, { label: '' })).status, 400);
  assert.equal((await api('PUT', '/api/passkeys/nope', { label: 'x' })).status, 404);
});

// ---- vault PRF routes (Task 9) ------------------------------------------------------
const prfBody = { prf_salt: 'c2FsdA==', iv: 'aXY=', wrapped: 'd3JhcHBlZA==' };

test('vault setup never returns prf entries; prf routes round-trip and are removed with the passkey', async () => {
  await api('PUT', '/api/vault/setup', { salt: 'c2FsdHNhbHRzYWx0', iterations: 600000, check_iv: 'aXZpdml2aXZpdml2', check_ct: 'Y2hlY2tjaGVjaw==' });
  const { a, id } = await addPasskey('vault key');
  const credId = b64u(a.credentialId);
  const put = await api('PUT', `/api/vault/prf/${credId}`, prfBody);
  assert.equal(put.status, 200);
  const setup = await api('GET', '/api/vault/setup');
  assert.equal(setup.data.configured, true);
  assert.ok(!Object.keys(setup.data).some((k) => k.startsWith('prf')), 'no prf keys');
  assert.deepEqual(Object.keys(setup.data).sort(), ['check_ct', 'check_iv', 'configured', 'iterations', 'salt', 'types']);
  const entries = await api('GET', '/api/vault/prf');
  assert.deepEqual(entries.data.entries, [{ credential_id: credId, ...prfBody }]);
  assert.equal((await api('GET', '/api/passkeys')).data.passkeys.find((p: { id: string }) => p.id === id).prf_enabled, true);
  await api('DELETE', `/api/passkeys/${id}`);
  assert.deepEqual((await api('GET', '/api/vault/prf')).data.entries, []);
  const left = await env.DB.prepare("SELECT key FROM vault_meta WHERE key LIKE 'prf:%'").all();
  assert.equal((left.results ?? []).length, 0);
});

test('prf PUT for unknown credential -> 404; bad fields -> 400; DELETE removes the entry', async () => {
  assert.equal((await api('PUT', '/api/vault/prf/unknownCred', prfBody)).status, 404);
  const { a } = await addPasskey('prf2');
  const credId = b64u(a.credentialId);
  assert.equal((await api('PUT', `/api/vault/prf/${credId}`, { ...prfBody, wrapped: 'not base64!' })).status, 400);
  assert.equal((await api('PUT', `/api/vault/prf/${credId}`, { ...prfBody, iv: 'A'.repeat(500) })).status, 400);
  assert.equal((await api('PUT', `/api/vault/prf/${credId}`, { prf_salt: prfBody.prf_salt })).status, 400);
  assert.equal((await api('PUT', `/api/vault/prf/${credId}`, prfBody)).status, 200);
  assert.equal((await api('GET', '/api/vault/prf')).data.entries.length, 1);
  assert.equal((await api('DELETE', `/api/vault/prf/${credId}`)).status, 200);
  assert.equal((await api('GET', '/api/vault/prf')).data.entries.length, 0);
});

test('prf entries ignore corrupt rows', async () => {
  const { a } = await addPasskey('prf3');
  await env.DB.prepare("INSERT INTO vault_meta (key, value) VALUES (?, 'not json')").bind(`prf:${b64u(a.credentialId)}`).run();
  assert.deepEqual((await api('GET', '/api/vault/prf')).data.entries, []);
});

test('malformed login bodies get the same 401 as any other failure', async () => {
  const url = new URL(ORIGIN + '/api/login/passkey/verify');
  const send = (init: RequestInit) => passkeys.handlePublic(new Request(url, { method: 'POST', headers: { origin: ORIGIN, ...(init.headers as object) }, body: init.body }), env, url);
  for (const init of [
    { headers: { 'content-type': 'application/json' }, body: 'not json' },
    { headers: { 'content-type': 'text/plain' }, body: 'x' },
    { headers: { 'content-type': 'application/json' }, body: '{}' },
    { headers: { 'content-type': 'application/json' }, body: JSON.stringify({ challenge_id: 'x', credential: { id: 5 } }) },
  ]) {
    const res = await send(init);
    assert.equal(res!.status, 401);
    assert.equal((await res!.json() as { error: string }).error, 'Face ID sign-in failed');
  }
});

test('replay opened at the expiry instant cannot slip past a purge (marker outlives the token)', async () => {
  const { a } = await addPasskey('boundary');
  const E = Date.now() + 60_000;
  const token = await forgeToken('boundarychallenge', E);
  const body = await verifyBody(a, token, 'boundarychallenge', 200);
  assert.equal((await api('POST', '/api/login/passkey/verify', body, '')).status, 200); // first use, in window
  // Replay: the token is still valid when opened (now = E), then every later clock read is 1 ms past it.
  const real = Date.now.bind(Date);
  let calls = 0;
  const m = mock.method(Date, 'now', () => (++calls === 1 ? E : E + calls));
  try {
    const r = await api('POST', '/api/login/passkey/verify', body, '');
    assert.equal(r.status, 401);
    assert.ok(!r.res.headers.get('set-cookie'));
  } finally { m.mock.restore(); }
  assert.ok(real() < E);
  // A token that expires while the request is in flight is refused too (first use, clock crosses expiry after opening).
  const E2 = Date.now() + 60_000;
  const t2 = await forgeToken('inflightchallenge', E2);
  const body2 = await verifyBody(a, t2, 'inflightchallenge', 201);
  let n = 0;
  const m2 = mock.method(Date, 'now', () => (++n === 1 ? E2 : E2 + 1));
  try { assert.equal((await api('POST', '/api/login/passkey/verify', body2, '')).status, 401); } finally { m2.mock.restore(); }
});
