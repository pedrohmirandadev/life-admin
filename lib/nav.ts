// Navigation (v4.1): sidebar (wide screens), phone tabs and the More list. Labels are i18n keys (lib/i18n/shell.ts),
// so the tabs read "Dinheiro" / "Casa" in Português — server texts (nudges) point to them by those names.
import type { IconName } from '../components/ui.tsx';

export interface NavItem {
  href: string;
  /** i18n key, e.g. 'shell.nav.money'. */
  labelKey: string;
  icon: IconName;
  color: string;
  /** Custom "is this the current page" test, for links that carry a query string. */
  match?: (path: string, query: URLSearchParams | null) => boolean;
}

const upkeepArea = (q: URLSearchParams | null): string => q?.get('area') || 'home';

/** Everything reachable from the sidebar (wide screens) and from Home/More (phone). */
export const NAV_MAIN: NavItem[] = [
  { href: '/', labelKey: 'shell.nav.home', icon: 'home', color: 'var(--blue)' },
  { href: '/money', labelKey: 'shell.nav.money', icon: 'money', color: 'var(--green)' },
  { href: '/house', labelKey: 'shell.nav.house', icon: 'house', color: 'var(--orange)' },
  { href: '/vault', labelKey: 'shell.nav.vault', icon: 'vault', color: 'var(--indigo)' },
  { href: '/review', labelKey: 'shell.nav.review', icon: 'check', color: 'var(--green)' },
  { href: '/gifts', labelKey: 'shell.nav.gifts', icon: 'gift', color: 'var(--pink)' },
  { href: '/reminders', labelKey: 'shell.nav.reminders', icon: 'bell', color: 'var(--red)' },
];

export const NAV_EXTRA: NavItem[] = [
  { href: '/upkeep?area=home', labelKey: 'shell.nav.home_car', icon: 'wrench', color: 'var(--teal)', match: (p, q) => p === '/upkeep' && upkeepArea(q) !== 'health' },
  { href: '/upkeep?area=health', labelKey: 'shell.nav.health', icon: 'heart', color: 'var(--red)', match: (p, q) => p === '/upkeep' && upkeepArea(q) === 'health' },
  { href: '/renewals', labelKey: 'shell.nav.renewals', icon: 'repeat', color: 'var(--orange)' },
  { href: '/watchlist', labelKey: 'shell.nav.watchlist', icon: 'film', color: 'var(--purple)' },
  { href: '/calendar', labelKey: 'shell.nav.calendar', icon: 'calendar', color: 'var(--gray)' },
  { href: '/notifications', labelKey: 'shell.nav.notifications', icon: 'bell', color: 'var(--red)' },
  { href: '/shortcuts', labelKey: 'shell.nav.shortcuts', icon: 'mic', color: 'var(--purple)' },
  { href: '/security', labelKey: 'shell.nav.security', icon: 'shield', color: 'var(--blue)' },
  { href: '/settings', labelKey: 'shell.nav.settings', icon: 'gear', color: 'var(--gray)' },
];

/** Phone tab bar. "More" covers every section without a tab of its own. */
export const TABS: { href: string; labelKey: string; icon: IconName }[] = [
  { href: '/', labelKey: 'shell.nav.home', icon: 'home' },
  { href: '/money', labelKey: 'shell.nav.money', icon: 'money' },
  { href: '/house', labelKey: 'shell.nav.house', icon: 'house' },
  { href: '/vault', labelKey: 'shell.nav.vault', icon: 'vault' },
  { href: '/more', labelKey: 'shell.nav.more', icon: 'more' },
];

/** Sections that have a tab, so More doesn't list them again. */
export const ON_TABS = new Set(TABS.map((t) => t.href).filter((h) => h !== '/more'));
