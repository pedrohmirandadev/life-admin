// Nudges: short, actionable notes that modules compute on the fly (a subscription price went up,
// a budget is almost used, the balance dips below zero next week…). Only the user's choice to
// dismiss or snooze one is stored, keyed by the nudge's deterministic id.

import { json, readJson, int, badRequest } from './http.ts';
import { all, run, nowIso } from './db.ts';
import { addDays, todayIn } from './dates.ts';
import type { Router } from './router.ts';
import type { Env } from '../env.ts';
import type { Nudge, Settings } from '../../shared/types.ts';

export interface NudgeProvider {
  module: string;
  listNudges(env: Env, settings: Settings): Promise<Nudge[]>;
}

const SEVERITY_ORDER: Record<Nudge['severity'], number> = { bad: 0, warn: 1, info: 2 };

/** Every provider's nudges minus dismissed/snoozed ones, most severe first. One failing provider never hides the rest. */
export async function collectNudges(providers: NudgeProvider[], env: Env, settings: Settings, now: Date = new Date()): Promise<Nudge[]> {
  return (await collectNudgesDetailed(providers, env, settings, now)).nudges;
}

/** Like collectNudges, plus which providers failed this time (so callers can tell "gone" from "unknown"). */
export async function collectNudgesDetailed(providers: NudgeProvider[], env: Env, settings: Settings, now: Date = new Date()): Promise<{ nudges: Nudge[]; failedModules: string[] }> {
  const today = todayIn(settings.timezone, now);
  const results = await Promise.allSettled(providers.map((p) => p.listNudges(env, settings)));
  const state = await all<{ id: string; status: string; until_date: string | null }>(env, 'SELECT id, status, until_date FROM nudge_state');
  const hidden = new Set(state
    .filter((s) => s.status === 'dismissed' || (s.status === 'snoozed' && !!s.until_date && s.until_date > today))
    .map((s) => s.id));
  const seen = new Map<string, Nudge>();
  const failedModules: string[] = [];
  results.forEach((r, i) => {
    if (r.status === 'rejected') {
      console.error(`Nudge provider "${providers[i]!.module}" failed`);
      failedModules.push(providers[i]!.module);
      return;
    }
    for (const n of r.value) if (!hidden.has(n.id) && !seen.has(n.id)) seen.set(n.id, n);
  });
  return { nudges: [...seen.values()].sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]), failedModules };
}

export function register(router: Router, providers: NudgeProvider[]): void {
  router.get('/api/nudges', async ({ env, settings }) => json({ nudges: await collectNudges(providers, env, settings) }));

  /** Body {} dismisses for good; { snooze_days: n } hides it for n days. */
  router.post('/api/nudges/:id/dismiss', async ({ request, env, params, settings }) => {
    const b = await readJson(request);
    const days = int(b, 'snooze_days', { required: false, min: 1, max: 90 });
    if ('snooze_days' in b && days === null) throw badRequest('snooze_days must be 1-90');
    const id = params.id!;
    if (id.length > 300) throw badRequest('id is too long');
    const until = days === null ? null : addDays(todayIn(settings.timezone), days);
    await run(env,
      `INSERT INTO nudge_state (id, status, until_date, updated_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET status = excluded.status, until_date = excluded.until_date, updated_at = excluded.updated_at`,
      id, days === null ? 'dismissed' : 'snoozed', until, nowIso());
    return json({ ok: true });
  });

  router.delete('/api/nudges/:id/dismiss', async ({ env, params }) => {
    await run(env, 'DELETE FROM nudge_state WHERE id = ?', params.id);
    return json({ ok: true });
  });
}
