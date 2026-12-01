// Apple Calendar link: a private, token-protected iCalendar (RFC 5545) feed that the
// iPhone subscribes to. The app stays the source of truth; Calendar mirrors it.

import { json, HttpError } from '../core/http.ts';
import { first, run, newId, nowIso } from '../core/db.ts';
import { addDays, tzOffsetMinutes } from '../core/dates.ts';
import { collectItems, type TimedItemProvider } from '../core/timed-items.ts';
import { randomToken, sha256Hex } from '../core/auth.ts';
import { tr } from '../core/i18n.ts';
import type { Router } from '../core/router.ts';
import type { Env } from '../env.ts';
import type { Settings, TimedItem } from '../../shared/types.ts';

const PRODID = '-//Life Admin//Life Admin App//EN';
const encoder = new TextEncoder();

export function escapeText(s: string): string {
  return String(s)
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r\n|\r|\n/g, '\\n');
}

/** Fold a content line at 75 octets (UTF-8 safe); continuation lines start with a space. */
export function foldLine(line: string): string {
  if (encoder.encode(line).length <= 75) return line;
  const out: string[] = [];
  let cur = '', curBytes = 0;
  for (const ch of line) {
    const n = encoder.encode(ch).length;
    if (curBytes + n > 75) {
      out.push(cur);
      cur = ' ';
      curBytes = 1;
    }
    cur += ch;
    curBytes += n;
  }
  out.push(cur);
  return out.join('\r\n');
}

const compactDate = (d: string): string => d.replaceAll('-', '');
const utcStamp = (date: Date): string => date.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
const trigger = (minutesBefore: number): string => (minutesBefore >= 0 ? `-PT${minutesBefore}M` : `PT${-minutesBefore}M`);

function offsetString(mins: number): string {
  const sign = mins < 0 ? '-' : '+';
  const a = Math.abs(mins);
  return `${sign}${String(Math.floor(a / 60)).padStart(2, '0')}${String(a % 60).padStart(2, '0')}`;
}

type IcsItem = Pick<TimedItem, 'id' | 'module' | 'title' | 'allDay' | 'date' | 'tz' | 'alertsMinutesBefore'> & Partial<TimedItem>;

/** Build the whole VCALENDAR from series-level TimedItems. */
export function buildIcs(items: IcsItem[], { calName = 'Life Admin', tz, now = new Date() }: { calName?: string; tz?: string; now?: Date } = {}): string {
  const lines: string[] = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', `PRODID:${PRODID}`, 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
    `X-WR-CALNAME:${escapeText(calName)}`,
  ];
  if (tz) lines.push(`X-WR-TIMEZONE:${tz}`);
  lines.push('REFRESH-INTERVAL;VALUE=DURATION:PT1H', 'X-PUBLISHED-TTL:PT1H');

  const zones = new Set(items.filter((i) => !i.allDay && i.time).map((i) => i.tz));
  for (const z of zones) {
    // Fixed-offset definition from the zone's current offset. Exact for zones without DST
    // (e.g. America/Sao_Paulo since 2019); Apple also resolves the IANA TZID itself.
    const off = offsetString(tzOffsetMinutes(z, now));
    lines.push('BEGIN:VTIMEZONE', `TZID:${z}`, 'BEGIN:STANDARD', 'DTSTART:19700101T000000',
      `TZOFFSETFROM:${off}`, `TZOFFSETTO:${off}`, 'END:STANDARD', 'END:VTIMEZONE');
  }

  const stamp = utcStamp(now);
  for (const it of items) {
    lines.push('BEGIN:VEVENT', `UID:${it.id}@lifeadmin`, `DTSTAMP:${stamp}`);
    if (it.allDay || !it.time) {
      lines.push(`DTSTART;VALUE=DATE:${compactDate(it.date)}`, `DTEND;VALUE=DATE:${compactDate(addDays(it.date, 1))}`);
    } else {
      lines.push(`DTSTART;TZID=${it.tz}:${compactDate(it.date)}T${it.time.replace(':', '')}00`, 'DURATION:PT30M');
    }
    if (it.recurrence) lines.push(`RRULE:${it.recurrence}`);
    lines.push(`SUMMARY:${escapeText(it.title)}`);
    if (it.notes) lines.push(`DESCRIPTION:${escapeText(it.notes)}`);
    lines.push(`CATEGORIES:${escapeText(it.module)}`, 'TRANSP:TRANSPARENT');
    if (it.updatedAt) {
      const d = new Date(it.updatedAt);
      if (!Number.isNaN(d.getTime())) lines.push(`LAST-MODIFIED:${utcStamp(d)}`);
    }
    for (const m of it.alertsMinutesBefore) {
      lines.push('BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${escapeText(it.title)}`, `TRIGGER:${trigger(m)}`, 'END:VALARM');
    }
    lines.push('END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return lines.map(foldLine).join('\r\n') + '\r\n';
}

export function register(router: Router): void {
  router.get('/api/calendar/status', async ({ env }) => {
    const t = await first<{ created_at: string }>(env, 'SELECT created_at FROM feed_tokens WHERE revoked_at IS NULL ORDER BY created_at DESC LIMIT 1');
    return json({ active: !!t, created_at: t?.created_at ?? null });
  });

  /** Create (or rotate) the private feed link. The token is shown once; only its hash is stored. */
  router.post('/api/calendar/token', async ({ env, url, request }) => {
    await run(env, 'UPDATE feed_tokens SET revoked_at = ? WHERE revoked_at IS NULL', nowIso());
    const token = randomToken(32);
    await run(env, 'INSERT INTO feed_tokens (id, token_hash, created_at) VALUES (?, ?, ?)', newId(), await sha256Hex(token), nowIso());
    // In `npm run dev` the browser talks to the Next.js dev server, so give its origin back.
    const origin = request.headers.get('origin') ?? url.origin;
    const httpsUrl = `${origin}/calendar/${token}.ics`;
    return json({ url: httpsUrl, webcal: httpsUrl.replace(/^https?:/, 'webcal:') }, 201);
  });

  router.delete('/api/calendar/token', async ({ env }) => {
    await run(env, 'UPDATE feed_tokens SET revoked_at = ? WHERE revoked_at IS NULL', nowIso());
    return json({ ok: true });
  });
}

/** Public feed handler (no session; the unguessable token is the credential). */
export async function serveFeed(env: Env, settings: Settings, token: string, providers: TimedItemProvider[]): Promise<Response> {
  if (!/^[A-Za-z0-9_-]{20,100}$/.test(token)) throw new HttpError(404, 'Not found');
  const row = await first(env, 'SELECT id FROM feed_tokens WHERE token_hash = ? AND revoked_at IS NULL', await sha256Hex(token));
  if (!row) throw new HttpError(404, 'Not found');
  const items = await collectItems(providers, env, settings);
  return new Response(buildIcs(items, { calName: tr(settings, 'calendar.ics_name'), tz: settings.timezone }), {
    headers: {
      'content-type': 'text/calendar; charset=utf-8',
      'cache-control': 'private, max-age=300',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
    },
  });
}
