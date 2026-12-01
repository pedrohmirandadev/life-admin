'use client';

import { get, post, put } from '../../lib/api';
import { daysBetween, dateLanguage, fmtDate } from '../../lib/format';
import { translate } from '../../lib/i18n';
import { parseMoney } from '../../lib/money';
import type { DueStatus, Person, UpkeepArea, UpkeepAsset, UpkeepItemView, UpkeepTemplate } from '../../shared/types';
import { useApp, useT, type TFunction } from '../../components/app-context';
import { str, type Field } from '../../components/FormDialog';
import { Chip } from '../../components/ui';
import { templateApplyItems, templateDateLabel, templateDefaultChecked } from './template-payload';

export const areaLabel = (a: UpkeepArea, t: TFunction): string => t(`upkeep.area.${a}`);

/** People first, then pets (🐾 + name), each in the order the API gives. */
export const orderPeople = (people: Person[]): Person[] => [...people.filter((p) => p.kind !== 'pet'), ...people.filter((p) => p.kind === 'pet')];
export const ownerName = (p: Person): string => (p.kind === 'pet' ? `🐾 ${p.name}` : p.name);

export const fmtKm = (km: number, locale = 'pt-BR'): string => `${new Intl.NumberFormat(locale).format(km)} km`;

export const statusTone = (s: DueStatus): 'bad' | 'warn' | 'muted' => (s === 'overdue' ? 'bad' : s === 'due_soon' ? 'warn' : 'muted');
export const statusLabel = (s: DueStatus, t: TFunction): string => t(`upkeep.status.${s}`);

export function StatusPill({ status }: { status: DueStatus }) {
  const t = useT();
  return <Chip tone={statusTone(status)}>{statusLabel(status, t)}</Chip>;
}

/** "in 12 days · at 50.000 km", "3 days overdue", "today". */
export function dueText(i: Pick<UpkeepItemView, 'next_due_date' | 'next_due_km' | 'archived_at'>, today: string, locale = 'pt-BR', tt?: TFunction): string {
  const t: TFunction = tt ?? ((key, vars) => translate(dateLanguage(), key, vars));
  const parts: string[] = [];
  if (i.next_due_date) {
    const n = daysBetween(today, i.next_due_date);
    parts.push(n === 0 ? t('upkeep.due.today') : n === 1 ? t('upkeep.due.tomorrow') : n < 0 ? t('upkeep.due.overdue_days', { count: -n }) : t('upkeep.due.in_days', { count: n }));
  }
  if (i.next_due_km !== null) parts.push(t('upkeep.due.at_km', { km: fmtKm(i.next_due_km, locale) }));
  if (!parts.length) return i.archived_at ? t('upkeep.due.finished') : t('upkeep.due.no_date');
  return parts.join(' · ');
}

export const lastDoneText = (i: Pick<UpkeepItemView, 'last_done_on'>, t: TFunction): string =>
  (i.last_done_on ? t('upkeep.last_done', { date: fmtDate(i.last_done_on, { day: 'numeric', month: 'short', year: 'numeric' }) }) : t('upkeep.not_done'));

const num = (s: string): number | null => (s.trim() === '' ? null : Number(s));

const scheduleOptions = (t: TFunction) => [
  { value: 'after_done', label: t('upkeep.schedule.after_done') },
  { value: 'fixed', label: t('upkeep.schedule.fixed') },
  { value: 'once', label: t('upkeep.schedule.once') },
];

/** The sheets and forms shared by the list and the item page. */
export function useUpkeepActions(reload: () => void) {
  const { openForm, toast, today, settings } = useApp();
  const t = useT();

  const done = (item: UpkeepItemView, vehicle: boolean): void => openForm({
    title: t('upkeep.done.title', { title: item.title }),
    submitLabel: t('upkeep.done.submit'),
    fields: [
      { name: 'done_on', label: t('upkeep.done.date'), type: 'date', value: today, required: true },
      ...(vehicle ? [{ name: 'km', label: t('upkeep.done.km'), type: 'number', inputMode: 'numeric', min: 0, hint: t('upkeep.done.km_hint') } as Field] : []),
      { name: 'cost', label: t('upkeep.done.cost'), inputMode: 'decimal', placeholder: t('upkeep.done.cost_ph') },
      { name: 'notes', label: t('upkeep.done.notes'), type: 'textarea' },
      ...(item.schedule === 'once' ? [{ name: 'repeat_on', label: t('upkeep.done.repeat_on'), type: 'date', hint: t('upkeep.done.repeat_hint') } as Field] : []),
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
      toast(t('upkeep.done.toast'));
      reload();
    },
  });

  const addAsset = (kind: 'home' | 'vehicle'): void => openForm({
    title: kind === 'vehicle' ? t('upkeep.add_vehicle') : t('upkeep.add_home'),
    fields: [
      { name: 'name', label: t('upkeep.asset.name'), required: true, max: 80, placeholder: kind === 'vehicle' ? t('upkeep.asset.ph_vehicle') : t('upkeep.asset.ph_home') },
      ...(kind === 'vehicle' ? [
        { name: 'plate', label: t('upkeep.asset.plate'), max: 12 } as Field,
        { name: 'year', label: t('upkeep.asset.year'), type: 'number', min: 1900, maxValue: 2100 } as Field,
        { name: 'km', label: t('upkeep.asset.km'), type: 'number', min: 0 } as Field,
      ] : []),
    ],
    onSubmit: async (v) => {
      await post('/api/upkeep/assets', {
        kind, name: str(v.name),
        ...(kind === 'vehicle' ? { plate: str(v.plate) || null, year: num(str(v.year)), odometer_km: num(str(v.km)) } : {}),
      });
      toast(t('upkeep.saved'));
      reload();
    },
  });

  const updateOdometer = (a: UpkeepAsset): void => openForm({
    title: t('upkeep.odo.title', { name: a.name }),
    fields: [
      { name: 'km', label: t('upkeep.done.km'), type: 'number', value: a.odometer_km, required: true, min: 0,
        hint: a.odometer_km !== null ? t('upkeep.odo.hint', { km: fmtKm(a.odometer_km, settings.locale) }) : undefined },
    ],
    onSubmit: async (v) => {
      await put(`/api/upkeep/assets/${a.id}/odometer`, { km: Number(str(v.km)) });
      toast(t('upkeep.odo.toast'));
      reload();
    },
  });

  const addItem = (area: UpkeepArea, assets: UpkeepAsset[], people: Person[]): void => {
    const health = area === 'health';
    if (!health && !assets.length) { toast(area === 'car' ? t('upkeep.need.vehicle') : t('upkeep.need.home'), 'bad'); return; }
    openForm({
      title: area === 'car' ? t('upkeep.new.car') : area === 'home' ? t('upkeep.new.home') : t('upkeep.new.health'),
      fields: [
        health
          ? { name: 'person_id', label: t('upkeep.form.who'), type: 'select', value: '', options: [{ value: '', label: t('upkeep.me') }, ...orderPeople(people).map((p) => ({ value: p.id, label: ownerName(p) }))] }
          : { name: 'asset_id', label: area === 'car' ? t('upkeep.form.vehicle') : t('upkeep.form.home'), type: 'select', value: assets[0]!.id, options: assets.map((a) => ({ value: a.id, label: a.name })) },
        { name: 'title', label: t('upkeep.form.what'), required: true, max: 140, placeholder: health ? t('upkeep.ph.dentist') : area === 'car' ? t('upkeep.ph.oil') : t('upkeep.ph.ac') },
        ...(health ? [{ name: 'health_kind', label: t('upkeep.form.type'), type: 'select', value: 'appointment',
          options: (['appointment', 'checkup', 'vaccine', 'prescription', 'exam', 'other'] as const).map((k) => ({ value: k, label: t(`upkeep.kind.${k}`) })) } as Field] : []),
        { name: 'schedule', label: t('upkeep.form.schedule'), type: 'select', value: 'after_done', options: scheduleOptions(t) },
        { name: 'months', label: t('upkeep.form.months'), type: 'number', min: 1, maxValue: 600, hint: t('upkeep.form.months_hint') },
        ...(area === 'car' ? [{ name: 'km', label: t('upkeep.form.km_every'), type: 'number', min: 1, hint: t('upkeep.form.km_hint') } as Field] : []),
        { name: 'due', label: t('upkeep.form.due'), type: 'date', hint: t('upkeep.form.due_hint') },
        { name: 'last', label: t('upkeep.form.last'), type: 'date' },
        { name: 'lead', label: t('upkeep.form.lead'), type: 'number', value: 14, min: 0, maxValue: 90 },
        { name: 'renewal', label: t('upkeep.form.renewal'), type: 'checkbox', value: false },
        ...(health ? [{ name: 'details', label: t('upkeep.form.details'), type: 'select', value: 'auto',
          options: [{ value: 'auto', label: t('upkeep.form.details_auto') }, { value: 'show', label: t('upkeep.form.details_show') }, { value: 'generic', label: t('upkeep.form.details_generic') }],
          hint: t('upkeep.form.details_hint') } as Field] : []),
      ],
      onSubmit: async (v) => {
        const schedule = str(v.schedule);
        const due = str(v.due);
        if ((schedule === 'fixed' || schedule === 'once') && !due) throw new Error(t('upkeep.form.pick_due'));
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
          lead_days: Number(str(v.lead)) || 0, is_renewal: !!v.renewal,
          ...(health && str(v.details) !== 'auto' ? { show_details: str(v.details) === 'show' } : {}),
        });
        toast(t('upkeep.saved'));
        reload();
      },
    });
  };

  /** `ownerId` (health only): '' = me, else a people id (person or pet). */
  const templates = async (area: UpkeepArea, assets: UpkeepAsset[], ownerId = ''): Promise<void> => {
    const health = area === 'health';
    if (!health && !assets.length) { toast(area === 'car' ? t('upkeep.need.vehicle') : t('upkeep.need.home'), 'bad'); return; }
    const { templates: all } = await get<{ templates: UpkeepTemplate[] }>(
      `/api/upkeep/templates${health ? `?person_id=${encodeURIComponent(ownerId)}` : ''}`);
    const list = all.filter((x) => x.area === area);
    const fields: Field[] = health ? [] : [
      { name: 'asset_id', label: area === 'car' ? t('upkeep.form.vehicle') : t('upkeep.form.home'), type: 'select', value: assets[0]!.id, options: assets.map((a) => ({ value: a.id, label: a.name })) },
    ];
    for (const x of list) {
      fields.push({ name: `use:${x.key}`, label: t(`upkeep.tpl.${x.key}`), type: 'checkbox', value: templateDefaultChecked(x) });
      fields.push({ name: `date:${x.key}`, type: 'date', label: templateDateLabel(x, t(`upkeep.tpl.${x.key}`), t) });
    }
    openForm({
      title: t('upkeep.tpl.title'),
      intro: t('upkeep.tpl.intro'),
      submitLabel: t('upkeep.tpl.submit'),
      fields,
      onSubmit: async (v) => {
        const items = templateApplyItems(list,
          Object.fromEntries(list.map((x) => [x.key, !!v[`use:${x.key}`]])),
          Object.fromEntries(list.map((x) => [x.key, str(v[`date:${x.key}`])])));
        if (!items.length) throw new Error(t('upkeep.tpl.tick_one'));
        const r = await post<{ created: number; skipped: number }>('/api/upkeep/templates/apply', {
          items, ...(health ? { person_id: ownerId || undefined } : { asset_id: str(v.asset_id) }),
        });
        toast([t('upkeep.tpl.toast', { count: r.created }), ...(r.skipped ? [t('upkeep.tpl.skipped', { skipped: r.skipped, count: r.skipped })] : [])].join(', '));
        reload();
      },
    });
  };

  const editItem = (item: UpkeepItemView, vehicle: boolean): void => openForm({
    title: t('upkeep.edit.title'),
    fields: [
      { name: 'title', label: t('upkeep.form.what'), value: item.title, required: true, max: 140 },
      ...(item.schedule === 'after_done' ? [
        { name: 'months', label: t('upkeep.form.months'), type: 'number', value: item.interval_months, min: 1, maxValue: 600 } as Field,
        ...(vehicle ? [{ name: 'km', label: t('upkeep.form.km_every'), type: 'number', value: item.interval_km, min: 1 } as Field] : []),
      ] : []),
      { name: 'due', label: t('upkeep.edit.next_due'), type: 'date', value: item.next_due_date },
      ...(vehicle ? [{ name: 'due_km', label: t('upkeep.edit.next_km'), type: 'number', value: item.next_due_km, min: 0 } as Field] : []),
      { name: 'lead', label: t('upkeep.form.lead'), type: 'number', value: item.lead_days, min: 0, maxValue: 90 },
      { name: 'renewal', label: t('upkeep.form.renewal'), type: 'checkbox', value: !!item.is_renewal },
      ...(item.area === 'health' ? [{ name: 'details', label: t('upkeep.form.details'), type: 'checkbox', value: !!item.show_details,
        hint: t('upkeep.edit.details_hint') } as Field] : []),
      { name: 'notes', label: t('upkeep.done.notes'), type: 'textarea', value: item.notes },
    ],
    onSubmit: async (v) => {
      await put(`/api/upkeep/items/${item.id}`, {
        title: str(v.title), next_due_date: str(v.due) || null, lead_days: Number(str(v.lead)) || 0,
        is_renewal: !!v.renewal, notes: str(v.notes) || null,
        ...(item.schedule === 'after_done' ? { interval_months: num(str(v.months)), ...(vehicle ? { interval_km: num(str(v.km)) } : {}) } : {}),
        ...(vehicle ? { next_due_km: num(str(v.due_km)) } : {}),
        ...(item.area === 'health' ? { show_details: !!v.details } : {}),
      });
      toast(t('upkeep.saved'));
      reload();
    },
  });

  return { done, addAsset, updateOdometer, addItem, templates, editItem };
}
