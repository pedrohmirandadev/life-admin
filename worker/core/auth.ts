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

export async function createSessionCookie(env: ConfiguredEnv, url: URL, now = Date.now()): Promise<string> {
  const exp = now + SESSION_DAYS * 86400000;
  const payload = `v1.${exp}`;
  const sig = await hmac(env.SESSION_SECRET, payload);
  const secure = url.protocol === 'https:' ? '; Secure' : '';
  return `${COOKIE}=${payload}.${sig}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_DAYS * 86400}${secure}`;
}

export function clearSessionCookie(url: URL): string {
  const secure = url.protocol === 'https:' ? '; Secure' : '';
  return `${COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${secure}`;
}

function readCookie(request: Request, name: string): string | null {
  const header = request.headers.get('cookie') || '';
  for (const part of header.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return v.join('=');
  }
  return null;
}

export async function isAuthenticated(request: Request, env: ConfiguredEnv, now = Date.now()): Promise<boolean> {
  const raw = readCookie(request, COOKIE);
  if (!raw) return false;
  const parts = raw.split('.');
  if (parts.length !== 3 || parts[0] !== 'v1') return false;
  const exp = Number(parts[1]);
  if (!Number.isFinite(exp) || exp < now) return false;
  const expected = await hmac(env.SESSION_SECRET, `v1.${parts[1]}`);
  return safeEqual(env.SESSION_SECRET, expected, parts[2] ?? '');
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
