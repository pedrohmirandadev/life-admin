// Document vault. The server only ever sees ciphertext: files and sensitive fields are
// encrypted in the browser (lib/vault-crypto.ts) before upload. Plain columns are limited
// to what reminders need: type, owner, expiry date, lead days.

import { json, readJson, str, int, oneOf, badRequest, notFound, HttpError, type Body } from '../core/http.ts';
import { all, first, run, newId, nowIso } from '../core/db.ts';
import { isValidDate, addDays } from '../core/dates.ts';
import { makeItem, nineAm, type TimedItemProvider } from '../core/timed-items.ts';
import { tr } from '../core/i18n.ts';
import type { Router } from '../core/router.ts';
import type { Env } from '../env.ts';
import type { DocTypeInfo, DocTypeKey, PrfEntry, TimedItem, VaultDoc } from '../../shared/types.ts';

export const DOC_TYPES: Record<DocTypeKey, DocTypeInfo> = {
  passport: { label: 'Passport', leadDays: 180 },
  national_id: { label: 'ID card', leadDays: 60 },
  drivers_licence: { label: "Driver's licence", leadDays: 60 },
  visa: { label: 'Visa / residence permit', leadDays: 90 },
  insurance: { label: 'Insurance policy', leadDays: 30 },
  vehicle: { label: 'Vehicle registration', leadDays: 30 },
  warranty: { label: 'Warranty', leadDays: 30 },
  contract: { label: 'Contract / lease', leadDays: 60 },
  receipt: { label: 'Receipt', leadDays: 30 },
  other: { label: 'Document', leadDays: 30 },
};
const TYPE_KEYS = Object.keys(DOC_TYPES) as DocTypeKey[];

const MAX_FILE_BYTES = 25 * 1024 * 1024;
const CRED_ID = /^[A-Za-z0-9_-]{1,1400}$/;
const B64 = /^[A-Za-z0-9+/]+={0,2}$/;

function b64(b: Body, key: string, opts: { required: false; max?: number }): string | null;
function b64(b: Body, key: string, opts?: { required?: boolean; max?: number }): string;
function b64(b: Body, key: string, { required = true, max = 200_000 }: { required?: boolean; max?: number } = {}): string | null {
  const v = b[key];
  if (v === undefined || v === null || v === '') {
    if (required) throw badRequest(`${key} is required`);
    return null;
  }
  if (typeof v !== 'string' || v.length > max || !B64.test(v)) throw badRequest(`${key} must be base64`);
  return v;
}

const PUBLIC_COLS = `d.id, d.type, d.owner_person_id, p.name AS owner_name, d.expiry_date, d.lead_days,
  d.enc_meta, d.enc_meta_iv, d.wrapped_key, d.wrapped_key_iv, d.file_iv, d.file_bytes, d.key_version, d.created_at, d.updated_at`;

async function getDoc(env: Env, id: string): Promise<VaultDoc> {
  const doc = await first<VaultDoc>(env, `SELECT ${PUBLIC_COLS} FROM vault_docs d LEFT JOIN people p ON p.id = d.owner_person_id WHERE d.id = ?`, id);
  if (!doc) throw notFound('Document not found');
  return doc;
}

interface PlainFields { type: DocTypeKey; owner_person_id: string | null; expiry_date: string | null; lead_days: number | null }

async function parsePlain(env: Env, b: Body, base?: VaultDoc): Promise<PlainFields> {
  const out: PlainFields = {
    type: 'type' in b || !base ? oneOf(b, 'type', TYPE_KEYS) : base.type,
    owner_person_id: base?.owner_person_id ?? null,
    expiry_date: base?.expiry_date ?? null,
    lead_days: base?.lead_days ?? null,
  };
  if ('owner_person_id' in b) {
    out.owner_person_id = str(b, 'owner_person_id', { required: false, max: 64 });
    if (out.owner_person_id && !(await first(env, 'SELECT id FROM people WHERE id = ?', out.owner_person_id))) {
      throw badRequest('Unknown owner_person_id');
    }
  }
  if ('expiry_date' in b) {
    out.expiry_date = str(b, 'expiry_date', { required: false, max: 10 });
    if (out.expiry_date && !isValidDate(out.expiry_date)) throw badRequest('expiry_date must be YYYY-MM-DD');
  }
  if ('lead_days' in b) out.lead_days = int(b, 'lead_days', { required: false, min: 0, max: 730 });
  return out;
}

export function register(router: Router): void {
  router.get('/api/vault/setup', async ({ env }) => {
    // Only the setup keys: `prf:*` rows (Face ID wraps) are served by /api/vault/prf, never mixed in here.
    const rows = await all<{ key: string; value: string }>(env, `SELECT key, value FROM vault_meta WHERE key IN ('salt', 'iterations', 'check_iv', 'check_ct')`);
    const meta = Object.fromEntries(rows.map((r) => [r.key, r.value]));
    return json({ configured: !!meta.salt, ...meta, types: DOC_TYPES });
  });

  router.put('/api/vault/setup', async ({ request, env }) => {
    const existing = await first(env, "SELECT value FROM vault_meta WHERE key = 'salt'");
    const docs = await first<{ n: number }>(env, 'SELECT COUNT(*) AS n FROM vault_docs');
    if (existing && (docs?.n ?? 0) > 0) throw new HttpError(409, 'The vault already holds documents; its passphrase cannot be replaced');
    const b = await readJson(request);
    const values: Record<string, string> = {
      salt: b64(b, 'salt', { max: 200 }),
      iterations: String(int(b, 'iterations', { min: 100_000, max: 5_000_000 })),
      check_iv: b64(b, 'check_iv', { max: 100 }),
      check_ct: b64(b, 'check_ct', { max: 500 }),
    };
    for (const [k, v] of Object.entries(values)) {
      await run(env, 'INSERT INTO vault_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', k, v);
    }
    // A new salt makes every Face ID wrap stale (their AAD binds the salt); drop them.
    await run(env, "DELETE FROM vault_meta WHERE key LIKE 'prf:%'");
    return json({ ok: true });
  });

  // ---- Face ID (passkey PRF) wraps of the master key. Opaque to the server: it cannot unwrap them.
  router.get('/api/vault/prf', async ({ env }) => {
    const rows = await all<{ key: string; value: string }>(env, "SELECT key, value FROM vault_meta WHERE key LIKE 'prf:%'");
    const live = new Set((await all<{ credential_id: string }>(env, 'SELECT credential_id FROM passkeys')).map((r) => r.credential_id));
    const entries: PrfEntry[] = [];
    for (const r of rows) {
      const credential_id = r.key.slice(4);
      try {
        const v = JSON.parse(r.value) as Record<string, unknown>;
        if (live.has(credential_id) && ['prf_salt', 'iv', 'wrapped'].every((k) => typeof v[k] === 'string')) {
          entries.push({ credential_id, prf_salt: v.prf_salt as string, iv: v.iv as string, wrapped: v.wrapped as string });
        }
      } catch { /* corrupt row: ignored, the passphrase still works */ }
    }
    return json({ entries });
  });

  router.put('/api/vault/prf/:credentialId', async ({ request, env, params }) => {
    const credentialId = params.credentialId!;
    if (!CRED_ID.test(credentialId)) throw badRequest('Bad credential id');
    if (!(await first(env, 'SELECT id FROM passkeys WHERE credential_id = ?', credentialId))) throw notFound('Passkey not found');
    const b = await readJson(request, 10_000);
    const value = JSON.stringify({ prf_salt: b64(b, 'prf_salt', { max: 100 }), iv: b64(b, 'iv', { max: 100 }), wrapped: b64(b, 'wrapped', { max: 400 }) });
    await run(env, 'INSERT INTO vault_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', `prf:${credentialId}`, value);
    return json({ ok: true });
  });

  router.delete('/api/vault/prf/:credentialId', async ({ env, params }) => {
    await run(env, 'DELETE FROM vault_meta WHERE key = ?', `prf:${params.credentialId}`);
    return json({ ok: true });
  });

  router.get('/api/vault/docs', async ({ env }) => json({
    docs: await all<VaultDoc>(env, `SELECT ${PUBLIC_COLS} FROM vault_docs d LEFT JOIN people p ON p.id = d.owner_person_id
                                     ORDER BY d.expiry_date IS NULL, d.expiry_date, d.created_at DESC`),
  }));

  router.post('/api/vault/docs', async ({ request, env }) => {
    const b = await readJson(request, 300_000);
    const plain = await parsePlain(env, b);
    const id = newId(), now = nowIso();
    await run(env,
      `INSERT INTO vault_docs (id, type, owner_person_id, expiry_date, lead_days, enc_meta, enc_meta_iv, wrapped_key, wrapped_key_iv, file_iv, key_version, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
      id, plain.type, plain.owner_person_id, plain.expiry_date, plain.lead_days,
      b64(b, 'enc_meta'), b64(b, 'enc_meta_iv', { max: 100 }), b64(b, 'wrapped_key', { max: 500 }), b64(b, 'wrapped_key_iv', { max: 100 }),
      b64(b, 'file_iv', { required: false, max: 100 }), now, now);
    return json({ doc: await getDoc(env, id) }, 201);
  });

  router.put('/api/vault/docs/:id', async ({ request, env, params }) => {
    const doc = await getDoc(env, params.id!);
    const b = await readJson(request, 300_000);
    const plain = await parsePlain(env, b, doc);
    const encMeta = 'enc_meta' in b ? b64(b, 'enc_meta') : doc.enc_meta;
    const encIv = 'enc_meta_iv' in b ? b64(b, 'enc_meta_iv', { max: 100 }) : doc.enc_meta_iv;
    await run(env,
      `UPDATE vault_docs SET type = ?, owner_person_id = ?, expiry_date = ?, lead_days = ?, enc_meta = ?, enc_meta_iv = ?, updated_at = ? WHERE id = ?`,
      plain.type, plain.owner_person_id, plain.expiry_date, plain.lead_days, encMeta, encIv, nowIso(), doc.id);
    return json({ doc: await getDoc(env, doc.id) });
  });

  router.put('/api/vault/docs/:id/file', async ({ request, env, params }) => {
    const doc = await getDoc(env, params.id!);
    if (!(request.headers.get('content-type') || '').startsWith('application/octet-stream')) {
      throw new HttpError(415, 'Send the encrypted file as application/octet-stream');
    }
    if (Number(request.headers.get('content-length') || 0) > MAX_FILE_BYTES) throw new HttpError(413, 'File too large (max 25 MB)');
    const bytes = await request.arrayBuffer();
    if (bytes.byteLength === 0) throw badRequest('Empty file');
    if (bytes.byteLength > MAX_FILE_BYTES) throw new HttpError(413, 'File too large (max 25 MB)');
    await env.VAULT.put(`docs/${doc.id}`, bytes, { httpMetadata: { contentType: 'application/octet-stream' } });
    await run(env, 'UPDATE vault_docs SET file_bytes = ?, updated_at = ? WHERE id = ?', bytes.byteLength, nowIso(), doc.id);
    return json({ doc: await getDoc(env, doc.id) });
  });

  router.get('/api/vault/docs/:id/file', async ({ env, params }) => {
    const doc = await getDoc(env, params.id!);
    const obj = await env.VAULT.get(`docs/${doc.id}`);
    if (!obj) throw notFound('No file stored for this document');
    return new Response(obj.body, {
      headers: { 'content-type': 'application/octet-stream', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' },
    });
  });

  router.delete('/api/vault/docs/:id', async ({ env, params }) => {
    const doc = await getDoc(env, params.id!);
    await env.VAULT.delete(`docs/${doc.id}`);
    await run(env, 'DELETE FROM vault_docs WHERE id = ?', doc.id);
    return json({ ok: true });
  });
}

export const provider: TimedItemProvider = {
  module: 'vault',
  async listTimedItems(env, settings) {
    const docs = await all<Pick<VaultDoc, 'id' | 'type' | 'expiry_date' | 'lead_days' | 'updated_at' | 'owner_name'>>(env,
      `SELECT d.id, d.type, d.expiry_date, d.lead_days, d.updated_at, p.name AS owner_name
         FROM vault_docs d LEFT JOIN people p ON p.id = d.owner_person_id WHERE d.expiry_date IS NOT NULL`);
    const items: TimedItem[] = [];
    for (const d of docs) {
      if (!d.expiry_date) continue;
      const t = DOC_TYPES[d.type] ?? DOC_TYPES.other;
      const typeKey = DOC_TYPES[d.type] ? d.type : 'other';
      const who = d.owner_name ? ` (${d.owner_name.split(/\s+/)[0]})` : '';
      const lead = d.lead_days ?? t.leadDays;
      if (lead > 0) {
        items.push(makeItem({
          module: 'vault', entityId: d.id, kind: 'doc_renewal_start',
          title: tr(settings, 'vault.title_renewal', { type: tr(settings, `vault.type_lc.${typeKey}`), who }), date: addDays(d.expiry_date, -lead),
          tz: settings.timezone, alertsMinutesBefore: [nineAm(0)], updatedAt: d.updated_at,
        }));
      }
      items.push(makeItem({
        module: 'vault', entityId: d.id, kind: 'doc_expiry',
        title: tr(settings, 'vault.title_expires', { type: tr(settings, `vault.type.${typeKey}`), who }), date: d.expiry_date,
        tz: settings.timezone, alertsMinutesBefore: [nineAm(1)], updatedAt: d.updated_at,
      }));
    }
    return items;
  },
};
