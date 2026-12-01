'use client';

import { del, get, post, put } from '../../lib/api';
import { fmtDate } from '../../lib/format';
import type { AgendaItem, Reminder } from '../../shared/types';
import { useApp, useT } from '../../components/app-context';
import { str } from '../../components/FormDialog';
import { AgendaList, Empty, ErrorCard, Loading, PageHeader, Section, useLoad } from '../../components/ui';

const REPEATS = ['none', 'daily', 'weekly', 'monthly', 'yearly'];

export default function RemindersPage() {
  const { openForm, toast, confirm, today } = useApp();
  const t = useT();
  const { data, error, reload } = useLoad(async () => {
    const [{ reminders }, { items }] = await Promise.all([
      get<{ reminders: Reminder[] }>('/api/reminders'),
      get<{ items: AgendaItem[] }>('/api/agenda?days=90'),
    ]);
    return { reminders, items };
  });

  const addReminder = (): void => openForm({
    title: t('reminders.new'),
    fields: [
      { name: 'title', label: t('reminders.field_what'), required: true, max: 140 },
      { name: 'date', label: t('reminders.field_date'), type: 'date', value: today, required: true },
      { name: 'time', label: t('reminders.field_time'), type: 'time' },
      { name: 'repeat', label: t('reminders.field_repeat'), type: 'select', value: 'none', options: REPEATS.map((x) => ({ value: x, label: t(`reminders.repeat_${x}`) })) },
      { name: 'alert', label: t('reminders.field_alert'), type: 'number', value: 0, min: 0, maxValue: 60 },
      { name: 'notes', label: t('reminders.field_notes'), type: 'textarea' },
    ],
    onSubmit: async (v) => {
      await post('/api/reminders', {
        title: str(v.title), date: str(v.date), time: str(v.time) || null, repeat: str(v.repeat),
        alert_days_before: Number(str(v.alert)) || 0, notes: str(v.notes) || null,
      });
      toast(t('common.saved'));
      reload();
    },
  });

  const header = <PageHeader title={t('reminders.title')} action={<button className="ghost" onClick={addReminder}>{t('reminders.add_short')}</button>} />;
  if (error) return <>{header}<ErrorCard error={error} retry={reload} /></>;
  if (!data) return <>{header}<Loading /></>;

  return (
    <>
      {header}
      <div className="card">
        <h2>{t('reminders.yours')}</h2>
        {data.reminders.length ? (
          <ul className="list">
            {data.reminders.map((r) => (
              <li key={r.id} className="row">
                <div>
                  <div className="title">{r.title}</div>
                  <div className="sub">{fmtDate(r.date)}{r.time ? ` ${r.time}` : ''}{r.rrule ? ` · ${t('reminders.repeats')}` : ''}{r.status === 'done' ? ` · ${t('reminders.done_tag')}` : ''}</div>
                </div>
                <div className="row">
                  {!r.rrule && r.status === 'active' && (
                    <button className="ghost" onClick={async () => { await put(`/api/reminders/${r.id}`, { done: true }); reload(); }}>{t('reminders.done')}</button>
                  )}
                  <button className="danger" aria-label={t('common.delete')} onClick={async () => {
                    if (await confirm(t('reminders.delete_confirm'))) { await del(`/api/reminders/${r.id}`); reload(); }
                  }}>×</button>
                </div>
              </li>
            ))}
          </ul>
        ) : <Empty>{t('reminders.empty')}</Empty>}
        <button className="secondary full" onClick={addReminder}>{t('reminders.add')}</button>
      </div>
      <Section title={t('reminders.next_90')} />
      <div className="card"><AgendaList items={data.items} limit={120} /></div>
    </>
  );
}
