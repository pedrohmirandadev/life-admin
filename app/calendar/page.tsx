'use client';

import { useState } from 'react';
import { del, get, post } from '../../lib/api';
import { fmtDate } from '../../lib/format';
import { useApp } from '../../components/app-context';
import { ErrorCard, Loading, PageHeader, useLoad } from '../../components/ui';

interface FeedLink { url: string; webcal: string }

export default function CalendarPage() {
  const { toast, confirm } = useApp();
  const [link, setLink] = useState<FeedLink | null>(null);
  const { data, error, reload } = useLoad(() => get<{ active: boolean; created_at: string | null }>('/api/calendar/status'));

  if (error) return <><PageHeader title="Apple Calendar" /><ErrorCard error={error} retry={reload} /></>;
  if (!data) return <><PageHeader title="Apple Calendar" /><Loading /></>;

  return (
    <>
      <PageHeader title="Apple Calendar" />
      <div className="card">
        <h2>See everything in Calendar</h2>
        <p className="small">Bills, subscriptions, savings deposits, document expiries, birthdays and your reminders appear in a “Life Admin” calendar on your iPhone, iPad and Mac.</p>
        <ol className="steps small">
          <li>Tap “Create link” below.</li>
          <li>Tap “Subscribe on this iPhone” and confirm. (Or in the Calendar app: Calendars → Add Calendar → Add Subscription Calendar, and paste the link.)</li>
          <li>Apple refreshes subscribed calendars on its own schedule, so changes can take a while to show.</li>
        </ol>
        <p className="muted small">
          {data.active && data.created_at ? `A link is active (created ${fmtDate(data.created_at.slice(0, 10))}). Creating a new one turns the old one off.` : 'No link yet.'}
        </p>
        <div className="actions">
          <button onClick={async () => { setLink(await post<FeedLink>('/api/calendar/token')); reload(); }}>{data.active ? 'Replace link' : 'Create link'}</button>
          {data.active && (
            <button className="danger" onClick={async () => {
              if (await confirm('Turn off the calendar link? Calendar will stop updating.', { confirmLabel: 'Turn off' })) {
                await del('/api/calendar/token');
                setLink(null);
                reload();
              }
            }}>Turn off</button>
          )}
        </div>
      </div>
      {link && (
        <div className="card">
          <h2>Your private calendar link</h2>
          <p className="small warn">Anyone with this link can see the calendar titles. Don’t share it. You can replace it any time.</p>
          <code className="link">{link.url}</code>
          <div className="actions">
            <a className="btn" href={link.webcal}>Subscribe on this iPhone</a>
            <button className="secondary" onClick={async () => {
              try { await navigator.clipboard.writeText(link.url); toast('Copied'); } catch { toast('Copy it by hand', 'bad'); }
            }}>Copy link</button>
          </div>
        </div>
      )}
    </>
  );
}
