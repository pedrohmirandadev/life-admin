// Face ID passkeys: registration (session required) and login (public). The server stores only
// public keys; the vault can never be opened with them (that happens in the browser via PRF).
// Nothing here logs credential material.

import { tr } from '../core/i18n.ts';
import { json, readJson, str, bool, badRequest, notFound, HttpError, type Body } from '../core/http.ts';
import { all, first, run, changes, newId, nowIso } from '../core/db.ts';
import { assertConfigured, createSessionCookie, sessionState } from '../core/auth.ts';
import type { Router, Handler } from '../core/router.ts';
import type { Env } from '../env.ts';
import type { PasskeyInfo } from '../../shared/types.ts';
import { b64urlDecode, b64urlEncode, verifyAssertion, verifyRegistration } from './webauthn.ts';

const CHALLENGE_TTL_MS = 5 * 60_000;
const FAIL_DELAY_MS = 400;
const MARKER_GRACE_MS = 120_000;
const userId = async (): Promise<string> =>
  b64urlEncode(await crypto.subtle.digest('SHA-256', new TextEncoder().encode('life-admin-single-user')));

interface PasskeyRow {
  id: string; credential_id: string; public_key_jwk: string; alg: number; sign_count: number;
  label: string; prf_enabled: number; created_at: string; last_used_at: string | null;
}

// credential_id is public (not a secret); it lets the Security and Vault screens match vault Face ID entries.
const info = (r: PasskeyRow): PasskeyInfo => ({
  credential_id: r.credential_id,
  id: r.id, label: r.label, prf_enabled: r.prf_enabled === 1, created_at: r.created_at, last_used_at: r.last_used_at,
});

const origins = (env: Env, url: URL): string[] => [url.origin, env.DEV_ALLOWED_ORIGIN].filter((o): o is string => !!o);

async function newChallenge(env: Env, purpose: 'register'): Promise<{ id: string; challenge: string }> {
  await run(env, 'DELETE FROM webauthn_challenges WHERE expires_at < ?', Date.now());
  const id = newId();
  const challenge = b64urlEncode(crypto.getRandomValues(new Uint8Array(32)));
  await run(env, 'INSERT INTO webauthn_challenges (id, challenge, purpose, expires_at) VALUES (?, ?, ?, ?)', id, challenge, purpose, Date.now() + CHALLENGE_TTL_MS);
  return { id, challenge };
}

/** Registration challenges (session required): single use, the row is deleted whether or not the caller then succeeds. */
async function consumeChallenge(env: Env, id: unknown, purpose: 'register'): Promise<string | null> {
  if (typeof id !== 'string' || id.length > 64) return null;
  const row = await first<{ challenge: string; expires_at: number }>(env,
    'DELETE FROM webauthn_challenges WHERE id = ? AND purpose = ? RETURNING challenge, expires_at', id, purpose);
  if (!row || row.expires_at < Date.now()) return null;
  return row.challenge;
}

// ---- login challenges are stateless: the public options endpoint writes nothing to D1 -------------
// challenge_id = base64url("<challenge>.<expiresAtMs>") + "." + base64url(HMAC-SHA256(SESSION_SECRET, "webauthn-login:" + payload))
const LOGIN_TAG = 'webauthn-login:';

async function loginMac(env: Env, payload: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(env.SESSION_SECRET ?? ''), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return b64urlEncode(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(LOGIN_TAG + payload)));
}

async function issueLoginChallenge(env: Env): Promise<{ id: string; challenge: string }> {
  const challenge = b64urlEncode(crypto.getRandomValues(new Uint8Array(32)));
  const payload = `${challenge}.${Date.now() + CHALLENGE_TTL_MS}`;
  return { id: `${b64urlEncode(new TextEncoder().encode(payload))}.${await loginMac(env, payload)}`, challenge };
}

/** The challenge inside a valid, unexpired token; null otherwise. Constant-time MAC compare. */
async function openLoginChallenge(env: Env, token: unknown): Promise<{ challenge: string; expiresAt: number } | null> {
  if (typeof token !== 'string' || token.length > 300) return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  let payload: string;
  try { payload = new TextDecoder().decode(b64urlDecode(parts[0]!)); } catch { return null; }
  const expected = new TextEncoder().encode(await loginMac(env, payload)), given = new TextEncoder().encode(parts[1]!);
  let diff = expected.length ^ given.length;
  for (let i = 0; i < Math.min(expected.length, given.length); i++) diff |= expected[i]! ^ given[i]!;
  if (diff !== 0) return null;
  const dot = payload.lastIndexOf('.');
  const expiresAt = Number(payload.slice(dot + 1));
  if (dot < 1 || !Number.isSafeInteger(expiresAt) || expiresAt < Date.now() || expiresAt - Date.now() > CHALLENGE_TTL_MS + 60_000) return null;
  return { challenge: payload.slice(0, dot), expiresAt };
}

/** Single use, enforced only after the assertion verified, so unauthenticated callers can never cause writes. */
async function markLoginChallengeUsed(env: Env, challenge: string, expiresAt: number): Promise<boolean> {
  await run(env, "DELETE FROM webauthn_challenges WHERE purpose = 'login_used' AND expires_at < ?", Date.now());
  const r = await run(env, "INSERT INTO webauthn_challenges (id, challenge, purpose, expires_at) VALUES (?, ?, 'login_used', ?) ON CONFLICT(id) DO NOTHING",
    `used:${challenge}`, challenge, expiresAt + MARKER_GRACE_MS);
  // The marker outlives the token by more than any accept tolerance or request time, so a purge can never
  // free a still-acceptable token. Re-check the window after the write: a token that expired in flight is refused.
  return changes(r) === 1 && Date.now() <= expiresAt;
}

function credentialResponse(b: Body): { id: string; response: Record<string, string> } {
  const c = b.credential;
  if (!c || typeof c !== 'object' || Array.isArray(c)) throw badRequest('credential is required');
  const { id, response } = c as { id?: unknown; response?: unknown };
  if (typeof id !== 'string' || id.length > 1400 || !response || typeof response !== 'object') throw badRequest('credential is malformed');
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(response)) {
    if (typeof v !== 'string' || v.length > 20_000) throw badRequest('credential is malformed');
    out[k] = v;
  }
  return { id, response: out };
}

/** Defence in depth: the app wires these behind the session check, but a wiring slip must not expose them. */
const withSession = (h: Handler): Handler => async (ctx) => {
  assertConfigured(ctx.env);
  const state = await sessionState(ctx.request, ctx.env, ctx.settings.lockAfterMinutes);
  if (state === 'locked') return json({ error: 'Locked', locked: true }, 401);
  if (state !== 'ok') throw new HttpError(401, 'Please log in');
  return h(ctx);
};

export function register(router: Router): void {
  router.post('/api/passkeys/register/options', withSession(async ({ env, url }) => {
    const existing = await all<{ credential_id: string }>(env, 'SELECT credential_id FROM passkeys');
    const { id, challenge } = await newChallenge(env, 'register');
    return json({
      challenge_id: id,
      options: {
        challenge,
        rp: { id: url.hostname, name: 'Life Admin' },
        user: { id: await userId(), name: 'Life Admin', displayName: 'Life Admin' },
        pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
        authenticatorSelection: { residentKey: 'required', requireResidentKey: true, userVerification: 'required' },
        attestation: 'none',
        timeout: 60_000,
        excludeCredentials: existing.map((e) => ({ type: 'public-key', id: e.credential_id })),
        extensions: { prf: {} },
      },
    });
  }));

  router.post('/api/passkeys/register/verify', withSession(async ({ request, env, url, settings }) => {
    const b = await readJson(request, 50_000);
    const label = str(b, 'label', { required: false, max: 60 }) || 'Face ID passkey';
    const prf = bool(b, 'prf_enabled');
    const { id: credId, response } = credentialResponse(b);
    const challenge = await consumeChallenge(env, b.challenge_id, 'register');
    if (!challenge) throw badRequest(tr(settings, 'vault.pk.expired'));
    let v;
    try {
      v = await verifyRegistration({
        attestationObject: response.attestationObject ?? '', clientDataJSON: response.clientDataJSON ?? '',
        expectedChallenge: challenge, expectedOrigins: origins(env, url), rpId: url.hostname,
      });
    } catch (e) {
      throw badRequest(tr(settings, 'vault.pk.failed', { detail: e instanceof Error ? e.message : 'invalid response' }));
    }
    if (v.credentialId !== credId) throw badRequest(tr(settings, 'vault.pk.failed', { detail: 'credential mismatch' }));
    if (await first(env, 'SELECT id FROM passkeys WHERE credential_id = ?', v.credentialId)) throw new HttpError(409, tr(settings, 'vault.pk.duplicate'));
    const row: PasskeyRow = {
      id: newId(), credential_id: v.credentialId, public_key_jwk: JSON.stringify(v.jwk), alg: v.alg, sign_count: v.signCount,
      label, prf_enabled: prf ? 1 : 0, created_at: nowIso(), last_used_at: null,
    };
    await run(env, `INSERT INTO passkeys (id, credential_id, public_key_jwk, alg, sign_count, label, prf_enabled, created_at, last_used_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
      row.id, row.credential_id, row.public_key_jwk, row.alg, row.sign_count, row.label, row.prf_enabled, row.created_at);
    return json({ passkey: info(row) }, 201);
  }));

  router.get('/api/passkeys', withSession(async ({ env }) => {
    const rows = await all<PasskeyRow>(env, 'SELECT * FROM passkeys ORDER BY created_at');
    return json({ passkeys: rows.map(info) });
  }));

  router.put('/api/passkeys/:id', withSession(async ({ request, env, params }) => {
    const b = await readJson(request, 5_000);
    const label = str(b, 'label', { max: 60 });
    const row = await first<PasskeyRow>(env, 'SELECT * FROM passkeys WHERE id = ?', params.id);
    if (!row) throw notFound('Passkey not found');
    await run(env, 'UPDATE passkeys SET label = ? WHERE id = ?', label, row.id);
    return json({ passkey: info({ ...row, label }) });
  }));

  router.delete('/api/passkeys/:id', withSession(async ({ env, params }) => {
    const row = await first<PasskeyRow>(env, 'SELECT * FROM passkeys WHERE id = ?', params.id);
    if (!row) throw notFound('Passkey not found');
    await run(env, 'DELETE FROM vault_meta WHERE key = ?', `prf:${row.credential_id}`);
    await run(env, 'DELETE FROM passkeys WHERE id = ?', row.id);
    return json({ ok: true });
  }));
}

const failed = async (): Promise<Response> => {
  await new Promise((res) => setTimeout(res, FAIL_DELAY_MS)); // slow down guessing
  return json({ error: 'Face ID sign-in failed' }, 401);
};

/** Public login routes (called before the session check). Returns null for any other path. */
export async function handlePublic(request: Request, env: Env, url: URL): Promise<Response | null> {
  if (request.method !== 'POST') return null;
  if (url.pathname !== '/api/login/passkey/options' && url.pathname !== '/api/login/passkey/verify') return null;
  assertConfigured(env);

  if (url.pathname === '/api/login/passkey/options') {
    const { id, challenge } = await issueLoginChallenge(env);
    return json({ challenge_id: id, options: { challenge, rpId: url.hostname, userVerification: 'required', timeout: 60_000 } });
  }

  try {
    const b = await readJson(request, 50_000);
    const { id: credId, response } = credentialResponse(b);
    const opened = await openLoginChallenge(env, b.challenge_id);
    if (!opened) return await failed();
    const row = await first<PasskeyRow>(env, 'SELECT * FROM passkeys WHERE credential_id = ?', credId);
    if (!row) return await failed();
    b64urlDecode(credId);
    const v = await verifyAssertion({
      authenticatorData: response.authenticatorData ?? '', clientDataJSON: response.clientDataJSON ?? '', signature: response.signature ?? '',
      expectedChallenge: opened.challenge, expectedOrigins: origins(env, url), rpId: url.hostname,
      jwk: JSON.parse(row.public_key_jwk) as JsonWebKey, alg: row.alg as -7 | -257, storedSignCount: row.sign_count,
    });
    if (!(await markLoginChallengeUsed(env, opened.challenge, opened.expiresAt))) return await failed(); // replay
    // Keep the highest counter seen (some authenticators report 0 forever).
    await run(env, 'UPDATE passkeys SET sign_count = ?, last_used_at = ? WHERE id = ?', Math.max(v.signCount, row.sign_count), nowIso(), row.id);
    return json({ ok: true }, 200, { 'set-cookie': await createSessionCookie(env, url) });
  } catch (e) {
    if (e instanceof HttpError && e.status >= 500) throw e;
    return failed();
  }
}
