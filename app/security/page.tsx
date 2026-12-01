'use client';

import { useState, type FormEvent } from 'react';
import { del, get, put } from '../../lib/api';
import { fmtDate } from '../../lib/format';
import { useRouter } from 'next/navigation';
import { FLAG_ENROL, passkeysSupported, prepareRegistration, registerPasskey } from '../../lib/passkey-client';
import type { PasskeyInfo, PrfEntry, Settings } from '../../shared/types';
import { useApp, useT } from '../../components/app-context';
import { str } from '../../components/FormDialog';
import { Chip, ErrorCard, Group, Loading, PageHeader, Row, Section, useLoad } from '../../components/ui';

const when = (iso: string): string => fmtDate(iso.slice(0, 10), { day: 'numeric', month: 'short', year: 'numeric' });

export default function SecurityPage() {
  const { settings, setSettings, toast, confirm, openForm, setVaultKey } = useApp();
  const router = useRouter();
  const t = useT();
  const [minutes, setMinutes] = useState(String(settings.lockAfterMinutes));
  const [error, setError] = useState<string | null>(null);
  const { data, error: loadError, reload } = useLoad(async () => {
    const [{ passkeys }, prf] = await Promise.all([
      get<{ passkeys: PasskeyInfo[] }>('/api/passkeys'),
      get<{ entries: PrfEntry[] }>('/api/vault/prf').catch(() => ({ entries: [] as PrfEntry[] })),
    ]);
    return { passkeys, vaultIds: new Set(prf.entries.map((e) => e.credential_id)) };
  });

  const header = <PageHeader title={t('vault.sec.title')} subtitle={t('vault.sec.subtitle')} back={{ href: '/more', label: t('vault.sec.more') }} />;

  async function saveLock(e: FormEvent<HTMLFormElement>): Promise<void> {
    e.preventDefault();
    setError(null);
    const n = Number(minutes);
    if (!Number.isInteger(n) || n < 1 || n > 60) { setError(t('vault.sec.lock_range')); return; }
    try {
      const r = await put<{ settings: Settings }>('/api/settings', { lockAfterMinutes: n });
      setSettings(r.settings);
      toast(t('vault.saved'));
    } catch (err) { setError(err instanceof Error ? err.message : t('vault.sec.save_failed')); }
  }

  const add = (): void => {
    // Fetch the challenge now so the passkey prompt can start straight from the tap (Safari drops the gesture after a fetch).
    let prepared = prepareRegistration().catch(() => undefined);
    openForm({
    title: t('vault.sec.add_title'),
    intro: t('vault.sec.add_intro'),
    submitLabel: t('vault.sec.continue'),
    fields: [{ name: 'label', label: t('vault.sec.name'), value: 'Face ID', max: 60, required: true }],
    onSubmit: async (v) => {
      const used = await prepared;
      try {
        await registerPasskey(str(v.label) || 'Face ID', used);
      } catch (e) {
        // The challenge is single-use: fetch fresh options so a retry in this dialog works.
        prepared = prepareRegistration().catch(() => undefined);
        throw e;
      }
      toast(t('vault.sec.face_added'));
      reload();
    },
  });
  };

  // Enrolling needs the passphrase (the vault key can't be read back), so lock the vault and let its screen ask.
  const enrolVault = (): void => {
    try { sessionStorage.setItem(FLAG_ENROL, '1'); } catch { /* the vault screen will still offer it after a passphrase unlock */ }
    setVaultKey(null);
    router.push('/vault');
  };

  const rename = (p: PasskeyInfo): void => openForm({
    title: t('vault.sec.rename_title'),
    fields: [{ name: 'label', label: t('vault.sec.name'), value: p.label, max: 60, required: true }],
    onSubmit: async (v) => {
      await put(`/api/passkeys/${p.id}`, { label: str(v.label) });
      reload();
    },
  });

  const remove = async (p: PasskeyInfo): Promise<void> => {
    const msg = t('vault.sec.remove_confirm', { label: p.label });
    if (!(await confirm(msg, { confirmLabel: t('vault.sec.remove'), danger: true }))) return;
    try {
      await del(`/api/passkeys/${p.id}`);
      toast(t('vault.sec.removed'));
      reload();
    } catch (err) { toast(err instanceof Error ? err.message : t('vault.sec.remove_failed'), 'bad'); }
  };

  const supported = passkeysSupported();
  if (loadError) return <>{header}<ErrorCard error={loadError} retry={reload} /></>;
  if (!data) return <>{header}<Loading /></>;

  return (
    <>
      {header}
      <Section title={t('vault.sec.passkeys')} />
      <Group>
        {data.passkeys.map((p) => (
          <Row key={p.id} icon="vault" color="var(--indigo)" title={p.label}
            sub={`${t('vault.sec.added', { date: when(p.created_at) })} · ${p.last_used_at ? t('vault.sec.last_used', { date: when(p.last_used_at) }) : t('vault.sec.never_used')}`}
            value={data.vaultIds.has(p.credential_id) ? <Chip tone="good">{t('vault.sec.vault_chip')}</Chip> : undefined}>
            <div className="actions">
              {!(data.vaultIds.has(p.credential_id)) && supported && (
                <button className="ghost" onClick={enrolVault}>{t('vault.sec.enable_vault')}</button>
              )}
              <button className="ghost" onClick={() => rename(p)}>{t('vault.sec.rename')}</button>
              <button className="ghost danger" onClick={() => void remove(p)}>{t('vault.sec.remove')}</button>
            </div>
          </Row>
        ))}
        {!data.passkeys.length && <Row title={t('vault.sec.none')} sub={t('vault.sec.none_sub')} />}
      </Group>
      {supported
        ? <button className="full" onClick={add}>{t('vault.sec.add_title')}</button>
        : <p className="muted small">{t('vault.sec.unsupported')}</p>}
      <p className="muted small">{t('vault.sec.note')}</p>

      <Section title={t('vault.sec.applock')} />
      <form className="card" onSubmit={(e) => void saveLock(e)}>
        <label className="field">
          <span>{t('vault.sec.lock_after')}</span>
          <input type="number" min={1} max={60} step={1} inputMode="numeric" value={minutes} onChange={(e) => setMinutes(e.target.value)} />
          <div className="hint">{t('vault.sec.lock_hint')}</div>
        </label>
        {error && <p className="error">{error}</p>}
        <button type="submit" className="full">{t('vault.sec.save')}</button>
      </form>
    </>
  );
}
