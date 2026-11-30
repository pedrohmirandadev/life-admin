'use client';

import { useState, type FormEvent } from 'react';
import { del, get, put } from '../../lib/api';
import { fmtDate } from '../../lib/format';
import { useRouter } from 'next/navigation';
import { FLAG_ENROL, passkeysSupported, prepareRegistration, registerPasskey } from '../../lib/passkey-client';
import type { PasskeyInfo, PrfEntry, Settings } from '../../shared/types';
import { useApp } from '../../components/app-context';
import { str } from '../../components/FormDialog';
import { Chip, ErrorCard, Group, Loading, PageHeader, Row, Section, useLoad } from '../../components/ui';

/** The API also sends the (non-secret) credential id so vault Face ID entries can be matched. */
type PasskeyRow = PasskeyInfo & { credential_id?: string };

const when = (iso: string): string => fmtDate(iso.slice(0, 10), { day: 'numeric', month: 'short', year: 'numeric' });

export default function SecurityPage() {
  const { settings, setSettings, toast, confirm, openForm, setVaultKey } = useApp();
  const router = useRouter();
  const [minutes, setMinutes] = useState(String(settings.lockAfterMinutes));
  const [error, setError] = useState<string | null>(null);
  const { data, error: loadError, reload } = useLoad(async () => {
    const [{ passkeys }, prf] = await Promise.all([
      get<{ passkeys: PasskeyRow[] }>('/api/passkeys'),
      get<{ entries: PrfEntry[] }>('/api/vault/prf').catch(() => ({ entries: [] as PrfEntry[] })),
    ]);
    return { passkeys, vaultIds: new Set(prf.entries.map((e) => e.credential_id)) };
  });

  const header = <PageHeader title="Security" subtitle="Face ID, app lock and the vault" back={{ href: '/more', label: 'More' }} />;

  async function saveLock(e: FormEvent<HTMLFormElement>): Promise<void> {
    e.preventDefault();
    setError(null);
    const n = Number(minutes);
    if (!Number.isInteger(n) || n < 1 || n > 60) { setError('Choose a whole number of minutes from 1 to 60'); return; }
    try {
      const r = await put<{ settings: Settings }>('/api/settings', { lockAfterMinutes: n });
      setSettings(r.settings);
      toast('Saved');
    } catch (err) { setError(err instanceof Error ? err.message : 'Could not save'); }
  }

  const add = (): void => {
    // Fetch the challenge now so the passkey prompt can start straight from the tap (Safari drops the gesture after a fetch).
    let prepared = prepareRegistration().catch(() => undefined);
    openForm({
    title: 'Add Face ID passkey',
    intro: 'Your phone will ask for Face ID. The passkey stays on your devices (and iCloud Keychain); the server keeps only its public key.',
    submitLabel: 'Continue',
    fields: [{ name: 'label', label: 'Name', value: 'Face ID', max: 60, required: true }],
    onSubmit: async (v) => {
      const used = await prepared;
      try {
        await registerPasskey(str(v.label) || 'Face ID', used);
      } catch (e) {
        // The challenge is single-use: fetch fresh options so a retry in this dialog works.
        prepared = prepareRegistration().catch(() => undefined);
        throw e;
      }
      toast('Face ID added');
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

  const rename = (p: PasskeyRow): void => openForm({
    title: 'Rename passkey',
    fields: [{ name: 'label', label: 'Name', value: p.label, max: 60, required: true }],
    onSubmit: async (v) => {
      await put(`/api/passkeys/${p.id}`, { label: str(v.label) });
      reload();
    },
  });

  const remove = async (p: PasskeyRow): Promise<void> => {
    const msg = `Remove “${p.label}”? You can still sign in with your password and open the vault with your passphrase. Your documents are not affected.`;
    if (!(await confirm(msg, { confirmLabel: 'Remove', danger: true }))) return;
    try {
      await del(`/api/passkeys/${p.id}`);
      toast('Passkey removed');
      reload();
    } catch (err) { toast(err instanceof Error ? err.message : 'Could not remove', 'bad'); }
  };

  const supported = passkeysSupported();
  if (loadError) return <>{header}<ErrorCard error={loadError} retry={reload} /></>;
  if (!data) return <>{header}<Loading /></>;

  return (
    <>
      {header}
      <Section title="Face ID passkeys" />
      <Group>
        {data.passkeys.map((p) => (
          <Row key={p.id} icon="vault" color="var(--indigo)" title={p.label}
            sub={`Added ${when(p.created_at)} · ${p.last_used_at ? `last used ${when(p.last_used_at)}` : 'not used yet'}`}
            value={p.credential_id && data.vaultIds.has(p.credential_id) ? <Chip tone="good">Vault</Chip> : undefined}>
            <div className="actions">
              {!(p.credential_id && data.vaultIds.has(p.credential_id)) && supported && (
                <button className="ghost" onClick={enrolVault}>Turn on Face ID for the vault</button>
              )}
              <button className="ghost" onClick={() => rename(p)}>Rename</button>
              <button className="ghost danger" onClick={() => void remove(p)}>Remove</button>
            </div>
          </Row>
        ))}
        {!data.passkeys.length && <Row title="No passkeys yet" sub="Add one to open the app and the vault with Face ID." />}
      </Group>
      {supported
        ? <button className="full" onClick={add}>Add Face ID passkey</button>
        : <p className="muted small">This browser can’t create passkeys. On iPhone, open the installed app in Safari (iOS 16+).</p>}
      <p className="muted small">Your password and vault passphrase always keep working. Face ID for the vault is switched on from the Vault screen after you unlock it with the passphrase.</p>

      <Section title="App lock" />
      <form className="card" onSubmit={(e) => void saveLock(e)}>
        <label className="field">
          <span>Lock after (minutes)</span>
          <input type="number" min={1} max={60} step={1} inputMode="numeric" value={minutes} onChange={(e) => setMinutes(e.target.value)} />
          <div className="hint">After this long without use, the app asks for Face ID or your password again. 1 to 60.</div>
        </label>
        {error && <p className="error">{error}</p>}
        <button type="submit" className="full">Save</button>
      </form>
    </>
  );
}
