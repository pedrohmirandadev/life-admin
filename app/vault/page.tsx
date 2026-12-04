'use client';

import { useState, type FormEvent } from 'react';
import { del, get, getBytes, post, put } from '../../lib/api';
import { daysBetween, fmtDate } from '../../lib/format';
import * as vc from '../../lib/vault-crypto';
import type { DocTypeKey, PersonWithNext, VaultDoc, VaultMeta, VaultSetup } from '../../shared/types';
import { useApp } from '../../components/app-context';
import { str, type Field } from '../../components/FormDialog';
import { AddRow, Chip, Empty, ErrorCard, Group, Loading, PageHeader, Row, useLoad, type IconName } from '../../components/ui';

/** Icon and colour per document type in the list. */
const DOC_LOOK: Record<DocTypeKey, { icon: IconName; color: string }> = {
  passport: { icon: 'person', color: 'var(--blue)' },
  national_id: { icon: 'person', color: 'var(--indigo)' },
  drivers_licence: { icon: 'car', color: 'var(--blue)' },
  visa: { icon: 'suitcase', color: 'var(--teal)' },
  insurance: { icon: 'shield', color: 'var(--green)' },
  vehicle: { icon: 'car', color: 'var(--orange)' },
  warranty: { icon: 'check', color: 'var(--mint)' },
  contract: { icon: 'doc', color: 'var(--brown)' },
  receipt: { icon: 'receipt', color: 'var(--gray)' },
  other: { icon: 'doc', color: 'var(--gray)' },
};

const MAX_FILE = 25 * 1024 * 1024;

function CreateVault({ onCreated }: { onCreated: (key: CryptoKey) => void }) {
  const [p1, setP1] = useState('');
  const [p2, setP2] = useState('');
  const [error, setError] = useState<string | null>(null);
  async function submit(e: FormEvent<HTMLFormElement>): Promise<void> {
    e.preventDefault();
    setError(null);
    try {
      if (p1 !== p2) throw new Error('The two passphrases are different');
      const { setup, key } = await vc.createVault(p1);
      await put('/api/vault/setup', { ...setup });
      onCreated(key);
    } catch (err) { setError(err instanceof Error ? err.message : 'Could not create the vault'); }
  }
  return (
    <form className="card" onSubmit={submit}>
      <h2>Set your vault passphrase</h2>
      <p className="small">Documents are encrypted on this phone before upload. The server never sees them.</p>
      <p className="small warn">If you forget this passphrase, the documents cannot be recovered by anyone. Write it down somewhere safe.</p>
      <label className="field"><span>Passphrase (10+ characters)</span><input type="password" autoComplete="new-password" minLength={10} required value={p1} onChange={(e) => setP1(e.target.value)} /></label>
      <label className="field"><span>Repeat it</span><input type="password" autoComplete="new-password" required value={p2} onChange={(e) => setP2(e.target.value)} /></label>
      {error && <p className="error">{error}</p>}
      <button type="submit" className="full">Create vault</button>
    </form>
  );
}

function UnlockVault({ setup, onUnlocked }: { setup: VaultSetup; onUnlocked: (key: CryptoKey) => void }) {
  const [pw, setPw] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function submit(e: FormEvent<HTMLFormElement>): Promise<void> {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try { onUnlocked(await vc.unlockVault(pw, setup)); } catch (err) { setError(err instanceof Error ? err.message : 'Could not unlock'); } finally { setBusy(false); }
  }
  return (
    <form className="card" onSubmit={submit}>
      <h2>Vault locked</h2>
      <p className="muted small">It locks itself after 2 minutes or when you leave the app.</p>
      <label className="field"><span>Passphrase</span><input type="password" autoComplete="current-password" required value={pw} onChange={(e) => setPw(e.target.value)} /></label>
      {error && <p className="error">{error}</p>}
      <button type="submit" className="full" disabled={busy}>{busy ? 'Unlocking…' : 'Unlock'}</button>
    </form>
  );
}

interface DocWithMeta { doc: VaultDoc; meta: VaultMeta }

function DocView({ item, setup, onEdit, onDelete, onClose }: {
  item: DocWithMeta; setup: VaultSetup; onEdit: () => void; onDelete: () => void; onClose: () => void;
}) {
  const { vaultKey, toast } = useApp();
  const { doc: d, meta: m } = item;
  const type = setup.types[d.type] ?? setup.types.other;
  const [fileUrl, setFileUrl] = useState<string | null>(null);
  async function showFile(): Promise<void> {
    try {
      if (!vaultKey) throw new Error('Vault is locked');
      const cipher = await getBytes(`/api/vault/docs/${d.id}/file`);
      const plain = await vc.decryptFile(vaultKey, d, cipher);
      const url = URL.createObjectURL(new Blob([plain], { type: m.mime || 'application/octet-stream' }));
      setFileUrl(url);
      setTimeout(() => URL.revokeObjectURL(url), 5 * 60 * 1000);
    } catch (e) { toast(e instanceof Error ? e.message : 'Could not open the file', 'bad'); }
  }
  return (
    <div className="dialog-body">
      <h2>{m.title || type.label}</h2>
      <p className="muted small">{[type.label, d.owner_name, d.expiry_date ? `expires ${fmtDate(d.expiry_date, { day: 'numeric', month: 'long', year: 'numeric' })}` : null].filter(Boolean).join(' · ')}</p>
      {m.number && <p><strong>Number: </strong>{m.number}</p>}
      {m.notes && <p className="small">{m.notes}</p>}
      {fileUrl && (
        <div>
          {(m.mime || '').startsWith('image/') && <img className="preview" src={fileUrl} alt={m.title || 'Document'} />}
          <a className="btn secondary" href={fileUrl} download={m.fileName || 'document'} target="_blank" rel="noopener noreferrer">Open file</a>
        </div>
      )}
      <div className="actions">
        {d.file_bytes ? <button onClick={() => void showFile()}>Show file</button> : null}
        <button className="secondary" onClick={onEdit}>Edit</button>
        <button className="danger" onClick={onDelete}>Delete</button>
        <button className="ghost" onClick={onClose}>Close</button>
      </div>
    </div>
  );
}

export default function VaultPage() {
  const app = useApp();
  const { vaultKey, setVaultKey, openForm, toast, confirm, showDialog, closeDialog, today } = app;
  const { data, error, reload } = useLoad(async () => {
    const setup = await get<VaultSetup>('/api/vault/setup');
    if (!setup.configured || !vaultKey) return { setup, docs: [] as DocWithMeta[], people: [] as PersonWithNext[] };
    const [{ docs }, { people }] = await Promise.all([
      get<{ docs: VaultDoc[] }>('/api/vault/docs'),
      get<{ people: PersonWithNext[] }>('/api/people'),
    ]);
    const metas = await Promise.all(docs.map((d) => vc.decryptMeta(vaultKey, d).catch((): VaultMeta => ({ title: '(cannot decrypt)' }))));
    return { setup, docs: docs.map((doc, i) => ({ doc, meta: metas[i]! })), people };
  }, [vaultKey]);

  const header = <PageHeader title="Vault" action={vaultKey ? <button className="ghost" onClick={() => setVaultKey(null)}>Lock</button> : undefined} />;
  if (error) return <>{header}<ErrorCard error={error} retry={reload} /></>;
  if (!data) return <>{header}<Loading /></>;
  const { setup, docs, people } = data;
  if (!setup.configured) return <>{header}<CreateVault onCreated={setVaultKey} /></>;
  if (!vaultKey) return <>{header}<UnlockVault setup={setup} onUnlocked={setVaultKey} /></>;

  const fields = (d?: VaultDoc, m: VaultMeta = {}): Field[] => [
    { name: 'type', label: 'Type', type: 'select', value: d?.type ?? 'passport', options: Object.entries(setup.types).map(([k, v]) => ({ value: k, label: v.label })) },
    { name: 'title', label: 'Name (encrypted)', value: m.title ?? '', max: 120, placeholder: 'My passport' },
    { name: 'number', label: 'Document number (encrypted)', value: m.number ?? '', max: 120 },
    { name: 'owner', label: 'Whose is it', type: 'select', value: d?.owner_person_id ?? '', options: [{ value: '', label: 'Mine' }, ...people.map((p) => ({ value: p.id, label: p.name }))] },
    { name: 'expiry', label: 'Expiry date', type: 'date', value: d?.expiry_date ?? '', hint: 'Leave empty if it never expires.' },
    { name: 'lead', label: 'Remind me this many days before', type: 'number', min: 0, maxValue: 730, value: d?.lead_days ?? '', hint: 'Empty = sensible default for the type (e.g. 180 for passports).' },
    { name: 'notes', label: 'Notes (encrypted)', type: 'textarea', value: m.notes ?? '' },
  ];
  const plain = (v: Record<string, unknown>) => ({
    type: str(v.type as string) as DocTypeKey, owner_person_id: str(v.owner as string) || null,
    expiry_date: str(v.expiry as string) || null, lead_days: str(v.lead as string) === '' ? null : Number(v.lead),
  });

  const addDoc = (): void => openForm({
    title: 'Add document',
    submitLabel: 'Encrypt & save',
    fields: [...fields(), { name: 'file', label: 'Photo or PDF (optional, max 25 MB)', type: 'file', accept: 'image/*,application/pdf' }],
    onSubmit: async (v) => {
      const file = v.file instanceof File ? v.file : null;
      if (file && file.size > MAX_FILE) throw new Error('File is larger than 25 MB');
      const bytes = file ? new Uint8Array(await file.arrayBuffer()) : null;
      const meta: VaultMeta = { title: str(v.title), number: str(v.number), notes: str(v.notes), fileName: file?.name ?? null, mime: file?.type ?? null };
      const { payload, fileCipher } = await vc.encryptDocument(vaultKey, meta, bytes);
      const { doc } = await post<{ doc: VaultDoc }>('/api/vault/docs', { ...payload, ...plain(v) });
      if (fileCipher) await put(`/api/vault/docs/${doc.id}/file`, fileCipher);
      toast('Document saved');
      reload();
    },
  });

  const editDoc = (item: DocWithMeta): void => openForm({
    title: 'Edit document',
    fields: fields(item.doc, item.meta),
    onSubmit: async (v) => {
      const enc = await vc.reencryptMeta(vaultKey, item.doc, { ...item.meta, title: str(v.title), number: str(v.number), notes: str(v.notes) });
      await put(`/api/vault/docs/${item.doc.id}`, { ...enc, ...plain(v) });
      toast('Saved');
      reload();
    },
  });

  const openDoc = (item: DocWithMeta): void => showDialog(
    <DocView
      item={item} setup={setup} onClose={closeDialog} onEdit={() => editDoc(item)}
      onDelete={async () => {
        if (await confirm('Delete this document and its file for good? This cannot be undone.')) {
          await del(`/api/vault/docs/${item.doc.id}`);
          toast('Deleted');
          reload();
        }
      }}
    />,
  );

  return (
    <>
      {header}
      <Group>
        {docs.length === 0 && <Empty>Add your passport, ID, insurance, warranties… You’ll be reminded before they expire.</Empty>}
        {docs.map((item) => {
          const { doc: d, meta: m } = item;
          const type = setup.types[d.type] ?? setup.types.other;
          const look = DOC_LOOK[d.type] ?? DOC_LOOK.other;
          let badge = null;
          if (d.expiry_date) {
            const days = daysBetween(today, d.expiry_date);
            const lead = d.lead_days ?? type.leadDays;
            badge = days < 0 ? <Chip tone="bad">Expired</Chip>
              : days <= lead ? <Chip tone="warn">Expires in {days} d</Chip>
                : <span className="small">Until {fmtDate(d.expiry_date, { month: 'short', year: 'numeric' })}</span>;
          }
          return (
            <Row key={d.id} icon={look.icon} color={look.color} title={m.title || type.label}
              sub={[type.label, d.owner_name].filter(Boolean).join(' · ')} value={badge ?? undefined} onClick={() => openDoc(item)} />
          );
        })}
        <AddRow label="Add document" onClick={addDoc} />
      </Group>
      <p className="muted small center">Encrypted on this device · AES-256-GCM</p>
    </>
  );
}
