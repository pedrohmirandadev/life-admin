// Web Push (VAPID, RFC 8291/8292) to the installed iPhone/desktop app.
// Architect stub — reminders-builder implements per CONTRACTS.md "Push v2".

import type { Router } from '../core/router.ts';
import type { NudgeProvider } from '../core/nudges.ts';
import type { TimedItemProvider } from '../core/timed-items.ts';
import type { Env } from '../env.ts';
import type { Settings } from '../../shared/types.ts';

export interface DispatchDeps {
  providers: TimedItemProvider[];
  nudgeProviders: NudgeProvider[];
}

export function register(router: Router): void {
  void router;
}

/** Hourly: send alerts that came due since the last run and new push-worthy nudges. Idempotent via push_log. */
export async function dispatchNotifications(env: Env, settings: Settings, deps: DispatchDeps, now: Date = new Date()): Promise<{ sent: number; failed: number }> {
  void env; void settings; void deps; void now;
  return { sent: 0, failed: 0 };
}
