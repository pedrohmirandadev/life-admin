'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { put } from '../../lib/api';
import { parseMoney } from '../../lib/money';
import { translate } from '../../lib/i18n';
import { getTheme, setTheme, type ThemeChoice } from '../../lib/theme';
import type { Settings, UiLanguage } from '../../shared/types';
import { useApp, useT } from '../../components/app-context';
import { PageHeader, Segmented, useMoney } from '../../components/ui';

const LOCALES = ['pt-BR', 'en-US', 'en-GB', 'es-ES', 'pt-PT'];
const HOURS = Array.from({ length: 24 }, (_, h) => h);

export default function SettingsPage() {
  const { settings: s, setSettings, toast } = useApp();
  const t = useT();
  const m = useMoney();
  const [income, setIncome] = useState(s.monthlyIncomeMinor ? m.input(s.monthlyIncomeMinor) : '');
  const [currency, setCurrency] = useState(s.currency);
  const [locale, setLocale] = useState(s.locale);
  const [timezone, setTimezone] = useState(s.timezone);
  const [privacy, setPrivacy] = useState(s.privacyMode);
  const [cushion, setCushion] = useState(s.allowanceCushionMinor ? m.input(s.allowanceCushionMinor) : '');
  const [reviewHour, setReviewHour] = useState(s.reviewHour);
  const [showAllowance, setShowAllowance] = useState(s.showAllowanceOnHome);
  const [error, setError] = useState<string | null>(null);
  // The theme lives on this device (localStorage), read after mount so the static HTML never disagrees.
  const [theme, setThemeState] = useState<ThemeChoice>('system');
  useEffect(() => { setThemeState(getTheme()); }, []);

  const chooseTheme = (v: ThemeChoice): void => {
    setTheme(v);
    setThemeState(v);
  };

  // Language is saved straight away; every screen re-renders in it with no reload.
  async function chooseLanguage(v: UiLanguage): Promise<void> {
    if (v === s.uiLanguage) return;
    try {
      const r = await put<{ settings: Settings }>('/api/settings', { uiLanguage: v });
      setSettings(r.settings);
      toast(translate(v, 'common.saved'));
    } catch (err) { toast(err instanceof Error ? err.message : t('common.could_not_save'), 'bad'); }
  }

  async function save(e: FormEvent<HTMLFormElement>): Promise<void> {
    e.preventDefault();
    setError(null);
    try {
      // parseMoney throws a readable message for bad input; the server checks the rest (cushion ≥ 0, hour 0–23).
      const r = await put<{ settings: Settings }>('/api/settings', {
        monthlyIncomeMinor: income.trim() ? parseMoney(income) : null,
        currency: currency.trim().toUpperCase(), locale, timezone: timezone.trim(), privacyMode: privacy,
        allowanceCushionMinor: cushion.trim() ? parseMoney(cushion) : 0,
        reviewHour, showAllowanceOnHome: showAllowance,
      });
      setSettings(r.settings);
      toast(t('common.saved'));
    } catch (err) { setError(err instanceof Error ? err.message : t('common.could_not_save')); }
  }

  return (
    <>
      <PageHeader title={t('shell.settings.title')} />
      <div className="card">
        <div className="field">
          <span>{t('shell.settings.appearance')}</span>
          <Segmented<ThemeChoice> value={theme} onChange={chooseTheme} options={[
            { value: 'system', label: t('shell.settings.theme_system') },
            { value: 'light', label: t('shell.settings.theme_light') },
            { value: 'dark', label: t('shell.settings.theme_dark') },
          ]} />
          <div className="hint">{t('shell.settings.appearance_hint')}</div>
        </div>
        <div className="field">
          <span>{t('shell.settings.language')}</span>
          <Segmented<UiLanguage> value={s.uiLanguage} onChange={(v) => void chooseLanguage(v)} options={[
            { value: 'en', label: t('shell.settings.lang_en') },
            { value: 'pt-BR', label: t('shell.settings.lang_pt') },
          ]} />
          <div className="hint">{t('shell.settings.language_hint')}</div>
        </div>
      </div>
      <form className="card" onSubmit={save}>
        <label className="field">
          <span>{t('shell.settings.income')}</span>
          <input name="income" inputMode="decimal" placeholder="6.000,00" value={income} onChange={(e) => setIncome(e.target.value)} />
          <div className="hint">{t('shell.settings.income_hint')}</div>
        </label>
        <label className="field"><span>{t('shell.settings.currency')}</span><input maxLength={3} value={currency} onChange={(e) => setCurrency(e.target.value)} /></label>
        <label className="field">
          <span>{t('shell.settings.number_format')}</span>
          <select value={locale} onChange={(e) => setLocale(e.target.value)}>{LOCALES.map((l) => <option key={l} value={l}>{l}</option>)}</select>
        </label>
        <label className="field"><span>{t('shell.settings.timezone')}</span><input value={timezone} onChange={(e) => setTimezone(e.target.value)} /></label>
        <label className="field row">
          <span>{t('shell.settings.privacy')}</span>
          <input type="checkbox" className="check" checked={privacy} onChange={(e) => setPrivacy(e.target.checked)} />
        </label>
        <h2 style={{ marginTop: 18 }}>{t('shell.settings.review')}</h2>
        <label className="field row">
          <span>{t('shell.settings.show_allowance')}</span>
          <input type="checkbox" className="check" checked={showAllowance} onChange={(e) => setShowAllowance(e.target.checked)} />
        </label>
        <label className="field">
          <span>{t('shell.settings.cushion')}</span>
          <input name="cushion" inputMode="decimal" placeholder="0,00" value={cushion} onChange={(e) => setCushion(e.target.value)} />
          <div className="hint">{t('shell.settings.cushion_hint')}</div>
        </label>
        <label className="field">
          <span>{t('shell.settings.review_hour')}</span>
          <select value={reviewHour} onChange={(e) => setReviewHour(Number(e.target.value))}>
            {HOURS.map((h) => <option key={h} value={h}>{`${String(h).padStart(2, '0')}:00`}</option>)}
          </select>
          <div className="hint">{t('shell.settings.review_hour_hint')}</div>
        </label>
        {error && <p className="error">{error}</p>}
        <button type="submit" className="full">{t('common.save')}</button>
      </form>
      <p className="muted small center">{t('shell.settings.footer')}</p>
    </>
  );
}
