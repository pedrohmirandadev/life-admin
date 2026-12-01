// The one translation rule, shared by the app (lib/i18n) and the Worker (worker/core/i18n.ts). Pure, no deps.
import type { UiLanguage } from './types.ts';

/** A flat dictionary: dotted key → text with `{name}` placeholders. */
export type Dict = Readonly<Record<string, string>>;
export type TVars = Record<string, string | number>;

/** Anything other than 'pt-BR' (including rows saved before v4) means English. */
export const normalizeLanguage = (v: unknown): UiLanguage => (v === 'pt-BR' ? 'pt-BR' : 'en');

/** Plural form used for `<key>_one` / `<key>_other`: ±1 is "one", everything else (0 included) is "other". */
export const pluralForm = (count: number): 'one' | 'other' => (Math.abs(count) === 1 ? 'one' : 'other');

/** Replace `{name}` with vars.name; unknown placeholders stay as they are, so a missing var is visible. */
export function interpolate(text: string, vars?: TVars): string {
  if (!vars) return text;
  return text.replace(/\{(\w+)\}/g, (all, name: string) => (Object.hasOwn(vars, name) ? String(vars[name]) : all));
}

/**
 * Look a key up in the chosen language, falling back to English, then to the key itself.
 * With `vars.count` (a number) the plural form `<key>_one` / `<key>_other` is tried before `<key>`.
 */
export function translateFrom(en: Dict, pt: Dict, lang: UiLanguage, key: string, vars?: TVars): string {
  const candidates = vars && typeof vars.count === 'number' ? [`${key}_${pluralForm(vars.count)}`, key] : [key];
  const pick = (d: Dict): string | undefined => {
    for (const k of candidates) if (Object.hasOwn(d, k)) return d[k];
    return undefined;
  };
  const text = (normalizeLanguage(lang) === 'pt-BR' ? pick(pt) : undefined) ?? pick(en) ?? key;
  return interpolate(text, vars);
}
