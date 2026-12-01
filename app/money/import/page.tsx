'use client';

import { useState } from 'react';
import { del, get, post } from '../../../lib/api';
import { fmtDate } from '../../../lib/format';
import type { Account, Category, ImportBatch, ImportPreview } from '../../../shared/types';
import { useApp, useT } from '../../../components/app-context';
import { catLabel } from '../../../lib/i18n/money';
import { Chip, Empty, ErrorCard, Group, Loading, PageHeader, Row, Section, useLoad, useMoney } from '../../../components/ui';

/** Read a file as text; OFX from Brazilian banks is often Windows-1252, so retry when UTF-8 shows replacement marks. */
async function readText(file: File): Promise<string> {
  const buf = await file.arrayBuffer();
  const utf8 = new TextDecoder('utf-8').decode(buf);
  return utf8.includes('�') ? new TextDecoder('windows-1252').decode(buf) : utf8;
}

type Preview = ImportPreview & { balance_applies?: boolean };

const SOURCE_KEY: Record<string, string> = { nubank_account_csv: 'money.src_nubank_account', nubank_card_csv: 'money.src_nubank_card', ofx: 'money.src_ofx' };

export default function ImportPage() {
  const { toast, confirm } = useApp();
  const t = useT();
  const sourceLabel = (s: string): string | undefined => (SOURCE_KEY[s] ? t(SOURCE_KEY[s]!) : undefined);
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

  const header = <PageHeader title={t('money.import')} subtitle={t('money.import_sub')} back={{ href: '/money', label: t('money.title') }} />;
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
      toast(e instanceof Error ? e.message : t('money.err_read'), 'bad');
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
      toast(t('money.imported', { count: r.batch.rows_new }));
      setPreview(null); setFile(null); setOverrides({});
      reload();
    } catch (e) {
      toast(e instanceof Error ? e.message : t('money.err_import'), 'bad');
    } finally { setBusy(false); }
  };

  const fresh = preview?.rows.filter((r) => r.status === 'new') ?? [];
  return (
    <>
      {header}
      <div className="card">
        <label>{t('money.account')}
          <select value={accountId} onChange={(e) => { setAccountId(e.target.value); setOverrides({}); if (file) void runPreview(e.target.value, file); else setPreview(null); }}>
            {data.accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
        </label>
        <label>{t('money.file')}
          <input type="file" accept=".csv,.ofx,.qfx,text/csv" onChange={(e) => { const f = e.target.files?.[0] ?? null; e.target.value = ''; void pick(f); }} />
        </label>
        <p className="muted small">{t('money.import_privacy')}</p>
      </div>

      {preview && (
        <>
          <Section title={sourceLabel(preview.source) ?? t('money.preview')} />
          <div className="card">
            <div className="grid3">
              <div className="stat"><div className="label">{t('money.new')}</div><div className="value good">{preview.counts.new}</div></div>
              <div className="stat"><div className="label">{t('money.already_imported')}</div><div className="value">{preview.counts.duplicate}</div></div>
              <div className="stat"><div className="label">{t('money.errors')}</div><div className={`value ${preview.counts.error ? 'bad' : ''}`}>{preview.counts.error}</div></div>
            </div>
            {preview.balance && preview.balance_applies !== false && (
              <label className="row"><span>{t('money.set_balance_to', { amount: m.money(preview.balance.amount_minor), date: fmtDate(preview.balance.date) })}</span>
                <input type="checkbox" className="check" checked={setBalance} onChange={(e) => setSetBalance(e.target.checked)} /></label>
            )}
            {preview.balance && preview.balance_applies === false && (
              <p className="muted small">{t('money.balance_older', { date: fmtDate(preview.balance.date) })}</p>
            )}
            <div className="actions"><button disabled={busy || (!fresh.length && !preview.balance)} onClick={() => void commit()}>{t('money.import_n', { count: fresh.length })}</button></div>
          </div>
          <Group>
            {preview.rows.slice(0, 300).map((r) => (
              <Row key={r.line} icon={r.status === 'error' ? 'alert' : 'card'} color={r.status === 'error' ? 'var(--red)' : r.status === 'duplicate' ? 'var(--gray)' : 'var(--green)'}
                title={r.payee || '—'} sub={r.status === 'error' ? r.error : `${r.date ? fmtDate(r.date) : ''}${r.status === 'duplicate' ? ` · ${t('money.already_imported_lc')}` : ''}`}
                value={r.amount_minor === null ? '' : m.money(r.amount_minor)} valueClass={(r.amount_minor ?? 0) > 0 ? 'good' : ''}>
                {r.status === 'new' && (
                  <select aria-label={t('money.category')} value={overrides[r.line] ?? r.category_id ?? ''} onChange={(e) => setOverrides({ ...overrides, [r.line]: e.target.value })}>
                    {data.categories.map((c) => <option key={c.id} value={c.id}>{catLabel(t, c.id, c.name)}</option>)}
                  </select>
                )}
              </Row>
            ))}
          </Group>
          {preview.rows.length > 300 && <p className="group-foot">{t('money.first_300', { total: preview.rows.length })}</p>}
        </>
      )}

      <Section title={t('money.past_imports')} />
      <Group>
        {data.batches.length ? data.batches.map((b) => (
          <Row key={b.id} icon="import" color={b.undone_at ? 'var(--gray)' : 'var(--blue)'} title={b.file_name || sourceLabel(b.source) || b.source}
            sub={`${fmtDate(b.created_at.slice(0, 10))} · ${`${t('money.batch_new', { count: b.rows_new })}, ${t('money.batch_skipped', { count: b.rows_duplicate })}`}`}
            value={b.undone_at ? <Chip tone="muted">{t('money.undone')}</Chip> : undefined}>
            {!b.undone_at && (
              <button className="small secondary" onClick={async () => {
                if (await confirm(t('money.undo_confirm'), { confirmLabel: t('money.undo_import') })) { await del(`/api/import/batches/${b.id}`); toast(t('money.import_undone')); reload(); }
              }}>{t('money.undo')}</button>
            )}
          </Row>
        )) : <Empty>{t('money.no_imports')}</Empty>}
      </Group>
    </>
  );
}
