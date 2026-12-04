// v4 integration (Task 9): Home allowance card logic, remembered UI language, navigation words.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { allowanceCard } from '../lib/allowance-card.ts';
import { loadUiLanguage, saveUiLanguage, LANG_KEY, type LangStore } from '../lib/ui-language.ts';
import { NAV_EXTRA, NAV_MAIN, TABS, ON_TABS } from '../lib/nav.ts';
import { translate, EN, PT } from '../lib/i18n/index.ts';
import type { Allowance } from '../shared/types.ts';

const base: Allowance = {
  week_start: '2026-11-30', week_end: '2026-12-06', month: '2026-11', income_minor: 600000, committed: [],
  free_month_minor: 280000, base_minor: 65000, carry_minor: 0, available_minor: 65000, spent_minor: 23000,
  left_minor: 42000, status: 'ok', gap_minor: 0,
};

test('home allowance card: left of available', () => {
  assert.deepEqual(allowanceCard(base), { kind: 'left', left_minor: 42000, of_minor: 65000 });
  assert.deepEqual(allowanceCard({ ...base, spent_minor: 65000, left_minor: 0 }), { kind: 'left', left_minor: 0, of_minor: 65000 });
});

test('home allowance card: overspent week shows how much over', () => {
  assert.deepEqual(allowanceCard({ ...base, spent_minor: 73000, left_minor: -8000 }), { kind: 'over', over_minor: 8000, of_minor: 65000 });
  // A negative carry can make the week's total negative: "of" never shows a negative amount.
  assert.deepEqual(allowanceCard({ ...base, carry_minor: -70000, available_minor: -5000, left_minor: -28000 }), { kind: 'over', over_minor: 28000, of_minor: 0 });
});

test('home allowance card: no income → set income; over-committed → R$ 0 and the gap', () => {
  assert.deepEqual(allowanceCard({ ...base, status: 'no_income', income_minor: null, free_month_minor: null, base_minor: null, available_minor: null, left_minor: null }), { kind: 'no_income' });
  const over = allowanceCard({ ...base, status: 'over_committed', free_month_minor: -12000, base_minor: 0, available_minor: 0, left_minor: -3000, gap_minor: 12000 });
  assert.deepEqual(over, { kind: 'over_committed', left_minor: 0, gap_minor: 12000 });
});

test('ui language is remembered for the login screen and tolerates blocked storage', () => {
  const mem = new Map<string, string>();
  const store: LangStore = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => { mem.set(k, v); } };
  assert.equal(loadUiLanguage(store), 'en');
  saveUiLanguage('pt-BR', store);
  assert.equal(mem.get(LANG_KEY), 'pt-BR');
  assert.equal(loadUiLanguage(store), 'pt-BR');
  mem.set(LANG_KEY, 'fr');
  assert.equal(loadUiLanguage(store), 'en');
  const broken: LangStore = { getItem: () => { throw new Error('SecurityError'); }, setItem: () => { throw new Error('QuotaExceeded'); } };
  assert.equal(loadUiLanguage(broken), 'en');
  assert.doesNotThrow(() => saveUiLanguage('pt-BR', broken));
  assert.equal(loadUiLanguage(null), 'en');
});

test('navigation words exist in both languages; pt tabs match the names server texts use', () => {
  for (const n of [...NAV_MAIN, ...NAV_EXTRA, ...TABS]) {
    assert.ok(EN[n.labelKey], `en ${n.labelKey}`);
    assert.ok(PT[n.labelKey], `pt ${n.labelKey}`);
  }
  const pt = (href: string): string => translate('pt-BR', TABS.find((t) => t.href === href)!.labelKey);
  assert.equal(pt('/money'), 'Dinheiro');
  assert.equal(pt('/house'), 'Casa');
  const watch = NAV_EXTRA.find((n) => n.href === '/watchlist')!;
  assert.equal(translate('pt-BR', watch.labelKey), translate('pt-BR', 'watchlist.title'));
  assert.equal(translate('pt-BR', watch.labelKey), 'Para assistir');
  assert.ok(NAV_MAIN.some((n) => n.href === '/review'), 'Weekly review is reachable from More and the sidebar');
  assert.ok(!ON_TABS.has('/review') && ON_TABS.has('/money') && !ON_TABS.has('/more'));
});
