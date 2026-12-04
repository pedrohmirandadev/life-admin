// Siri / Shortcuts: key management (cookie-auth, /api/shortcuts/*) and the speech-friendly
// endpoints the Shortcut calls (bearer key, /api/siri/*; the bearer check lives in worker/index.ts).
// Keys: only the SHA-256 is stored. Nothing here logs keys, amounts or text.

import { json, readJson, str, HttpError, badRequest, notFound } from '../core/http.ts';
import { all, first, run, changes, newId, nowIso } from '../core/db.ts';
import { randomToken, sha256Hex } from '../core/auth.ts';
import { todayIn, addDays } from '../core/dates.ts';
import * as finance from '../modules/finance.ts';
import { parseExpenseText, parseReminderText, parseWalletAmount, walletAccount, cleanWalletText } from './shortcuts-parse.ts';
import { categoryLabel } from '../modules/finance-insights.ts';
import { allowanceFor, mondayOf } from '../modules/review-allowance.ts';
import { tr } from '../core/i18n.ts';
import type { Router, Ctx } from '../core/router.ts';
import type { Env } from '../env.ts';
import type { ApiToken, Forecast, GoalWithPlan, Settings, ShortcutReply, AgendaItem } from '../../shared/types.ts';

export const MAX_ACTIVE_KEYS = 10;

/** Speech money: pt-BR (settings) format, no cents when the amount is whole. */
export function speakMoney(minor: number, settings: Settings): string {
  const whole = minor % 100 === 0;
  return new Intl.NumberFormat(settings.locale, {
    style: 'currency', currency: settings.currency,
    minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: whole ? 0 : 2,
  }).format(minor / 100).replace(/[  ]/g, ' ');
}

const reply = (speech: string, ok = true, data?: Record<string, unknown>, status = 200): Response => {
  const body: ShortcutReply = data ? { ok, speech, data } : { ok, speech };
  return json(body, status);
};

/** Read `{text}` from a Siri request; a bad body still gets a spoken answer. */
async function readText(request: Request, max = 300): Promise<string | Response> {
  try {
    const b = await readJson(request, 10_000);
    const t = typeof b.text === 'string' ? b.text.trim() : '';
    if (!t) return reply('I did not catch that. Please try again.', false, undefined, 400);
    if (t.length > max) return reply('That was too long. Please say it shorter.', false, undefined, 400);
    return t;
  } catch (e) {
    if (e instanceof HttpError) return reply('I could not read that request. Check the Shortcut sends JSON with a text field.', false, undefined, e.status);
    throw e;
  }
}

let theRouter: Router | null = null;

/** Call an existing route in-process (no network, no cookie): reuses its validation. */
async function internal(ctx: Ctx, method: 'GET' | 'POST', path: string, body?: object): Promise<{ status: number; data: Record<string, unknown> }> {
  const m = theRouter?.match(method, path.split('?')[0]!);
  if (!m || 'methodNotAllowed' in m) throw new Error('internal route missing');
  const url = new URL(path, ctx.url.origin);
  const init: RequestInit = { method };
  if (body) {
    init.body = JSON.stringify(body);
    init.headers = { 'content-type': 'application/json' };
  }
  try {
    const res = await m.handler({ ...ctx, request: new Request(url, init), url, params: m.params });
    return { status: res.status, data: (await res.json()) as Record<string, unknown> };
  } catch (e) {
    if (e instanceof HttpError) return { status: e.status, data: { error: e.message } };
    throw e;
  }
}

const monthStart = (today: string): string => `${today.slice(0, 7)}-01`;

// ---- handlers
async function expense(ctx: Ctx): Promise<Response> {
  const text = await readText(ctx.request);
  if (text instanceof Response) return text;
  const { env, settings } = ctx;
  let p;
  try { p = parseExpenseText(text); } catch (e) { return reply((e as Error).message, false); }

  const acct = await first<{ id: string }>(env, 'SELECT id FROM accounts WHERE id = ? AND archived = 0', p.accountId);
  if (!acct) {
    return reply(p.accountId === 'acc_card' ? "I don't have a card account in Life Admin." : "I don't have a main account in Life Admin.", false);
  }
  const categoryId = await finance.guessCategory(env, p.payee, -p.amountMinor);
  const tx = await finance.insertTransaction(env, settings, {
    date: todayIn(settings.timezone), amountMinor: -p.amountMinor, categoryId, payee: p.payee || null, note: 'Siri',
    accountId: p.accountId,
  });

  // The row is saved: nothing below may fail the reply (a retry would duplicate the expense).
  let catName = 'Other';
  try {
    catName = (await first<{ name: string }>(env, 'SELECT name FROM categories WHERE id = ?', categoryId))?.name ?? 'Other';
  } catch { /* keep the fallback */ }
  let speech = `Saved ${speakMoney(p.amountMinor, settings)} for ${catName}.`;
  const data: Record<string, unknown> = { transaction_id: tx.id, amount_minor: -p.amountMinor, category_id: categoryId, account_id: p.accountId };
  try {
    const month = todayIn(settings.timezone).slice(0, 7);
    const b = (await finance.budgetStatuses(env, settings, month)).find((s) => s.category_id === categoryId);
    if (b) {
      data.budget_remaining_minor = b.remaining_minor;
      speech += b.remaining_minor >= 0
        ? ` ${speakMoney(b.remaining_minor, settings)} left in ${catName} this month.`
        : ` You are ${speakMoney(-b.remaining_minor, settings)} over your ${catName} budget.`;
    }
  } catch { /* the expense is saved; the budget sentence is optional */ }
  return reply(speech, true, data);
}

const WALLET_DEDUPE_SECONDS = 180;

/** Apple Pay → Shortcuts "Transaction" automation: structured fields (amount, merchant, card, account). */
async function wallet(ctx: Ctx): Promise<Response> {
  const { env, settings } = ctx;
  const say = (key: string): Response => reply(tr(settings, `calendar.wallet.${key}`), false);
  let b: Record<string, unknown>;
  try { b = await readJson(ctx.request, 10_000); } catch (e) {
    if (e instanceof HttpError) return say('bad_request');
    throw e;
  }
  const amt = parseWalletAmount(b.amount);
  if (!amt.ok) return say(({ missing: 'missing_amount', invalid: 'invalid_amount', zero: 'zero_amount', foreign: 'foreign' } as const)[amt.reason]);
  const accountId = walletAccount(b.account);
  if (!accountId) return say('bad_account');
  const acct = await first<{ id: string }>(env, 'SELECT id FROM accounts WHERE id = ? AND archived = 0', accountId);
  if (!acct) return say('no_account');

  const payee = cleanWalletText(b.merchant, 120);
  const card = cleanWalletText(b.card, 60);
  const minor = amt.minor;
  const since = new Date(Date.now() - WALLET_DEDUPE_SECONDS * 1000).toISOString();
  const today = todayIn(settings.timezone);
  type Hit = { id: string; category_id: string };
  // Retries that cross a slot boundary: same account/amount/payee within the window (date bound uses the (account_id, date) index).
  let dup: Hit | null = await first<Hit>(env,
    `SELECT id, category_id FROM transactions
      WHERE account_id = ? AND date >= ? AND amount_minor = ? AND COALESCE(payee, '') = ? AND note LIKE 'Apple Pay%'
        AND deleted_at IS NULL AND created_at >= ? ORDER BY created_at DESC LIMIT 1`,
    accountId, addDays(today, -1), -minor, payee ?? '', since);

  let id: string, categoryId: string;
  if (dup) {
    id = dup.id; categoryId = dup.category_id;
  } else {
    categoryId = await finance.guessCategory(env, payee ?? '', -minor);
    // Overlapping firings: linked_ref is UNIQUE, so only one insert per (account, amount, payee, 180 s slot) wins.
    const slot = Math.floor(Date.now() / (WALLET_DEDUPE_SECONDS * 1000));
    const linkedRef = `applepay:${accountId}:${minor}:${await sha256Hex(payee ?? '')}:${slot}`;
    try {
      const tx = await finance.insertTransaction(env, settings, {
        date: today, amountMinor: -minor, categoryId, payee, note: card ? `Apple Pay · ${card}` : 'Apple Pay', accountId, linkedRef,
      });
      id = tx.id;
    } catch (e) {
      const winner = await first<Hit>(env, 'SELECT id, category_id FROM transactions WHERE linked_ref = ?', linkedRef);
      if (!winner) throw e;
      dup = winner; id = winner.id; categoryId = winner.category_id;
    }
  }

  // The row is saved: nothing below may fail the reply (a retry would only hit the dedupe window).
  let catName = 'Other';
  try { catName = (await first<{ name: string }>(env, 'SELECT name FROM categories WHERE id = ?', categoryId))?.name ?? 'Other'; } catch { /* fallback */ }
  const category = categoryLabel(settings, categoryId, catName);
  const vars = { amount: speakMoney(minor, settings), category };
  const data: Record<string, unknown> = { transaction_id: id, amount_minor: -minor, category_id: categoryId, account_id: accountId, duplicate: !!dup };
  // A duplicate never says "saved" (a genuine second identical purchase must not vanish silently) and has no allowance line.
  if (dup) return reply(tr(settings, 'calendar.wallet.duplicate', vars), true, data);
  let speech = tr(settings, 'calendar.wallet.saved', vars);
  try {
    const a = await allowanceFor(env, settings, mondayOf(todayIn(settings.timezone)));
    if (a.status === 'ok' && a.left_minor !== null) {
      data.left_minor = a.left_minor;
      speech += ' ' + (a.left_minor >= 0
        ? tr(settings, 'calendar.wallet.left', { amount: speakMoney(a.left_minor, settings) })
        : tr(settings, 'calendar.wallet.over', { amount: speakMoney(-a.left_minor, settings) }));
    }
  } catch { /* the allowance sentence is optional */ }
  return reply(speech, true, data);
}

async function summary(ctx: Ctx): Promise<Response> {
  const { env, settings } = ctx;
  const today = todayIn(settings.timezone);
  const month = today.slice(0, 7);
  // Same rule as /api/finance/summary: live expense-kind categories only (no transfers, savings or card payments).
  const row = await first<{ total: number | null }>(env,
    `SELECT SUM(t.amount_minor) AS total FROM transactions t JOIN categories c ON c.id = t.category_id
      WHERE t.deleted_at IS NULL AND c.kind = 'expense' AND substr(t.date, 1, 7) = ?`, month);
  const spent = -(row?.total ?? 0);
  const parts: string[] = [];
  const data: Record<string, unknown> = { spent_minor: spent };

  let budgetTotal = 0;
  try { budgetTotal = (await finance.budgetStatuses(env, settings, month)).reduce((n, s) => n + s.limit_minor, 0); } catch { /* optional */ }
  if (budgetTotal > 0) {
    data.budget_minor = budgetTotal;
    parts.push(`You spent ${speakMoney(spent, settings)} this month, out of a ${speakMoney(budgetTotal, settings)} budget.`);
  } else {
    parts.push(`You spent ${speakMoney(spent, settings)} this month.`);
  }

  try {
    const f: Forecast = await finance.buildForecast(env, settings, 30);
    if (f.days.length > 0) {
      data.lowest_balance_minor = f.lowest.balance_minor;
      parts.push(`Your lowest balance in the next 30 days is ${speakMoney(f.lowest.balance_minor, settings)}.`);
    }
  } catch { /* optional */ }

  let items: AgendaItem[] = [];
  try {
    const agenda = await internal(ctx, 'GET', `/api/agenda?from=${today}&days=60`);
    items = (agenda.data.items as AgendaItem[] | undefined) ?? [];
  } catch { /* the next-bill sentence is optional */ }
  const next = items.filter((i) => i.module === 'finance' && (i.kind === 'bill_due' || i.kind === 'subscription_renewal') && i.date >= today)
    .sort((a, b) => a.date.localeCompare(b.date))[0];
  if (next) {
    data.next_bill = { title: next.title, date: next.date };
    const when = next.date === today ? 'today' : next.date === addDays(today, 1) ? 'tomorrow'
      : new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', timeZone: 'UTC' }).format(new Date(`${next.date}T00:00:00Z`));
    parts.push(`Next bill: ${next.title}, ${when}.`);
  }
  return reply(parts.join(' '), true, data);
}

async function reminder(ctx: Ctx): Promise<Response> {
  const text = await readText(ctx.request);
  if (text instanceof Response) return text;
  const today = todayIn(ctx.settings.timezone);
  let p;
  try { p = parseReminderText(text, today); } catch (e) { return reply((e as Error).message, false); }
  if (!p.title) return reply('What should I remind you about?', false);
  const res = await internal(ctx, 'POST', '/api/reminders', { title: p.title.slice(0, 140), date: p.date });
  if (res.status !== 201) return reply('I could not save that reminder.', false);
  const when = p.date === addDays(today, 1) ? 'tomorrow' : p.date === today ? 'today'
    : new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' }).format(new Date(`${p.date}T00:00:00Z`));
  return reply(`Okay. I will remind you ${when}: ${p.title}.`, true, { date: p.date, title: p.title });
}

async function gift(ctx: Ctx): Promise<Response> {
  const text = await readText(ctx.request);
  if (text instanceof Response) return text;
  const res = await internal(ctx, 'POST', '/api/gifts/ideas', { text });
  const d = res.data;
  if (res.status === 201) {
    const idea = d.idea as { text: string } | undefined;
    const warn = typeof d.warning === 'string' ? ' You already gave something similar before.' : '';
    return reply(`Saved the gift idea: ${idea?.text ?? text}.${warn}`, true, { idea_id: (idea as { id?: string } | undefined)?.id });
  }
  if (res.status === 409 && d.needs_person) {
    return reply(`I don't know anyone called ${String(d.name)} yet. Add them in the app first.`, false);
  }
  if (res.status === 409 && d.needs_choice) {
    const names = (d.candidates as { name: string }[]).map((c) => c.name).join(' or ');
    return reply(`I know more than one ${String(d.name)}: ${names}. Say the full name.`, false);
  }
  if (res.status === 400) return reply('Say it like: Mom, colon, perfume.', false);
  return reply('I could not save that gift idea.', false);
}

async function house(ctx: Ctx): Promise<Response> {
  const res = await internal(ctx, 'GET', '/api/goals');
  const goals = (res.data.goals as GoalWithPlan[] | undefined) ?? [];
  const plan = await first<{ goal_id: string | null }>(ctx.env, "SELECT goal_id FROM house_plan WHERE id = 'main'").catch(() => null);
  const g = (plan?.goal_id ? goals.find((x) => x.id === plan.goal_id) : undefined) ?? goals.find((x) => x.status === 'active') ?? goals[0];
  if (!g) return reply('You have no savings goal yet. Create one in the app.', false);
  const { settings } = ctx;
  const pct = Math.round(g.plan.progress * 100);
  const name = g.name.toLowerCase();
  let speech = `Your ${name} has ${speakMoney(g.plan.balance_now_minor, settings)}, ${pct}% of ${speakMoney(g.target_minor, settings)}.`;
  if (g.plan.status === 'reached') speech += ' You reached it!';
  else if (g.plan.status === 'behind') speech += ` You're behind plan. Aim for ${speakMoney(g.plan.needed_per_month_from_now_minor, settings)} a month from now.`;
  else if (g.plan.status === 'on_track') speech += " You're on track.";
  else speech += ' Your plan has not started yet.';
  return reply(speech, true, { goal_id: g.id, balance_minor: g.plan.balance_now_minor, target_minor: g.target_minor, progress: g.plan.progress, status: g.plan.status });
}

/** Every /api/siri/* failure is still a ShortcutReply, so Siri always has something to say. */
function safe(h: (ctx: Ctx) => Promise<Response>): (ctx: Ctx) => Promise<Response> {
  return async (ctx) => {
    try {
      return await h(ctx);
    } catch (e) {
      console.error('Siri handler failed', ctx.url.pathname);
      return reply('Something went wrong. Please try again in the app.', false, undefined, e instanceof HttpError ? e.status : 500);
    }
  };
}

// ---- keys
async function listKeys(env: Env): Promise<ApiToken[]> {
  return all<ApiToken>(env, 'SELECT id, name, created_at, last_used_at, revoked_at FROM api_tokens WHERE revoked_at IS NULL ORDER BY created_at DESC');
}

export function register(router: Router): void {
  theRouter = router;

  router.get('/api/shortcuts/tokens', async ({ env }) => json({ tokens: await listKeys(env) }));

  router.post('/api/shortcuts/tokens', async ({ request, env }) => {
    const b = await readJson(request, 10_000);
    const name = str(b, 'name', { max: 60 });
    const active = await first<{ n: number }>(env, 'SELECT COUNT(*) AS n FROM api_tokens WHERE revoked_at IS NULL');
    if ((active?.n ?? 0) >= MAX_ACTIVE_KEYS) throw badRequest(`You can have up to ${MAX_ACTIVE_KEYS} active keys. Revoke one first.`);
    const token = randomToken(32);
    const id = newId();
    await run(env, 'INSERT INTO api_tokens (id, name, token_hash, created_at) VALUES (?, ?, ?, ?)', id, name, await sha256Hex(token), nowIso());
    const apiToken = (await first<ApiToken>(env, 'SELECT id, name, created_at, last_used_at, revoked_at FROM api_tokens WHERE id = ?', id))!;
    return json({ token, api_token: apiToken }, 201);
  });

  router.delete('/api/shortcuts/tokens/:id', async ({ env, params }) => {
    const r = await run(env, 'UPDATE api_tokens SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL', nowIso(), params.id);
    if (!changes(r)) throw notFound('Key not found');
    return json({ ok: true });
  });

  router.post('/api/siri/expense', safe(expense));
  router.post('/api/siri/wallet', safe(wallet));
  router.get('/api/siri/summary', safe(summary));
  router.post('/api/siri/reminder', safe(reminder));
  router.post('/api/siri/gift', safe(gift));
  router.get('/api/siri/house', safe(house));
}
