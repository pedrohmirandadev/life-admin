// Server-side translation: tr(settings, key, vars) for every text the user sees outside the app screens
// (nudge titles/bodies, push texts, TimedItem / Apple Calendar titles). Same rules as the app (shared/i18n.ts).
// Each module keeps its words in worker/i18n/<module>.ts (keys "<module>.*"); this file only merges them.
import type { Settings } from '../../shared/types.ts';
import { translateFrom, type Dict, type TVars } from '../../shared/i18n.ts';
import * as common from '../i18n/common.ts';
import * as review from '../i18n/review.ts';
import * as upkeep from '../i18n/upkeep.ts';
import * as gifts from '../i18n/gifts.ts';
import * as finance from '../i18n/finance.ts';
import * as vault from '../i18n/vault.ts';
import * as reminders from '../i18n/reminders.ts';
import * as calendar from '../i18n/calendar.ts';
import * as listings from '../i18n/listings.ts';

const MODULES = [common, review, upkeep, gifts, finance, vault, reminders, calendar, listings];

export const SERVER_EN: Dict = Object.assign({}, ...MODULES.map((m) => m.en));
export const SERVER_PT: Dict = Object.assign({}, ...MODULES.map((m) => m.pt));

/** Translate for the user's `settings.uiLanguage` (missing/unknown → English; missing pt key → English; unknown key → key). */
export function tr(settings: Pick<Settings, 'uiLanguage'>, key: string, vars?: TVars): string {
  return translateFrom(SERVER_EN, SERVER_PT, settings.uiLanguage, key, vars);
}
