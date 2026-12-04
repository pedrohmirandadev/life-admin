// v4 i18n: typed per-module dictionaries (client lib/i18n/*, server worker/i18n/*), translate/tr rules,
// date words following the UI language, and the check-i18n script that keeps screens free of literal English.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { translate, EN, PT } from '../lib/i18n/index.ts';
import { translateFrom } from '../shared/i18n.ts';
import { tr } from '../worker/core/i18n.ts';
import { fmtDate, fmtMonth, relDay, whenFromNow } from '../lib/format.ts';
import { checkSource } from '../scripts/check-i18n.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const placeholders = (s: string): string[] => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!).sort();

async function dictFiles(dir: string): Promise<{ file: string; prefix: string; en: Record<string, string>; pt: Record<string, string> }[]> {
  const out = [];
  for (const f of readdirSync(join(root, dir)).filter((x) => x.endsWith('.ts') && x !== 'index.ts').sort()) {
    const mod = await import(pathToFileURL(join(root, dir, f)).href) as { en: Record<string, string>; pt: Record<string, string> };
    out.push({ file: `${dir}/${f}`, prefix: f.replace(/\.ts$/, ''), en: mod.en, pt: mod.pt });
  }
  return out;
}

test('every en key has a pt key', async () => {
  const client = await dictFiles('lib/i18n');
  const server = await dictFiles('worker/i18n');
  // Every module has its own stub, so builders never edit the same file.
  for (const m of ['common', 'shell', 'review', 'upkeep', 'gifts', 'money', 'vault', 'watchlist', 'reminders', 'calendar']) {
    assert.ok(client.some((d) => d.prefix === m), `lib/i18n/${m}.ts exists`);
  }
  for (const m of ['common', 'review', 'upkeep', 'gifts', 'finance', 'vault', 'reminders', 'calendar']) {
    assert.ok(server.some((d) => d.prefix === m), `worker/i18n/${m}.ts exists`);
  }
  for (const d of [...client, ...server]) {
    assert.ok(d.en && d.pt, `${d.file} exports en and pt`);
    assert.deepEqual(Object.keys(d.pt).sort(), Object.keys(d.en).sort(), `${d.file}: pt has exactly the en keys`);
    for (const [k, v] of Object.entries(d.en)) {
      assert.ok(k.startsWith(`${d.prefix}.`), `${d.file}: key "${k}" starts with "${d.prefix}."`);
      assert.ok(v.trim(), `${d.file}: en "${k}" is not empty`);
      assert.ok(d.pt[k]!.trim(), `${d.file}: pt "${k}" is not empty`);
      assert.deepEqual(placeholders(d.pt[k]!), placeholders(v), `${d.file}: "${k}" uses the same {placeholders}`);
    }
  }
  // The merged client dictionaries carry every module's keys.
  for (const d of client) for (const k of Object.keys(d.en)) assert.equal(EN[k], d.en[k]);
  assert.deepEqual(Object.keys(PT).sort(), Object.keys(EN).sort());
});

test('placeholders and plurals', () => {
  assert.equal(translate('en', 'common.days', { count: 1 }), '1 day');
  assert.equal(translate('en', 'common.days', { count: 3 }), '3 days');
  assert.equal(translate('pt-BR', 'common.days', { count: 1 }), '1 dia');
  assert.equal(translate('pt-BR', 'common.days', { count: 0 }), '0 dias');
  assert.equal(translate('pt-BR', 'common.days', { count: 2 }), '2 dias');
  const en = { 'x.hello': 'Hello {name}', 'x.count_one': '{count} item', 'x.count_other': '{count} items', 'x.plain': 'Plain {count}' };
  const pt = { 'x.hello': 'Olá, {name}', 'x.count_one': '{count} item', 'x.count_other': '{count} itens', 'x.plain': 'Simples {count}' };
  assert.equal(translateFrom(en, pt, 'pt-BR', 'x.hello', { name: 'Ana' }), 'Olá, Ana');
  assert.equal(translateFrom(en, pt, 'pt-BR', 'x.count', { count: 1 }), '1 item');
  assert.equal(translateFrom(en, pt, 'pt-BR', 'x.count', { count: 5 }), '5 itens');
  assert.equal(translateFrom(en, pt, 'en', 'x.count', { count: -1 }), '-1 item');
  // No _one/_other forms → the plain key, still interpolated.
  assert.equal(translateFrom(en, pt, 'en', 'x.plain', { count: 2 }), 'Plain 2');
  // Unknown placeholders stay visible instead of disappearing.
  assert.equal(translateFrom(en, pt, 'en', 'x.hello'), 'Hello {name}');
});

test('translate falls back to en for a missing pt key at runtime', () => {
  const en = { 'x.a': 'Apple', 'x.n_one': 'one {count}', 'x.n_other': 'many {count}' };
  const pt = { 'x.n_one': 'um {count}' } as Record<string, string>;
  assert.equal(translateFrom(en, pt, 'pt-BR', 'x.a'), 'Apple');
  assert.equal(translateFrom(en, pt, 'pt-BR', 'x.n', { count: 1 }), 'um 1');
  assert.equal(translateFrom(en, pt, 'pt-BR', 'x.n', { count: 4 }), 'many 4');
  // A missing key returns the key itself, in either language.
  assert.equal(translateFrom(en, pt, 'pt-BR', 'x.missing'), 'x.missing');
  assert.equal(translate('en', 'nope.not_a_key'), 'nope.not_a_key');
  assert.equal(translate('pt-BR', 'nope.not_a_key'), 'nope.not_a_key');
  // An unexpected language value behaves as English.
  assert.equal(translate('fr' as 'en', 'common.save'), 'Save');
  assert.equal(translate('pt-BR', 'common.save'), 'Salvar');
});

test('tr uses settings.uiLanguage', () => {
  assert.equal(tr({ uiLanguage: 'en' }, 'common.today'), 'Today');
  assert.equal(tr({ uiLanguage: 'pt-BR' }, 'common.today'), 'Hoje');
  assert.equal(tr({ uiLanguage: 'pt-BR' }, 'common.in_days', { count: 1 }), 'em 1 dia');
  assert.equal(tr({ uiLanguage: 'pt-BR' }, 'common.in_days', { count: 3 }), 'em 3 dias');
  // Settings rows written before v4 have no uiLanguage → English.
  assert.equal(tr({} as { uiLanguage: 'en' }, 'common.today'), 'Today');
  assert.equal(tr({ uiLanguage: 'pt-BR' }, 'nope.key'), 'nope.key');
});

test('date words follow the UI language (en-GB vs pt-BR), English by default', () => {
  assert.equal(fmtDate('2026-12-01'), 'Tue 1 Dec');
  assert.match(fmtDate('2026-12-01', undefined, 'pt-BR'), /ter.*1.*dez/i);
  assert.equal(fmtMonth('2026-12', true), 'December 2026');
  assert.match(fmtMonth('2026-12', true, 'pt-BR'), /dezembro.*2026/i);
  assert.equal(relDay('2026-12-01', '2026-12-01'), 'Today');
  assert.equal(relDay('2026-12-02', '2026-12-01', 'pt-BR'), 'Amanhã');
});

test('whenFromNow says relative days, weeks and months in both languages', () => {
  const today = '2026-12-04';
  const cases: [string, string, string][] = [
    ['2026-12-04', 'Today', 'Hoje'],
    ['2026-12-05', 'Tomorrow', 'Amanhã'],
    ['2026-12-03', 'Yesterday', 'Ontem'],
    ['2026-11-29', '5 days ago', 'Há 5 dias'],
    ['2026-12-09', 'In 5 days', 'Em 5 dias'],
    ['2026-12-24', 'In 3 weeks', 'Em 3 semanas'],
    ['2027-03-04', 'In 3 months', 'Em 3 meses'],
  ];
  for (const [iso, en, pt] of cases) {
    assert.equal(whenFromNow(iso, today, 'en'), en, iso);
    assert.equal(whenFromNow(iso, today, 'pt-BR'), pt, iso);
  }
});

test('check-i18n flags literal JSX text and passes t() calls', () => {
  const bad = [
    "export function A({ t }: { t: (k: string) => string }) {",
    "  return (",
    "    <div title=\"Hello\">",
    "      Hello world",
    "      <input placeholder='Type here' aria-label=\"Search box\" />",
    "      <Row label=\"Name\" sub={t('a')} />",
    "      {'Inline literal'}",
    "    </div>",
    "  );",
    "}",
  ].join('\n');
  const found = checkSource('bad.tsx', bad, []);
  assert.deepEqual(found.map((f) => f.line), [3, 4, 5, 5, 6, 7]);
  assert.match(found[0]!.text, /Hello/);

  const good = [
    "export function B({ t, n }: { t: (k: string, v?: object) => string; n: number }) {",
    "  return (",
    "    <div title={t('x.title')} className=\"card wide\">",
    "      {t('x.body', { n })} · {n} R$ — 12/3",
    "      <input placeholder={t('x.ph')} aria-label={t('x.aria')} type=\"text\" />",
    "      <span>TMDB</span> <b>Face ID</b>",
    "      {/* comments are fine */}",
    "      <p>Streaming data by JustWatch</p>{/* i18n-ignore: required wording */}",
    "    </div>",
    "  );",
    "}",
  ].join('\n');
  assert.deepEqual(checkSource('good.tsx', good, ['TMDB', 'JustWatch', 'Face ID', 'R$']), []);
});
