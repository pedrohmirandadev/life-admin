'use client';

import type { ReactNode } from 'react';
import { del, get, post, put } from '../../lib/api';
import { fmtDate } from '../../lib/format';
import type { AgendaItem, Reminder } from '../../shared/types';
import { useApp, useT, type TFunction } from '../../components/app-context';
import { str, type FormValues } from '../../components/FormDialog';
import { AddRow, AgendaList, ErrorCard, Group, Icon, IconSq, Loading, PageHeader, Row, Section, useLoad } from '../../components/ui';

const REPEATS = ['none', 'daily', 'weekly', 'monthly', 'yearly'] as const;
type Repeat = typeof REPEATS[number];

/** The repeat choice a stored RRULE came from (the API builds them from these five). */
function repeatOf(rrule: string | null): Repeat {
  const freq = /FREQ=(\w+)/.exec(rrule ?? '')?.[1];
  return freq === 'DAILY' ? 'daily' : freq === 'WEEKLY' ? 'weekly' : freq === 'MONTHLY' ? 'monthly' : freq === 'YEARLY' ? 'yearly' : 'none';
}

/** Days before, from the first stored alert (all-day alerts fire at 9:00, i.e. days × 1440 − 540 minutes). */
function alertDaysOf(r: Reminder): number {
  let first = 0;
  try { first = Number((JSON.parse(r.alerts) as number[])[0] ?? 0); } catch { /* keep 0 */ }
  return Math.max(0, Math.round((r.all_day ? first + 540 : first) / 1440));
}

function whenText(r: Reminder, t: TFunction): string {
  const repeat = repeatOf(r.rrule);
  return [fmtDate(r.date) + (r.time ? `, ${r.time}` : ''), repeat !== 'none' ? t(`reminders.repeat_${repeat}`) : null].filter(Boolean).join(' · ');
}

export default function RemindersPage() {
  const { openForm, toast, today } = useApp();
  const t = useT();
  const { data, error, reload } = useLoad(async () => {
    const [{ reminders }, { items }] = await Promise.all([
      get<{ reminders: Reminder[] }>('/api/reminders'),
      get<{ items: AgendaItem[] }>('/api/agenda?days=90'),
    ]);
    return { reminders, items };
  });

  const body = (v: FormValues): Record<string, unknown> => ({
    title: str(v.title), date: str(v.date), time: str(v.time) || null, repeat: str(v.repeat),
    alert_days_before: Number(str(v.alert)) || 0, notes: str(v.notes) || null,
  });

  const openReminder = (r?: Reminder): void => openForm({
    title: r ? t('reminders.edit_title') : t('reminders.new'),
    fields: [
      { name: 'title', label: t('reminders.field_what'), required: true, max: 140, value: r?.title ?? '' },
      { name: 'date', label: t('reminders.field_date'), type: 'date', value: r?.date ?? today, required: true },
      { name: 'time', label: t('reminders.field_time'), type: 'time', value: r?.time ?? '' },
      { name: 'repeat', label: t('reminders.field_repeat'), type: 'select', value: r ? repeatOf(r.rrule) : 'none', options: REPEATS.map((x) => ({ value: x, label: t(`reminders.repeat_${x}`) })) },
      { name: 'alert', label: t('reminders.field_alert'), type: 'number', value: r ? alertDaysOf(r) : 0, min: 0, maxValue: 60 },
      { name: 'notes', label: t('reminders.field_notes'), type: 'textarea', value: r?.notes ?? '' },
    ],
    onSubmit: async (v) => {
      // A ticked-off reminder that is made repeating starts again; otherwise it would stay hidden in Done for good.
      if (r) await put(`/api/reminders/${r.id}`, { ...body(v), ...(r.status === 'done' && str(v.repeat) !== 'none' ? { done: false } : {}) });
      else await post('/api/reminders', body(v));
      toast(t('common.saved'));
      reload();
    },
    danger: r ? {
      label: t('common.delete'),
      confirm: t('reminders.delete_confirm'),
      run: async () => { await del(`/api/reminders/${r.id}`); toast(t('common.deleted')); reload(); },
    } : undefined,
  });

  const setDone = async (r: Reminder, done: boolean): Promise<void> => {
    try {
      await put(`/api/reminders/${r.id}`, { done });
      reload();
    } catch (e) {
      toast(e instanceof Error ? e.message : t('reminders.update_failed'), 'bad');
    }
  };

  const header = <PageHeader title={t('reminders.title')} action={<button className="ghost" onClick={() => openReminder()}>{t('reminders.add_short')}</button>} />;
  if (error) return <>{header}<ErrorCard error={error} retry={reload} /></>;
  if (!data) return <>{header}<Loading /></>;

  const active = data.reminders.filter((r) => r.status === 'active');
  const done = data.reminders.filter((r) => r.status === 'done');

  const row = (r: Reminder): ReactNode => {
    // Active repeating reminders can't be ticked off (that would end the whole series), so they show a repeat icon.
    // Anything already done keeps its tick so it can always be brought back.
    const lead = r.rrule && r.status === 'active'
      ? <IconSq name="repeat" color="var(--orange)" />
      : (
        <button type="button" className={`tick ${r.status === 'done' ? 'on' : ''}`} aria-pressed={r.status === 'done'}
          aria-label={t(r.status === 'done' ? 'reminders.mark_not_done' : 'reminders.mark_done', { title: r.title })}
          onClick={() => void setDone(r, r.status !== 'done')}>
          <Icon name="check" />
        </button>
      );
    return (
      <Row key={r.id} lead={lead} title={<span className={r.status === 'done' ? 'muted' : ''}>{r.title}</span>}
        sub={whenText(r, t)} onClick={() => openReminder(r)} />
    );
  };

  return (
    <>
      {header}
      <Group>
        {active.map(row)}
        <AddRow label={t('reminders.new')} onClick={() => openReminder()} />
      </Group>
      {done.length > 0 && <><Section title={t('reminders.done_section')} /><Group>{done.map(row)}</Group></>}
      <Section title={t('reminders.next_90')} />
      <AgendaList items={data.items} limit={120} />
    </>
  );
}
