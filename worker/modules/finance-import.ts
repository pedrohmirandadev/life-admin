// Statement import: preview → commit (with category overrides) → undo. Files only, no bank access.

import { json, readJson, str, bool, badRequest, notFound, HttpError, type Body } from '../core/http.ts';
import { all, first, run, newId, nowIso } from '../core/db.ts';
import { normalizePayee } from '../core/text.ts';
import { detectSource, parseStatement } from './finance-parse.ts';
import { makeGuesser } from './finance-categorize.ts';
import { getAccount } from './finance-data.ts';
import type { Router } from '../core/router.ts';
import type { Env } from '../env.ts';
import type { ImportBatch, ImportPreview, ImportRow, ImportSource, Settings } from '../../shared/types.ts';

export const MAX_IMPORT_BYTES = 2 * 1024 * 1024;
const SOURCES: readonly ImportSource[] = ['nubank_account_csv', 'nubank_card_csv', 'ofx'];

export interface PreparedRow extends ImportRow { note: string | null }
export interface PreparedImport { preview: ImportPreview; rows: PreparedRow[] }

async function sha256Hex(s: string): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

const chunks = <T>(a: T[], n: number): T[][] => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, (i + 1) * n));

async function existingRefs(env: Env, accountId: string, refs: string[]): Promise<Set<string>> {
  const found = new Set<string>();
  for (const part of chunks(refs, 200)) {
    const rows = await all<{ import_ref: string }>(env,
      'SELECT import_ref FROM transactions WHERE account_id = ? AND import_ref IN (SELECT value FROM json_each(?))', accountId, JSON.stringify(part));
    for (const r of rows) found.add(r.import_ref);
  }
  return found;
}

/** Parse a file and mark every row new / duplicate / error. Nothing is written. */
export async function prepareImport(env: Env, input: { accountId: string; content: string; fileName: string | null; source?: ImportSource | null }): Promise<PreparedImport> {
  if (new TextEncoder().encode(input.content).length > MAX_IMPORT_BYTES) throw new HttpError(413, 'File is too big (2 MB max)');
  if (!(await getAccount(env, input.accountId))) throw badRequest('Unknown account_id');
  const source = input.source ?? detectSource(input.content);
  const parsed = parseStatement(input.content, source);

  // Refs: the source's id when there is one, otherwise sha256(date|amount|payee|n-th occurrence).
  const seenKeys = new Map<string, number>();
  const rows: PreparedRow[] = [];
  for (const p of parsed.rows) {
    let ref = p.ref;
    if (!p.error && !ref) {
      const key = `${p.date}|${p.amountMinor}|${normalizePayee(p.payee)}`;
      const n = (seenKeys.get(key) ?? 0) + 1;
      seenKeys.set(key, n);
      ref = await sha256Hex(`${key}|${n}`);
    }
    rows.push({
      line: p.line, date: p.date, amount_minor: p.amountMinor, payee: p.payee, category_id: null, import_ref: ref,
      status: p.error ? 'error' : 'new', ...(p.error ? { error: p.error } : {}), note: p.note,
    });
  }
  const known = await existingRefs(env, input.accountId, rows.filter((r) => r.status === 'new' && r.import_ref).map((r) => r.import_ref!));
  const inFile = new Set<string>();
  const guess = await makeGuesser(env);
  for (const r of rows) {
    if (r.status !== 'new') continue;
    if (known.has(r.import_ref!) || inFile.has(r.import_ref!)) r.status = 'duplicate';
    inFile.add(r.import_ref!);
    r.category_id = guess(r.payee, r.amount_minor!);
  }
  const counts = { new: 0, duplicate: 0, error: 0 };
  for (const r of rows) counts[r.status]++;
  const preview: ImportPreview = {
    source, account_id: input.accountId, file_name: input.fileName,
    rows: rows.map(({ note: _note, ...r }) => r), counts,
    balance: parsed.balance ? { amount_minor: parsed.balance.amountMinor, date: parsed.balance.date } : null,
  };
  return { preview, rows };
}

export async function commitImport(env: Env, settings: Settings, input: {
  accountId: string; content: string; fileName: string | null; source?: ImportSource | null;
  overrides?: Map<number, string>; setBalance?: boolean;
}) {
  const { preview, rows } = await prepareImport(env, input);
  const account = (await getAccount(env, input.accountId))!;
  for (const [line, cat] of input.overrides ?? []) {
    if (!rows.some((r) => r.line === line)) continue;
    if (!(await first(env, 'SELECT id FROM categories WHERE id = ?', cat))) throw badRequest(`Unknown category_id for line ${line}`);
    rows.find((r) => r.line === line)!.category_id = cat;
  }
  const batchId = newId(), now = nowIso();
  await run(env,
    `INSERT INTO import_batches (id, account_id, source, file_name, rows_new, rows_duplicate, rows_error, created_at) VALUES (?, ?, ?, ?, 0, 0, 0, ?)`,
    batchId, account.id, preview.source, input.fileName, now);

  const fresh = rows.filter((r) => r.status === 'new');
  let inserted = 0;
  for (const part of chunks(fresh, 100)) {
    const payload = part.map((r) => ({ id: newId(), date: r.date, amount: r.amount_minor, cat: r.category_id, payee: r.payee, note: r.note, ref: r.import_ref }));
    const res = await run(env,
      `INSERT OR IGNORE INTO transactions (id, date, amount_minor, currency, category_id, payee, note, created_at, account_id, import_ref, import_batch_id)
       SELECT json_extract(value, '$.id'), json_extract(value, '$.date'), json_extract(value, '$.amount'), ?,
              json_extract(value, '$.cat'), json_extract(value, '$.payee'), json_extract(value, '$.note'), ?, ?,
              json_extract(value, '$.ref'), ?
         FROM json_each(?)`,
      account.currency, now, account.id, batchId, JSON.stringify(payload));
    inserted += res.meta?.changes ?? 0;
  }
  const dupes = preview.counts.duplicate + (fresh.length - inserted);
  await run(env, 'UPDATE import_batches SET rows_new = ?, rows_duplicate = ?, rows_error = ? WHERE id = ?', inserted, dupes, preview.counts.error, batchId);

  if (input.setBalance && preview.balance) {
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
    const { preview } = await prepareImport(env, parseInput(await readJson(request, BODY_MAX)));
    return json(preview);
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
    const removed = await run(env, 'DELETE FROM transactions WHERE import_batch_id = ?', batch.id);
    await run(env, 'UPDATE import_batches SET undone_at = COALESCE(undone_at, ?) WHERE id = ?', nowIso(), batch.id);
    return json({ ok: true, removed: removed.meta?.changes ?? 0 });
  });
}

