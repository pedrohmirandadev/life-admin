// Cloudflare Worker entry: JSON API under /api, private calendar feed under /calendar,
// everything else is the Next.js static export in ./out (served by the ASSETS binding).

import { Router } from './core/router.ts';
import { HttpError, json, readJson, str, bool, badRequest, withSecurityHeaders } from './core/http.ts';
import {
  assertConfigured, isAuthenticated, checkPassword, createSessionCookie, clearSessionCookie, assertSameOrigin,
} from './core/auth.ts';
import { getSettings, setSetting } from './core/db.ts';
import { isValidTimeZone } from './core/dates.ts';
import { CURRENCY_RE } from './core/money.ts';
import type { TimedItemProvider } from './core/timed-items.ts';
import * as finance from './modules/finance.ts';
import * as goals from './modules/goals.ts';
import * as vault from './modules/vault.ts';
import * as reminders from './modules/reminders.ts';
import * as gifts from './modules/gifts.ts';
import * as calendar from './integrations/calendar.ts';
import type { Env } from './env.ts';

/** Every module that has dates. Add a provider here and it shows up in the agenda and Apple Calendar. */
export const providers: TimedItemProvider[] = [finance.provider, goals.provider, vault.provider, reminders.provider, gifts.provider];

export const LOCALES = ['pt-BR', 'en-US', 'en-GB', 'es-ES', 'pt-PT'] as const;

function buildRouter(): Router {
  const r = new Router();

  r.get('/api/settings', async ({ settings }) => json({ settings }));
  r.put('/api/settings', async ({ request, env }) => {
    const b = await readJson(request);
    if ('currency' in b) {
      const c = str(b, 'currency', { max: 3 });
      if (!CURRENCY_RE.test(c)) throw badRequest('currency must be an ISO 4217 code like BRL');
      await setSetting(env, 'currency', c);
    }
    if ('locale' in b) {
      const l = str(b, 'locale', { max: 10 });
      if (!(LOCALES as readonly string[]).includes(l)) throw badRequest(`locale must be one of ${LOCALES.join(', ')}`);
      await setSetting(env, 'locale', l);
    }
    if ('timezone' in b) {
      const tz = str(b, 'timezone', { max: 64 });
      if (!isValidTimeZone(tz)) throw badRequest('timezone must be an IANA zone like America/Sao_Paulo');
      await setSetting(env, 'timezone', tz);
    }
    if ('privacyMode' in b) await setSetting(env, 'privacyMode', bool(b, 'privacyMode'));
    if ('monthlyIncomeMinor' in b) {
      const v = b.monthlyIncomeMinor;
      if (v !== null && (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0)) {
        throw badRequest('monthlyIncomeMinor must be a whole number of minor units');
      }
      await setSetting(env, 'monthlyIncomeMinor', v);
    }
    return json({ settings: await getSettings(env) });
  });

  finance.register(r);
  goals.register(r);
  vault.register(r);
  reminders.register(r, providers);
  gifts.register(r);
  calendar.register(r);
  return r;
}

const router = buildRouter();

async function handleApi(request: Request, env: Env, url: URL): Promise<Response> {
  assertConfigured(env);
  assertSameOrigin(request, url, env.DEV_ALLOWED_ORIGIN);

  if (url.pathname === '/api/session') {
    return json({ authenticated: await isAuthenticated(request, env) });
  }
  if (url.pathname === '/api/login' && request.method === 'POST') {
    const b = await readJson(request, 10_000);
    if (!(await checkPassword(env, b.password))) {
      await new Promise((res) => setTimeout(res, 400)); // slow down guessing
      throw new HttpError(401, 'Wrong password');
    }
    return json({ ok: true }, 200, { 'set-cookie': await createSessionCookie(env, url) });
  }
  if (url.pathname === '/api/logout' && request.method === 'POST') {
    return json({ ok: true }, 200, { 'set-cookie': clearSessionCookie(url) });
  }

  if (!(await isAuthenticated(request, env))) throw new HttpError(401, 'Please log in');

  const m = router.match(request.method, url.pathname);
  if (!m) throw new HttpError(404, 'Unknown API route');
  if ('methodNotAllowed' in m) throw new HttpError(405, 'Method not allowed');
  const settings = await getSettings(env);
  return m.handler({ request, env, url, params: m.params, settings });
}

export async function handle(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  try {
    if (url.pathname.startsWith('/api/')) return await handleApi(request, env, url);

    const feed = /^\/calendar\/([^/]+)\.ics$/.exec(url.pathname);
    if (feed && request.method === 'GET') {
      return await calendar.serveFeed(env, await getSettings(env), feed[1]!, providers);
    }

    if (env.ASSETS) return withSecurityHeaders(await env.ASSETS.fetch(request));
    return new Response('Not found', { status: 404 });
  } catch (err) {
    if (err instanceof HttpError) return json({ error: err.message, details: err.details }, err.status);
    console.error('Unhandled error', err instanceof Error ? err.message : 'unknown');
    return json({ error: 'Something went wrong on the server' }, 500);
  }
}

export default {
  fetch: (request: Request, env: Env): Promise<Response> => handle(request, env),
};
