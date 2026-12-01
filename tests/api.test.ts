// End-to-end API tests: the real Worker handler on an in-memory SQLite D1 and memory R2.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { handle } from '../worker/index.ts';
import { createD1, applyMigrations, createR2 } from '../scripts/shims.ts';
import { buildIcs, foldLine, escapeText } from '../worker/integrations/calendar.ts';
import { createSessionCookie } from '../worker/core/auth.ts';
import { itemUrl, nudgeUrl } from '../worker/integrations/push.ts';
import { nudgeProviders } from '../worker/index.ts';
import { todayIn } from '../worker/core/dates.ts';
import type { Env } from '../worker/env.ts';
import type { AgendaItem, Nudge } from '../shared/types.ts';

const ORIGIN = 'https://life.example.workers.dev';
let env: Env;
let cookie = '';
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

async function call(method: string, path: string, body?: object | Uint8Array, { headers = {} }: { headers?: Record<string, string> } = {}): Promise<{ status: number; data: Json; res: Response }> {
  const init: RequestInit & { headers: Record<string, string> } = { method, headers: { origin: ORIGIN, cookie, ...headers } };
  if (body !== undefined) {
    if (body instanceof Uint8Array) {
      init.body = body as Uint8Array<ArrayBuffer>;
      init.headers['content-type'] = 'application/octet-stream';
    } else {
      init.body = JSON.stringify(body);
      init.headers['content-type'] = 'application/json';
    }
  }
  const res = await handle(new Request(ORIGIN + path, init), env);
  const data: Json = (res.headers.get('content-type') || '').includes('json') ? await res.json() : null;
  return { status: res.status, data, res };
}

async function callRaw(method: string, path: string): Promise<Response> {
  return handle(new Request(ORIGIN + path, { method, headers: { origin: ORIGIN, cookie } }), env);
}

before(async () => {
  const DB = createD1();
  applyMigrations(DB);
  env = { DB, VAULT: createR2(), APP_PASSWORD: 'correct horse battery', SESSION_SECRET: 'x'.repeat(40) };
});

test('auth: API is closed until login; wrong password rejected; cookie is HttpOnly+Secure', async () => {
  assert.equal((await call('GET', '/api/goals')).status, 401);
  assert.equal((await call('POST', '/api/login', { password: 'nope' })).status, 401);
  const ok = await call('POST', '/api/login', { password: 'correct horse battery' });
  assert.equal(ok.status, 200);
  const sc = ok.res.headers.get('set-cookie') ?? '';
  assert.match(sc, /HttpOnly/);
  assert.match(sc, /Secure/);
  assert.match(sc, /SameSite=Strict/);
  cookie = sc.split(';')[0];
  assert.equal((await call('GET', '/api/session')).data.authenticated, true);
});

test('auth: cross-site writes and tampered cookies are blocked', async () => {
  const res = await call('POST', '/api/reminders', { title: 'x', date: '2027-01-01' }, { headers: { origin: 'https://evil.example' } });
  assert.equal(res.status, 403);
  const saved = cookie;
  cookie = saved.slice(0, -2) + 'AA';
  assert.equal((await call('GET', '/api/goals')).status, 401);
  cookie = saved;
});

test('app lock: idle session returns 401 locked, password login reopens it', async () => {
  const saved = cookie;
  const url = new URL(ORIGIN);
  const cfg = env as Env & { APP_PASSWORD: string; SESSION_SECRET: string };

  // Idle for 6 minutes with the default 5-minute limit → locked.
  cookie = (await createSessionCookie(cfg, url, Date.now() - 360_000)).split(';')[0]!;
  const locked = await call('GET', '/api/goals');
  assert.equal(locked.status, 401);
  assert.equal(locked.data.locked, true);
  assert.equal(locked.data.error, 'Locked');
  assert.deepEqual((await call('GET', '/api/session')).data, { authenticated: false, locked: true });

  // No cookie at all → not locked, just logged out.
  cookie = '';
  assert.deepEqual((await call('GET', '/api/session')).data, { authenticated: false, locked: false });
  const out = await call('GET', '/api/goals');
  assert.equal(out.status, 401);
  assert.notEqual(out.data.locked, true);

  // The password reopens it.
  const login = await call('POST', '/api/login', { password: 'correct horse battery' });
  assert.equal(login.status, 200);
  cookie = (login.res.headers.get('set-cookie') ?? '').split(';')[0]!;
  assert.equal((await call('GET', '/api/goals')).status, 200);
  assert.deepEqual((await call('GET', '/api/session')).data, { authenticated: true, locked: false });

  // Activity re-issues the cookie with a fresh lastActive, keeping the absolute expiry.
  const created = Date.now() - 60_000;
  cookie = (await createSessionCookie(cfg, url, created)).split(';')[0]!;
  const active = await call('GET', '/api/goals');
  assert.equal(active.status, 200);
  const sc = active.res.headers.get('set-cookie') ?? '';
  const [ver, abs, last] = sc.split(';')[0]!.split('=')[1]!.split('.');
  assert.equal(ver, 'v2');
  assert.equal(abs, String(created + 30 * 86400000));
  assert.ok(Number(last) >= created + 60_000);
  assert.match(sc, /HttpOnly/);

  // Bearer (Siri) and the calendar feed never use the session.
  cookie = '';
  assert.equal((await call('GET', '/api/siri/summary')).status, 401);
  cookie = saved;
});

test('settings: lockAfterMinutes 0 and 61 rejected, 10 accepted', async () => {
  assert.equal((await call('GET', '/api/settings')).data.settings.lockAfterMinutes, 5);
  for (const bad of [0, 61, 2.5, '10', -1]) {
    const r = await call('PUT', '/api/settings', { lockAfterMinutes: bad });
    assert.equal(r.status, 400, `lockAfterMinutes ${String(bad)} must be rejected`);
  }
  assert.equal((await call('GET', '/api/settings')).data.settings.lockAfterMinutes, 5);
  const ok = await call('PUT', '/api/settings', { lockAfterMinutes: 10 });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.settings.lockAfterMinutes, 10);
  assert.equal((await call('GET', '/api/settings')).data.settings.lockAfterMinutes, 10);
  assert.equal((await call('PUT', '/api/settings', { lockAfterMinutes: 5 })).status, 200);
});

test('settings v4 validation', async () => {
  const s0 = (await call('GET', '/api/settings')).data.settings;
  assert.equal(s0.uiLanguage, 'en');
  assert.equal(s0.allowanceCushionMinor, 0);
  assert.equal(s0.reviewHour, 18);
  assert.equal(s0.showAllowanceOnHome, true);
  const bad: object[] = [
    { uiLanguage: 'fr' }, { uiLanguage: 'pt' }, { uiLanguage: null },
    { reviewHour: 24 }, { reviewHour: -1 }, { reviewHour: 1.5 }, { reviewHour: '18' },
    { allowanceCushionMinor: -1 }, { allowanceCushionMinor: 10.5 }, { allowanceCushionMinor: '100' },
    { showAllowanceOnHome: 'yes' }, { showAllowanceOnHome: 1 },
    // One bad field rejects the whole request: nothing is saved.
    { uiLanguage: 'pt-BR', reviewHour: 24 },
  ];
  for (const b of bad) assert.equal((await call('PUT', '/api/settings', b)).status, 400, `${JSON.stringify(b)} must be rejected`);
  assert.equal((await call('GET', '/api/settings')).data.settings.uiLanguage, 'en', 'a rejected request saves nothing');

  const ok = await call('PUT', '/api/settings', { uiLanguage: 'pt-BR', reviewHour: 0, allowanceCushionMinor: 50000, showAllowanceOnHome: false });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.settings.uiLanguage, 'pt-BR');
  assert.equal(ok.data.settings.reviewHour, 0);
  assert.equal(ok.data.settings.allowanceCushionMinor, 50000);
  assert.equal(ok.data.settings.showAllowanceOnHome, false);
  assert.equal((await call('PUT', '/api/settings', { reviewHour: 23 })).data.settings.reviewHour, 23);
  const back = await call('PUT', '/api/settings', { uiLanguage: 'en', reviewHour: 18, allowanceCushionMinor: 0, showAllowanceOnHome: true });
  assert.equal(back.status, 200);
  assert.equal(back.data.settings.uiLanguage, 'en');
});

test('people kind and species round-trip after migration', async () => {
  const now = new Date().toISOString();
  await env.DB.prepare('INSERT INTO people (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)').bind('mig-person', 'Ana', now, now).run();
  await env.DB.prepare('INSERT INTO people (id, name, kind, species, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
    .bind('mig-pet', 'Thor', 'pet', 'dog', now, now).run();
  const rows = (await env.DB.prepare("SELECT id, kind, species FROM people WHERE id IN ('mig-person', 'mig-pet') ORDER BY id").all()).results ?? [];
  assert.deepEqual(rows.map((r) => ({ ...r })), [
    { id: 'mig-person', kind: 'person', species: null },
    { id: 'mig-pet', kind: 'pet', species: 'dog' },
  ]);
  await assert.rejects(env.DB.prepare('INSERT INTO people (id, name, kind, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
    .bind('mig-bad', 'X', 'cat', now, now).run(), /CHECK/i);
  // review_marks: one mark per (period, key); period is checked.
  await env.DB.prepare('INSERT INTO review_marks (period, key, reviewed_at) VALUES (?, ?, ?)').bind('week', '2026-11-23', now).run();
  await assert.rejects(env.DB.prepare('INSERT INTO review_marks (period, key, reviewed_at) VALUES (?, ?, ?)').bind('week', '2026-11-23', now).run());
  await assert.rejects(env.DB.prepare('INSERT INTO review_marks (period, key, reviewed_at) VALUES (?, ?, ?)').bind('day', 'x', now).run(), /CHECK/i);
  await env.DB.prepare("DELETE FROM review_marks").run();
  await env.DB.prepare("DELETE FROM people WHERE id IN ('mig-person', 'mig-pet')").run();
});

test('goals: house fund plan matches the spreadsheet and re-plans after deposits', async () => {
  const created = await call('POST', '/api/goals', {
    name: 'House fund', target_minor: 10_000_000, start_minor: 5_500_000,
    start_month: '2026-12', target_month: '2027-12', monthly_return: '0.0075', deposit_day: 5, where_kept: 'Nubank CDB',
  });
  assert.equal(created.status, 201);
  const g = created.data.goal;
  assert.equal(g.plan.months, 13);
  assert.equal(g.plan.plan_deposit_minor, 287_443);
  assert.equal(g.plan.rows.at(-1).plan_balance_minor, 10_000_005); // rounding up to the cent overshoots by cents only
  assert.equal(g.plan.status, 'not_started');

  // Save less than planned in December → behind, and the monthly target goes up.
  const after = await call('PUT', `/api/goals/${g.id}/contributions/2026-12`, { amount_minor: 200_000 });
  assert.equal(after.status, 200);
  const p = after.data.goal.plan;
  assert.equal(p.status, 'behind');
  assert.equal(p.months_remaining, 12);
  assert.ok(p.needed_per_month_from_now_minor > 287_443);
  assert.equal(p.balance_now_minor, Math.round((5_500_000 + 200_000) * 1.0075));

  // Out-of-range month and float amounts are rejected.
  assert.equal((await call('PUT', `/api/goals/${g.id}/contributions/2028-01`, { amount_minor: 1 })).status, 400);
  assert.equal((await call('PUT', `/api/goals/${g.id}/contributions/2027-01`, { amount_minor: 10.5 })).status, 400);
});

test('finance: transactions, summary and bills', async () => {
  const cats = (await call('GET', '/api/categories')).data.categories;
  assert.ok(cats.find((c: Json) => c.name === 'Gifts'));
  assert.equal((await call('POST', '/api/transactions', { date: '2026-12-02', amount_minor: 600_000, category_id: 'cat_income', payee: 'Salary' })).status, 201);
  assert.equal((await call('POST', '/api/transactions', { date: '2026-12-03', amount_minor: -15_990, category_id: 'cat_groceries' })).status, 201);
  const s = (await call('GET', '/api/finance/summary?month=2026-12')).data;
  assert.equal(s.income_minor, 600_000);
  assert.equal(s.expenses_minor, -15_990);
  const bill = await call('POST', '/api/bills', { payee: 'Netflix', amount_minor: 5_590, kind: 'subscription', day_of_month: 31, start_date: '2026-12-01' });
  assert.equal(bill.status, 201);
  assert.equal((await call('POST', '/api/bills', { payee: 'X', amount_minor: 0, kind: 'bill', day_of_month: 3 })).status, 400);
});

test('gifts: quick capture, occasions, bought → one expense only', async () => {
  const need = await call('POST', '/api/gifts/ideas', { text: 'Ana: blue scarf' });
  assert.equal(need.status, 409);
  assert.equal(need.data.needs_person, true);
  const made = await call('POST', '/api/gifts/ideas', { text: 'Ana: blue scarf', create_person: true, est_minor: 12_000 });
  assert.equal(made.status, 201);
  const idea = made.data.idea;
  const people = (await call('GET', '/api/people')).data.people;
  const ana = people.find((p: Json) => p.name === 'Ana');
  assert.ok(ana);
  assert.equal((await call('POST', `/api/people/${ana.id}/occasions`, { type: 'birthday', month: 2, day: 29, year: 1996 })).status, 201);
  assert.equal((await call('POST', `/api/people/${ana.id}/occasions`, { type: 'birthday', month: 2, day: 30 })).status, 400);

  const b1 = await call('PUT', `/api/gifts/ideas/${idea.id}`, { status: 'bought', record_expense: true, paid_minor: 11_500 });
  const b2 = await call('PUT', `/api/gifts/ideas/${idea.id}`, { status: 'bought', record_expense: true, paid_minor: 11_500 });
  assert.equal(b1.data.idea.expense_tx_id, b2.data.idea.expense_tx_id);
  const tx = (await call('GET', '/api/transactions?month=' + b1.data.idea.bought_at.slice(0, 7))).data.transactions
    .filter((t: Json) => t.linked_ref === `gifts:${idea.id}`);
  assert.equal(tx.length, 1);
  assert.equal(tx[0].amount_minor, -11_500);

  await call('PUT', `/api/gifts/ideas/${idea.id}`, { status: 'given' });
  const again = await call('POST', '/api/gifts/ideas', { person_id: ana.id, text: 'a blue scarf again' });
  assert.match(again.data.warning, /already gave/);
});

test('vault: only ciphertext is stored; file round-trips; expiry shows in agenda', async () => {
  const setup = await call('PUT', '/api/vault/setup', { salt: 'c2FsdHNhbHRzYWx0c2FsdA==', iterations: 600000, check_iv: 'aXZpdml2aXZpdml2', check_ct: 'Y2lwaGVydGV4dA==' });
  assert.equal(setup.status, 200);
  const doc = await call('POST', '/api/vault/docs', {
    type: 'passport', expiry_date: '2027-05-10', enc_meta: 'ZW5jcnlwdGVk', enc_meta_iv: 'aXZpdml2aXZpdml2',
    wrapped_key: 'd3JhcHBlZA==', wrapped_key_iv: 'aXZpdml2aXZpdml2', file_iv: 'aXZpdml2aXZpdml2',
  });
  assert.equal(doc.status, 201);
  const id = doc.data.doc.id;
  const bytes = new Uint8Array([1, 2, 3, 250, 251]);
  assert.equal((await call('PUT', `/api/vault/docs/${id}/file`, bytes)).status, 200);
  const res = await callRaw('GET', `/api/vault/docs/${id}/file`);
  assert.deepEqual(new Uint8Array(await res.arrayBuffer()), bytes);
  assert.equal((await call('POST', '/api/vault/docs', { type: 'passport', enc_meta: 'not base64!', enc_meta_iv: 'a', wrapped_key: 'a', wrapped_key_iv: 'a' })).status, 400);
  // Passphrase can't be replaced once documents exist.
  assert.equal((await call('PUT', '/api/vault/setup', { salt: 'AAAA', iterations: 600000, check_iv: 'AAAA', check_ct: 'AAAA' })).status, 409);

  const agenda = (await call('GET', '/api/agenda?from=2026-11-01&days=200')).data.items;
  const kinds = agenda.filter((i: Json) => i.module === 'vault').map((i: Json) => `${i.kind}@${i.date}`);
  assert.deepEqual(kinds, ['doc_renewal_start@2026-11-11', 'doc_expiry@2027-05-10']);
  for (const i of agenda as Json[]) assert.doesNotMatch(i.title, /ZW5j|encrypted/);
});

test('agenda + calendar feed: every module appears; feed needs a valid token', async () => {
  await call('POST', '/api/reminders', { title: 'Renew car insurance', date: '2027-01-20', time: '09:30', repeat: 'yearly', alert_days_before: 1 });
  const agenda = (await call('GET', '/api/agenda?from=2026-12-01&days=200')).data.items;
  const modules = new Set(agenda.map((i: Json) => i.module));
  for (const m of ['finance', 'vault', 'reminders', 'gifts']) assert.ok(modules.has(m), `missing ${m}`);
  assert.ok(agenda.find((i: Json) => i.kind === 'goal_deposit' && i.date === '2026-12-05'));
  assert.ok(agenda.find((i: Json) => i.kind === 'subscription_renewal' && i.date === '2027-02-28'));
  assert.ok(agenda.find((i: Json) => i.kind === 'occasion' && i.date === '2027-02-28'));

  assert.equal((await callRaw('GET', '/calendar/not-a-real-token-1234567890.ics')).status, 404);
  const t = await call('POST', '/api/calendar/token');
  assert.equal(t.status, 201);
  const path = new URL(t.data.url).pathname;
  const feed = await handle(new Request(ORIGIN + path), env);
  assert.equal(feed.status, 200);
  assert.match(feed.headers.get('content-type') ?? '', /text\/calendar/);
  const ics = await feed.text();
  assert.ok(ics.startsWith('BEGIN:VCALENDAR\r\n'));
  assert.ok(ics.endsWith('END:VCALENDAR\r\n'));
  assert.ok(!/[^\r]\n/.test(ics), 'all line breaks must be CRLF');
  assert.match(ics, /UID:finance:[0-9a-f-]+:goal_deposit@lifeadmin/);
  assert.match(ics, /RRULE:FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=-1/);
  assert.match(ics, /DTSTART;TZID=America\/Sao_Paulo:20270120T093000/);
  assert.match(ics, /BEGIN:VTIMEZONE\r\nTZID:America\/Sao_Paulo/);
  assert.doesNotMatch(ics, /5590|55\.90/, 'privacy mode hides amounts');

  // Rotating the link revokes the old one.
  await call('POST', '/api/calendar/token');
  assert.equal((await handle(new Request(ORIGIN + path), env)).status, 404);
});

// ---- v3 integration: upkeep, watchlist, passkeys wired into the Worker ----------------------------

test('agenda includes upkeep items', async () => {
  const flat = await call('POST', '/api/upkeep/assets', { kind: 'home', name: 'Flat' });
  assert.equal(flat.status, 201, JSON.stringify(flat.data));
  const item = await call('POST', '/api/upkeep/items', { area: 'home', asset_id: flat.data.asset.id, title: 'Clean AC filter', schedule: 'once', next_due_date: '2027-03-10' });
  assert.equal(item.status, 201, JSON.stringify(item.data));
  const agenda = (await call('GET', '/api/agenda?from=2026-12-01&days=200')).data.items;
  const found = agenda.find((i: Json) => i.module === 'upkeep' && i.sourceRef.entityId === item.data.item.id);
  assert.ok(found, 'the upkeep provider is registered');
  assert.equal(found.kind, 'upkeep_due');
  assert.equal(found.date, '2027-03-10');
  assert.equal(found.title, 'Clean AC filter');
  // Renewals (served by the upkeep module) see every provider, including the vault.
  const renewals = (await call('GET', '/api/upkeep/renewals')).data.renewals;
  assert.ok(renewals.some((r: Json) => r.module === 'vault'), 'renewals merge vault expiries');
});

test('calendar feed shows generic health title', async () => {
  const h = await call('POST', '/api/upkeep/items', {
    area: 'health', title: 'Psychiatrist Dr X', notes: 'bring results', schedule: 'once', next_due_date: '2027-04-02', health_kind: 'appointment',
  });
  assert.equal(h.status, 201, JSON.stringify(h.data));
  const t = await call('POST', '/api/calendar/token');
  const ics = await (await handle(new Request(ORIGIN + new URL(t.data.url).pathname), env)).text();
  assert.match(ics, /SUMMARY:Health appointment/);
  assert.doesNotMatch(ics, /Psychiatrist|bring results/);
  const agenda = (await call('GET', '/api/agenda?from=2027-04-01&days=5')).data.items;
  const item = agenda.find((i: Json) => i.sourceRef.entityId === h.data.item.id);
  assert.equal(item.title, 'Health appointment');
  assert.equal(item.notes, null);
});

test('run-jobs reports watchlist refresh without a key', async () => {
  const r = await call('POST', '/api/system/run-jobs', {});
  assert.equal(r.status, 200);
  assert.deepEqual(r.data.watchlist, { refreshed: 0 });
  assert.ok('rates' in r.data && 'push' in r.data);
  // The watchlist routes are wired (manual add works without a TMDB key).
  const add = await call('POST', '/api/watchlist', { title: 'Central do Brasil', media: 'movie', year: 1998 });
  assert.equal(add.status, 201, JSON.stringify(add.data));
  assert.equal((await call('GET', '/api/watchlist')).data.items.length, 1);
});

test('passkey login route reachable without a session, register route not', async () => {
  const saved = cookie;
  try {
    cookie = '';
    const opts = await call('POST', '/api/login/passkey/options', {});
    assert.equal(opts.status, 200);
    assert.equal(typeof opts.data.challenge_id, 'string');
    assert.equal(opts.data.options.rpId, 'life.example.workers.dev');
    const bad = await call('POST', '/api/login/passkey/verify', { challenge_id: opts.data.challenge_id, credential: { id: 'AAAA', response: {} } });
    assert.equal(bad.status, 401);
    assert.equal(bad.data.error, 'Face ID sign-in failed');
    assert.equal(bad.res.headers.get('set-cookie'), null);
    // Public routes still refuse cross-site callers.
    assert.equal((await call('POST', '/api/login/passkey/options', {}, { headers: { origin: 'https://evil.example' } })).status, 403);
    // Everything else under /api/passkeys and /api/login/passkey/* needs a session.
    assert.equal((await call('POST', '/api/passkeys/register/options', {})).status, 401);
    assert.equal((await call('POST', '/api/passkeys/register/verify', {})).status, 401);
    assert.equal((await call('GET', '/api/passkeys')).status, 401);
    assert.equal((await call('GET', '/api/login/passkey/options')).status, 401);
    assert.equal((await call('POST', '/api/login/passkey/other', {})).status, 401);
    // A locked (idle) session can't register a passkey either.
    cookie = (await createSessionCookie(env as Env & { APP_PASSWORD: string; SESSION_SECRET: string }, new URL(ORIGIN), Date.now() - 360_000)).split(';')[0]!;
    const locked = await call('POST', '/api/passkeys/register/options', {});
    assert.equal(locked.status, 401);
    assert.equal(locked.data.locked, true);
    // An unlocked session can.
    cookie = saved;
    const ok = await call('POST', '/api/passkeys/register/options', {});
    assert.equal(ok.status, 200);
    assert.equal(ok.data.options.rp.id, 'life.example.workers.dev');
    assert.deepEqual((await call('GET', '/api/passkeys')).data, { passkeys: [] });
  } finally { cookie = saved; }
});

test('push deep links: upkeep items open the item, upkeep nudges open Car', () => {
  const base = { id: 'upkeep:i1:upkeep_due', kind: 'upkeep_due' as const, title: 'Oil', notes: null, allDay: true, date: '2027-01-01', time: null, tz: 'UTC', recurrence: null, alertsMinutesBefore: [-540], updatedAt: null, seriesId: 'x' } satisfies Omit<AgendaItem, 'module' | 'sourceRef'>;
  assert.equal(itemUrl({ ...base, module: 'upkeep', sourceRef: { module: 'upkeep', entityId: 'i1' } }), '/upkeep/item?id=i1');
  assert.equal(itemUrl({ ...base, module: 'upkeep', sourceRef: { module: 'upkeep', entityId: 'a b' } }), '/upkeep/item?id=a%20b');
  assert.equal(itemUrl({ ...base, module: 'vault', kind: 'doc_expiry', sourceRef: { module: 'vault', entityId: 'd1' } }), '/vault');
  const nudge = { id: 'upkeep:km:i1:50000', module: 'upkeep', kind: 'upkeep_km_due', severity: 'warn', title: 't', body: null, push: true, actions: [] } satisfies Nudge;
  assert.equal(nudgeUrl(nudge), '/upkeep?area=car');
  assert.equal(nudgeUrl({ ...nudge, module: 'finance', kind: 'price_increase' }), '/');
});

test('review push deep link', () => {
  const n = { id: 'review:week:2026-11-23', module: 'review', kind: 'review_week', severity: 'info', title: 't', body: null, push: true, actions: [] } satisfies Nudge;
  assert.equal(nudgeUrl(n), '/review?period=week&key=2026-11-23');
  assert.equal(nudgeUrl({ ...n, id: 'review:month:2026-11', kind: 'review_month' }), '/review?period=month&key=2026-11');
  assert.equal(nudgeUrl({ ...n, id: 'review:year:2026', kind: 'review_year' }), '/review?period=year&key=2026');
  // Anything malformed lands on the review page itself, never on an odd URL.
  assert.equal(nudgeUrl({ ...n, id: 'review:decade:x&y' }), '/review');
  assert.equal(nudgeUrl({ ...n, id: 'review:week:2026-11-23&evil=1' }), '/review');
  // The review nudges are wired into Home and the hourly push job.
  assert.ok(nudgeProviders.some((p) => p.module === 'review'));
});

test('allowance endpoint behind the lock', async () => {
  const saved = cookie;
  const url = new URL(ORIGIN);
  const cfg = env as Env & { APP_PASSWORD: string; SESSION_SECRET: string };
  const routes: [string, string][] = [
    ['GET', '/api/review/allowance'], ['GET', '/api/review/week'], ['GET', '/api/review/month?month=2026-11'],
    ['GET', '/api/review/year?year=2025'], ['POST', '/api/review/week/2026-11-23/done'], ['DELETE', '/api/review/week/2026-11-23/done'],
  ];
  try {
    // Unlocked session: the Home card's data.
    const ok = await call('GET', '/api/review/allowance');
    assert.equal(ok.status, 200, JSON.stringify(ok.data));
    assert.ok(['ok', 'no_income', 'over_committed'].includes(ok.data.allowance.status));
    assert.match(ok.data.allowance.week_start, /^\d{4}-\d\d-\d\d$/);

    cookie = '';
    for (const [m, p] of routes) assert.equal((await call(m, p)).status, 401, `${m} ${p} without a session`);

    cookie = (await createSessionCookie(cfg, url, Date.now() - 360_000)).split(';')[0]!; // idle 6 min > default 5
    for (const [m, p] of routes) {
      const r = await call(m, p);
      assert.equal(r.status, 401, `${m} ${p} while locked`);
      assert.equal(r.data.locked, true);
    }

    // A Siri key opens /api/siri/* only, never the review.
    cookie = saved;
    const key = (await call('POST', '/api/shortcuts/tokens', { name: 'review test' })).data.token as string;
    cookie = '';
    const bearer = await call('GET', '/api/review/allowance', undefined, { headers: { authorization: `Bearer ${key}` } });
    assert.equal(bearer.status, 401);
  } finally {
    cookie = saved;
  }
});

test('nudge titles follow uiLanguage', async () => {
  const today = todayIn('America/Sao_Paulo');
  assert.equal((await call('PUT', '/api/budgets/cat_travel', { limit_minor: 10_000 })).status, 200);
  assert.equal((await call('POST', '/api/transactions', { date: today, amount_minor: -50_000, category_id: 'cat_travel', payee: 'Azul' })).status, 201);
  try {
    const en = (await call('GET', '/api/nudges')).data.nudges as Nudge[];
    assert.ok(en.some((n) => n.title === 'Travel is over budget'), en.map((n) => n.title).join(' | '));

    assert.equal((await call('PUT', '/api/settings', { uiLanguage: 'pt-BR' })).status, 200);
    const pt = (await call('GET', '/api/nudges')).data.nudges as Nudge[];
    assert.ok(pt.some((n) => n.title === 'Viagens estourou o orçamento'), pt.map((n) => n.title).join(' | '));
    assert.ok(!pt.some((n) => /over budget/.test(n.title)));
    // Same ids in both languages: switching language never re-sends a push or revives a dismissed nudge.
    assert.deepEqual(pt.map((n) => n.id).sort(), en.map((n) => n.id).sort());
  } finally {
    assert.equal((await call('PUT', '/api/settings', { uiLanguage: 'en' })).status, 200);
    await call('DELETE', '/api/budgets/cat_travel');
  }
});

test('ics helpers: escaping, folding, all-day DTEND is the next day', () => {
  assert.equal(escapeText('a,b;c\\d\ne'), 'a\\,b\\;c\\\\d\\ne');
  const long = 'SUMMARY:' + 'é'.repeat(80);
  for (const line of foldLine(long).split('\r\n')) assert.ok(new TextEncoder().encode(line).length <= 75);
  const ics = buildIcs([{ id: 'x:1:y', module: 'finance', title: 'T', allDay: true, date: '2027-12-31', alertsMinutesBefore: [-540], tz: 'UTC' }], { now: new Date('2026-01-01T00:00:00Z') });
  assert.match(ics, /DTSTART;VALUE=DATE:20271231\r\nDTEND;VALUE=DATE:20280101/);
  assert.match(ics, /TRIGGER:PT540M/);
  assert.match(ics, /DTSTAMP:20260101T000000Z/);
});
