import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addMonthsClamp, diffDays, todayIn, tzOffsetMinutes, isValidDate, monthsBetweenInclusive } from '../worker/core/dates.ts';
import { expand, monthlyOnDay, yearlyOn, parseRRule } from '../worker/core/recurrence.ts';
import { requiredMonthlyDeposit, splitEven, parseRate } from '../worker/core/money.ts';
import { expandItems, makeItem } from '../worker/core/timed-items.ts';
import { createSessionCookie, sessionState, refreshSessionCookie, isAuthenticated } from '../worker/core/auth.ts';

test('dates: month math clamps to month end', () => {
  assert.equal(addMonthsClamp('2027-01-31', 1), '2027-02-28');
  assert.equal(addMonthsClamp('2028-01-31', 1), '2028-02-29');
  assert.equal(addMonthsClamp('2026-12-15', 1), '2027-01-15');
  assert.equal(diffDays('2026-12-30', '2027-01-02'), 3);
  assert.equal(monthsBetweenInclusive('2026-12', '2027-12'), 13);
  assert.ok(isValidDate('2028-02-29'));
  assert.ok(!isValidDate('2027-02-29'));
});

test('dates: time zones come from IANA names', () => {
  const at = new Date('2026-11-29T02:30:00Z');
  assert.equal(todayIn('America/Sao_Paulo', at), '2026-11-28');
  assert.equal(todayIn('UTC', at), '2026-11-29');
  assert.equal(tzOffsetMinutes('America/Sao_Paulo', at), -180);
});

test('recurrence: monthly on the 31st falls back to month end', () => {
  const rule = monthlyOnDay(31);
  assert.equal(rule, 'FREQ=MONTHLY;BYMONTHDAY=28,29,30,31;BYSETPOS=-1');
  assert.deepEqual(expand(rule, '2027-01-31', '2027-01-01', '2027-05-31'),
    ['2027-01-31', '2027-02-28', '2027-03-31', '2027-04-30', '2027-05-31']);
});

test('recurrence: monthly on a normal day, with UNTIL', () => {
  assert.deepEqual(expand(monthlyOnDay(5, '2027-03-31'), '2026-12-05', '2026-01-01', '2030-01-01'),
    ['2026-12-05', '2027-01-05', '2027-02-05', '2027-03-05']);
});

test('recurrence: Feb 29 birthdays become the last day of February', () => {
  const rule = yearlyOn(2, 29);
  assert.deepEqual(expand(rule, '2000-02-29', '2027-01-01', '2028-12-31'), ['2027-02-28', '2028-02-29']);
});

test('recurrence: yearly, weekly, daily, COUNT', () => {
  assert.deepEqual(expand(yearlyOn(3, 14), '1990-03-14', '2027-01-01', '2028-12-31'), ['2027-03-14', '2028-03-14']);
  assert.deepEqual(expand('FREQ=WEEKLY', '2026-12-01', '2026-12-01', '2026-12-31'),
    ['2026-12-01', '2026-12-08', '2026-12-15', '2026-12-22', '2026-12-29']);
  assert.deepEqual(expand('FREQ=DAILY;COUNT=3', '2026-12-30', '2026-01-01', '2027-12-31'), ['2026-12-30', '2026-12-31', '2027-01-01']);
  assert.deepEqual(expand('FREQ=MONTHLY;BYMONTHDAY=-1;UNTIL=20270228', '2026-12-31', '2026-12-01', '2027-12-31'),
    ['2026-12-31', '2027-01-31', '2027-02-28']);
  assert.throws(() => parseRRule('FREQ=HOURLY'));
  assert.throws(() => parseRRule('FREQ=MONTHLY;BYDAY=MO'));
});

test('money: house fund reference values', () => {
  // R$100k by Dec 2027, 13 monthly deposits, 0.75% a month.
  assert.equal(requiredMonthlyDeposit({ targetMinor: 10_000_000, startMinor: 0, monthlyRate: 0.0075, months: 13 }), 729_746);
  assert.equal(requiredMonthlyDeposit({ targetMinor: 10_000_000, startMinor: 5_500_000, monthlyRate: 0.0075, months: 13 }), 287_443);
  assert.equal(requiredMonthlyDeposit({ targetMinor: 10_000_000, startMinor: 5_500_000, monthlyRate: 0, months: 13 }), 346_154);
  assert.equal(requiredMonthlyDeposit({ targetMinor: 100, startMinor: 200, monthlyRate: 0.01, months: 3 }), 0);
});

test('money: splits never lose a cent', () => {
  for (const [total, n] of [[100, 3], [1, 7], [-1000, 3], [999_999, 13]] as const) {
    const parts = splitEven(total, n);
    assert.equal(parts.reduce((a, b) => a + b, 0), total);
    assert.ok(Math.max(...parts) - Math.min(...parts) <= 1);
  }
  assert.throws(() => splitEven(1.5, 2));
  assert.throws(() => parseRate('0,75'));
  assert.equal(parseRate('0.0075'), 0.0075);
});

test('timed items: expansion dedupes, sorts and keeps stable ids', () => {
  const a = makeItem({ module: 'gifts', entityId: 'o1', kind: 'occasion', title: "Ana's birthday", date: '1990-03-14', tz: 'UTC', recurrence: yearlyOn(3, 14) });
  const b = makeItem({ module: 'vault', entityId: 'd1', kind: 'doc_expiry', title: 'Passport expires', date: '2027-03-01', tz: 'UTC' });
  const out = expandItems([a, b, b], '2027-01-01', '2027-12-31');
  assert.deepEqual(out.map((x) => x.id), ['vault:d1:doc_expiry', 'gifts:o1:occasion:2027-03-14']);
  assert.equal(out[1].seriesId, 'gifts:o1:occasion');
});

// ---- idle-lock sessions (v3) ------------------------------------------------------
const AUTH_ENV = { DB: {} as never, VAULT: {} as never, APP_PASSWORD: 'pw', SESSION_SECRET: 's'.repeat(40) };
const AUTH_URL = new URL('https://life.example.workers.dev/api/goals');
const withCookie = (setCookie: string): Request =>
  new Request(AUTH_URL, { headers: { cookie: setCookie.split(';')[0]! } });
const cookieParts = (setCookie: string): string[] => setCookie.split(';')[0]!.split('=')[1]!.split('.');

async function signRaw(secret: string, data: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(data)));
  return btoa(String.fromCharCode(...sig)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

test('idle boundaries', async () => {
  const now = Date.parse('2026-12-01T12:00:00Z');
  const state = async (createdAt: number, at = now): Promise<string> =>
    sessionState(withCookie(await createSessionCookie(AUTH_ENV, AUTH_URL, createdAt)), AUTH_ENV, 5, at);
  assert.equal(await state(now - 300_000), 'ok');
  assert.equal(await state(now - 300_001), 'locked');
  assert.equal(await state(now + 120_000), 'locked', 'lastActive in the future is locked');
  assert.equal(await state(now - 31 * 86400000), 'none', 'past absExp');
  assert.equal(await sessionState(new Request(AUTH_URL), AUTH_ENV, 5, now), 'none', 'no cookie');

  // A genuine v1 cookie (old format) is locked, a forged one is nothing.
  const exp = String(now + 86400000);
  const v1 = `la_s=v1.${exp}.${await signRaw(AUTH_ENV.SESSION_SECRET, `v1.${exp}`)}`;
  assert.equal(await sessionState(withCookie(v1), AUTH_ENV, 5, now), 'locked');
  assert.equal(await sessionState(withCookie(`la_s=v1.${exp}.AAAA`), AUTH_ENV, 5, now), 'none');

  // Tampered signature, or tampered lastActive under the old signature.
  const good = (await createSessionCookie(AUTH_ENV, AUTH_URL, now)).split(';')[0]!;
  assert.equal(await sessionState(withCookie(good.slice(0, -2) + 'AA'), AUTH_ENV, 5, now), 'none');
  const [v, abs, , sig] = good.split('=')[1]!.split('.');
  assert.equal(await sessionState(withCookie(`la_s=${v}.${abs}.${now + 1}.${sig}`), AUTH_ENV, 5, now), 'none');
  assert.equal(await isAuthenticated(withCookie(good), AUTH_ENV, 5, now), true);
  assert.equal(await isAuthenticated(withCookie(good), AUTH_ENV, 5, now + 300_001), false);
});

test('refresh keeps absExp', async () => {
  const created = Date.parse('2026-12-01T12:00:00Z');
  const first = await createSessionCookie(AUTH_ENV, AUTH_URL, created);
  const [, absExp, lastActive] = cookieParts(first);
  assert.equal(absExp, String(created + 30 * 86400000));
  assert.equal(lastActive, String(created));
  assert.equal(await refreshSessionCookie(withCookie(first), AUTH_ENV, AUTH_URL, 5, created + 29_999), null, 'refreshed < 30 s ago');

  const now = created + 120_000;
  const next = await refreshSessionCookie(withCookie(first), AUTH_ENV, AUTH_URL, 5, now);
  assert.ok(next);
  const [ver, abs2, last2] = cookieParts(next);
  assert.equal(ver, 'v2');
  assert.equal(abs2, absExp, 'absolute expiry never moves');
  assert.equal(last2, String(now));
  assert.match(next, /HttpOnly/);
  assert.match(next, /SameSite=Strict/);
  assert.match(next, /Secure/);
  assert.equal(await sessionState(withCookie(next), AUTH_ENV, 5, now + 300_000), 'ok');
  assert.equal(await refreshSessionCookie(withCookie(first.slice(0, 20)), AUTH_ENV, AUTH_URL, 5, now), null, 'invalid cookie is never refreshed');
});

test('short idle limits refresh often enough: limit 1 min, activity at 0 and 29 s, still ok at 61 s', async () => {
  const t0 = Date.parse('2026-12-01T12:00:00Z');
  const first = await createSessionCookie(AUTH_ENV, AUTH_URL, t0);
  assert.equal(await sessionState(withCookie(first), AUTH_ENV, 1, t0 + 29_000), 'ok');
  const at29 = await refreshSessionCookie(withCookie(first), AUTH_ENV, AUTH_URL, 1, t0 + 29_000);
  assert.ok(at29, 'with a 1-minute limit the cookie refreshes after 6 s, not 30 s');
  assert.equal(await sessionState(withCookie(at29), AUTH_ENV, 1, t0 + 61_000), 'ok');
  assert.equal(await sessionState(withCookie(at29), AUTH_ENV, 1, t0 + 89_001), 'locked');
  // Within limit/10 it still skips the rewrite; long limits keep the 30 s cap.
  assert.equal(await refreshSessionCookie(withCookie(first), AUTH_ENV, AUTH_URL, 1, t0 + 5_999), null);
  assert.equal(await refreshSessionCookie(withCookie(first), AUTH_ENV, AUTH_URL, 60, t0 + 29_999), null);
  assert.ok(await refreshSessionCookie(withCookie(first), AUTH_ENV, AUTH_URL, 60, t0 + 30_000));
});

test('theme script tolerates storage errors', async () => {
  const { THEME_SCRIPT, THEME_KEY } = await import('../lib/theme.ts');
  const run = (storage: unknown): { dataset: Record<string, string> } => {
    const documentElement = { dataset: {} as Record<string, string> };
    new Function('localStorage', 'document', THEME_SCRIPT)(storage, { documentElement });
    return documentElement;
  };
  // Private mode / blocked storage: no throw, no data-theme → the page follows the system theme.
  const throwing = { getItem: () => { throw new Error('SecurityError'); } };
  assert.doesNotThrow(() => run(throwing));
  assert.equal(run(throwing).dataset.theme, undefined);
  // Storage missing altogether (accessing it throws a ReferenceError-like failure).
  assert.equal(run(undefined).dataset.theme, undefined);
  // Stored choices.
  const stored = (v: string | null) => ({ getItem: (k: string) => (k === THEME_KEY ? v : null) });
  assert.equal(THEME_KEY, 'la:theme');
  assert.equal(run(stored('dark')).dataset.theme, 'dark');
  assert.equal(run(stored('light')).dataset.theme, 'light');
  assert.equal(run(stored('system')).dataset.theme, undefined);
  assert.equal(run(stored('<script>')).dataset.theme, undefined);
});
