'use client';

import { del, get, post, put } from '../../lib/api';
import { fmtDate } from '../../lib/format';
import type { AgendaItem, Reminder } from '../../shared/types';
import { useApp } from '../../components/app-context';
import { str } from '../../components/FormDialog';
import { AgendaList, Empty, ErrorCard, Loading, PageHeader, Section, useLoad } from '../../components/ui';

const REPEATS = ['none', 'daily', 'weekly', 'monthly', 'yearly'];

export default function RemindersPage() {
  const { openForm, toast, confirm, today } = useApp();
  const { data, error, reload } = useLoad(async () => {
    const [{ reminders }, { items }] = await Promise.all([
      get<{ reminders: Reminder[] }>('/api/reminders'),
      get<{ items: AgendaItem[] }>('/api/agenda?days=90'),
    ]);
    return { reminders, items };
  });

  const addReminder = (): void => openForm({
    title: 'New reminder',
    fields: [
      { name: 'title', label: 'What', required: true, max: 140 },
      { name: 'date', label: 'Date', type: 'date', value: today, required: true },
      { name: 'time', label: 'Time (optional)', type: 'time' },
      { name: 'repeat', label: 'Repeat', type: 'select', value: 'none', options: REPEATS.map((x) => ({ value: x, label: x === 'none' ? 'Never' : x[0]!.toUpperCase() + x.slice(1) })) },
      { name: 'alert', label: 'Alert … days before', type: 'number', value: 0, min: 0, maxValue: 60 },
      { name: 'notes', label: 'Notes', type: 'textarea' },
    ],
    onSubmit: async (v) => {
      await post('/api/reminders', {
        title: str(v.title), date: str(v.date), time: str(v.time) || null, repeat: str(v.repeat),
        alert_days_before: Number(str(v.alert)) || 0, notes: str(v.notes) || null,
      });
      toast('Saved');
      reload();
    },
  });

  const header = <PageHeader title="Reminders" action={<button className="ghost" onClick={addReminder}>+ Add</button>} />;
  if (error) return <>{header}<ErrorCard error={error} retry={reload} /></>;
  if (!data) return <>{header}<Loading /></>;

  return (
    <>
      {header}
      <div className="card">
        <h2>Your reminders</h2>
        {data.reminders.length ? (
          <ul className="list">
            {data.reminders.map((r) => (
              <li key={r.id} className="row">
                <div>
                  <div className="title">{r.title}</div>
                  <div className="sub">{fmtDate(r.date)}{r.time ? ` ${r.time}` : ''}{r.rrule ? ' · repeats' : ''}{r.status === 'done' ? ' · done' : ''}</div>
                </div>
                <div className="row">
                  {!r.rrule && r.status === 'active' && (
                    <button className="ghost" onClick={async () => { await put(`/api/reminders/${r.id}`, { done: true }); reload(); }}>Done</button>
                  )}
                  <button className="danger" aria-label="Delete" onClick={async () => {
                    if (await confirm('Delete this reminder?')) { await del(`/api/reminders/${r.id}`); reload(); }
                  }}>×</button>
                </div>
              </li>
            ))}
          </ul>
        ) : <Empty>Nothing yet.</Empty>}
        <button className="secondary full" onClick={addReminder}>Add reminder</button>
      </div>
      <Section title="Everything · next 90 days" />
      <div className="card"><AgendaList items={data.items} limit={120} /></div>
    </>
  );
}
