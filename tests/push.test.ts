// Web Push: RFC 8291 encryption (checked by an independent receiver), VAPID JWT, endpoints and dispatch.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, createECDH, createDecipheriv, createPublicKey, createVerify, randomBytes } from 'node:crypto';
import { handle } from '../worker/index.ts';
import { dispatchNotifications, encryptPayload, stripMoney, localInstant, b64uEncode, b64uDecode, MAX_PUSH_FETCHES_PER_RUN, type FetchImpl } from '../worker/integrations/push.ts';
import { makeItem, type TimedItemProvider } from '../worker/core/timed-items.ts';
import { createD1, applyMigrations, createR2 } from '../scripts/shims.ts';
import type { Env } from '../worker/env.ts';
import type { Nudge, Settings } from '../shared/types.ts';

const ORIGIN = 'https://life.example.workers.dev';
const PUSH_URL = 'https://push.example.net/send/abc123';
const settings: Settings = { currency: 'BRL', locale: 'pt-BR', timezone: 'America/Sao_Paulo', privacyMode: false, lockAfterMinutes: 5, uiLanguage: 'en' as const, allowanceCushionMinor: 0, reviewHour: 18, showAllowanceOnHome: true };

// ---- independent RFC 8291 receiver (node:crypto, manual HKDF) -------------------------------
const hmac = (key: Buffer, data: Buffer): Buffer => createHmac('sha256', key).update(data).digest();
const hkdf = (salt: Buffer, ikm: Buffer, info: Buffer, len: number): Buffer => {
  const prk = hmac(salt, ikm);
  return hmac(prk, Buffer.concat([info, Buffer.from([1])])).subarray(0, len);
};

function receive(body: Buffer, receiver: ReturnType<typeof createECDH>, authSecret: Buffer): string {
  const salt = body.subarray(0, 16);
  assert.equal(body.readUInt32BE(16), 4096);
  const idlen = body[20]!;
  const asPublic = body.subarray(21, 21 + idlen);
  const cipher = body.subarray(21 + idlen);
  const secret = receiver.computeSecret(asPublic);
  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0'), receiver.getPublicKey(), asPublic]);
  const ikm = hkdf(authSecret, secret, keyInfo, 32);
  const cek = hkdf(salt, ikm, Buffer.from('Content-Encoding: aes128gcm\0'), 16);
  const nonce = hkdf(salt, ikm, Buffer.from('Content-Encoding: nonce\0'), 12);
  const d = createDecipheriv('aes-128-gcm', cek, nonce);
  d.setAuthTag(cipher.subarray(cipher.length - 16));
  const plain = Buffer.concat([d.update(cipher.subarray(0, cipher.length - 16)), d.final()]);
  assert.equal(plain[plain.length - 1], 2, 'padding delimiter');
  return plain.subarray(0, plain.length - 1).toString('utf8');
}

interface Device { ecdh: ReturnType<typeof createECDH>; auth: Buffer; p256dh: string; authB64: string }
function newDevice(): Device {
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  const auth = randomBytes(16);
  return { ecdh, auth, p256dh: b64uEncode(ecdh.getPublicKey()), authB64: b64uEncode(auth) };
}

async function vapidKeys(): Promise<{ pub: string; priv: string }> {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']) as CryptoKeyPair;
  const jwk = await crypto.subtle.exportKey('jwk', pair.privateKey);
  return { pub: b64uEncode(new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey))), priv: jwk.d! };
}

// ---- fixtures ---------------------------------------------------------------------------------
let env: Env;
let cookie = '';
let keys: { pub: string; priv: string };
let sentTo: { url: string; headers: Record<string, string>; body: Buffer }[];
let respond: (url: string) => number;
const fetchImpl: FetchImpl = async (url, init) => {
  sentTo.push({ url, headers: init.headers as Record<string, string>, body: Buffer.from(init.body as Uint8Array) });
  return new Response(null, { status: respond(url) });
};

async function addDevice(dev: Device, endpoint = PUSH_URL): Promise<string> {
  const res = await handle(new Request(ORIGIN + '/api/push/subscribe', {
    method: 'POST', headers: { origin: ORIGIN, cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ endpoint, keys: { p256dh: dev.p256dh, auth: dev.authB64 }, label: 'Mac' }),
  }), env);
  assert.equal(res.status, 201);
  return ((await res.json()) as { device: { id: string } }).device.id;
}

const api = async (method: string, path: string, body?: object): Promise<{ status: number; data: any }> => {
  const res = await handle(new Request(ORIGIN + path, {
    method, headers: { origin: ORIGIN, cookie, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined,
  }), env);
  return { status: res.status, data: (res.headers.get('content-type') || '').includes('json') ? await res.json() : null };
};

const provider = (...items: ReturnType<typeof makeItem>[]): TimedItemProvider => ({ module: 'reminders', listTimedItems: async () => items });
const bill = (date: string, alerts: number[], title = 'Rent') => makeItem({
  module: 'finance', entityId: 'b1', kind: 'bill_due', title, date, tz: 'America/Sao_Paulo', alertsMinutesBefore: alerts,
});

beforeEach(async () => {
  const DB = createD1();
  applyMigrations(DB);
  keys = await vapidKeys();
  env = { DB, VAULT: createR2(), APP_PASSWORD: 'pw', SESSION_SECRET: 'y'.repeat(40),
    VAPID_PUBLIC_KEY: keys.pub, VAPID_PRIVATE_KEY: keys.priv, VAPID_SUBJECT: 'mailto:test@example.com' };
  const res = await handle(new Request(`${ORIGIN}/api/login`, {
    method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify({ password: 'pw' }),
  }), env);
  cookie = (res.headers.get('set-cookie') ?? '').split(';')[0]!;
  sentTo = [];
  respond = () => 201;
});

// ---- crypto ----------------------------------------------------------------------------------
test('RFC 8291: an independent receiver decrypts what we encrypt', async () => {
  const dev = newDevice();
  const text = JSON.stringify({ title: 'Rent', body: 'Tomorrow — café ☕', url: '/money/bills' });
  const body = Buffer.from(await encryptPayload(new TextEncoder().encode(text), dev.p256dh, dev.authB64));
  assert.equal(receive(body, dev.ecdh, dev.auth), text);
  // different salt/key every time
  const again = Buffer.from(await encryptPayload(new TextEncoder().encode(text), dev.p256dh, dev.authB64));
  assert.notDeepEqual(body.subarray(0, 16), again.subarray(0, 16));
});

test('VAPID: header, ES256 signature and claims', async () => {
  const dev = newDevice();
  await addDevice(dev);
  const now = new Date('2026-12-01T12:00:00Z');
  await dispatchNotifications(env, settings, { providers: [provider(bill('2026-12-01', [-540]))], nudgeProviders: [], fetchImpl }, now);
  // 2026-12-01 midnight local = 03:00Z; alert offset -540 -> 09:00 local = 12:00Z
  assert.equal(sentTo.length, 1);
  const h = sentTo[0]!.headers;
  assert.equal(h['Content-Encoding'], 'aes128gcm');
  assert.equal(h.Urgency, 'normal');
  assert.ok(Number(h.TTL) > 0);
  const m = /^vapid t=([\w-]+)\.([\w-]+)\.([\w-]+), k=([\w-]+)$/.exec(h.Authorization!);
  assert.ok(m, 'header format');
  assert.equal(m![4], keys.pub);
  const pubKey = createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: b64uEncode(Buffer.from(keys.pub, 'base64url').subarray(1, 33)), y: b64uEncode(Buffer.from(keys.pub, 'base64url').subarray(33)) }, format: 'jwk' });
  const ok = createVerify('SHA256').update(`${m![1]}.${m![2]}`).verify({ key: pubKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(m![3]!, 'base64url'));
  assert.ok(ok, 'signature verifies');
  const claims = JSON.parse(Buffer.from(m![2]!, 'base64url').toString());
  assert.equal(claims.aud, 'https://push.example.net');
  assert.equal(claims.sub, 'mailto:test@example.com');
  const nowS = Math.floor(now.getTime() / 1000);
  assert.ok(claims.exp > nowS && claims.exp <= nowS + 86400);
  // and the payload decrypts for the device
  const payload = JSON.parse(receive(sentTo[0]!.body, dev.ecdh, dev.auth));
  assert.deepEqual(payload, { title: 'Rent', body: 'Today', url: '/money/bills' });
});

// ---- endpoints -------------------------------------------------------------------------------
test('GET /api/push reports configuration and devices; subscribe validates and upserts', async () => {
  assert.equal((await api('GET', '/api/push')).data.configured, true);
  const dev = newDevice();
  const id1 = await addDevice(dev);
  const id2 = await addDevice(dev);
  assert.equal((await api('GET', '/api/push')).data.devices.length, 1);
  assert.ok(id1 && id2);
  const bad = async (b: object): Promise<number> => (await api('POST', '/api/push/subscribe', b)).status;
  assert.equal(await bad({ endpoint: 'http://x.example/a', keys: { p256dh: dev.p256dh, auth: dev.authB64 } }), 400);
  assert.equal(await bad({ endpoint: 'https://x.example/' + 'a'.repeat(1000), keys: { p256dh: dev.p256dh, auth: dev.authB64 } }), 400);
  assert.equal(await bad({ endpoint: 'https://x.example/a', keys: { p256dh: 'not base64!', auth: dev.authB64 } }), 400);
  assert.equal(await bad({ endpoint: 'https://x.example/a', keys: { p256dh: 'AAAA', auth: dev.authB64 } }), 400);
  const del = await api('DELETE', `/api/push/devices/${(await api('GET', '/api/push')).data.devices[0].id}`);
  assert.equal(del.status, 200);
  assert.equal((await api('GET', '/api/push')).data.devices.length, 0);
  assert.equal((await api('DELETE', '/api/push/devices/nope')).status, 404);
});

test('not configured: status says so and /test answers 503', async () => {
  env = { ...env, VAPID_PRIVATE_KEY: undefined };
  const s = await api('GET', '/api/push');
  assert.equal(s.data.configured, false);
  const t = await api('POST', '/api/push/test');
  assert.equal(t.status, 503);
  assert.match(t.data.error ?? t.data.message ?? JSON.stringify(t.data), /not configured/i);
});

test('POST /api/push/test sends to every device', async () => {
  const dev = newDevice();
  await addDevice(dev);
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (u: string, i: RequestInit) => fetchImpl(u, i)) as typeof fetch;
  try {
    const r = await api('POST', '/api/push/test');
    assert.equal(r.status, 200);
    assert.equal(r.data.sent, 1);
  } finally { globalThis.fetch = realFetch; }
  assert.equal(JSON.parse(receive(sentTo[0]!.body, dev.ecdh, dev.auth)).title, 'Notifications are on');
});

// ---- failure handling ------------------------------------------------------------------------
test('410 deletes the subscription, other errors bump failures', async () => {
  const a = newDevice(), b = newDevice();
  await addDevice(a, 'https://gone.example.net/a');
  await addDevice(b, 'https://flaky.example.net/b');
  respond = (u) => (u.includes('gone') ? 410 : 500);
  const r = await dispatchNotifications(env, settings, { providers: [provider(bill('2026-12-01', [-540]))], nudgeProviders: [], fetchImpl }, new Date('2026-12-01T12:05:00Z'));
  assert.deepEqual(r, { sent: 0, failed: 2 });
  const devices = (await api('GET', '/api/push')).data.devices;
  assert.equal(devices.length, 1);
  assert.equal(devices[0].failures, 1);
  // nothing delivered, so the key was released and the next run retries
  respond = () => 201;
  const r2 = await dispatchNotifications(env, settings, { providers: [provider(bill('2026-12-01', [-540]))], nudgeProviders: [], fetchImpl }, new Date('2026-12-01T13:05:00Z'));
  assert.deepEqual(r2, { sent: 1, failed: 0 });
});

// ---- dispatch: time math ---------------------------------------------------------------------
test('localInstant: São Paulo is UTC-3 (no DST since 2019)', () => {
  assert.equal(new Date(localInstant('2026-12-01', null, 'America/Sao_Paulo')).toISOString(), '2026-12-01T03:00:00.000Z');
  assert.equal(new Date(localInstant('2026-12-01', '14:30', 'America/Sao_Paulo')).toISOString(), '2026-12-01T17:30:00.000Z');
  assert.equal(new Date(localInstant('2026-07-01', '09:00', 'Europe/London')).toISOString(), '2026-07-01T08:00:00.000Z');
});

test('alert window is (now - 65 min, now], computed in the user time zone', async () => {
  await addDevice(newDevice());
  const deps = { providers: [provider(bill('2026-12-10', [-540]))], nudgeProviders: [], fetchImpl }; // 09:00 local = 12:00Z
  const at = async (iso: string): Promise<number> => (await dispatchNotifications(env, settings, deps, new Date(iso))).sent;
  assert.equal(await at('2026-12-10T11:59:00Z'), 0, 'not yet');
  assert.equal(await at('2026-12-10T08:59:00Z'), 0, 'UTC 09:00 is not local 09:00');
  assert.equal(await at('2026-12-10T12:00:00Z'), 1, 'inclusive end');
  assert.equal(await at('2026-12-10T12:30:00Z'), 0, 'already sent, no double');
  assert.equal(await at('2026-12-10T13:30:00Z'), 0, 'too late');
});

test('before-start offsets: one day before at 09:00 and a timed item', async () => {
  await addDevice(newDevice());
  const timed = makeItem({ module: 'reminders', entityId: 'r1', kind: 'custom', title: 'Call', allDay: false, date: '2026-12-10', time: '15:00', tz: 'America/Sao_Paulo', alertsMinutesBefore: [30] });
  const deps = { providers: [provider(bill('2026-12-10', [1440 - 540]), timed)], nudgeProviders: [], fetchImpl };
  // 09:00 on 12-09 local = 12:00Z; 14:30 local on 12-10 = 17:30Z
  assert.equal((await dispatchNotifications(env, settings, deps, new Date('2026-12-09T12:10:00Z'))).sent, 1);
  assert.equal((await dispatchNotifications(env, settings, deps, new Date('2026-12-10T17:30:00Z'))).sent, 1);
  assert.equal(sentTo.length, 2);
});

test('recurring items alert per occurrence', async () => {
  await addDevice(newDevice());
  const weekly = makeItem({ module: 'reminders', entityId: 'w', kind: 'custom', title: 'Water plants', date: '2026-12-01', tz: 'America/Sao_Paulo', recurrence: 'FREQ=WEEKLY', alertsMinutesBefore: [-540] });
  const deps = { providers: [provider(weekly)], nudgeProviders: [], fetchImpl };
  assert.equal((await dispatchNotifications(env, settings, deps, new Date('2026-12-08T12:00:00Z'))).sent, 1);
  assert.equal((await dispatchNotifications(env, settings, deps, new Date('2026-12-09T12:00:00Z'))).sent, 0);
  assert.equal((await dispatchNotifications(env, settings, deps, new Date('2026-12-15T12:00:00Z'))).sent, 1);
});

// ---- privacy, urls, nudges -------------------------------------------------------------------
test('stripMoney table: real Intl output, both symbol positions, negatives', () => {
  for (const locale of ['pt-BR', 'en-US', 'en-GB', 'es-ES', 'pt-PT']) {
    for (const currency of ['BRL', 'EUR', 'USD', 'CHF', 'JPY']) {
      for (const n of [59.9, -59.9, 1234.5, -1234.5, 1234567.89]) {
        const money = new Intl.NumberFormat(locale, { style: 'currency', currency }).format(n);
        assert.equal(stripMoney(`Pay ${money} today`), 'Pay today', `${locale} ${currency} "${money}"`);
        assert.equal(stripMoney(`Total: ${money}`), 'Total', `${locale} ${currency} "${money}"`);
      }
    }
  }
  assert.equal(stripMoney('JP¥ 1.235 for rent'), 'for rent');
  assert.equal(stripMoney('Pay 59,90 R$ now'), 'Pay now');
  assert.equal(stripMoney('Passport expires 2027-03-01'), 'Passport expires 2027-03-01');
  assert.equal(stripMoney('3 items due'), '3 items due');
});

test('stripMoney removes amounts', () => {
  assert.equal(stripMoney('Rent R$ 1.234,56'), 'Rent');
  assert.equal(stripMoney('Pay R$ 50 to Ana'), 'Pay to Ana');
  assert.equal(stripMoney('Netflix (R$ 55,90)'), 'Netflix');
  assert.equal(stripMoney('Electricity'), 'Electricity');
});

test('privacy mode: no amounts in the notification; opens the right page', async () => {
  const dev = newDevice();
  await addDevice(dev);
  const now = new Date('2026-12-10T12:00:00Z');
  const deps = { providers: [provider(bill('2026-12-10', [-540], 'Rent R$ 2.500,00'))], nudgeProviders: [], fetchImpl };
  await dispatchNotifications(env, { ...settings, privacyMode: true }, deps, now);
  const p = JSON.parse(receive(sentTo[0]!.body, dev.ecdh, dev.auth));
  assert.equal(p.title, 'Rent');
  assert.equal(p.url, '/money/bills');
  assert.ok(!/R\$|\d,\d\d/.test(JSON.stringify(p)));
});

test('urls per module', async () => {
  const dev = newDevice();
  await addDevice(dev);
  const mk = (module: 'vault' | 'gifts' | 'reminders', id: string) =>
    makeItem({ module, entityId: id, kind: 'custom', title: id, date: '2026-12-10', tz: 'America/Sao_Paulo', alertsMinutesBefore: [-540] });
  const deps = { providers: [provider(mk('vault', 'v'), mk('gifts', 'g'), mk('reminders', 'r'))], nudgeProviders: [], fetchImpl };
  await dispatchNotifications(env, settings, deps, new Date('2026-12-10T12:00:00Z'));
  const urls = sentTo.map((s) => JSON.parse(receive(s.body, dev.ecdh, dev.auth)).url).sort();
  assert.deepEqual(urls, ['/gifts', '/reminders', '/vault']);
});

test('push-worthy nudges are sent once; others never', async () => {
  const dev = newDevice();
  await addDevice(dev);
  const n = (id: string, push: boolean): Nudge => ({ id, module: 'finance', kind: 'other' as Nudge['kind'], severity: 'warn', title: `Budget ${id} R$ 10,00`, body: null, push, actions: [] });
  const deps = { providers: [], nudgeProviders: [{ module: 'f', listNudges: async () => [n('a', true), n('b', false)] }], fetchImpl };
  const now = new Date('2026-12-10T12:00:00Z');
  assert.deepEqual(await dispatchNotifications(env, { ...settings, privacyMode: true }, deps, now), { sent: 1, failed: 0 });
  assert.deepEqual(await dispatchNotifications(env, settings, deps, new Date('2026-12-10T13:00:00Z')), { sent: 0, failed: 0 });
  const p = JSON.parse(receive(sentTo[0]!.body, dev.ecdh, dev.auth));
  assert.equal(p.url, '/');
  assert.equal(p.title, 'Budget a');
});

test('without VAPID keys or devices nothing is sent', async () => {
  const deps = { providers: [provider(bill('2026-12-10', [-540]))], nudgeProviders: [], fetchImpl };
  assert.deepEqual(await dispatchNotifications(env, settings, deps, new Date('2026-12-10T12:00:00Z')), { sent: 0, failed: 0 });
  await addDevice(newDevice());
  assert.deepEqual(await dispatchNotifications({ ...env, VAPID_PUBLIC_KEY: undefined }, settings, deps, new Date('2026-12-10T12:00:00Z')), { sent: 0, failed: 0 });
  assert.equal(sentTo.length, 0);
});

// ---- RFC 8291 section 5 / appendix A vector ---------------------------------------------------
test('RFC 8291 test vector: fixed ephemeral key and salt give the RFC bytes', async () => {
  const asPublic = b64uDecode('BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8');
  const asPrivateKey = await crypto.subtle.importKey('jwk', {
    kty: 'EC', crv: 'P-256', d: 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw',
    x: b64uEncode(asPublic.slice(1, 33)), y: b64uEncode(asPublic.slice(33)),
  }, { name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
  const out = await encryptPayload(
    new TextEncoder().encode('When I grow up, I want to be a watermelon'),
    'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
    'BTBZMqHH6r4Tts7J_aSIgg',
    { asPrivateKey, asPublic, salt: b64uDecode('DGv6ra1nlYgDCS1FRnbzlw') });
  assert.equal(b64uEncode(out),
    'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN');
});

// ---- retries, claims, caps --------------------------------------------------------------------
test('retry at the real cron schedule: 12:05Z fails with 500, 13:05Z sends, 14:05Z does not repeat', async () => {
  await addDevice(newDevice());
  const deps = { providers: [provider(bill('2026-12-10', [-540]))], nudgeProviders: [], fetchImpl }; // due 12:00Z
  respond = () => 500;
  assert.deepEqual(await dispatchNotifications(env, settings, deps, new Date('2026-12-10T12:05:00Z')), { sent: 0, failed: 1 });
  respond = () => 201;
  assert.deepEqual(await dispatchNotifications(env, settings, deps, new Date('2026-12-10T13:05:00Z')), { sent: 1, failed: 0 });
  assert.deepEqual(await dispatchNotifications(env, settings, deps, new Date('2026-12-10T14:05:00Z')), { sent: 0, failed: 0 });
  const row = await env.DB.prepare("SELECT status, attempts FROM push_log WHERE key LIKE 'alert:%'").bind().first<{ status: string; attempts: number }>();
  assert.equal(row?.status, 'sent');
  assert.equal(row?.attempts, 1);
});

test('pending notifications are given up 24 h after they were due', async () => {
  await addDevice(newDevice());
  const deps = { providers: [provider(bill('2026-12-10', [-540]))], nudgeProviders: [], fetchImpl };
  respond = () => 500;
  await dispatchNotifications(env, settings, deps, new Date('2026-12-10T12:05:00Z'));
  respond = () => 201;
  assert.deepEqual(await dispatchNotifications(env, settings, deps, new Date('2026-12-11T12:30:00Z')), { sent: 0, failed: 0 });
  const row = await env.DB.prepare("SELECT status FROM push_log WHERE key LIKE 'alert:%'").bind().first<{ status: string }>();
  assert.equal(row?.status, 'expired');
});

test('if sending throws, the notification stays pending and the next run delivers it', async () => {
  await addDevice(newDevice());
  const realDb = env.DB;
  env = { ...env, DB: { prepare: (sql: string) => {
    if (sql.startsWith('SELECT id, endpoint')) throw new Error('db down');
    return realDb.prepare(sql);
  } } };
  const deps = { providers: [provider(bill('2026-12-10', [-540]))], nudgeProviders: [], fetchImpl };
  const r = await dispatchNotifications(env, settings, deps, new Date('2026-12-10T12:05:00Z'));
  assert.equal(r.failed, 1);
  const row = await realDb.prepare("SELECT status FROM push_log WHERE key LIKE 'alert:%'").bind().first<{ status: string }>();
  assert.equal(row?.status, 'pending');
  env = { ...env, DB: realDb };
  assert.equal((await dispatchNotifications(env, settings, deps, new Date('2026-12-10T13:05:00Z'))).sent, 1);
});

test('at most 40 push requests per run; the rest waits for the next run', async () => {
  await addDevice(newDevice());
  const items = Array.from({ length: 45 }, (_, i) => makeItem({
    module: 'reminders', entityId: `r${i}`, kind: 'custom', title: `Item ${i}`, date: '2026-12-10', tz: 'America/Sao_Paulo', alertsMinutesBefore: [-540],
  }));
  const deps = { providers: [provider(...items)], nudgeProviders: [], fetchImpl };
  assert.equal((await dispatchNotifications(env, settings, deps, new Date('2026-12-10T12:05:00Z'))).sent, MAX_PUSH_FETCHES_PER_RUN);
  assert.equal((await dispatchNotifications(env, settings, deps, new Date('2026-12-10T13:05:00Z'))).sent, 5);
});

test('notes never appear in a payload (vault item)', async () => {
  const dev = newDevice();
  await addDevice(dev);
  const doc = makeItem({ module: 'vault', entityId: 'd1', kind: 'doc_expiry', title: 'Passport expires', notes: 'number X1234567 secret', date: '2026-12-10', tz: 'America/Sao_Paulo', alertsMinutesBefore: [-540] });
  await dispatchNotifications(env, settings, { providers: [provider(doc)], nudgeProviders: [], fetchImpl }, new Date('2026-12-10T12:05:00Z'));
  const text = receive(sentTo[0]!.body, dev.ecdh, dev.auth);
  assert.ok(!text.includes('X1234567') && !text.includes('secret'));
  assert.equal(JSON.parse(text).url, '/vault');
});

test('subscribe: bad base64 and a point that is not on the curve answer 400', async () => {
  const dev = newDevice();
  const bad = async (keys: object): Promise<number> => (await api('POST', '/api/push/subscribe', { endpoint: 'https://x.example/a', keys })).status;
  assert.equal(await bad({ p256dh: 'A', auth: dev.authB64 }), 400);
  assert.equal(await bad({ p256dh: b64uEncode(new Uint8Array(65).fill(4)), auth: dev.authB64 }), 400);
  assert.equal(await bad({ p256dh: dev.p256dh, auth: b64uEncode(randomBytes(17)) }), 400);
});

test('retry re-checks state: dismissed nudge is not sent, alert payload is re-stripped when privacy turns on', async () => {
  const dev = newDevice();
  await addDevice(dev);
  let dismissed = false;
  const n: Nudge = { id: 'x1', module: 'finance', kind: 'other' as Nudge['kind'], severity: 'warn', title: 'Over budget R$ 10,00', body: null, push: true, actions: [] };
  const deps = {
    providers: [provider(bill('2026-12-10', [-540], 'Rent R$ 2.500,00'))],
    nudgeProviders: [{ module: 'f', listNudges: async () => (dismissed ? [] : [n]) }], fetchImpl,
  };
  respond = () => 500;
  await dispatchNotifications(env, settings, deps, new Date('2026-12-10T12:05:00Z'));
  respond = () => 201;
  dismissed = true;
  const r = await dispatchNotifications(env, { ...settings, privacyMode: true }, deps, new Date('2026-12-10T13:05:00Z'));
  assert.equal(r.sent, 1);
  const p = JSON.parse(receive(sentTo[sentTo.length - 1]!.body, dev.ecdh, dev.auth));
  assert.equal(p.title, 'Rent');
  const st = await env.DB.prepare("SELECT status FROM push_log WHERE key LIKE 'nudge:%'").bind().first<{ status: string }>();
  assert.equal(st?.status, 'expired');
});

test('a nudge whose provider fails on the retry run stays pending and goes out once it is back', async () => {
  const dev = newDevice();
  await addDevice(dev);
  let broken = false;
  const n: Nudge = { id: 'finance:k1', module: 'finance', kind: 'other' as Nudge['kind'], severity: 'warn', title: 'Low balance soon', body: null, push: true, actions: [] };
  const deps = { providers: [], nudgeProviders: [{ module: 'finance', listNudges: async () => { if (broken) throw new Error('db'); return [n]; } }], fetchImpl };
  respond = () => 500;
  await dispatchNotifications(env, settings, deps, new Date('2026-12-11T12:05:00Z'));
  respond = () => 201;
  broken = true;
  assert.equal((await dispatchNotifications(env, settings, deps, new Date('2026-12-11T13:05:00Z'))).sent, 0);
  const st = await env.DB.prepare("SELECT status FROM push_log WHERE key = 'nudge:finance:k1'").bind().first<{ status: string }>();
  assert.equal(st?.status, 'pending');
  broken = false;
  assert.equal((await dispatchNotifications(env, settings, deps, new Date('2026-12-11T14:05:00Z'))).sent, 1);
});

test('overlapping runs send once', async () => {
  await addDevice(newDevice());
  const deps = { providers: [provider(bill('2026-12-10', [-540]))], nudgeProviders: [], fetchImpl };
  const now = new Date('2026-12-10T12:05:00Z');
  await Promise.all([dispatchNotifications(env, settings, deps, now), dispatchNotifications(env, settings, deps, now)]);
  assert.equal(sentTo.length, 1);
});

test('a stale sending claim is handed back after 15 minutes', async () => {
  await addDevice(newDevice());
  const deps = { providers: [provider(bill('2026-12-10', [-540]))], nudgeProviders: [], fetchImpl };
  respond = () => 500;
  await dispatchNotifications(env, settings, deps, new Date('2026-12-10T12:05:00Z'));
  await env.DB.prepare("UPDATE push_log SET status = 'sending', last_error_at = '2026-12-10T12:05:00.000Z'").bind().run();
  respond = () => 201;
  assert.equal((await dispatchNotifications(env, settings, deps, new Date('2026-12-10T12:10:00Z'))).sent, 0);
  assert.equal((await dispatchNotifications(env, settings, deps, new Date('2026-12-10T12:30:00Z'))).sent, 1);
});

test('the 40-request cap never splits a notification across devices', async () => {
  const devs = [newDevice(), newDevice(), newDevice()];
  for (let i = 0; i < 3; i++) await addDevice(devs[i]!, `https://push.example.net/d${i}`);
  const items = Array.from({ length: 14 }, (_, i) => makeItem({
    module: 'reminders', entityId: `r${i}`, kind: 'custom', title: `Item ${i}`, date: '2026-12-10', tz: 'America/Sao_Paulo', alertsMinutesBefore: [-540],
  }));
  const deps = { providers: [provider(...items)], nudgeProviders: [], fetchImpl };
  await dispatchNotifications(env, settings, deps, new Date('2026-12-10T12:05:00Z'));
  await dispatchNotifications(env, settings, deps, new Date('2026-12-10T13:05:00Z'));
  for (let i = 0; i < 3; i++) {
    const titles = sentTo.filter((s) => s.url.endsWith(`/d${i}`)).map((s) => JSON.parse(receive(s.body, devs[i]!.ecdh, devs[i]!.auth)).title);
    assert.equal(new Set(titles).size, 14, `device ${i}`);
    assert.equal(titles.length, 14);
  }
});

test('stripMoney keeps words that merely start with a currency code', () => {
  assert.equal(stripMoney('10 COPIES ready'), '10 COPIES ready');
  assert.equal(stripMoney('2 ARSENAL tickets'), '2 ARSENAL tickets');
  assert.equal(stripMoney('Pay 50 reais now'), 'Pay now');
  assert.equal(stripMoney('Pay 50 Reais now'), 'Pay now');
});

for (const [lang, testTitle, today, fallback] of [['en', 'Notifications are on', 'Today', 'Reminder'], ['pt-BR', 'Notificações ativadas', 'Hoje', 'Lembrete']] as const) {
  test(`push payload title follows uiLanguage (${lang})`, async () => {
    const dev = newDevice();
    await addDevice(dev);
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (u: string, i: RequestInit) => fetchImpl(u, i)) as typeof fetch;
    try {
      assert.equal((await api('PUT', '/api/settings', { uiLanguage: lang })).status, 200);
      assert.equal((await api('POST', '/api/push/test')).status, 200);
    } finally { globalThis.fetch = realFetch; }
    assert.equal(JSON.parse(receive(sentTo[0]!.body, dev.ecdh, dev.auth)).title, testTitle);
    sentTo.length = 0;
    const deps = { providers: [provider(bill('2026-12-10', [-540], ''))], nudgeProviders: [], fetchImpl };
    await dispatchNotifications(env, { ...settings, uiLanguage: lang }, deps, new Date('2026-12-10T12:00:00Z'));
    const p = JSON.parse(receive(sentTo[0]!.body, dev.ecdh, dev.auth));
    assert.equal(p.body, today);
    assert.equal(p.title, fallback);
  });
}

test('moving a reminder after its alert was sent alerts again at the new time, once', async () => {
  await addDevice(newDevice());
  const created = await api('POST', '/api/reminders', { title: 'Call dentist', date: '2026-12-10', time: '15:00' });
  assert.equal(created.status, 201);
  const id = created.data.reminder.id as string;
  const { provider: remindersProvider } = await import('../worker/modules/reminders.ts');
  const deps = { providers: [remindersProvider], nudgeProviders: [], fetchImpl };
  const run = async (iso: string): Promise<number> => (await dispatchNotifications(env, settings, deps, new Date(iso))).sent;
  assert.equal(await run('2026-12-10T18:05:00Z'), 1); // 15:00 local
  assert.equal(await run('2026-12-10T19:05:00Z'), 0);
  assert.equal((await api('PUT', `/api/reminders/${id}`, { time: '17:00' })).status, 200);
  assert.equal(await run('2026-12-10T19:30:00Z'), 0, 'not yet');
  assert.equal(await run('2026-12-10T20:05:00Z'), 1); // 17:00 local
  assert.equal(await run('2026-12-10T20:35:00Z'), 0, 'only once');
  assert.equal((await api('PUT', `/api/reminders/${id}`, { date: '2026-12-12' })).status, 200);
  assert.equal(await run('2026-12-12T20:05:00Z'), 1);
  assert.equal(await run('2026-12-12T21:05:00Z'), 0);
  const stored = await env.DB.prepare('SELECT COUNT(*) AS n FROM push_log WHERE payload IS NOT NULL').bind().first<{ n: number }>();
  assert.equal(stored?.n, 0, 'no notification text at rest');
});
