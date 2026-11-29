// Statement import: preview → commit (with category overrides) → undo. Files only, no bank access.

import { json, readJson, str, bool, badRequest, notFound, HttpError, type Body } from '../core/http.ts';
import { all, first, run, newId, nowIso } from '../core/db.ts';
import { detectSource, parseStatement } from './finance-parse.ts';
import { makeGuesser } from './finance-categorize.ts';
import { getAccount } from './finance-data.ts';
import type { Router } from '../core/router.ts';
import type { Env } from '../env.ts';
import type { ImportBatch, ImportPreview, ImportRow, ImportSource, Settings } from '../../shared/types.ts';

export const MAX_IMPORT_BYTES = 2 * 1024 * 1024;
const SOURCES: readonly ImportSource[] = ['nubank_account_csv', 'nubank_card_csv', 'ofx'];

export interface PreparedRow extends ImportRow { note: string | null; restore: boolean }

/** Fast deterministic 53-bit hash (cyrb53) → "h:" + hex. Used only for the fallback import ref. */
function cyrb53(str: string): string {
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507); h1 ^= Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507); h2 ^= Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return 'h:' + (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16);
}

/** Digit-preserving key so "Parcela 4/10" and "Parcela 5/10" stay different. */
const titleKey = (s: string | null): string => (s ?? '').toLowerCase().trim().replace(/\s+/g, ' ');

const chunks = <T>(a: T[], n: number): T[][] => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, (i + 1) * n));

export const MAX_IMPORT_ROWS = 2000;
const REF_CHUNK = 1000;
const INSERT_CHUNK = 500;

interface Existing { import_ref: string; deleted_at: string | null; undone_at: string | null }

async function existingRefs(env: Env, accountId: string, refs: string[]): Promise<Map<string, Existing>> {
  const found = new Map<string, Existing>();
  for (const part of chunks(refs, REF_CHUNK)) {
    const rows = await all<Existing>(env,
      `SELECT t.import_ref, t.deleted_at, b.undone_at FROM transactions t LEFT JOIN import_batches b ON b.id = t.import_batch_id
        WHERE t.account_id = ? AND t.import_ref IN (SELECT value FROM json_each(?))`, accountId, JSON.stringify(part));
    for (const r of rows) found.set(r.import_ref, r);
  }
  return found;
}

/** Parse a file and mark every row new / duplicate / error. Nothing is written. */
export async function prepareImport(env: Env, input: { accountId: string; content: string; fileName: string | null; source?: ImportSource | null }) {
  if (new TextEncoder().encode(input.content).length > MAX_IMPORT_BYTES) throw new HttpError(413, 'File is too big (2 MB max)');
  const account = await getAccount(env, input.accountId);
  if (!account) throw badRequest('Unknown account_id');
  const source = input.source ?? detectSource(input.content);
  const parsed = parseStatement(input.content, source);
  if (parsed.rows.length > MAX_IMPORT_ROWS) throw new HttpError(413, `This file has more than ${MAX_IMPORT_ROWS.toLocaleString('en-US')} lines — export a shorter period`);

  // Refs: the source's id when there is one, otherwise a hash of date|amount|title|n-th occurrence.
  const seenKeys = new Map<string, number>();
  const seenIds = new Set<string>();
  const rows: PreparedRow[] = [];
  for (const p of parsed.rows) {
    let ref = p.ref;
    let error = p.error;
    if (!error && ref) {
      if (seenIds.has(ref)) error = 'Repeated id in this file';
      seenIds.add(ref);
    } else if (!error) {
      const key = `${p.date}|${p.amountMinor}|${titleKey(p.payee)}`;
      const n = (seenKeys.get(key) ?? 0) + 1;
      seenKeys.set(key, n);
      ref = cyrb53(`${key}|${n}`);
    }
    rows.push({
      line: p.line, date: p.date, amount_minor: p.amountMinor, payee: p.payee, category_id: null, import_ref: ref,
      status: error ? 'error' : 'new', ...(error ? { error } : {}), note: p.note, restore: false,
    });
  }
  const known = await existingRefs(env, input.accountId, rows.filter((r) => r.status === 'new').map((r) => r.import_ref!));
  const guess = await makeGuesser(env);
  for (const r of rows) {
    if (r.status !== 'new') continue;
    const ex = known.get(r.import_ref!);
    // Rows removed by "undo import" come back; rows the user deleted by hand stay deleted.
    if (ex) { if (ex.deleted_at && ex.undone_at) r.restore = true; else r.status = 'duplicate'; }
    r.category_id = guess(r.payee, r.amount_minor!);
  }
  const counts = { new: 0, duplicate: 0, error: 0 };
  for (const r of rows) counts[r.status]++;
  const balanceApplies = !!parsed.balance && (!account.anchor_date || parsed.balance.date >= account.anchor_date);
  const preview: ImportPreview = {
    source, account_id: input.accountId, file_name: input.fileName,
    rows: rows.map(({ note: _note, restore: _restore, ...r }) => r), counts,
    balance: parsed.balance ? { amount_minor: parsed.balance.amountMinor, date: parsed.balance.date } : null,
  };
  return { preview, rows, account, balanceApplies };
}

export async function commitImport(env: Env, settings: Settings, input: {
  accountId: string; content: string; fileName: string | null; source?: ImportSource | null;
  overrides?: Map<number, string>; setBalance?: boolean;
}) {
  const { preview, rows, account, balanceApplies } = await prepareImport(env, input);
  if (input.overrides?.size) {
    const valid = new Set((await all<{ id: string }>(env, 'SELECT id FROM categories')).map((c) => c.id));
    for (const [line, cat] of input.overrides) {
      const row = rows.find((r) => r.line === line);
      if (!row) continue;
      if (!valid.has(cat)) throw badRequest(`Unknown category_id for line ${line}`);
      row.category_id = cat;
    }
  }
  const batchId = newId(), now = nowIso();
  const fresh = rows.filter((r) => r.status === 'new');
  const toPayload = (r: PreparedRow) => ({ id: newId(), date: r.date, amount: r.amount_minor, cat: r.category_id, payee: r.payee, note: r.note, ref: r.import_ref });
  let done = 0;
  try {
    for (const part of chunks(fresh.filter((r) => !r.restore), INSERT_CHUNK)) {
      const res = await run(env,
        `INSERT OR IGNORE INTO transactions (id, date, amount_minor, currency, category_id, payee, note, created_at, account_id, import_ref, import_batch_id)
         SELECT json_extract(value, '$.id'), json_extract(value, '$.date'), json_extract(value, '$.amount'), ?,
                json_extract(value, '$.cat'), json_extract(value, '$.payee'), json_extract(value, '$.note'), ?, ?,
                json_extract(value, '$.ref'), ?
           FROM json_each(?)`,
        account.currency, now, account.id, batchId, JSON.stringify(part.map(toPayload)));
      done += res.meta?.changes ?? 0;
    }
    for (const part of chunks(fresh.filter((r) => r.restore), INSERT_CHUNK)) {
      const payload = JSON.stringify(part.map(toPayload));
      const res = await run(env,
        `UPDATE transactions SET deleted_at = NULL, import_batch_id = ?,
                category_id = COALESCE((SELECT json_extract(j.value, '$.cat') FROM json_each(?) j WHERE json_extract(j.value, '$.ref') = transactions.import_ref), category_id)
          WHERE account_id = ? AND deleted_at IS NOT NULL AND import_ref IN (SELECT json_extract(value, '$.ref') FROM json_each(?))`,
        batchId, payload, account.id, payload);
      done += res.meta?.changes ?? 0;
    }
  } finally {
    // The batch row is written last, with the counts of what really got in.
    await run(env,
      `INSERT INTO import_batches (id, account_id, source, file_name, rows_new, rows_duplicate, rows_error, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      batchId, account.id, preview.source, input.fileName, done, preview.counts.duplicate + (fresh.length - done), preview.counts.error, now);
  }
  if (input.setBalance && preview.balance && balanceApplies) {
    await run(env, 'UPDATE accounts SET anchor_balance_minor = ?, anchor_date = ?, updated_at = ? WHERE id = ?',
      preview.balance.amount_minor, preview.balance.date, nowIso(), account.id);
  }
  void settings;
  return {
    batch: (await first<ImportBatch>(env, 'SELECT * FROM import_batches WHERE id = ?', batchId))!,
    account: (await getAccount(env, account.id))!,
  };
}

function parseInput(b: Body): { accountId: string; content: string; fileName: string | null; source: ImportSource | null } {
  if (typeof b.content !== 'string' || !b.content.trim()) throw badRequest('content is required');
  const source = b.source === undefined || b.source === null || b.source === '' ? null : b.source;
  if (source !== null && !SOURCES.includes(source as ImportSource)) throw badRequest(`source must be one of: ${SOURCES.join(', ')}`);
  return {
    accountId: str(b, 'account_id', { max: 64 }), content: b.content, fileName: str(b, 'file_name', { required: false, max: 200 }),
    source: source as ImportSource | null,
  };
}

export function registerImport(router: Router): void {
  const BODY_MAX = MAX_IMPORT_BYTES * 3;
  router.post('/api/import/preview', async ({ request, env }) => {
    const { preview, balanceApplies } = await prepareImport(env, parseInput(await readJson(request, BODY_MAX)));
    // balance_applies: the statement balance is at least as new as the one already set.
    return json({ ...preview, balance_applies: balanceApplies });
  });

  router.post('/api/import/commit', async ({ request, env, settings }) => {
    const b = await readJson(request, BODY_MAX);
    const overrides = new Map<number, string>();
    if (b.overrides !== undefined) {
      if (!Array.isArray(b.overrides)) throw badRequest('overrides must be a list');
      for (const o of b.overrides as Body[]) {
        if (!o || typeof o.line !== 'number' || typeof o.category_id !== 'string') throw badRequest('Each override needs line and category_id');
        overrides.set(o.line, o.category_id);
      }
    }
    const result = await commitImport(env, settings, { ...parseInput(b), overrides, setBalance: bool(b, 'set_balance', false) });
    return json(result, 201);
  });

  router.get('/api/import/batches', async ({ env }) =>
    json({ batches: await all<ImportBatch>(env, 'SELECT * FROM import_batches ORDER BY created_at DESC, id LIMIT 50') }));

  router.delete('/api/import/batches/:id', async ({ env, params }) => {
    const batch = await first<ImportBatch>(env, 'SELECT * FROM import_batches WHERE id = ?', params.id);
    if (!batch) throw notFound('Import not found');
    // Soft delete (rows come back if the same file is imported again). Rows the user already deleted by hand
    // are detached from the batch first so they stay deleted.
    await run(env, 'UPDATE transactions SET import_batch_id = NULL WHERE import_batch_id = ? AND deleted_at IS NOT NULL', batch.id);
    const removed = await run(env, 'UPDATE transactions SET deleted_at = ? WHERE import_batch_id = ? AND deleted_at IS NULL', nowIso(), batch.id);
    await run(env, 'UPDATE import_batches SET undone_at = COALESCE(undone_at, ?) WHERE id = ?', nowIso(), batch.id);
    return json({ ok: true, removed: removed.meta?.changes ?? 0 });
  });
}

