// Single-user auth: one password (APP_PASSWORD secret) → signed, HttpOnly session cookie.
// Writes must be same-origin JSON (or octet-stream for vault files); with SameSite=Strict
// this blocks CSRF.

import { HttpError } from './http.ts';
import { first, run, nowIso } from './db.ts';
import type { Env } from '../env.ts';

const COOKIE = 'la_s';
const SESSION_DAYS = 30;
const enc = new TextEncoder();

function b64url(bytes: ArrayBuffer | Uint8Array): string {
  let s = '';
  for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b);
  return btoa(s).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

async function hmac(secret: string, data: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return b64url(await crypto.subtle.sign('HMAC', key, enc.encode(data)));
}

async function safeEqual(secret: string, a: string, b: string): Promise<boolean> {
  // Compare HMACs of both values so timing never reveals how much matched.
  const [x, y] = await Promise.all([hmac(secret, `cmp:${a}`), hmac(secret, `cmp:${b}`)]);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.min(x.length, y.length); i++) diff |= x.charCodeAt(i) ^ y.charCodeAt(i);
  return diff === 0;
}

export type ConfiguredEnv = Env & { APP_PASSWORD: string; SESSION_SECRET: string };

export function assertConfigured(env: Env): asserts env is ConfiguredEnv {
  if (!env.APP_PASSWORD || !env.SESSION_SECRET || env.SESSION_SECRET.length < 32) {
    throw new HttpError(503, 'Server not configured: set APP_PASSWORD and SESSION_SECRET (32+ chars) secrets');
  }
}

// Session cookie v2: `v2.<absExp>.<lastActive>.<sig>` (HMAC over `v2.<absExp>.<lastActive>`).
// absExp = hard 30-day limit; lastActive = last authenticated API call. Idle longer than the
// user's `lockAfterMinutes` → 'locked' (Face ID or the password reopens it).
const IDLE_REFRESH_MS = 30_000;
const CLOCK_SKEW_MS = 60_000;
export const DEFAULT_LOCK_MINUTES = 5;

/** The idle limit actually enforced: an integer 1–60, anything else (corrupt setting) → the default. */
export function lockLimitMinutes(v: unknown): number {
  return typeof v === 'number' && Number.isSafeInteger(v) && v >= 1 && v <= 60 ? v : DEFAULT_LOCK_MINUTES;
}

export type SessionState = 'ok' | 'locked' | 'none';

function cookieAttrs(url: URL, maxAgeSeconds: number): string {
  const secure = url.protocol === 'https:' ? '; Secure' : '';
  return `; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAgeSeconds}${secure}`;
}

async function signedCookie(env: ConfiguredEnv, url: URL, absExp: number, lastActive: number, now: number): Promise<string> {
  const payload = `v2.${absExp}.${lastActive}`;
  const sig = await hmac(env.SESSION_SECRET, payload);
  const maxAge = Math.max(0, Math.floor((absExp - now) / 1000));
  return `${COOKIE}=${payload}.${sig}${cookieAttrs(url, maxAge)}`;
}

export async function createSessionCookie(env: ConfiguredEnv, url: URL, now = Date.now()): Promise<string> {
  return signedCookie(env, url, now + SESSION_DAYS * 86400000, now, now);
}

export function clearSessionCookie(url: URL): string {
  return `${COOKIE}=${cookieAttrs(url, 0)}`;
}

function readCookie(request: Request, name: string): string | null {
  const header = request.headers.get('cookie') || '';
  for (const part of header.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return v.join('=');
  }
  return null;
}

type ParsedSession =
  | { v: 'v1'; absExp: number }
  | { v: 'v2'; absExp: number; lastActive: number };

/** Parses and verifies the session cookie (signature + absolute expiry). Null = no usable session. */
async function readSession(request: Request, env: ConfiguredEnv, now: number): Promise<ParsedSession | null> {
  const raw = readCookie(request, COOKIE);
  if (!raw) return null;
  const parts = raw.split('.');
  const isInt = (x: string | undefined): boolean => typeof x === 'string' && /^\d{1,16}$/.test(x);
  let payload: string;
  let sig: string;
  let parsed: ParsedSession;
  if (parts[0] === 'v2' && parts.length === 4 && isInt(parts[1]) && isInt(parts[2])) {
    payload = parts.slice(0, 3).join('.');
    sig = parts[3]!;
    parsed = { v: 'v2', absExp: Number(parts[1]), lastActive: Number(parts[2]) };
  } else if (parts[0] === 'v1' && parts.length === 3 && isInt(parts[1])) {
    payload = parts.slice(0, 2).join('.');
    sig = parts[2]!;
    parsed = { v: 'v1', absExp: Number(parts[1]) };
  } else {
    return null;
  }
  if (parsed.absExp < now) return null;
  const expected = await hmac(env.SESSION_SECRET, payload);
  if (!(await safeEqual(env.SESSION_SECRET, expected, sig))) return null;
  return parsed;
}

/**
 * 'none' = no cookie, bad signature or past the absolute expiry; 'locked' = valid but idle for more than
 * `lockAfterMinutes`, lastActive more than a minute in the future, or an old v1 cookie; 'ok' otherwise.
 */
export async function sessionState(request: Request, env: ConfiguredEnv, lockAfterMinutes: number, now = Date.now()): Promise<SessionState> {
  const s = await readSession(request, env, now);
  if (!s) return 'none';
  if (s.v === 'v1') return 'locked';
  if (s.lastActive > now + CLOCK_SKEW_MS) return 'locked';
  if (now - s.lastActive > lockLimitMinutes(lockAfterMinutes) * 60_000) return 'locked';
  return 'ok';
}

/**
 * A new cookie with the same absolute expiry and lastActive = now, or null when the current cookie is not a
 * valid v2 session or was refreshed very recently: less than min(30 s, idle limit / 10) ago, so a short limit
 * (1 min → 6 s) never locks noticeably early. Callers check `sessionState` first (this does not unlock).
 */
export async function refreshSessionCookie(
  request: Request, env: ConfiguredEnv, url: URL, lockAfterMinutes: number, now = Date.now(),
): Promise<string | null> {
  const s = await readSession(request, env, now);
  if (!s || s.v !== 'v2') return null;
  if (now - s.lastActive < Math.min(IDLE_REFRESH_MS, (lockLimitMinutes(lockAfterMinutes) * 60_000) / 10)) return null;
  return signedCookie(env, url, s.absExp, now, now);
}

/** True only for an unlocked, valid session. */
export async function isAuthenticated(request: Request, env: ConfiguredEnv, lockAfterMinutes = DEFAULT_LOCK_MINUTES, now = Date.now()): Promise<boolean> {
  return (await sessionState(request, env, lockAfterMinutes, now)) === 'ok';
}

export async function checkPassword(env: ConfiguredEnv, password: unknown): Promise<boolean> {
  if (typeof password !== 'string' || !password) return false;
  return safeEqual(env.SESSION_SECRET, password, env.APP_PASSWORD);
}

/** Reject cross-site writes. Browsers send Sec-Fetch-Site; fall back to Origin. */
export function assertSameOrigin(request: Request, url: URL, devOrigin?: string): void {
  if (['GET', 'HEAD', 'OPTIONS'].includes(request.method)) return;
  const origin = request.headers.get('origin');
  if (origin && devOrigin && origin === devOrigin) return; // `npm run dev`: Next.js proxies /api to the Worker
  const site = request.headers.get('sec-fetch-site');
  if (site && !['same-origin', 'none'].includes(site)) throw new HttpError(403, 'Cross-site request blocked');
  if (origin && origin !== url.origin) throw new HttpError(403, 'Cross-origin request blocked');
}

export async function sha256Hex(text: string): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', enc.encode(text));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function randomToken(bytes = 32): string {
  return b64url(crypto.getRandomValues(new Uint8Array(bytes)));
}

/**
 * Siri / Shortcuts: `Authorization: Bearer <key>`. Only the key's SHA-256 is stored; revoked keys fail.
 * Returns the key id, or null. Accepted only on /api/siri/* (see worker/index.ts).
 */
export async function authenticateBearer(request: Request, env: Env): Promise<string | null> {
  const m = /^Bearer\s+([A-Za-z0-9_-]{20,200})$/.exec((request.headers.get('authorization') || '').trim());
  if (!m) return null;
  const row = await first<{ id: string }>(env, 'SELECT id FROM api_tokens WHERE token_hash = ? AND revoked_at IS NULL', await sha256Hex(m[1]!));
  if (!row) return null;
  await run(env, 'UPDATE api_tokens SET last_used_at = ? WHERE id = ?', nowIso(), row.id);
  return row.id;
}
