// Web Push (VAPID, RFC 8291/8292) to the installed iPhone/desktop app. WebCrypto only, zero dependencies.
// Never log endpoints, keys or payloads.

import { json, readJson, str, notFound, HttpError, badRequest } from '../core/http.ts';
import { all, first, run, newId, nowIso, changes, getSettings } from '../core/db.ts';
import { tr } from '../core/i18n.ts';
import { addDays, diffDays, todayIn, tzOffsetMinutes } from '../core/dates.ts';
import { collectItems, expandItems } from '../core/timed-items.ts';
import { collectNudgesDetailed } from '../core/nudges.ts';
import type { Router } from '../core/router.ts';
import type { NudgeProvider } from '../core/nudges.ts';
import type { TimedItemProvider } from '../core/timed-items.ts';
import type { Env } from '../env.ts';
import type { AgendaItem, Nudge, PushDevice, PushStatus, Settings } from '../../shared/types.ts';

export type FetchImpl = (url: string, init: RequestInit) => Promise<Response>;

export interface DispatchDeps {
  providers: TimedItemProvider[];
  nudgeProviders: NudgeProvider[];
  /** Tests inject a fake; defaults to the global fetch. */
  fetchImpl?: FetchImpl;
}

export interface PushPayload { title: string; body: string; url: string }
export interface Subscription { id: string; endpoint: string; p256dh: string; auth: string }
export interface VapidConfig { publicKey: string; privateKey: string; subject: string }

// ---------------------------------------------------------------- encoding helpers
const enc = new TextEncoder();

export function b64uEncode(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function b64uDecode(s: string): Uint8Array<ArrayBuffer> {
  const pad = '='.repeat((4 - (s.length % 4)) % 4);
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/') + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

const concat = (...parts: Uint8Array[]): Uint8Array<ArrayBuffer> => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
};

const isB64u = (s: unknown): s is string => typeof s === 'string' && /^[A-Za-z0-9_-]+$/.test(s);

// ---------------------------------------------------------------- RFC 8291 payload encryption
/** Encrypts `plaintext` for a subscription (aes128gcm, one record of 4096 bytes). */
export interface FixedEncryption { asPrivateKey: CryptoKey; asPublic: Uint8Array; salt: Uint8Array }

/** `fixed` pins the ephemeral key and salt; only the RFC 8291 test vector uses it. */
export async function encryptPayload(plaintext: Uint8Array, p256dh: string, auth: string, fixed?: FixedEncryption): Promise<Uint8Array<ArrayBuffer>> {
  const uaPublic = b64uDecode(p256dh);
  const authSecret = b64uDecode(auth);
  const uaKey = await crypto.subtle.importKey('raw', uaPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  let asPrivate: CryptoKey;
  let asPublic: Uint8Array;
  if (fixed) {
    asPrivate = fixed.asPrivateKey;
    asPublic = fixed.asPublic;
  } else {
    const asPair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']) as CryptoKeyPair;
    asPrivate = asPair.privateKey;
    asPublic = new Uint8Array(await crypto.subtle.exportKey('raw', asPair.publicKey));
  }
  const ecdh = await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey }, asPrivate, 256);

  const hkdf = async (salt: Uint8Array<ArrayBuffer>, ikm: ArrayBuffer | Uint8Array<ArrayBuffer>, info: Uint8Array<ArrayBuffer>, bytes: number): Promise<Uint8Array> => {
    const k = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
    return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, k, bytes * 8));
  };
  const keyInfo = concat(enc.encode('WebPush: info\0'), uaPublic, asPublic);
  const ikm = await hkdf(authSecret, ecdh, keyInfo, 32);
  const salt = fixed ? concat(fixed.salt) : crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(salt, concat(ikm), enc.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, concat(ikm), enc.encode('Content-Encoding: nonce\0'), 12);

  const aes = await crypto.subtle.importKey('raw', concat(cek), 'AES-GCM', false, ['encrypt']);
  const padded = concat(plaintext, new Uint8Array([2]));
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: concat(nonce) }, aes, padded));
  const header = new Uint8Array(21);
  header.set(salt, 0);
  new DataView(header.buffer).setUint32(16, 4096);
  header[20] = asPublic.length;
  return concat(header, asPublic, cipher);
}

// ---------------------------------------------------------------- RFC 8292 VAPID
export async function importVapidKey(publicKey: string, privateKey: string): Promise<CryptoKey> {
  const pub = b64uDecode(publicKey);
  if (pub.length !== 65 || pub[0] !== 4) throw new Error('VAPID public key must be an uncompressed P-256 point');
  const jwk = { kty: 'EC', crv: 'P-256', x: b64uEncode(pub.slice(1, 33)), y: b64uEncode(pub.slice(33, 65)), d: privateKey, ext: true };
  return crypto.subtle.importKey('jwk', jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
}

export async function vapidJwt(key: CryptoKey, audience: string, subject: string, now: Date = new Date()): Promise<string> {
  const head = b64uEncode(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const claims = b64uEncode(enc.encode(JSON.stringify({ aud: audience, exp: Math.floor(now.getTime() / 1000) + 12 * 3600, sub: subject })));
  const sig = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, enc.encode(`${head}.${claims}`)));
  return `${head}.${claims}.${b64uEncode(sig)}`;
}

export function vapidConfig(env: Env): VapidConfig | null {
  if (!env.VAPID_PUBLIC_KEY || !env.VAPID_PRIVATE_KEY || !env.VAPID_SUBJECT) return null;
  return { publicKey: env.VAPID_PUBLIC_KEY, privateKey: env.VAPID_PRIVATE_KEY, subject: env.VAPID_SUBJECT };
}

// ---------------------------------------------------------------- sending
export interface Sender {
  deliver(sub: Subscription, payload: PushPayload): Promise<void>;
  /** Push requests still allowed in this run (free plan: 50 subrequests per invocation). */
  remaining(): number;
}

export const MAX_PUSH_FETCHES_PER_RUN = 40;

/** Marks a delivery the push service says is gone (404/410). */
class GoneError extends Error {}

/** Prepares the VAPID key once; JWTs are cached per push-service origin. */
export async function createSender(cfg: VapidConfig, fetchImpl: FetchImpl, now: Date = new Date()): Promise<Sender> {
  const key = await importVapidKey(cfg.publicKey, cfg.privateKey);
  const jwts = new Map<string, string>();
  let left = MAX_PUSH_FETCHES_PER_RUN;
  return {
    remaining: () => left,
    async deliver(sub, payload) {
      left--;
      const aud = new URL(sub.endpoint).origin;
      let jwt = jwts.get(aud);
      if (!jwt) { jwt = await vapidJwt(key, aud, cfg.subject, now); jwts.set(aud, jwt); }
      const body = await encryptPayload(enc.encode(JSON.stringify(payload)), sub.p256dh, sub.auth);
      const res = await fetchImpl(sub.endpoint, {
        method: 'POST',
        headers: {
          Authorization: `vapid t=${jwt}, k=${cfg.publicKey}`,
          'Content-Encoding': 'aes128gcm',
          'Content-Type': 'application/octet-stream',
          TTL: '86400',
          Urgency: 'normal',
        },
        body,
      });
      if (res.status === 404 || res.status === 410) throw new GoneError();
      if (!res.ok) throw new Error('push service error');
    },
  };
}

/** Sends to every stored device; prunes gone ones, counts failures on the rest. */
export async function sendToAll(env: Env, sender: Sender, payload: PushPayload): Promise<{ sent: number; failed: number; devices: number; attempted: number }> {
  const subs = await all<Subscription>(env, 'SELECT id, endpoint, p256dh, auth FROM push_subscriptions');
  let sent = 0;
  let failed = 0;
  let attempted = 0;
  for (const sub of subs) {
    if (sender.remaining() <= 0) break;
    attempted++;
    try {
      await sender.deliver(sub, payload);
    } catch (e) {
      failed++;
      try {
        if (e instanceof GoneError) await run(env, 'DELETE FROM push_subscriptions WHERE id = ?', sub.id);
        else await run(env, 'UPDATE push_subscriptions SET failures = failures + 1 WHERE id = ?', sub.id);
      } catch { /* bookkeeping only */ }
      continue;
    }
    sent++; // a 2xx always counts, even if the bookkeeping below fails
    try { await run(env, 'UPDATE push_subscriptions SET last_ok_at = ?, failures = 0 WHERE id = ?', nowIso(), sub.id); } catch { /* bookkeeping only */ }
  }
  return { sent, failed, devices: subs.length, attempted };
}

// ---------------------------------------------------------------- routes
const MAX_ENDPOINT = 1000;

function validEndpoint(e: unknown): e is string {
  if (typeof e !== 'string' || e.length > MAX_ENDPOINT) return false;
  try { return new URL(e).protocol === 'https:'; } catch { return false; }
}

export function register(router: Router): void {
  router.get('/api/push', async ({ env }) => {
    const devices = await all<PushDevice>(env,
      'SELECT id, label, created_at, last_ok_at, failures FROM push_subscriptions ORDER BY created_at');
    const status: PushStatus = { configured: !!vapidConfig(env), public_key: env.VAPID_PUBLIC_KEY || null, devices };
    return json(status);
  });

  router.post('/api/push/subscribe', async ({ request, env }) => {
    const b = await readJson(request, 20_000);
    const endpoint = b.endpoint;
    if (!validEndpoint(endpoint)) throw badRequest('endpoint must be an https URL of at most 1000 characters');
    const keys = b.keys as Record<string, unknown> | undefined;
    const p256dh = keys?.p256dh;
    const auth = keys?.auth;
    if (!isB64u(p256dh) || !isB64u(auth)) throw badRequest('keys.p256dh and keys.auth must be base64url');
    try {
      if (b64uDecode(auth).length !== 16) throw new Error('auth');
      const raw = b64uDecode(p256dh);
      if (raw.length !== 65) throw new Error('p256dh');
      await crypto.subtle.importKey('raw', raw, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
    } catch {
      throw badRequest('keys.p256dh must be a P-256 public key and keys.auth 16 bytes, both base64url');
    }
    const label = 'label' in b && b.label !== null ? str(b, 'label', { required: false, max: 60 }) : null;
    const id = newId();
    await run(env,
      `INSERT INTO push_subscriptions (id, endpoint, p256dh, auth, label, created_at, failures) VALUES (?, ?, ?, ?, ?, ?, 0)
       ON CONFLICT(endpoint) DO UPDATE SET p256dh = excluded.p256dh, auth = excluded.auth,
         label = COALESCE(excluded.label, push_subscriptions.label), failures = 0`,
      id, endpoint, p256dh, auth, label || null, nowIso());
    const device = await first<PushDevice>(env,
      'SELECT id, label, created_at, last_ok_at, failures FROM push_subscriptions WHERE endpoint = ?', endpoint);
    return json({ device }, 201);
  });

  router.delete('/api/push/devices/:id', async ({ env, params }) => {
    if (changes(await run(env, 'DELETE FROM push_subscriptions WHERE id = ?', params.id)) === 0) throw notFound('Device not found');
    return json({ ok: true });
  });

  router.post('/api/push/test', async ({ env }) => {
    const cfg = vapidConfig(env);
    const settings = await getSettings(env);
    if (!cfg) throw new HttpError(503, tr(settings, 'reminders.push_not_configured'));
    const sender = await createSender(cfg, (u, i) => fetch(u, i));
    const r = await sendToAll(env, sender, { title: tr(settings, 'reminders.push_test_title'), body: tr(settings, 'reminders.push_test_body'), url: '/' });
    return json({ sent: r.sent, failed: r.failed, devices: r.devices });
  });
}

// ---------------------------------------------------------------- dispatch
const ISO_CODES = 'BRL|USD|EUR|GBP|CHF|JPY|CAD|AUD|NZD|MXN|ARS|CLP|COP|PEN|UYU|CNY|INR|SEK|NOK|DKK|PLN|CZK|ZAR|KRW|RUB|TRY';
const SYMBOL = `(?:[A-Z]{0,3}\\p{Sc}|(?:${ISO_CODES})(?!\\p{L}))`;
const REAIS = '(?:[Rr][Ee][Aa](?:[Ii][Ss]|[Ll]))(?!\\p{L})';
const NUMBER = '\\d+(?:[.,\\u00a0\\u202f\\u2009\\u2019\\u0027]\\d+)*';
const SIGN = '[-\\u2212\\u2013]?';
const MONEY_RE = new RegExp(
  `${SIGN}\\s*${SYMBOL}\\s*${SIGN}\\s*${NUMBER}|${SIGN}\\s*${NUMBER}\\s*(?:${SYMBOL}|${REAIS})`, 'gu');

/** Strips money ("R$ 1.234,56", "59,90 R$", "-1234,50 €", "CHF 1.234,50", "JP¥ 1.235", "BRL 10,00") from lock-screen text. */
export function stripMoney(text: string): string {
  return text.replace(MONEY_RE, '')
    .replace(/\s{2,}/g, ' ').replace(/\s+([,.;:)])/g, '$1').replace(/\(\s*\)/g, '').replace(/\s{2,}/g, ' ').replace(/[\s:–-]+$/, '').trim();
}

// DST: alerts use the zone's UTC offset at the item's own date, the same wall-clock rule as the calendar feed's
// alarms, so a notification and its calendar alarm always fire together (also across a DST change).
/** UTC instant of local wall-clock `date` + `time` ("HH:MM", default midnight) in an IANA zone. */
export function localInstant(date: string, time: string | null, tz: string): number {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  const [hh, mm] = (time || '00:00').split(':').map(Number) as [number, number];
  const wall = Date.UTC(y, m - 1, d, hh, mm);
  let guess = wall - tzOffsetMinutes(tz, new Date(wall)) * 60000;
  guess = wall - tzOffsetMinutes(tz, new Date(guess)) * 60000;
  return guess;
}

export function itemUrl(item: AgendaItem): string {
  switch (item.module) {
    case 'finance': return item.kind === 'bill_due' || item.kind === 'subscription_renewal' ? '/money/bills' : '/';
    case 'vault': return '/vault';
    case 'gifts': return '/gifts';
    case 'reminders': return '/reminders';
    case 'upkeep': return `/upkeep/item?id=${encodeURIComponent(item.sourceRef.entityId)}`;
    case 'listings': return `/house/listings?visit=${encodeURIComponent(item.sourceRef.entityId)}`;
    default: return '/';
  }
}

const REVIEW_NUDGE = /^review:(week|month|year):(\d{4}-\d\d-\d\d|\d{4}-\d\d|\d{4})$/;

/**
 * Where tapping a nudge notification lands. Upkeep nudges are all about the car (km due, odometer); review nudges
 * (`review:<period>:<key>`) open that period's review.
 */
export function nudgeUrl(n: Nudge): string {
  if (n.module === 'upkeep') return '/upkeep?area=car';
  if (n.module === 'review') {
    const m = REVIEW_NUDGE.exec(n.id);
    return m ? `/review?period=${m[1]}&key=${m[2]}` : '/review';
  }
  return '/';
}

function whenText(item: AgendaItem, today: string, settings: Settings): string {
  const diff = diffDays(today, item.date);
  const day = diff === 0 ? tr(settings, 'reminders.when_today')
    : diff === 1 ? tr(settings, 'reminders.when_tomorrow')
    : diff > 1 ? tr(settings, 'reminders.when_in_days', { count: diff })
    : diff === -1 ? tr(settings, 'reminders.when_yesterday')
    : tr(settings, 'reminders.when_days_ago', { count: -diff });
  return item.time ? tr(settings, 'reminders.when_at_time', { day, time: item.time }) : day;
}

const clip = (s: string, n: number): string => (s.length > n ? s.slice(0, n - 1) + '…' : s);

/** Hourly: send alerts that came due since the last run and new push-worthy nudges. Idempotent via push_log. */
export async function dispatchNotifications(env: Env, settings: Settings, deps: DispatchDeps, now: Date = new Date()): Promise<{ sent: number; failed: number }> {
  const cfg = vapidConfig(env);
  if (!cfg) return { sent: 0, failed: 0 };
  const count = await first<{ n: number }>(env, 'SELECT COUNT(*) AS n FROM push_subscriptions');
  if (!count || count.n === 0) return { sent: 0, failed: 0 };

  const sender = await createSender(cfg, deps.fetchImpl ?? ((u, i) => fetch(u, i)), now);
  const tz = settings.timezone;
  const nowMs = now.getTime();
  const winStart = nowMs - 65 * 60000;
  const total = { sent: 0, failed: 0 };

  /** Store the notification as pending (once per key); it is sent below and retried until it lands or 24 h pass. */
  // Alerts: moving an item changes its due time, which re-arms a key that was already sent or expired.
  // Nudges: the due time is "now", so an existing key is never touched (a nudge is sent once, ever).
  // No notification text is stored: the payload is rebuilt at send time.
  const enqueue = async (key: string, dueAt: Date, rearm: boolean): Promise<void> => {
    const rearmSql = rearm
      ? `ON CONFLICT(key) DO UPDATE SET status = 'pending', due_at = excluded.due_at, attempts = 0, sent_at = excluded.sent_at
           WHERE push_log.status IN ('sent', 'expired', 'pending') AND push_log.due_at IS NOT excluded.due_at`
      : 'ON CONFLICT(key) DO NOTHING';
    await run(env,
      `INSERT INTO push_log (key, sent_at, status, attempts, payload, due_at) VALUES (?, ?, 'pending', 0, NULL, ?) ${rearmSql}`,
      key, nowIso(), dueAt.toISOString());
  };

  // A run that died while sending leaves 'sending' rows behind; hand them back after 15 minutes.
  await run(env, "UPDATE push_log SET status = 'pending' WHERE status = 'sending' AND last_error_at < ?",
    new Date(nowMs - 15 * 60000).toISOString());
  // Old alert rows are only history; nudge rows are kept so a nudge is never re-sent.
  await run(env, "DELETE FROM push_log WHERE key LIKE 'alert:%' AND status IN ('sent', 'expired') AND sent_at < ?",
    new Date(nowMs - 30 * 86400000).toISOString());

  // Every notification that is still worth sending right now, by log key (privacy applied with today's setting).
  const valid = new Map<string, PushPayload>();
  const priv = (t: string): string => (settings.privacyMode ? stripMoney(t) : t);

  const series = await collectItems(deps.providers, env, settings);
  const offsets = series.flatMap((i) => i.alertsMinutesBefore);
  if (offsets.length) {
    const clampDays = (n: number): number => Math.max(-400, Math.min(400, n));
    const before = clampDays(Math.ceil(Math.max(0, ...offsets) / 1440) + 2); // alerts ahead of the start
    const after = clampDays(Math.ceil(Math.max(0, ...offsets.map((o) => -o)) / 1440) + 2); // alerts after the start
    const today = todayIn(tz, now);
    const items = expandItems(series, addDays(today, -after), addDays(today, before));
    for (const item of items) {
      const start = localInstant(item.date, item.allDay ? null : item.time, tz);
      for (const offset of item.alertsMinutesBefore) {
        const at = start - offset * 60000;
        if (at <= nowMs - 24 * 3600000 || at > nowMs) continue;
        const key = `alert:${item.id}:${offset}`;
        valid.set(key, { title: clip(priv(item.title) || tr(settings, 'reminders.push_fallback_title'), 120), body: whenText(item, today, settings), url: itemUrl(item) });
        if (at > winStart) await enqueue(key, new Date(at), true);
      }
    }
  }

  const { nudges, failedModules } = await collectNudgesDetailed(deps.nudgeProviders, env, settings, now);
  // A provider that failed this run can't tell us its nudges are gone: leave those rows pending (24 h cap still applies).
  const unknown = (key: string): boolean => failedModules.some((m) => key.startsWith(`nudge:${m}:`));
  for (const n of nudges) {
    if (!n.push) continue;
    const key = `nudge:${n.id}`;
    valid.set(key, { title: clip(priv(n.title), 120), body: clip(n.body ? priv(n.body) : '', 200), url: nudgeUrl(n) });
    await enqueue(key, now, false);
  }

  // Send everything pending: what just came due plus earlier failures (retried hourly for 24 h).
  const pending = await all<{ key: string; due_at: string | null }>(env,
    "SELECT key, due_at FROM push_log WHERE status = 'pending' ORDER BY due_at");
  for (const row of pending) {
    const payload = valid.get(row.key);
    const tooOld = !!row.due_at && nowMs - Date.parse(row.due_at) > 24 * 3600 * 1000;
    if (!payload && !tooOld && unknown(row.key)) continue;
    if (!payload || tooOld) {
      // gone (dismissed, deleted, skipped) or too old: never send it
      await run(env, "UPDATE push_log SET status = 'expired', payload = NULL WHERE key = ? AND status = 'pending'", row.key);
      continue;
    }
    if (sender.remaining() < count.n) break; // a row goes to every device or waits for the next run
    // Atomic claim: an overlapping run (cron + manual) skips rows already being sent.
    const claim = await run(env, "UPDATE push_log SET status = 'sending', last_error_at = ? WHERE key = ? AND status = 'pending'", nowIso(), row.key);
    if (changes(claim) !== 1) continue;
    try {
      const r = await sendToAll(env, sender, payload);
      total.sent += r.sent;
      total.failed += r.failed;
      if (r.sent > 0) await run(env, "UPDATE push_log SET status = 'sent', sent_at = ?, payload = NULL WHERE key = ?", nowIso(), row.key);
      else await run(env, "UPDATE push_log SET status = 'pending', attempts = attempts + ?, last_error_at = ? WHERE key = ?", r.attempted > 0 ? 1 : 0, nowIso(), row.key);
    } catch {
      total.failed++;
      try { await run(env, "UPDATE push_log SET status = 'pending' WHERE key = ?", row.key); } catch { /* reset after 15 min */ }
    }
  }
  return total;
}
