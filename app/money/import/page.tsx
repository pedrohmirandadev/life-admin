'use client';

import { useState } from 'react';
import { del, get, post } from '../../../lib/api';
import { fmtDate } from '../../../lib/format';
import type { Account, Category, ImportBatch, ImportPreview } from '../../../shared/types';
import { useApp } from '../../../components/app-context';
import { Chip, Empty, ErrorCard, Group, Loading, PageHeader, Row, Section, useLoad, useMoney } from '../../../components/ui';

/** Read a file as text; OFX from Brazilian banks is often Windows-1252, so retry when UTF-8 shows replacement marks. */
async function readText(file: File): Promise<string> {
  const buf = await file.arrayBuffer();
  const utf8 = new TextDecoder('utf-8').decode(buf);
  return utf8.includes('�') ? new TextDecoder('windows-1252').decode(buf) : utf8;
}

type Preview = ImportPreview & { balance_applies?: boolean };

const SOURCE_LABEL: Record<string, string> = { nubank_account_csv: 'Nubank account CSV', nubank_card_csv: 'Nubank card CSV', ofx: 'OFX statement' };

export default function ImportPage() {
  const { toast, confirm } = useApp();
  const m = useMoney();
  const { data, error, reload } = useLoad(async () => {
    const [a, c, b] = await Promise.all([get<{ accounts: Account[] }>('/api/accounts'), get<{ categories: Category[] }>('/api/categories'), get<{ batches: ImportBatch[] }>('/api/import/batches')]);
    return { accounts: a.accounts, categories: c.categories, batches: b.batches };
  });
  const [accountId, setAccountId] = useState('acc_main');
  const [file, setFile] = useState<{ name: string; content: string } | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [overrides, setOverrides] = useState<Record<number, string>>({});
  const [setBalance, setSetBalance] = useState(true);
  const [busy, setBusy] = useState(false);

  const header = <PageHeader title="Import" subtitle="Nubank CSV or an OFX statement" back={{ href: '/money', label: 'Money' }} />;
  if (error) return <>{header}<ErrorCard error={error} retry={reload} /></>;
  if (!data) return <>{header}<Loading /></>;

  const body = (): Record<string, unknown> => ({ account_id: accountId, content: file!.content, file_name: file!.name });
  const runPreview = async (acc: string, f: { name: string; content: string }): Promise<void> => {
    setBusy(true);
    try {
      let target = acc;
      let p = await post<Preview>('/api/import/preview', { account_id: target, content: f.content, file_name: f.name });
      // Card files belong to the card account: switch and preview again so the counts are for that account.
      if (p.source === 'nubank_card_csv' && target === 'acc_main' && data.accounts.some((a) => a.id === 'acc_card')) {
        target = 'acc_card';
        setAccountId(target);
        p = await post<Preview>('/api/import/preview', { account_id: target, content: f.content, file_name: f.name });
      }
      setPreview(p);
      setSetBalance(p.balance_applies !== false);
    } catch (e) {
      setPreview(null);
      toast(e instanceof Error ? e.message : 'Could not read that file', 'bad');
    } finally { setBusy(false); }
  };
  const pick = async (f: File | null): Promise<void> => {
    setPreview(null); setOverrides({});
    if (!f) { setFile(null); return; }
    const loaded = { name: f.name, content: await readText(f) };
    setFile(loaded);
    await runPreview(accountId, loaded);
  };

  const commit = async (): Promise<void> => {
    if (!file || !preview) return;
    setBusy(true);
    try {
      const r = await post<{ batch: ImportBatch }>('/api/import/commit', {
        ...body(), set_balance: setBalance && !!preview.balance && preview.balance_applies !== false,
        overrides: Object.entries(overrides).map(([line, category_id]) => ({ line: Number(line), category_id })),
      });
      toast(`Imported ${r.batch.rows_new} transactions`);
      setPreview(null); setFile(null); setOverrides({});
      reload();
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Import failed', 'bad');
    } finally { setBusy(false); }
  };

  const fresh = preview?.rows.filter((r) => r.status === 'new') ?? [];
  return (
    <>
      {header}
      <div className="card">
        <label>Account
          <select value={accountId} onChange={(e) => { setAccountId(e.target.value); setOverrides({}); if (file) void runPreview(e.target.value, file); else setPreview(null); }}>
            {data.accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
        </label>
        <label>File
          <input type="file" accept=".csv,.ofx,.qfx,text/csv" onChange={(e) => { const f = e.target.files?.[0] ?? null; e.target.value = ''; void pick(f); }} />
        </label>
        <p className="muted small">The file stays between you and your own server. No bank passwords are ever needed.</p>
      </div>

      {preview && (
        <>
          <Section title={SOURCE_LABEL[preview.source] ?? 'Preview'} />
          <div className="card">
            <div className="grid3">
              <div className="stat"><div className="label">New</div><div className="value good">{preview.counts.new}</div></div>
              <div className="stat"><div className="label">Already imported</div><div className="value">{preview.counts.duplicate}</div></div>
              <div className="stat"><div className="label">Errors</div><div className={`value ${preview.counts.error ? 'bad' : ''}`}>{preview.counts.error}</div></div>
            </div>
            {preview.balance && preview.balance_applies !== false && (
              <label className="row"><span>Set balance to {m.money(preview.balance.amount_minor)} ({fmtDate(preview.balance.date)})</span>
                <input type="checkbox" className="check" checked={setBalance} onChange={(e) => setSetBalance(e.target.checked)} /></label>
            )}
            {preview.balance && preview.balance_applies === false && (
              <p className="muted small">This statement’s balance ({fmtDate(preview.balance.date)}) is older than the balance already set, so it won’t replace it.</p>
            )}
            <div className="actions"><button disabled={busy || (!fresh.length && !preview.balance)} onClick={() => void commit()}>Import {fresh.length} transactions</button></div>
          </div>
          <Group>
            {preview.rows.slice(0, 300).map((r) => (
              <Row key={r.line} icon={r.status === 'error' ? 'alert' : 'card'} color={r.status === 'error' ? 'var(--red)' : r.status === 'duplicate' ? 'var(--gray)' : 'var(--green)'}
                title={r.payee || '—'} sub={r.status === 'error' ? r.error : `${r.date ? fmtDate(r.date) : ''}${r.status === 'duplicate' ? ' · already imported' : ''}`}
                value={r.amount_minor === null ? '' : m.money(r.amount_minor)} valueClass={(r.amount_minor ?? 0) > 0 ? 'good' : ''}>
                {r.status === 'new' && (
                  <select aria-label="Category" value={overrides[r.line] ?? r.category_id ?? ''} onChange={(e) => setOverrides({ ...overrides, [r.line]: e.target.value })}>
                    {data.categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                  </select>
                )}
              </Row>
            ))}
          </Group>
          {preview.rows.length > 300 && <p className="group-foot">Showing the first 300 of {preview.rows.length} rows; all new rows are imported.</p>}
        </>
      )}

      <Section title="Past imports" />
      <Group>
        {data.batches.length ? data.batches.map((b) => (
          <Row key={b.id} icon="import" color={b.undone_at ? 'var(--gray)' : 'var(--blue)'} title={b.file_name || SOURCE_LABEL[b.source] || b.source}
            sub={`${fmtDate(b.created_at.slice(0, 10))} · ${b.rows_new} new, ${b.rows_duplicate} skipped`}
            value={b.undone_at ? <Chip tone="muted">Undone</Chip> : undefined}>
            {!b.undone_at && (
              <button className="small secondary" onClick={async () => {
                if (await confirm('Remove all transactions from this import?', { confirmLabel: 'Undo import' })) { await del(`/api/import/batches/${b.id}`); toast('Import undone'); reload(); }
              }}>Undo</button>
            )}
          </Row>
        )) : <Empty>No imports yet.</Empty>}
      </Group>
    </>
  );
}
