'use client';

import { Suspense } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { del, get } from '../../../lib/api';
import { fmtDate } from '../../../lib/format';
import { formatMoney } from '../../../lib/money';
import type { UpkeepAsset, UpkeepItemView, UpkeepLogEntry } from '../../../shared/types';
import { useApp, useT } from '../../../components/app-context';
import { Empty, ErrorCard, Group, Loading, PageHeader, Row, Section, useLoad } from '../../../components/ui';
import { dueText, fmtKm, lastDoneText, StatusPill, useUpkeepActions } from '../shared';

function ItemDetail() {
  const id = useSearchParams()?.get('id') ?? '';
  const router = useRouter();
  const { today, toast, confirm, settings } = useApp();
  const t = useT();
  const { data, error, reload } = useLoad(async () => {
    const [{ item }, { log }, { assets }] = await Promise.all([
      get<{ item: UpkeepItemView }>(`/api/upkeep/items/${encodeURIComponent(id)}`),
      get<{ log: UpkeepLogEntry[] }>(`/api/upkeep/items/${encodeURIComponent(id)}/log`),
      get<{ assets: UpkeepAsset[] }>('/api/upkeep/assets'),
    ]);
    return { item, log, asset: assets.find((a) => a.id === item.asset_id) ?? null };
  }, [id]);
  const act = useUpkeepActions(reload);

  const back = { href: '/upkeep', label: t('upkeep.title') };
  if (error) return <><PageHeader title={t('upkeep.item.title')} back={back} /><ErrorCard error={error} retry={reload} /></>;
  if (!data) return <><PageHeader title={t('upkeep.item.title')} back={back} /><Loading /></>;
  const { item, log, asset } = data;
  const vehicle = asset?.kind === 'vehicle';
  const listHref = `/upkeep?area=${item.area === 'other' ? 'home' : item.area}`;

  return (
    <>
      <PageHeader title={item.title} subtitle={item.asset_name ?? item.person_name ?? (item.area === 'health' ? t('upkeep.me') : undefined)} back={{ href: listHref, label: t('upkeep.title') }}
        action={<button className="ghost" onClick={() => act.editItem(item, vehicle)}>{t('upkeep.item.edit')}</button>} />
      <Group>
        <Row title={t('upkeep.item.status')} value={<StatusPill status={item.status} />} />
        <Row title={t('upkeep.item.next_due')} value={dueText(item, today, settings.locale, t)} sub={item.next_due_date ? fmtDate(item.next_due_date, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }) : undefined} />
        <Row title={t('upkeep.item.schedule')} value={t(`upkeep.item.sched.${item.schedule}`)}
          sub={[item.interval_months ? t('upkeep.item.every_months', { count: item.interval_months }) : null, item.interval_km ? t('upkeep.item.every_km', { km: fmtKm(item.interval_km, settings.locale) }) : null].filter(Boolean).join(` ${t('upkeep.item.or')} `) || undefined} />
        <Row title={t('upkeep.item.last_done')} value={item.last_done_on ? fmtDate(item.last_done_on, { day: 'numeric', month: 'short', year: 'numeric' }) : '—'} />
        {item.is_renewal === 1 && <Row title={t('upkeep.item.renewal')} value={t('upkeep.item.listed')} />}
        {item.area === 'health' && <Row title={t('upkeep.item.calendar_text')} value={item.show_details ? t('upkeep.item.shows_details') : t('upkeep.item.generic')} />}
        {item.notes && <Row title={t('upkeep.item.notes')} sub={item.notes} />}
      </Group>
      {!item.archived_at && <div className="actions"><button className="full" onClick={() => act.done(item, vehicle)}>{t('upkeep.done')}</button></div>}
      {item.archived_at && <p className="muted center">{t('upkeep.item.finished', { last: lastDoneText(item, t) })}</p>}

      <Section title={t('upkeep.item.history')} />
      <Group>
        {log.length ? log.map((l) => (
          <Row key={l.id} title={fmtDate(l.done_on, { day: 'numeric', month: 'short', year: 'numeric' })}
            sub={[l.odometer_km !== null ? fmtKm(l.odometer_km, settings.locale) : null, l.notes].filter(Boolean).join(' · ') || undefined}
            value={l.cost_minor !== null ? formatMoney(l.cost_minor, l.currency ?? settings.currency, settings.locale) : undefined} />
        )) : <Empty>{t('upkeep.item.no_history')}</Empty>}
      </Group>

      <div className="actions">
        <button className="danger full" onClick={async () => {
          if (!(await confirm(t('upkeep.item.delete_confirm'), { confirmLabel: t('upkeep.item.delete'), danger: true }))) return;
          await del(`/api/upkeep/items/${item.id}`);
          toast(t('upkeep.item.deleted'));
          router.push(listHref);
        }}>{t('upkeep.item.delete')}</button>
      </div>
    </>
  );
}

export default function UpkeepItemPage() {
  return <Suspense fallback={<Loading />}><ItemDetail /></Suspense>;
}
