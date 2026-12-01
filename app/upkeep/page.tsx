'use client';

import { Suspense } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { get } from '../../lib/api';
import { fmtDate } from '../../lib/format';
import type { Person, UpkeepAsset, UpkeepItemView } from '../../shared/types';
import { useApp, useT } from '../../components/app-context';
import { Empty, ErrorCard, Group, Loading, PageHeader, Row, Section, Segmented, useLoad } from '../../components/ui';
import { areaLabel, dueText, fmtKm, lastDoneText, orderPeople, ownerName, StatusPill, useUpkeepActions } from './shared';

type Area = 'home' | 'car' | 'health';
const AREAS: Area[] = ['home', 'car', 'health'];

function UpkeepHub() {
  const params = useSearchParams();
  const router = useRouter();
  const { today, settings } = useApp();
  const t = useT();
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
      <PageHeader title={t('upkeep.title')} subtitle={t('upkeep.subtitle')}
        action={data ? <button className="ghost" onClick={() => act.addItem(area, data.assets, data.people)}>{t('upkeep.add')}</button> : undefined} />
      <Segmented<Area> value={area} onChange={(a) => router.replace(`/upkeep?area=${a}`)}
        options={AREAS.map((a) => ({ value: a, label: areaLabel(a, t) }))} />
    </>
  );
  if (error) return <>{header}<ErrorCard error={error} retry={reload} /></>;
  if (!data) return <>{header}<Loading /></>;

  const open = (i: UpkeepItemView): void => router.push(`/upkeep/item?id=${encodeURIComponent(i.id)}`);

  const itemRow = (i: UpkeepItemView, vehicle: boolean) => (
    <Row key={i.id} title={i.title} sub={`${dueText(i, today, settings.locale, t)} · ${lastDoneText(i, t)}`} value={<StatusPill status={i.status} />} onClick={() => open(i)}>
      <div className="actions">
        <button className="secondary" onClick={() => act.done(i, vehicle)}>{t('upkeep.done')}</button>
      </div>
    </Row>
  );

  const empty = data.items.length === 0;
  const startTemplates = (
    <Group>
      <Row title={t('upkeep.templates.start')} sub={t('upkeep.templates.sub')} chevron onClick={() => { void act.templates(area, data.assets); }} />
    </Group>
  );

  let body;
  if (area === 'health') {
    const groups: { key: string; name: string; items: UpkeepItemView[] }[] = [{ key: 'me', name: t('upkeep.me'), items: data.items.filter((i) => !i.person_id) }];
    for (const p of orderPeople(data.people)) groups.push({ key: p.id, name: ownerName(p), items: data.items.filter((i) => i.person_id === p.id) });
    body = (
      <>
        {groups.filter((g) => g.items.length).map((g) => (
          <div key={g.key}>
            <Section title={g.name} />
            <Group>{g.items.map((i) => itemRow(i, false))}</Group>
          </div>
        ))}
        {empty && <Group><Empty>{t('upkeep.health.empty')}</Empty></Group>}
        <Section title={t('upkeep.templates.start')} />
        <Group>
          <Row title={t('upkeep.me')} chevron onClick={() => { void act.templates('health', data.assets, ''); }} />
          {orderPeople(data.people).map((p) => (
            <Row key={p.id} title={ownerName(p)} chevron onClick={() => { void act.templates('health', data.assets, p.id); }} />
          ))}
        </Group>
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
                  <Row title={t('upkeep.odometer')} sub={a.odometer_on ? t('upkeep.odometer.read_on', { date: fmtDate(a.odometer_on, { day: 'numeric', month: 'short' }) }) : t('upkeep.odometer.none')}
                    value={a.odometer_km !== null ? fmtKm(a.odometer_km, settings.locale) : '—'} onClick={() => act.updateOdometer(a)} />
                )}
                {mine.map((i) => itemRow(i, vehicle))}
                {!mine.length && <Empty>{t('upkeep.nothing_here')}</Empty>}
              </Group>
            </div>
          );
        })}
        {loose.length > 0 && <><Section title={t('upkeep.other')} /><Group>{loose.map((i) => itemRow(i, false))}</Group></>}
        {!data.assets.length && <Group><Empty>{vehicle ? t('upkeep.empty.car') : t('upkeep.empty.home')}</Empty></Group>}
        <Group>
          <Row title={vehicle ? t('upkeep.add_vehicle') : t('upkeep.add_home')} chevron onClick={() => act.addAsset(vehicle ? 'vehicle' : 'home')} />
        </Group>
      </>
    );
  }

  return (
    <>
      {header}
      {empty && area !== 'health' && startTemplates}
      {body}
      {!empty && area !== 'health' && <div className="actions"><button className="secondary full" onClick={() => { void act.templates(area, data.assets); }}>{t('upkeep.templates.start')}</button></div>}
    </>
  );
}

export default function UpkeepPage() {
  return <Suspense fallback={<Loading />}><UpkeepHub /></Suspense>;
}

