'use client';

import { Suspense, useEffect, useRef, useState, type FormEvent } from 'react';
import { useSearchParams } from 'next/navigation';
import { del, get, getBytes, post, put } from '../../lib/api';
import { daysBetween, fmtDate } from '../../lib/format';
import * as vc from '../../lib/vault-crypto';
import {
  FLAG_ENROL, FLAG_OFFER_DECLINED, FLAG_PRF_UNAVAILABLE, getFlag, newPrfSalt, passkeysSupported, prfForVault, setFlag, shouldOfferFaceId,
} from '../../lib/passkey-client';
import type { DocTypeKey, PasskeyInfo, PersonWithNext, PrfEntry, VaultDoc, VaultMeta, VaultSetup } from '../../shared/types';
import { useApp } from '../../components/app-context';
import { str, type Field } from '../../components/FormDialog';
import { Empty, ErrorCard, Loading, PageHeader, useLoad } from '../../components/ui';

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

const FACE_FAILED = 'Face ID couldn’t unlock the vault — use your passphrase';
const OFFER_MAX_MS = 2 * 60 * 1000; // same as the vault's own auto-lock

function UnlockVault({ setup, entries, onUnlocked }: { setup: VaultSetup; entries: PrfEntry[]; onUnlocked: (key: CryptoKey) => void }) {
  const { toast } = useApp();
  const enrolRequested = typeof window !== 'undefined' && getSession(FLAG_ENROL);
  const faceAvailable = entries.length > 0 && passkeysSupported();
  const [showPass, setShowPass] = useState(!faceAvailable || enrolRequested);
  const [pw, setPw] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // After a passphrase unlock: hold the key (and passphrase) while we offer Face ID for next time.
  const [offer, setOffer] = useState<CryptoKey | null>(null);
  const offerRef = useRef<CryptoKey | null>(null);
  offerRef.current = offer;

  // The held key must obey the same locks as an unlocked vault: leaving the app, the app lock event, 2 minutes.
  useEffect(() => {
    if (!offer) return;
    const drop = (): void => { setOffer(null); setPw(''); setShowPass(true); setError('The vault locked — enter your passphrase again'); };
    const hidden = (): void => { if (document.hidden) drop(); };
    const timer = setTimeout(drop, OFFER_MAX_MS);
    window.addEventListener('life-admin:lock', drop);
    document.addEventListener('visibilitychange', hidden);
    return () => { clearTimeout(timer); window.removeEventListener('life-admin:lock', drop); document.removeEventListener('visibilitychange', hidden); };
  }, [offer]);

  async function faceUnlock(): Promise<void> {
    setError(null);
    setBusy(true);
    try {
      const r = await prfForVault(entries);
      if (!r) throw new Error('no prf');
      const output = new Uint8Array(r.output);
      try {
        const entry = entries.find((e) => e.credential_id === r.credentialId);
        if (!entry || !setup.salt) throw new Error('no entry');
        const key = await vc.unwrapWithPrf(entry, r.output, setup.salt);
        await vc.verifyMasterKey(key, setup); // never accept a key that doesn't open this vault
        onUnlocked(key);
      } finally { output.fill(0); }
    } catch {
      setError(FACE_FAILED);
      setShowPass(true);
    } finally { setBusy(false); }
  }

  async function submit(e: FormEvent<HTMLFormElement>): Promise<void> {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const key = await vc.unlockVault(pw, setup);
      if (await canOfferFaceId(entries, enrolRequested)) setOffer(key);
      else { setPw(''); clearSession(FLAG_ENROL); onUnlocked(key); }
    } catch (err) { setError(err instanceof Error ? err.message : 'Could not unlock'); } finally { setBusy(false); }
  }

  async function enableFaceId(key: CryptoKey): Promise<void> {
    setBusy(true);
    setError(null);
    let bits: Uint8Array | null = null;
    try {
      const salt = newPrfSalt();
      const r = await prfForVault([], salt.bytes); // first: it needs the tap's user gesture
      if (!r) {
        setFlag(FLAG_PRF_UNAVAILABLE);
        toast('This phone or passkey can’t unlock the vault with Face ID (it needs iOS 18 or newer). Your passphrase still works.', 'bad');
      } else {
        const prfBytes = new Uint8Array(r.output);
        try {
          bits = await vc.deriveMasterBits(pw, setup);
          const entry = await vc.wrapMasterBits(bits, r.output, setup.salt ?? '', r.credentialId, salt.b64);
          await put(`/api/vault/prf/${encodeURIComponent(r.credentialId)}`, { prf_salt: entry.prf_salt, iv: entry.iv, wrapped: entry.wrapped });
          toast('Face ID is on for the vault');
        } finally { prfBytes.fill(0); }
      }
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Could not turn on Face ID', 'bad');
    } finally {
      bits?.fill(0);
      setPw('');
      setBusy(false);
      clearSession(FLAG_ENROL);
      if (offerRef.current === key) onUnlocked(key); // not if the vault locked meanwhile
    }
  }

  function notNow(key: CryptoKey): void {
    setFlag(FLAG_OFFER_DECLINED); // remembered on this device; the Security page can still turn it on
    clearSession(FLAG_ENROL);
    setPw('');
    onUnlocked(key);
  }

  if (offer) {
    return (
      <div className="card">
        <h2>Use Face ID for the vault next time?</h2>
        <p className="muted small">Your phone will keep a wrapped copy of the vault key that only Face ID on this passkey can open. Your passphrase keeps working.</p>
        {error && <p className="error">{error}</p>}
        <button className="full" disabled={busy} onClick={() => void enableFaceId(offer)}>{busy ? 'Working…' : 'Use Face ID for the vault next time'}</button>
        <button className="ghost full" disabled={busy} onClick={() => notNow(offer)}>Not now</button>
      </div>
    );
  }
  return (
    <div className="card">
      <h2>Vault locked</h2>
      <p className="muted small">It locks itself after 2 minutes, when you leave the app, or when the app locks.</p>
      {enrolRequested && <p className="small">Enter your passphrase to turn on Face ID for the vault.</p>}
      {faceAvailable && (
        <button className="full" disabled={busy} onClick={() => void faceUnlock()}>{busy && !showPass ? 'Waiting for Face ID…' : 'Unlock with Face ID'}</button>
      )}
      {error && <p className="error">{error}</p>}
      {showPass ? (
        <form onSubmit={(e) => void submit(e)}>
          <label className="field"><span>Passphrase</span><input type="password" autoComplete="current-password" required value={pw} onChange={(e) => setPw(e.target.value)} /></label>
          <button type="submit" className={faceAvailable ? 'secondary full' : 'full'} disabled={busy}>{busy ? 'Unlocking…' : 'Unlock with passphrase'}</button>
        </form>
      ) : (
        <button className="ghost full" onClick={() => setShowPass(true)}>Use passphrase instead</button>
      )}
    </div>
  );
}

const getSession = (k: string): boolean => { try { return sessionStorage.getItem(k) === '1'; } catch { return false; } };
const clearSession = (k: string): void => { try { sessionStorage.removeItem(k); } catch { /* ignore */ } };

/** Some passkey has no vault entry yet and this device hasn't said no (prf_enabled is only a hint). `force` = asked from Security. */
async function canOfferFaceId(entries: PrfEntry[], force: boolean): Promise<boolean> {
  try {
    if (!passkeysSupported()) return false;
    const { passkeys } = await get<{ passkeys: PasskeyInfo[] }>('/api/passkeys');
    return shouldOfferFaceId({
      supported: true, passkeys, entryCredentialIds: entries.map((e) => e.credential_id),
      unavailable: force ? false : getFlag(FLAG_PRF_UNAVAILABLE), declined: force ? false : getFlag(FLAG_OFFER_DECLINED),
    });
  } catch { return false; }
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
  return <Suspense fallback={<Loading />}><VaultScreen /></Suspense>;
}

function VaultScreen() {
  const app = useApp();
  const { vaultKey, setVaultKey, openForm, toast, confirm, showDialog, closeDialog, today } = app;
  // When the vault locks itself (2-minute timer, app hidden), close any open document or edit sheet:
  // decrypted content must not stay on screen or in the iOS app-switcher snapshot.
  const hadKey = useRef(!!vaultKey);
  useEffect(() => {
    if (hadKey.current && !vaultKey) closeDialog();
    hadKey.current = !!vaultKey;
  }, [vaultKey, closeDialog]);
  const { data, error, reload } = useLoad(async () => {
    const setup = await get<VaultSetup>('/api/vault/setup');
    if (!setup.configured || !vaultKey) {
      const entries = setup.configured ? (await get<{ entries: PrfEntry[] }>('/api/vault/prf').catch(() => ({ entries: [] as PrfEntry[] }))).entries : [];
      return { setup, entries, docs: [] as DocWithMeta[], people: [] as PersonWithNext[], key: null as CryptoKey | null };
    }
    const [{ docs }, { people }] = await Promise.all([
      get<{ docs: VaultDoc[] }>('/api/vault/docs'),
      get<{ people: PersonWithNext[] }>('/api/people'),
    ]);
    const metas = await Promise.all(docs.map((d) => vc.decryptMeta(vaultKey, d).catch((): VaultMeta => ({ title: '(cannot decrypt)' }))));
    return { setup, entries: [] as PrfEntry[], docs: docs.map((doc, i) => ({ doc, meta: metas[i]! })), people, key: vaultKey as CryptoKey | null };
  }, [vaultKey]);

  // Deep link `/vault?doc=<id>` (from Renewals): once unlocked and the docs are decrypted, open that document once.
  const wantedDoc = useSearchParams()?.get('doc') ?? null;
  const openedDoc = useRef<string | null>(null);
  const openDocRef = useRef<((item: DocWithMeta) => void) | null>(null);
  useEffect(() => {
    if (!wantedDoc || !vaultKey || !data || data.key !== vaultKey || openedDoc.current === wantedDoc) return;
    openedDoc.current = wantedDoc;
    const item = data.docs.find((d) => d.doc.id === wantedDoc);
    if (item) openDocRef.current?.(item);
    else toast('That document is no longer in the vault', 'bad');
  }, [wantedDoc, vaultKey, data, toast]);

  // The app shell announces an app lock (idle or returning after a long time away): drop the key at once.
  useEffect(() => {
    const drop = (): void => setVaultKey(null);
    window.addEventListener('life-admin:lock', drop);
    return () => window.removeEventListener('life-admin:lock', drop);
  }, [setVaultKey]);

  const header = <PageHeader title="Vault" action={vaultKey ? <button className="ghost" onClick={() => setVaultKey(null)}>Lock</button> : undefined} />;
  if (error) return <>{header}<ErrorCard error={error} retry={reload} /></>;
  if (!data) return <>{header}<Loading /></>;
  const { setup, entries, docs, people } = data;
  if (!setup.configured) return <>{header}<CreateVault onCreated={setVaultKey} /></>;
  if (!vaultKey) return <>{header}<UnlockVault setup={setup} entries={entries} onUnlocked={setVaultKey} /></>;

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

  openDocRef.current = openDoc;

  return (
    <>
      {header}
      <div className="card">
        {docs.length ? (
          <ul className="list">
            {docs.map((item) => {
              const { doc: d, meta: m } = item;
              const type = setup.types[d.type] ?? setup.types.other;
              let badge = null;
              if (d.expiry_date) {
                const days = daysBetween(today, d.expiry_date);
                const lead = d.lead_days ?? type.leadDays;
                badge = days < 0 ? <span className="chip warn">Expired</span>
                  : days <= lead ? <span className="chip warn">Expires in {days} d</span>
                    : <span className="chip muted">Until {fmtDate(d.expiry_date, { month: 'short', year: 'numeric' })}</span>;
              }
              return (
                <li key={d.id} className="row tap" onClick={() => openDoc(item)}>
                  <div>
                    <div className="title">{m.title || type.label}</div>
                    <div className="sub">{[type.label, d.owner_name].filter(Boolean).join(' · ')}</div>
                  </div>
                  {badge}
                </li>
              );
            })}
          </ul>
        ) : <Empty>Add your passport, ID, insurance, warranties… You’ll be reminded before they expire.</Empty>}
        <button className="full" onClick={addDoc}>Add document</button>
      </div>
      <p className="muted small center">Encrypted on this device · AES-256-GCM</p>
    </>
  );
}
