// Appearance per device (v4): 'system' | 'light' | 'dark' in localStorage['la:theme'], applied as <html data-theme>.
// THEME_SCRIPT runs inline in <head> before first paint (no flash); everything here tolerates blocked storage
// (private mode) by falling back to 'system'.

export type ThemeChoice = 'system' | 'light' | 'dark';

export const THEME_KEY = 'la:theme';

/** iOS system backgrounds, also used for <meta name="theme-color"> (status bar). */
export const THEME_COLORS = { light: '#f2f2f7', dark: '#000000' } as const;

/** Inline, pre-paint. Only 'light' / 'dark' set data-theme; anything else (or an error) follows the system. */
export const THEME_SCRIPT =
  "try { var t = localStorage.getItem('la:theme'); if (t === 'light' || t === 'dark') document.documentElement.dataset.theme = t } catch (e) {}";

const isChoice = (v: unknown): v is ThemeChoice => v === 'system' || v === 'light' || v === 'dark';

export function getTheme(): ThemeChoice {
  try {
    const v = localStorage.getItem(THEME_KEY);
    return isChoice(v) ? v : 'system';
  } catch {
    return 'system';
  }
}

/** Save (best effort), apply to <html> and update the status-bar colour. */
export function setTheme(t: ThemeChoice): void {
  try {
    if (t === 'system') localStorage.removeItem(THEME_KEY);
    else localStorage.setItem(THEME_KEY, t);
  } catch { /* storage blocked: still applied for this page */ }
  applyTheme(t);
}

export function applyTheme(t: ThemeChoice): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  if (t === 'light' || t === 'dark') root.dataset.theme = t;
  else delete root.dataset.theme;
  syncThemeColor();
}

/**
 * Point every <meta name="theme-color"> at the active theme. With an explicit choice both media-specific tags get
 * that colour; with 'system' each tag gets back its own colour (light for the light query, dark for the dark one).
 */
export function syncThemeColor(): void {
  if (typeof document === 'undefined') return;
  const forced = document.documentElement.dataset.theme;
  for (const m of Array.from(document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]'))) {
    const media = m.getAttribute('media') ?? '';
    if (forced === 'light' || forced === 'dark') m.content = THEME_COLORS[forced];
    else m.content = media.includes('dark') ? THEME_COLORS.dark : THEME_COLORS.light;
  }
}
