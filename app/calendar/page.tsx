'use client';

import { useState } from 'react';
import { del, get, post } from '../../lib/api';
import { fmtDate } from '../../lib/format';
import { useApp, useT } from '../../components/app-context';
import { ErrorCard, Loading, PageHeader, useLoad } from '../../components/ui';

interface FeedLink { url: string; webcal: string }

export default function CalendarPage() {
  const { toast, confirm } = useApp();
  const t = useT();
  const [link, setLink] = useState<FeedLink | null>(null);
  const { data, error, reload } = useLoad(() => get<{ active: boolean; created_at: string | null }>('/api/calendar/status'));

  if (error) return <><PageHeader title={t('calendar.title')} /><ErrorCard error={error} retry={reload} /></>;
  if (!data) return <><PageHeader title={t('calendar.title')} /><Loading /></>;

  return (
    <>
      <PageHeader title={t('calendar.title')} />
      <div className="card">
        <h2>{t('calendar.intro_title')}</h2>
        <p className="small">{t('calendar.intro')}</p>
        <ol className="steps small">
          <li>{t('calendar.step1')}</li>
          <li>{t('calendar.step2')}</li>
          <li>{t('calendar.step3')}</li>
        </ol>
        <p className="muted small">
          {data.active && data.created_at ? t('calendar.active', { date: fmtDate(data.created_at.slice(0, 10)) }) : t('calendar.no_link')}
        </p>
        <div className="actions">
          <button onClick={async () => { setLink(await post<FeedLink>('/api/calendar/token')); reload(); }}>{data.active ? t('calendar.replace') : t('calendar.create')}</button>
          {data.active && (
            <button className="danger" onClick={async () => {
              if (await confirm(t('calendar.turn_off_confirm'), { confirmLabel: t('calendar.turn_off') })) {
                await del('/api/calendar/token');
                setLink(null);
                reload();
              }
            }}>{t('calendar.turn_off')}</button>
          )}
        </div>
      </div>
      {link && (
        <div className="card">
          <h2>{t('calendar.link_title')}</h2>
          <p className="small warn">{t('calendar.link_warn')}</p>
          <code className="link">{link.url}</code>
          <div className="actions">
            <a className="btn" href={link.webcal}>{t('calendar.subscribe')}</a>
            <button className="secondary" onClick={async () => {
              try { await navigator.clipboard.writeText(link.url); toast(t('calendar.copied')); } catch { toast(t('calendar.copy_by_hand'), 'bad'); }
            }}>{t('calendar.copy_link')}</button>
          </div>
        </div>
      )}
    </>
  );
}
