'use client';

import { useState, type FormEvent } from 'react';
import { put } from '../../lib/api';
import { parseMoney } from '../../lib/money';
import type { Settings } from '../../shared/types';
import { useApp } from '../../components/app-context';
import { PageHeader, useMoney } from '../../components/ui';

const LOCALES = ['pt-BR', 'en-US', 'en-GB', 'es-ES', 'pt-PT'];

export default function SettingsPage() {
  const { settings: s, setSettings, toast } = useApp();
  const m = useMoney();
  const [income, setIncome] = useState(s.monthlyIncomeMinor ? m.input(s.monthlyIncomeMinor) : '');
  const [currency, setCurrency] = useState(s.currency);
  const [locale, setLocale] = useState(s.locale);
  const [timezone, setTimezone] = useState(s.timezone);
  const [privacy, setPrivacy] = useState(s.privacyMode);
  const [error, setError] = useState<string | null>(null);

  async function save(e: FormEvent<HTMLFormElement>): Promise<void> {
    e.preventDefault();
    setError(null);
    try {
      const r = await put<{ settings: Settings }>('/api/settings', {
        monthlyIncomeMinor: income.trim() ? parseMoney(income) : null,
        currency: currency.trim().toUpperCase(), locale, timezone: timezone.trim(), privacyMode: privacy,
      });
      setSettings(r.settings);
      toast('Saved');
    } catch (err) { setError(err instanceof Error ? err.message : 'Could not save'); }
  }

  return (
    <>
      <PageHeader title="Settings" />
      <form className="card" onSubmit={save}>
        <label className="field">
          <span>Monthly income after tax</span>
          <input name="income" inputMode="decimal" placeholder="6.000,00" value={income} onChange={(e) => setIncome(e.target.value)} />
          <div className="hint">Used to show what share of your income a goal needs. Stays in your database.</div>
        </label>
        <label className="field"><span>Currency (ISO code)</span><input maxLength={3} value={currency} onChange={(e) => setCurrency(e.target.value)} /></label>
        <label className="field">
          <span>Number format</span>
          <select value={locale} onChange={(e) => setLocale(e.target.value)}>{LOCALES.map((l) => <option key={l} value={l}>{l}</option>)}</select>
        </label>
        <label className="field"><span>Time zone</span><input value={timezone} onChange={(e) => setTimezone(e.target.value)} /></label>
        <label className="field row">
          <span>Privacy mode: keep amounts out of Calendar and notifications</span>
          <input type="checkbox" className="check" checked={privacy} onChange={(e) => setPrivacy(e.target.checked)} />
        </label>
        {error && <p className="error">{error}</p>}
        <button type="submit" className="full">Save</button>
      </form>
      <p className="muted small center">Life Admin · your data lives in your own Cloudflare account.</p>
    </>
  );
}
