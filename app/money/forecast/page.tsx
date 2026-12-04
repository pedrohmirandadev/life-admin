'use client';

import { useState } from 'react';
import { get } from '../../../lib/api';
import { fmtDate } from '../../../lib/format';
import type { Forecast } from '../../../shared/types';
import { useT } from '../../../components/app-context';
import { ErrorCard, ForecastChart, Group, GroupHead, Loading, PageHeader, Row, Section, Segmented, useLoad, useMoney, Empty } from '../../../components/ui';

export default function ForecastPage() {
  const m = useMoney();
  const t = useT();
  const [days, setDays] = useState('30');
  const { data, error, reload } = useLoad(() => get<Forecast>(`/api/forecast?days=${days}`), [days]);
  const header = <PageHeader title={t('money.forecast')} subtitle={t('money.forecast_sub')} back={{ href: '/money', label: t('money.title') }} />;
  if (error) return <>{header}<ErrorCard error={error} retry={reload} /></>;
  if (!data) return <>{header}<Loading /></>;
  const withEvents = data.days.filter((d) => d.events.length);
  return (
    <>
      {header}
      <Segmented value={days} onChange={setDays} options={[{ value: '30', label: t('money.days_n', { n: 30 }) }, { value: '60', label: t('money.days_n', { n: 60 }) }, { value: '90', label: t('money.days_n', { n: 90 }) }]} />
      <div className="card">
        <div className="row" style={{ alignItems: 'baseline' }}>
          <div><div className="small muted">{t('money.lowest_balance')}</div><div className={`big ${data.lowest.balance_minor < 0 ? 'bad' : ''}`}>{m.short(data.lowest.balance_minor)}</div></div>
          <div className="small muted">{fmtDate(data.lowest.date)}</div>
        </div>
        <ForecastChart forecast={data} />
        <p className="small muted">{t('money.forecast_range', { start: m.short(data.start_balance_minor), end: m.short(data.end_balance_minor) })}</p>
        {data.stale_accounts.length > 0 && <p className="small muted">{t('money.forecast_stale', { names: data.stale_accounts.join(', ') })}</p>}
      </div>
      <Section title={t('money.day_by_day')} />
      {withEvents.length ? withEvents.map((d) => (
        <div key={d.date}>
          <GroupHead title={fmtDate(d.date, { weekday: 'long', day: 'numeric', month: 'long' })} aside={`${t('money.balance')} ${m.short(d.balance_minor)}`} />
          <Group>
            {d.events.map((e, i) => (
              <Row key={i} icon={e.kind === 'income' ? 'income' : e.kind === 'card_bill' ? 'card' : e.kind === 'goal_deposit' ? 'piggy' : 'repeat'}
                color={e.amount_minor > 0 ? 'var(--green)' : 'var(--gray)'} title={e.label}
                value={m.money(e.amount_minor)} valueClass={e.amount_minor > 0 ? 'good' : ''} />
            ))}
          </Group>
        </div>
      )) : <Group><Empty>{t('money.forecast_empty')}</Empty></Group>}
    </>
  );
}
