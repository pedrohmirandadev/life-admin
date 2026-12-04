'use client';

import { useState } from 'react';
import { get } from '../../../lib/api';
import { fmtDate } from '../../../lib/format';
import type { Forecast } from '../../../shared/types';
import { ErrorCard, ForecastChart, Group, GroupHead, Loading, PageHeader, Row, Section, Segmented, useLoad, useMoney, Empty } from '../../../components/ui';

export default function ForecastPage() {
  const m = useMoney();
  const [days, setDays] = useState('30');
  const { data, error, reload } = useLoad(() => get<Forecast>(`/api/forecast?days=${days}`), [days]);
  const header = <PageHeader title="Forecast" subtitle="Estimate from your balance, bills, income and card" back={{ href: '/money', label: 'Money' }} />;
  if (error) return <>{header}<ErrorCard error={error} retry={reload} /></>;
  if (!data) return <>{header}<Loading /></>;
  const withEvents = data.days.filter((d) => d.events.length);
  return (
    <>
      {header}
      <Segmented value={days} onChange={setDays} options={[{ value: '30', label: '30 days' }, { value: '60', label: '60 days' }, { value: '90', label: '90 days' }]} />
      <div className="card">
        <div className="row" style={{ alignItems: 'baseline' }}>
          <div><div className="small muted">Lowest balance</div><div className={`big ${data.lowest.balance_minor < 0 ? 'bad' : ''}`}>{m.short(data.lowest.balance_minor)}</div></div>
          <div className="small muted">{fmtDate(data.lowest.date)}</div>
        </div>
        <ForecastChart forecast={data} />
        <p className="small muted">Starts at {m.short(data.start_balance_minor)} today; ends at {m.short(data.end_balance_minor)}.</p>
        {data.stale_accounts.length > 0 && <p className="small muted">Update the balance of {data.stale_accounts.join(', ')} for a sharper forecast.</p>}
      </div>
      <Section title="Day by day" />
      {withEvents.length ? withEvents.map((d) => (
        <div key={d.date}>
          <GroupHead title={fmtDate(d.date, { weekday: 'long', day: 'numeric', month: 'long' })} aside={`Balance ${m.short(d.balance_minor)}`} />
          <Group>
            {d.events.map((e, i) => (
              <Row key={i} icon={e.kind === 'income' ? 'income' : e.kind === 'card_bill' ? 'card' : e.kind === 'goal_deposit' ? 'piggy' : 'repeat'}
                color={e.amount_minor > 0 ? 'var(--green)' : 'var(--gray)'} title={e.label}
                value={m.money(e.amount_minor)} valueClass={e.amount_minor > 0 ? 'good' : ''} />
            ))}
          </Group>
        </div>
      )) : <Group><Empty>Nothing scheduled. Add bills and income under Money → Bills.</Empty></Group>}
    </>
  );
}
