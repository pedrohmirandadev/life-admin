// Vault texts follow settings.uiLanguage: TimedItem titles (server) and doc type names (client dictionary).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getSettings, newId, nowIso, run } from '../worker/core/db.ts';
import { createD1, applyMigrations, createR2 } from '../scripts/shims.ts';
import * as vault from '../worker/modules/vault.ts';
import { EN, PT } from '../lib/i18n/index.ts';
import { SERVER_EN, SERVER_PT } from '../worker/core/i18n.ts';
import type { Env } from '../worker/env.ts';

async function seed(): Promise<Env> {
  const DB = createD1();
  applyMigrations(DB);
  const env: Env = { DB, VAULT: createR2(), APP_PASSWORD: 'x', SESSION_SECRET: 'x'.repeat(40) };
  for (const type of ['passport', 'national_id', 'other']) {
    await run(env, `INSERT INTO vault_docs (id, type, expiry_date, lead_days, enc_meta, enc_meta_iv, wrapped_key, wrapped_key_iv, key_version, created_at, updated_at)
      VALUES (?, ?, '2027-06-01', NULL, 'AA==', 'AA==', 'AA==', 'AA==', 1, ?, ?)`, newId(), type, nowIso(), nowIso());
  }
  return env;
}

test('doc expiry title in pt-BR (en unchanged, ids identical)', async () => {
  const env = await seed();
  const base = await getSettings(env);
  const en = await vault.provider.listTimedItems(env, { ...base, uiLanguage: 'en' });
  const pt = await vault.provider.listTimedItems(env, { ...base, uiLanguage: 'pt-BR' });
  const titles = (items: typeof en, kind: string): string[] => items.filter((i) => i.kind === kind).map((i) => i.title).sort();
  assert.deepEqual(titles(en, 'doc_expiry'), ['Document expires', 'ID card expires', 'Passport expires']);
  assert.deepEqual(titles(en, 'doc_renewal_start'), ['Start document renewal', 'Start id card renewal', 'Start passport renewal']);
  assert.deepEqual(titles(pt, 'doc_expiry'), ['Documento vence', 'Passaporte vence', 'RG vence']);
  assert.deepEqual(titles(pt, 'doc_renewal_start'), ['Começar a renovar RG', 'Começar a renovar documento', 'Começar a renovar passaporte'].sort());
  assert.deepEqual(en.map((i) => i.id).sort(), pt.map((i) => i.id).sort());
});

test('vault dictionaries: pt has the same keys and placeholders as en', () => {
  const ph = (s: string): string => (s.match(/\{\w+\}/g) ?? []).sort().join();
  for (const [E, P] of [[EN, PT], [SERVER_EN, SERVER_PT]] as const) {
    for (const k of Object.keys(E).filter((x) => x.startsWith('vault.'))) {
      assert.ok(P[k], `missing pt ${k}`);
      assert.equal(ph(P[k]!), ph(E[k]!), k);
    }
  }
});
