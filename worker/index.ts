// Cloudflare Worker entry: JSON API under /api, private calendar feed under /calendar,
// everything else is the Next.js static export in ./out (served by the ASSETS binding).

import { Router } from './core/router.ts';
import { HttpError, json, readJson, str, bool, int, badRequest, withSecurityHeaders } from './core/http.ts';
import {
  assertConfigured, sessionState, refreshSessionCookie, checkPassword, createSessionCookie, clearSessionCookie, assertSameOrigin,
  authenticateBearer,
} from './core/auth.ts';
import { getSettings, setSetting } from './core/db.ts';
import { isValidTimeZone } from './core/dates.ts';
import { CURRENCY_RE } from './core/money.ts';
import type { TimedItemProvider } from './core/timed-items.ts';
import * as nudges from './core/nudges.ts';
import type { NudgeProvider } from './core/nudges.ts';
import * as finance from './modules/finance.ts';
import * as goals from './modules/goals.ts';
import * as vault from './modules/vault.ts';
import * as reminders from './modules/reminders.ts';
import * as gifts from './modules/gifts.ts';
import * as house from './modules/house.ts';
import * as upkeep from './modules/upkeep.ts';
import * as watchlist from './modules/watchlist.ts';
import * as review from './modules/review.ts';
import * as listings from './modules/listings.ts';
import * as calendar from './integrations/calendar.ts';
import * as bcb from './integrations/bcb.ts';
import * as push from './integrations/push.ts';
import * as shortcuts from './integrations/shortcuts.ts';
import * as passkeys from './integrations/passkeys.ts';
import type { Env, ExecutionContext, ScheduledController } from './env.ts';
import type { Settings } from '../shared/types.ts';

/** Every module that has dates. Add a provider here and it shows up in the agenda and Apple Calendar. */
export const providers: TimedItemProvider[] = [
  finance.provider, goals.provider, vault.provider, reminders.provider, gifts.provider, upkeep.provider, listings.provider,
];

/** Every module that has nudges. They show on Home and, when push-worthy, as notifications. */
export const nudgeProviders: NudgeProvider[] = [finance.nudgeProvider, house.nudgeProvider, upkeep.nudgeProvider, review.nudgeProvider];

export const LOCALES = ['pt-BR', 'en-US', 'en-GB', 'es-ES', 'pt-PT'] as const;
export const UI_LANGUAGES = ['en', 'pt-BR'] as const satisfies readonly Settings['uiLanguage'][];

function buildRouter(): Router {
  const r = new Router();

  r.get('/api/settings', async ({ settings }) => json({ settings }));
  r.put('/api/settings', async ({ request, env }) => {
    const b = await readJson(request);
    // Validate everything first, then write: one bad field rejects the whole request and saves nothing.
    const updates: [keyof Settings, unknown][] = [];
    if ('currency' in b) {
      const c = str(b, 'currency', { max: 3 });
      if (!CURRENCY_RE.test(c)) throw badRequest('currency must be an ISO 4217 code like BRL');
      updates.push(['currency', c]);
    }
    if ('locale' in b) {
      const l = str(b, 'locale', { max: 10 });
      if (!(LOCALES as readonly string[]).includes(l)) throw badRequest(`locale must be one of ${LOCALES.join(', ')}`);
      updates.push(['locale', l]);
    }
    if ('timezone' in b) {
      const tz = str(b, 'timezone', { max: 64 });
      if (!isValidTimeZone(tz)) throw badRequest('timezone must be an IANA zone like America/Sao_Paulo');
      updates.push(['timezone', tz]);
    }
    if ('privacyMode' in b) updates.push(['privacyMode', bool(b, 'privacyMode')]);
    if ('monthlyIncomeMinor' in b) {
      const v = b.monthlyIncomeMinor;
      if (v !== null && (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0)) {
        throw badRequest('monthlyIncomeMinor must be a whole number of minor units');
      }
      updates.push(['monthlyIncomeMinor', v]);
    }
    if ('lockAfterMinutes' in b) updates.push(['lockAfterMinutes', int(b, 'lockAfterMinutes', { min: 1, max: 60 })]);
    // v4
    if ('uiLanguage' in b) {
      if (!(UI_LANGUAGES as readonly unknown[]).includes(b.uiLanguage)) throw badRequest(`uiLanguage must be one of ${UI_LANGUAGES.join(', ')}`);
      updates.push(['uiLanguage', b.uiLanguage]);
    }
    if ('allowanceCushionMinor' in b) {
      const v = b.allowanceCushionMinor;
      if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0) {
        throw badRequest('allowanceCushionMinor must be a whole number of minor units (0 or more)');
      }
      updates.push(['allowanceCushionMinor', v]);
    }
    if ('reviewHour' in b) updates.push(['reviewHour', int(b, 'reviewHour', { min: 0, max: 23 })]);
    if ('showAllowanceOnHome' in b) {
      if (typeof b.showAllowanceOnHome !== 'boolean') throw badRequest('showAllowanceOnHome must be true or false');
      updates.push(['showAllowanceOnHome', b.showAllowanceOnHome]);
    }
    for (const [k, v] of updates) await setSetting(env, k, v);
    return json({ settings: await getSettings(env) });
  });

  finance.register(r);
  goals.register(r);
  vault.register(r);
  reminders.register(r, providers);
  gifts.register(r);
  calendar.register(r);
  house.register(r);
  nudges.register(r, nudgeProviders);
  push.register(r);
  shortcuts.register(r);
  upkeep.register(r, providers);
  watchlist.register(r);
  listings.register(r);
  passkeys.register(r);
  // Behind the unlocked cookie session like every route above (handleApi); bearer keys only open /api/siri/*.
  review.register(r, providers);

  // Run the hourly jobs now (handy in local dev, where there is no Cron Trigger).
  r.post('/api/system/run-jobs', async ({ env }) => json(await runScheduled(env)));
  return r;
}

/**
 * The hourly Cron Trigger: refresh CDI/Selic (daily), send due notifications and refresh stale watchlist
 * streaming providers (each title weekly, a few per run). Each task fails on its own.
 */
export async function runScheduled(env: Env, now: Date = new Date()): Promise<{ rates: unknown; push: unknown; watchlist: unknown }> {
  const settings = await getSettings(env);
  const [rates, sent, watch] = await Promise.allSettled([
    bcb.refreshRatesIfStale(env, now),
    push.dispatchNotifications(env, settings, { providers, nudgeProviders }, now),
    watchlist.refreshStaleProviders(env, now),
  ]);
  const report = (r: PromiseSettledResult<unknown>): unknown => (r.status === 'fulfilled' ? r.value : { error: 'failed' });
  if (rates.status === 'rejected') console.error('Rates refresh failed');
  if (sent.status === 'rejected') console.error('Notification dispatch failed');
  if (watch.status === 'rejected') console.error('Watchlist refresh failed');
  return { rates: report(rates), push: report(sent), watchlist: report(watch) };
}

const router = buildRouter();

async function handleApi(request: Request, env: Env, url: URL): Promise<Response> {
  assertConfigured(env);
  assertSameOrigin(request, url, env.DEV_ALLOWED_ORIGIN);

  if (url.pathname === '/api/session') {
    const settings = await getSettings(env);
    const state = await sessionState(request, env, settings.lockAfterMinutes);
    const refreshed = state === 'ok' ? await refreshSessionCookie(request, env, url, settings.lockAfterMinutes) : null;
    return json({ authenticated: state === 'ok', locked: state === 'locked' }, 200, refreshed ? { 'set-cookie': refreshed } : {});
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
  // Face ID sign-in: only POST /api/login/passkey/{options,verify} are public (null for anything else).
  const publicPasskey = await passkeys.handlePublic(request, env, url);
  if (publicPasskey) return publicPasskey;

  // Siri / Shortcuts: a revocable bearer key opens /api/siri/* and nothing else.
  if (url.pathname.startsWith('/api/siri/')) {
    if (!(await authenticateBearer(request, env))) {
      // A ShortcutReply, so Siri still says something useful.
      const msg = 'Your Shortcuts key is missing or revoked. Create a new one in Life Admin, Siri and Shortcuts.';
      return json({ ok: false, speech: msg, error: msg }, 401);
    }
    return dispatch(request, env, url);
  }

  // Cookie session with idle lock: idle > settings.lockAfterMinutes → 401 { locked: true }.
  const settings = await getSettings(env);
  const state = await sessionState(request, env, settings.lockAfterMinutes);
  if (state === 'locked') return json({ error: 'Locked', locked: true }, 401);
  if (state !== 'ok') throw new HttpError(401, 'Please log in');
  const res = await dispatch(request, env, url, settings);
  const refreshed = await refreshSessionCookie(request, env, url, settings.lockAfterMinutes);
  if (!refreshed) return res;
  const out = new Response(res.body, res); // copy: headers of some responses are immutable
  out.headers.append('set-cookie', refreshed);
  return out;
}

async function dispatch(request: Request, env: Env, url: URL, known?: Settings): Promise<Response> {
  const m = router.match(request.method, url.pathname);
  if (!m) throw new HttpError(404, 'Unknown API route');
  if ('methodNotAllowed' in m) throw new HttpError(405, 'Method not allowed');
  const settings = known ?? await getSettings(env);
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
    // Code deployed before its D1 migrations: say so instead of a generic 500 on every request.
    if (err instanceof Error && /no such (table|column)/i.test(err.message)) {
      console.error('Database schema is behind the code');
      return json({ error: 'The database needs updating. Run: npx wrangler d1 migrations apply life-admin --remote' }, 503);
    }
    console.error('Unhandled error', err instanceof Error ? err.message : 'unknown');
    return json({ error: 'Something went wrong on the server' }, 500);
  }
}

export default {
  fetch: (request: Request, env: Env): Promise<Response> => handle(request, env),
  scheduled: (controller: ScheduledController, env: Env, ctx: ExecutionContext): void => {
    ctx.waitUntil(runScheduled(env, new Date(controller.scheduledTime)));
  },
};
