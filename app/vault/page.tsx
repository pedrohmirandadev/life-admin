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
import { useApp, useT } from '../../components/app-context';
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
  const t = useT();
  const [p1, setP1] = useState('');
  const [p2, setP2] = useState('');
  const [error, setError] = useState<string | null>(null);
  async function submit(e: FormEvent<HTMLFormElement>): Promise<void> {
    e.preventDefault();
    setError(null);
    try {
      if (p1 !== p2) throw new Error(t('vault.create.mismatch'));
      const { setup, key } = await vc.createVault(p1);
      await put('/api/vault/setup', { ...setup });
      onCreated(key);
    } catch (err) { setError(err instanceof Error ? err.message : t('vault.create.failed')); }
  }
  return (
    <form className="card" onSubmit={submit}>
      <h2>{t('vault.create.title')}</h2>
      <p className="small">{t('vault.create.intro')}</p>
      <p className="small warn">{t('vault.create.warn')}</p>
      <label className="field"><span>{t('vault.create.pass')}</span><input type="password" autoComplete="new-password" minLength={10} required value={p1} onChange={(e) => setP1(e.target.value)} /></label>
      <label className="field"><span>{t('vault.create.repeat')}</span><input type="password" autoComplete="new-password" required value={p2} onChange={(e) => setP2(e.target.value)} /></label>
      {error && <p className="error">{error}</p>}
      <button type="submit" className="full">{t('vault.create.submit')}</button>
    </form>
  );
}

const OFFER_MAX_MS = 2 * 60 * 1000; // same as the vault's own auto-lock

function UnlockVault({ setup, entries, onUnlocked }: { setup: VaultSetup; entries: PrfEntry[]; onUnlocked: (key: CryptoKey) => void }) {
  const { toast } = useApp();
  const t = useT();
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
    const drop = (): void => { setOffer(null); setPw(''); setShowPass(true); setError(t('vault.lock.relocked')); };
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
      setError(t('vault.face.failed'));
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
    } catch (err) { setError(err instanceof Error ? err.message : t('vault.unlock.failed')); } finally { setBusy(false); }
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
        toast(t('vault.face.unsupported'), 'bad');
      } else {
        const prfBytes = new Uint8Array(r.output);
        try {
          bits = await vc.deriveMasterBits(pw, setup);
          const entry = await vc.wrapMasterBits(bits, r.output, setup.salt ?? '', r.credentialId, salt.b64);
          await put(`/api/vault/prf/${encodeURIComponent(r.credentialId)}`, { prf_salt: entry.prf_salt, iv: entry.iv, wrapped: entry.wrapped });
          toast(t('vault.face.on'));
        } finally { prfBytes.fill(0); }
      }
    } catch (err) {
      toast(err instanceof Error ? err.message : t('vault.face.enable_failed'), 'bad');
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
        <h2>{t('vault.offer.title')}</h2>
        <p className="muted small">{t('vault.offer.body')}</p>
        {error && <p className="error">{error}</p>}
        <button className="full" disabled={busy} onClick={() => void enableFaceId(offer)}>{busy ? t('vault.working') : t('vault.offer.yes')}</button>
        <button className="ghost full" disabled={busy} onClick={() => notNow(offer)}>{t('vault.offer.no')}</button>
      </div>
    );
  }
  return (
    <div className="card">
      <h2>{t('vault.locked.title')}</h2>
      <p className="muted small">{t('vault.locked.body')}</p>
      {enrolRequested && <p className="small">{t('vault.locked.enrol')}</p>}
      {faceAvailable && (
        <button className="full" disabled={busy} onClick={() => void faceUnlock()}>{busy && !showPass ? t('vault.face.waiting') : t('vault.face.unlock')}</button>
      )}
      {error && <p className="error">{error}</p>}
      {showPass ? (
        <form onSubmit={(e) => void submit(e)}>
          <label className="field"><span>{t('vault.passphrase')}</span><input type="password" autoComplete="current-password" required value={pw} onChange={(e) => setPw(e.target.value)} /></label>
          <button type="submit" className={faceAvailable ? 'secondary full' : 'full'} disabled={busy}>{busy ? t('vault.unlocking') : t('vault.unlock.pass')}</button>
        </form>
      ) : (
        <button className="ghost full" onClick={() => setShowPass(true)}>{t('vault.use_pass')}</button>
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
  const t = useT();
  const { doc: d, meta: m } = item;
  const typeLabel = t(`vault.type.${setup.types[d.type] ? d.type : 'other'}`);
  const [fileUrl, setFileUrl] = useState<string | null>(null);
  async function showFile(): Promise<void> {
    try {
      if (!vaultKey) throw new Error(t('vault.locked_error'));
      const cipher = await getBytes(`/api/vault/docs/${d.id}/file`);
      const plain = await vc.decryptFile(vaultKey, d, cipher);
      const url = URL.createObjectURL(new Blob([plain], { type: m.mime || 'application/octet-stream' }));
      setFileUrl(url);
      setTimeout(() => URL.revokeObjectURL(url), 5 * 60 * 1000);
    } catch (e) { toast(e instanceof Error ? e.message : t('vault.doc.open_failed'), 'bad'); }
  }
  return (
    <div className="dialog-body">
      <h2>{m.title || typeLabel}</h2>
      <p className="muted small">{[typeLabel, d.owner_name, d.expiry_date ? t('vault.doc.expires_on', { date: fmtDate(d.expiry_date, { day: 'numeric', month: 'long', year: 'numeric' }) }) : null].filter(Boolean).join(' · ')}</p>
      {m.number && <p><strong>{t('vault.doc.number')}</strong>{m.number}</p>}
      {m.notes && <p className="small">{m.notes}</p>}
      {fileUrl && (
        <div>
          {(m.mime || '').startsWith('image/') && <img className="preview" src={fileUrl} alt={m.title || t('vault.doc.fallback_alt')} />}
          <a className="btn secondary" href={fileUrl} download={m.fileName || 'document'} target="_blank" rel="noopener noreferrer">{t('vault.doc.open_file')}</a>
        </div>
      )}
      <div className="actions">
        {d.file_bytes ? <button onClick={() => void showFile()}>{t('vault.doc.show_file')}</button> : null}
        <button className="secondary" onClick={onEdit}>{t('vault.edit')}</button>
        <button className="danger" onClick={onDelete}>{t('vault.delete')}</button>
        <button className="ghost" onClick={onClose}>{t('vault.close')}</button>
      </div>
    </div>
  );
}

export default function VaultPage() {
  return <Suspense fallback={<Loading />}><VaultScreen /></Suspense>;
}

function VaultScreen() {
  const app = useApp();
  const t = useT();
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
    const metas = await Promise.all(docs.map((d) => vc.decryptMeta(vaultKey, d).catch((): VaultMeta => ({ title: t('vault.cannot_decrypt') }))));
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
    else toast(t('vault.doc.gone'), 'bad');
  }, [wantedDoc, vaultKey, data, toast, t]);

  // The app shell announces an app lock (idle or returning after a long time away): drop the key at once.
  useEffect(() => {
    const drop = (): void => setVaultKey(null);
    window.addEventListener('life-admin:lock', drop);
    return () => window.removeEventListener('life-admin:lock', drop);
  }, [setVaultKey]);

  const header = <PageHeader title={t('vault.title')} action={vaultKey ? <button className="ghost" onClick={() => setVaultKey(null)}>{t('vault.lock')}</button> : undefined} />;
  if (error) return <>{header}<ErrorCard error={error} retry={reload} /></>;
  if (!data) return <>{header}<Loading /></>;
  const { setup, entries, docs, people } = data;
  if (!setup.configured) return <>{header}<CreateVault onCreated={setVaultKey} /></>;
  if (!vaultKey) return <>{header}<UnlockVault setup={setup} entries={entries} onUnlocked={setVaultKey} /></>;

  const fields = (d?: VaultDoc, m: VaultMeta = {}): Field[] => [
    { name: 'type', label: t('vault.f.type'), type: 'select', value: d?.type ?? 'passport', options: Object.entries(setup.types).map(([k, v]) => ({ value: k, label: t(`vault.type.${k}`) })) },
    { name: 'title', label: t('vault.f.name'), value: m.title ?? '', max: 120, placeholder: t('vault.f.name_ph') },
    { name: 'number', label: t('vault.f.number'), value: m.number ?? '', max: 120 },
    { name: 'owner', label: t('vault.f.owner'), type: 'select', value: d?.owner_person_id ?? '', options: [{ value: '', label: t('vault.f.mine') }, ...people.map((p) => ({ value: p.id, label: p.name }))] },
    { name: 'expiry', label: t('vault.f.expiry'), type: 'date', value: d?.expiry_date ?? '', hint: t('vault.f.expiry_hint') },
    { name: 'lead', label: t('vault.f.lead'), type: 'number', min: 0, maxValue: 730, value: d?.lead_days ?? '', hint: t('vault.f.lead_hint') },
    { name: 'notes', label: t('vault.f.notes'), type: 'textarea', value: m.notes ?? '' },
  ];
  const plain = (v: Record<string, unknown>) => ({
    type: str(v.type as string) as DocTypeKey, owner_person_id: str(v.owner as string) || null,
    expiry_date: str(v.expiry as string) || null, lead_days: str(v.lead as string) === '' ? null : Number(v.lead),
  });

  const addDoc = (): void => openForm({
    title: t('vault.add.title'),
    submitLabel: t('vault.add.submit'),
    fields: [...fields(), { name: 'file', label: t('vault.f.file'), type: 'file', accept: 'image/*,application/pdf' }],
    onSubmit: async (v) => {
      const file = v.file instanceof File ? v.file : null;
      if (file && file.size > MAX_FILE) throw new Error(t('vault.file.too_big'));
      const bytes = file ? new Uint8Array(await file.arrayBuffer()) : null;
      const meta: VaultMeta = { title: str(v.title), number: str(v.number), notes: str(v.notes), fileName: file?.name ?? null, mime: file?.type ?? null };
      const { payload, fileCipher } = await vc.encryptDocument(vaultKey, meta, bytes);
      const { doc } = await post<{ doc: VaultDoc }>('/api/vault/docs', { ...payload, ...plain(v) });
      if (fileCipher) await put(`/api/vault/docs/${doc.id}/file`, fileCipher);
      toast(t('vault.saved_doc'));
      reload();
    },
  });

  const editDoc = (item: DocWithMeta): void => openForm({
    title: t('vault.edit.title'),
    fields: fields(item.doc, item.meta),
    onSubmit: async (v) => {
      const enc = await vc.reencryptMeta(vaultKey, item.doc, { ...item.meta, title: str(v.title), number: str(v.number), notes: str(v.notes) });
      await put(`/api/vault/docs/${item.doc.id}`, { ...enc, ...plain(v) });
      toast(t('vault.saved'));
      reload();
    },
  });

  const openDoc = (item: DocWithMeta): void => showDialog(
    <DocView
      item={item} setup={setup} onClose={closeDialog} onEdit={() => editDoc(item)}
      onDelete={async () => {
        if (await confirm(t('vault.delete.confirm'))) {
          await del(`/api/vault/docs/${item.doc.id}`);
          toast(t('vault.deleted'));
          reload();
        }
      }}
    />,
  );

  openDocRef.current = openDoc;

  return (
    <>
      {header}
      <Group>
        {docs.length === 0 && <Empty>{t('vault.empty')}</Empty>}
        {docs.map((item) => {
          const { doc: d, meta: m } = item;
          const type = setup.types[d.type] ?? setup.types.other;
          const typeLabel = t(`vault.type.${setup.types[d.type] ? d.type : 'other'}`);
          const look = DOC_LOOK[d.type] ?? DOC_LOOK.other;
          let badge = null;
          if (d.expiry_date) {
            const days = daysBetween(today, d.expiry_date);
            const lead = d.lead_days ?? type.leadDays;
            badge = days < 0 ? <Chip tone="bad">{t('vault.badge.expired')}</Chip>
              : days <= lead ? <Chip tone="warn">{t('vault.badge.in_days', { days })}</Chip>
                : <span className="small">{t('vault.badge.until', { date: fmtDate(d.expiry_date, { month: 'short', year: 'numeric' }) })}</span>;
          }
          return (
            <Row key={d.id} icon={look.icon} color={look.color} title={m.title || typeLabel}
              sub={[typeLabel, d.owner_name].filter(Boolean).join(' · ')} value={badge ?? undefined} onClick={() => openDoc(item)} />
          );
        })}
        <AddRow label={t('vault.add.title')} onClick={addDoc} />
      </Group>
      <p className="muted small center">{t('vault.footer')}</p>
    </>
  );
}
