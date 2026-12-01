// ICS calendar name follows the UI language; UIDs and everything else stay identical.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { handle } from '../worker/index.ts';
import { createD1, applyMigrations, createR2 } from '../scripts/shims.ts';
import { tr } from '../worker/core/i18n.ts';
import type { Env } from '../worker/env.ts';

const ORIGIN = 'https://life.example.workers.dev';
let env: Env;
let cookie = '';
let feedPath = '';

async function api(method: string, path: string, body?: object): Promise<Response> {
  const headers: Record<string, string> = { origin: ORIGIN, cookie };
  const init: RequestInit = { method, headers };
  if (body) { init.body = JSON.stringify(body); headers['content-type'] = 'application/json'; }
  return handle(new Request(ORIGIN + path, init), env);
}
const feed = async (): Promise<string> => (await handle(new Request(ORIGIN + feedPath), env)).text();
const uids = (ics: string): string[] => ics.split('\r\n').filter((l) => l.startsWith('UID:')).sort();
const esc = (s: string): string => s.replace(/([\\;,])/g, '\\$1');

before(async () => {
  const DB = createD1();
  applyMigrations(DB);
  env = { DB, VAULT: createR2(), APP_PASSWORD: 'correct horse battery', SESSION_SECRET: 'x'.repeat(40) };
  const r = await handle(new Request(ORIGIN + '/api/login', {
    method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify({ password: 'correct horse battery' }),
  }), env);
  cookie = (r.headers.get('set-cookie') ?? '').split(';')[0]!;
  await api('POST', '/api/reminders', { title: 'Pay rent', date: '2027-01-20', time: '09:30', repeat: 'yearly', alert_days_before: 1 });
  const t = await (await api('POST', '/api/calendar/token')).json() as { url: string };
  feedPath = new URL(t.url).pathname;
});

test('ICS calendar name in pt-BR', async () => {
  for (const [uiLanguage, lang] of [['en', 'en'], ['pt-BR', 'pt-BR']] as const) {
    assert.equal((await api('PUT', '/api/settings', { uiLanguage })).status, 200);
    const name = tr({ uiLanguage: lang }, 'calendar.ics_name');
    assert.equal(name, 'Life Admin', 'the brand stays untranslated');
    const ics = await feed();
    assert.ok(ics.includes(`\r\nX-WR-CALNAME:${esc(name)}\r\n`), ics.slice(0, 300));
  }
});

test('UIDs and fixed ICS lines are identical across languages', async () => {
  await api('PUT', '/api/settings', { uiLanguage: 'en' });
  const a = await feed();
  await api('PUT', '/api/settings', { uiLanguage: 'pt-BR' });
  const b = await feed();
  assert.ok(uids(a).length > 0);
  assert.deepEqual(uids(a), uids(b));
  const fixed = (s: string): string[] => s.split('\r\n').filter((l) => /^(VERSION|PRODID|METHOD|REFRESH|X-PUBLISHED|X-WR-TIMEZONE|TRIGGER|RRULE|DTSTART)/.test(l));
  assert.deepEqual(fixed(a), fixed(b));
});
