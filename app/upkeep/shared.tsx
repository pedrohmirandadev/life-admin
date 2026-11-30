'use client';

import { get, post, put } from '../../lib/api';
import { daysBetween, fmtDate } from '../../lib/format';
import { parseMoney } from '../../lib/money';
import type { DueStatus, Person, UpkeepArea, UpkeepAsset, UpkeepItemView, UpkeepTemplate } from '../../shared/types';
import { useApp } from '../../components/app-context';
import { str, type Field } from '../../components/FormDialog';
import { Chip } from '../../components/ui';

export const AREA_LABEL: Record<UpkeepArea, string> = { home: 'Home', car: 'Car', health: 'Health', other: 'Other' };

export const fmtKm = (km: number): string => `${new Intl.NumberFormat('pt-BR').format(km)} km`;

export const statusTone = (s: DueStatus): 'bad' | 'warn' | 'muted' => (s === 'overdue' ? 'bad' : s === 'due_soon' ? 'warn' : 'muted');
export const statusLabel = (s: DueStatus): string => (s === 'overdue' ? 'Overdue' : s === 'due_soon' ? 'Due soon' : 'OK');

export function StatusPill({ status }: { status: DueStatus }) {
  return <Chip tone={statusTone(status)}>{statusLabel(status)}</Chip>;
}

/** "in 12 days · at 50.000 km", "3 days overdue", "today". */
export function dueText(i: Pick<UpkeepItemView, 'next_due_date' | 'next_due_km' | 'archived_at'>, today: string): string {
  const parts: string[] = [];
  if (i.next_due_date) {
    const n = daysBetween(today, i.next_due_date);
    parts.push(n === 0 ? 'today' : n === 1 ? 'tomorrow' : n === -1 ? '1 day overdue' : n < 0 ? `${-n} days overdue` : `in ${n} days`);
  }
  if (i.next_due_km !== null) parts.push(`at ${fmtKm(i.next_due_km)}`);
  if (!parts.length) return i.archived_at ? 'Finished' : 'No date set';
  return parts.join(' · ');
}

export const lastDoneText = (i: Pick<UpkeepItemView, 'last_done_on'>): string => (i.last_done_on ? `Last done ${fmtDate(i.last_done_on, { day: 'numeric', month: 'short', year: 'numeric' })}` : 'Not done yet');

const num = (s: string): number | null => (s.trim() === '' ? null : Number(s));

const SCHEDULE_OPTIONS = [
  { value: 'after_done', label: 'Repeats a set time after I do it' },
  { value: 'fixed', label: 'Same date every year' },
  { value: 'once', label: 'One-off date' },
];

/** The sheets and forms shared by the list and the item page. */
export function useUpkeepActions(reload: () => void) {
  const { openForm, toast, today } = useApp();

  const done = (item: UpkeepItemView, vehicle: boolean): void => openForm({
    title: `Done: ${item.title}`,
    submitLabel: 'Mark done',
    fields: [
      { name: 'done_on', label: 'Date', type: 'date', value: today, required: true },
      ...(vehicle ? [{ name: 'km', label: 'Odometer (km)', type: 'number', inputMode: 'numeric', min: 0, hint: 'Leave empty if you did not check it.' } as Field] : []),
      { name: 'cost', label: 'Cost (optional)', inputMode: 'decimal', placeholder: 'R$ 0,00' },
      { name: 'notes', label: 'Notes', type: 'textarea' },
      ...(item.schedule === 'once' ? [{ name: 'repeat_on', label: 'Repeat on (optional)', type: 'date', hint: 'Leave empty to finish this item. Pick a date to keep it going.' } as Field] : []),
    ],
    onSubmit: async (v) => {
      const cost = str(v.cost);
      await post(`/api/upkeep/items/${item.id}/done`, {
        done_on: str(v.done_on),
        ...(num(str(v.km)) !== null ? { odometer_km: num(str(v.km)) } : {}),
        ...(cost ? { cost_minor: parseMoney(cost) } : {}),
        ...(str(v.notes) ? { notes: str(v.notes) } : {}),
        ...(str(v.repeat_on) ? { repeat_on: str(v.repeat_on) } : {}),
      });
      toast('Marked done');
      reload();
    },
  });

  const addAsset = (kind: 'home' | 'vehicle'): void => openForm({
    title: kind === 'vehicle' ? 'Add a vehicle' : 'Add a home',
    fields: [
      { name: 'name', label: 'Name', required: true, max: 80, placeholder: kind === 'vehicle' ? 'Honda Civic' : 'Apartment' },
      ...(kind === 'vehicle' ? [
        { name: 'plate', label: 'Plate', max: 12 } as Field,
        { name: 'year', label: 'Year', type: 'number', min: 1900, maxValue: 2100 } as Field,
        { name: 'km', label: 'Odometer now (km)', type: 'number', min: 0 } as Field,
      ] : []),
    ],
    onSubmit: async (v) => {
      await post('/api/upkeep/assets', {
        kind, name: str(v.name),
        ...(kind === 'vehicle' ? { plate: str(v.plate) || null, year: num(str(v.year)), odometer_km: num(str(v.km)) } : {}),
      });
      toast('Saved');
      reload();
    },
  });

  const updateOdometer = (a: UpkeepAsset): void => openForm({
    title: `Odometer: ${a.name}`,
    fields: [
      { name: 'km', label: 'Odometer (km)', type: 'number', value: a.odometer_km, required: true, min: 0,
        hint: a.odometer_km !== null ? `Last reading ${fmtKm(a.odometer_km)}. It can't go down.` : undefined },
    ],
    onSubmit: async (v) => {
      await put(`/api/upkeep/assets/${a.id}/odometer`, { km: Number(str(v.km)) });
      toast('Odometer updated');
      reload();
    },
  });

  const addItem = (area: UpkeepArea, assets: UpkeepAsset[], people: Person[]): void => {
    const health = area === 'health';
    if (!health && !assets.length) { toast(area === 'car' ? 'Add a vehicle first' : 'Add a home first', 'bad'); return; }
    openForm({
      title: `New ${AREA_LABEL[area].toLowerCase()} item`,
      fields: [
        health
          ? { name: 'person_id', label: 'Who', type: 'select', value: '', options: [{ value: '', label: 'Me' }, ...people.map((p) => ({ value: p.id, label: p.name }))] }
          : { name: 'asset_id', label: area === 'car' ? 'Vehicle' : 'Home', type: 'select', value: assets[0]!.id, options: assets.map((a) => ({ value: a.id, label: a.name })) },
        { name: 'title', label: 'What', required: true, max: 140, placeholder: health ? 'Dentist' : area === 'car' ? 'Oil change' : 'Clean the AC filter' },
        ...(health ? [{ name: 'health_kind', label: 'Type', type: 'select', value: 'appointment', options: [
          { value: 'appointment', label: 'Appointment' }, { value: 'checkup', label: 'Check-up' }, { value: 'vaccine', label: 'Vaccine' },
          { value: 'prescription', label: 'Prescription' }, { value: 'exam', label: 'Exam' }, { value: 'other', label: 'Other' }] } as Field] : []),
        { name: 'schedule', label: 'How it repeats', type: 'select', value: 'after_done', options: SCHEDULE_OPTIONS },
        { name: 'months', label: 'Every … months', type: 'number', min: 1, maxValue: 600, hint: 'For "repeats a set time after I do it".' },
        ...(area === 'car' ? [{ name: 'km', label: 'Every … km', type: 'number', min: 1, hint: 'Whichever comes first, months or km.' } as Field] : []),
        { name: 'due', label: 'Due date', type: 'date', hint: 'Needed for yearly and one-off items. For the others, leave empty to start counting from today.' },
        { name: 'last', label: 'Last done (optional)', type: 'date' },
        { name: 'lead', label: 'Warn me … days before', type: 'number', value: 14, min: 0, maxValue: 90 },
        { name: 'renewal', label: 'Show in Renewals', type: 'checkbox', value: false },
        ...(health ? [{ name: 'details', label: 'Show details in calendar', type: 'checkbox', value: false,
          hint: 'Off: the calendar and notifications only say something generic like "Health appointment".' } as Field] : []),
      ],
      onSubmit: async (v) => {
        const schedule = str(v.schedule);
        const due = str(v.due);
        if ((schedule === 'fixed' || schedule === 'once') && !due) throw new Error('Pick a due date');
        let fixed_rrule: string | null = null;
        if (schedule === 'fixed') {
          const [, m, d] = due.split('-').map(Number);
          fixed_rrule = m === 2 && d === 29 ? 'FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=-1' : `FREQ=YEARLY;BYMONTH=${m};BYMONTHDAY=${d}`;
        }
        await post('/api/upkeep/items', {
          area, title: str(v.title), schedule, fixed_rrule,
          asset_id: health ? null : str(v.asset_id), person_id: health ? str(v.person_id) || null : null,
          health_kind: health ? str(v.health_kind) : null,
          interval_months: schedule === 'after_done' ? num(str(v.months)) : null,
          interval_km: schedule === 'after_done' && area === 'car' ? num(str(v.km)) : null,
          next_due_date: due || null, last_done_on: schedule === 'after_done' ? str(v.last) || null : null,
          lead_days: Number(str(v.lead)) || 0, is_renewal: !!v.renewal, show_details: !!v.details,
        });
        toast('Saved');
        reload();
      },
    });
  };

  const templates = async (area: UpkeepArea, assets: UpkeepAsset[], people: Person[]): Promise<void> => {
    const health = area === 'health';
    if (!health && !assets.length) { toast(area === 'car' ? 'Add a vehicle first' : 'Add a home first', 'bad'); return; }
    const { templates: all } = await get<{ templates: UpkeepTemplate[] }>('/api/upkeep/templates');
    const list = all.filter((t) => t.area === area);
    const fields: Field[] = [
      health
        ? { name: 'person_id', label: 'For', type: 'select', value: '', options: [{ value: '', label: 'Me' }, ...people.map((p) => ({ value: p.id, label: p.name }))] }
        : { name: 'asset_id', label: area === 'car' ? 'Vehicle' : 'Home', type: 'select', value: assets[0]!.id, options: assets.map((a) => ({ value: a.id, label: a.name })) },
    ];
    for (const t of list) {
      const needsDate = t.schedule === 'once' || (t.schedule === 'fixed' && !t.fixed_month);
      fields.push({ name: `use:${t.key}`, label: t.title, type: 'checkbox', value: !needsDate });
      fields.push({
        name: `date:${t.key}`, type: 'date',
        label: `${t.title}: ${t.schedule === 'after_done' ? 'last done (optional)' : needsDate ? 'due date (required)' : 'due date (optional)'}`,
      });
    }
    openForm({
      title: 'Start from templates',
      intro: 'Tick what applies. Add when you last did it, so the next date is right.',
      submitLabel: 'Add selected',
      fields,
      onSubmit: async (v) => {
        const items = list.filter((t) => v[`use:${t.key}`]).map((t) => {
          const d = str(v[`date:${t.key}`]);
          return { key: t.key, ...(d ? (t.schedule === 'after_done' ? { last_done_on: d } : { due_date: d }) : {}) };
        });
        if (!items.length) throw new Error('Tick at least one item');
        const r = await post<{ created: number; skipped: number }>('/api/upkeep/templates/apply', {
          items, ...(health ? { person_id: str(v.person_id) || undefined } : { asset_id: str(v.asset_id) }),
        });
        toast(`${r.created} added${r.skipped ? `, ${r.skipped} already there` : ''}`);
        reload();
      },
    });
  };

  const editItem = (item: UpkeepItemView, vehicle: boolean): void => openForm({
    title: 'Edit item',
    fields: [
      { name: 'title', label: 'What', value: item.title, required: true, max: 140 },
      ...(item.schedule === 'after_done' ? [
        { name: 'months', label: 'Every … months', type: 'number', value: item.interval_months, min: 1, maxValue: 600 } as Field,
        ...(vehicle ? [{ name: 'km', label: 'Every … km', type: 'number', value: item.interval_km, min: 1 } as Field] : []),
      ] : []),
      { name: 'due', label: 'Next due date', type: 'date', value: item.next_due_date },
      ...(vehicle ? [{ name: 'due_km', label: 'Next due at … km', type: 'number', value: item.next_due_km, min: 0 } as Field] : []),
      { name: 'lead', label: 'Warn me … days before', type: 'number', value: item.lead_days, min: 0, maxValue: 90 },
      { name: 'renewal', label: 'Show in Renewals', type: 'checkbox', value: !!item.is_renewal },
      ...(item.area === 'health' ? [{ name: 'details', label: 'Show details in calendar', type: 'checkbox', value: !!item.show_details,
        hint: 'Off: the calendar and notifications only say something generic.' } as Field] : []),
      { name: 'notes', label: 'Notes', type: 'textarea', value: item.notes },
    ],
    onSubmit: async (v) => {
      await put(`/api/upkeep/items/${item.id}`, {
        title: str(v.title), next_due_date: str(v.due) || null, lead_days: Number(str(v.lead)) || 0,
        is_renewal: !!v.renewal, notes: str(v.notes) || null,
        ...(item.schedule === 'after_done' ? { interval_months: num(str(v.months)), ...(vehicle ? { interval_km: num(str(v.km)) } : {}) } : {}),
        ...(vehicle ? { next_due_km: num(str(v.due_km)) } : {}),
        ...(item.area === 'health' ? { show_details: !!v.details } : {}),
      });
      toast('Saved');
      reload();
    },
  });

  return { done, addAsset, updateOdometer, addItem, templates, editItem };
}
