'use client';

import { Suspense } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { get } from '../../lib/api';
import { fmtDate } from '../../lib/format';
import type { Person, UpkeepAsset, UpkeepItemView } from '../../shared/types';
import { useApp } from '../../components/app-context';
import { Empty, ErrorCard, Group, Loading, PageHeader, Row, Section, Segmented, useLoad } from '../../components/ui';
import { AREA_LABEL, dueText, fmtKm, lastDoneText, StatusPill, useUpkeepActions } from './shared';

type Area = 'home' | 'car' | 'health';
const AREAS: Area[] = ['home', 'car', 'health'];

function UpkeepHub() {
  const params = useSearchParams();
  const router = useRouter();
  const { today, settings } = useApp();
  const raw = params?.get('area') ?? '';
  const area: Area = (AREAS as string[]).includes(raw) ? (raw as Area) : 'home';
  const { data, error, reload } = useLoad(async () => {
    const [{ items }, { assets }, people] = await Promise.all([
      get<{ items: UpkeepItemView[] }>(`/api/upkeep/items?area=${area}`),
      get<{ assets: UpkeepAsset[] }>('/api/upkeep/assets'),
      area === 'health' ? get<{ people: Person[] }>('/api/people') : Promise.resolve({ people: [] as Person[] }),
    ]);
    return { items, assets: assets.filter((a) => a.kind === (area === 'car' ? 'vehicle' : 'home')), people: people.people };
  }, [area]);
  const act = useUpkeepActions(reload);

  const header = (
    <>
      <PageHeader title="Upkeep" subtitle="Home · Car · Health"
        action={data ? <button className="ghost" onClick={() => act.addItem(area, data.assets, data.people)}>+ Add</button> : undefined} />
      <Segmented<Area> value={area} onChange={(a) => router.replace(`/upkeep?area=${a}`)}
        options={AREAS.map((a) => ({ value: a, label: AREA_LABEL[a] }))} />
    </>
  );
  if (error) return <>{header}<ErrorCard error={error} retry={reload} /></>;
  if (!data) return <>{header}<Loading /></>;

  const open = (i: UpkeepItemView): void => router.push(`/upkeep/item?id=${encodeURIComponent(i.id)}`);

  const itemRow = (i: UpkeepItemView, vehicle: boolean) => (
    <Row key={i.id} title={i.title} sub={`${dueText(i, today, settings.locale)} · ${lastDoneText(i)}`} value={<StatusPill status={i.status} />} onClick={() => open(i)}>
      <div className="actions">
        <button className="secondary" onClick={() => act.done(i, vehicle)}>Done</button>
      </div>
    </Row>
  );

  const empty = data.items.length === 0;
  const startTemplates = (
    <Group>
      <Row title="Start from templates" sub="Common things to keep up with, ready to tick off" chevron onClick={() => { void act.templates(area, data.assets, data.people); }} />
    </Group>
  );

  let body;
  if (area === 'health') {
    const groups: { key: string; name: string; items: UpkeepItemView[] }[] = [{ key: 'me', name: 'Me', items: data.items.filter((i) => !i.person_id) }];
    for (const p of data.people) groups.push({ key: p.id, name: p.name, items: data.items.filter((i) => i.person_id === p.id) });
    body = (
      <>
        {groups.filter((g) => g.items.length).map((g) => (
          <div key={g.key}>
            <Section title={g.name} />
            <Group>{g.items.map((i) => itemRow(i, false))}</Group>
          </div>
        ))}
        {empty && <Group><Empty>No health items yet. Appointments, vaccines and prescriptions show generic text in your calendar unless you choose otherwise.</Empty></Group>}
      </>
    );
  } else {
    const vehicle = area === 'car';
    const assetIds = new Set(data.assets.map((a) => a.id));
    const loose = data.items.filter((i) => !i.asset_id || !assetIds.has(i.asset_id));
    body = (
      <>
        {data.assets.map((a) => {
          const mine = data.items.filter((i) => i.asset_id === a.id);
          return (
            <div key={a.id}>
              <Section title={a.plate ? `${a.name} · ${a.plate}` : a.name} />
              <Group>
                {vehicle && (
                  <Row title="Odometer" sub={a.odometer_on ? `Read on ${fmtDate(a.odometer_on, { day: 'numeric', month: 'short' })}` : 'No reading yet'}
                    value={a.odometer_km !== null ? fmtKm(a.odometer_km, settings.locale) : '—'} onClick={() => act.updateOdometer(a)} />
                )}
                {mine.map((i) => itemRow(i, vehicle))}
                {!mine.length && <Empty>Nothing here yet.</Empty>}
              </Group>
            </div>
          );
        })}
        {loose.length > 0 && <><Section title="Other" /><Group>{loose.map((i) => itemRow(i, false))}</Group></>}
        {!data.assets.length && <Group><Empty>{vehicle ? 'Add your car to track oil changes, IPVA and insurance.' : 'Add your home to track filters, pest control and insurance.'}</Empty></Group>}
        <Group>
          <Row title={vehicle ? 'Add a vehicle' : 'Add a home'} chevron onClick={() => act.addAsset(vehicle ? 'vehicle' : 'home')} />
        </Group>
      </>
    );
  }

  return (
    <>
      {header}
      {empty && startTemplates}
      {body}
      {!empty && <div className="actions"><button className="secondary full" onClick={() => { void act.templates(area, data.assets, data.people); }}>Start from templates</button></div>}
    </>
  );
}

export default function UpkeepPage() {
  return <Suspense fallback={<Loading />}><UpkeepHub /></Suspense>;
}

