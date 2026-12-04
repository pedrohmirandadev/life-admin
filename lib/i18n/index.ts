// Client dictionaries (architect-owned index). Each module keeps its words in its own file
// (lib/i18n/<module>.ts, keys "<module>.*"), so builders never edit the same file; this index only merges them.
import type { UiLanguage } from '../../shared/types.ts';
import { translateFrom, type TVars } from '../../shared/i18n.ts';
import * as common from './common.ts';
import * as shell from './shell.ts';
import * as review from './review.ts';
import * as upkeep from './upkeep.ts';
import * as gifts from './gifts.ts';
import * as money from './money.ts';
import * as vault from './vault.ts';
import * as watchlist from './watchlist.ts';
import * as reminders from './reminders.ts';
import * as calendar from './calendar.ts';
import * as listings from './listings.ts';

export type Dict = Record<string, string>;

const MODULES = [common, shell, review, upkeep, gifts, money, vault, watchlist, reminders, calendar, listings];

export const EN: Dict = Object.assign({}, ...MODULES.map((m) => m.en));
export const PT: Dict = Object.assign({}, ...MODULES.map((m) => m.pt));

/**
 * `{name}` placeholders; with `vars.count` it tries `key_one` / `key_other` first; a missing pt key falls back to
 * English and a missing key returns the key itself.
 */
export function translate(lang: UiLanguage, key: string, vars?: TVars): string {
  return translateFrom(EN, PT, lang, key, vars);
}
