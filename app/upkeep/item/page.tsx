'use client';

import { Suspense } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { del, get } from '../../../lib/api';
import { fmtDate } from '../../../lib/format';
import { formatMoney } from '../../../lib/money';
import type { UpkeepAsset, UpkeepItemView, UpkeepLogEntry } from '../../../shared/types';
import { useApp } from '../../../components/app-context';
import { Empty, ErrorCard, Group, Loading, PageHeader, Row, Section, useLoad } from '../../../components/ui';
import { dueText, fmtKm, lastDoneText, StatusPill, useUpkeepActions } from '../shared';

const SCHEDULE_TEXT = { after_done: 'Repeats after each time you do it', fixed: 'Same date every year', once: 'One-off' } as const;

function ItemDetail() {
  const id = useSearchParams()?.get('id') ?? '';
  const router = useRouter();
  const { today, toast, confirm, settings } = useApp();
  const { data, error, reload } = useLoad(async () => {
    const [{ item }, { log }, { assets }] = await Promise.all([
      get<{ item: UpkeepItemView }>(`/api/upkeep/items/${encodeURIComponent(id)}`),
      get<{ log: UpkeepLogEntry[] }>(`/api/upkeep/items/${encodeURIComponent(id)}/log`),
      get<{ assets: UpkeepAsset[] }>('/api/upkeep/assets'),
    ]);
    return { item, log, asset: assets.find((a) => a.id === item.asset_id) ?? null };
  }, [id]);
  const act = useUpkeepActions(reload);

  const back = { href: '/upkeep', label: 'Upkeep' };
  if (error) return <><PageHeader title="Item" back={back} /><ErrorCard error={error} retry={reload} /></>;
  if (!data) return <><PageHeader title="Item" back={back} /><Loading /></>;
  const { item, log, asset } = data;
  const vehicle = asset?.kind === 'vehicle';
  const listHref = `/upkeep?area=${item.area === 'other' ? 'home' : item.area}`;

  return (
    <>
      <PageHeader title={item.title} subtitle={item.asset_name ?? item.person_name ?? (item.area === 'health' ? 'Me' : undefined)} back={{ href: listHref, label: 'Upkeep' }}
        action={<button className="ghost" onClick={() => act.editItem(item, vehicle)}>Edit</button>} />
      <Group>
        <Row title="Status" value={<StatusPill status={item.status} />} />
        <Row title="Next due" value={dueText(item, today, settings.locale)} sub={item.next_due_date ? fmtDate(item.next_due_date, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }) : undefined} />
        <Row title="Schedule" value={SCHEDULE_TEXT[item.schedule]}
          sub={[item.interval_months ? `every ${item.interval_months} months` : null, item.interval_km ? `every ${fmtKm(item.interval_km, settings.locale)}` : null].filter(Boolean).join(' or ') || undefined} />
        <Row title="Last done" value={item.last_done_on ? fmtDate(item.last_done_on, { day: 'numeric', month: 'short', year: 'numeric' }) : '—'} />
        {item.is_renewal === 1 && <Row title="Renewal" value="Listed in Renewals" />}
        {item.area === 'health' && <Row title="Calendar text" value={item.show_details ? 'Shows details' : 'Generic'} />}
        {item.notes && <Row title="Notes" sub={item.notes} />}
      </Group>
      {!item.archived_at && <div className="actions"><button className="full" onClick={() => act.done(item, vehicle)}>Done</button></div>}
      {item.archived_at && <p className="muted center">{lastDoneText(item)} · finished</p>}

      <Section title="History" />
      <Group>
        {log.length ? log.map((l) => (
          <Row key={l.id} title={fmtDate(l.done_on, { day: 'numeric', month: 'short', year: 'numeric' })}
            sub={[l.odometer_km !== null ? fmtKm(l.odometer_km, settings.locale) : null, l.notes].filter(Boolean).join(' · ') || undefined}
            value={l.cost_minor !== null ? formatMoney(l.cost_minor, l.currency ?? settings.currency, settings.locale) : undefined} />
        )) : <Empty>Not done yet.</Empty>}
      </Group>

      <div className="actions">
        <button className="danger full" onClick={async () => {
          if (!(await confirm('Delete this item and its history?', { confirmLabel: 'Delete', danger: true }))) return;
          await del(`/api/upkeep/items/${item.id}`);
          toast('Deleted');
          router.push(listHref);
        }}>Delete</button>
      </div>
    </>
  );
}

export default function UpkeepItemPage() {
  return <Suspense fallback={<Loading />}><ItemDetail /></Suspense>;
}
