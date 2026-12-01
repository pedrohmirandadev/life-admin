// The last UI language seen on this device (v4.1). The login and lock screens show before settings load, so the
// shell remembers settings.uiLanguage in localStorage['la:lang'] and starts in it. Not a secret, best effort only:
// storage errors (private mode, blocked storage) fall back to English and never throw.
import { normalizeLanguage } from '../shared/i18n.ts';
import type { UiLanguage } from '../shared/types.ts';

export const LANG_KEY = 'la:lang';

/** Minimal storage surface, so tests can pass a fake (or a throwing one). */
export interface LangStore { getItem(k: string): string | null; setItem(k: string, v: string): void }

const defaultStore = (): LangStore | null => {
  try { return typeof localStorage === 'undefined' ? null : localStorage; } catch { return null; }
};

export function loadUiLanguage(store: LangStore | null = defaultStore()): UiLanguage {
  try { return normalizeLanguage(store?.getItem(LANG_KEY)); } catch { return 'en'; }
}

export function saveUiLanguage(lang: UiLanguage, store: LangStore | null = defaultStore()): void {
  try { store?.setItem(LANG_KEY, normalizeLanguage(lang)); } catch { /* storage blocked: next login starts in English */ }
}
