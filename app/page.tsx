'use client';

import Link from 'next/link';
import { get } from '../lib/api';
import { fmtDate } from '../lib/format';
import type { AgendaItem, BudgetStatus, DueItem, FinanceSummary, Forecast, GoalWithPlan, HousePlan, Nudge } from '../shared/types';
import { useApp } from '../components/app-context';
import {
  AgendaList, Bar, Columns, ErrorCard, ForecastChart, GoalCard, Group, Loading, NudgeList, PageHeader, QuickGift, Row, Section,
  optional, useLoad, useMoney,
} from '../components/ui';
import { useGoalForm } from '../components/goal-form';
import { dueText, StatusPill } from './upkeep/shared';

const DUE_ROWS = 5;

export default function HomePage() {
  const { today, settings } = useApp();
  const m = useMoney();
  const month = today.slice(0, 7);
  const { data, error, reload } = useLoad(async () => {
    const [{ goals }, { items }, summary, budgets, forecast, nudges, house, due] = await Promise.all([
      get<{ goals: GoalWithPlan[] }>('/api/goals'),
      get<{ items: AgendaItem[] }>('/api/agenda?days=30'),
      optional(get<FinanceSummary>(`/api/finance/summary?month=${month}`)),
      optional(get<{ budgets: BudgetStatus[] }>(`/api/budgets?month=${month}`)),
      optional(get<Forecast>('/api/forecast?days=30')),
      optional(get<{ nudges: Nudge[] }>('/api/nudges')),
      optional(get<{ plan: HousePlan }>('/api/house')),
      optional(get<{ items: DueItem[] }>('/api/upkeep/due?days=30')),
    ]);
    return {
      goals, items, summary, budgets: budgets?.budgets ?? [], forecast, nudges: nudges?.nudges ?? [], house: house?.plan ?? null,
      due: due?.items ?? [],
    };
  }, [month]);
  const goalForm = useGoalForm(reload);

  const subtitle = fmtDate(today, { weekday: 'long', day: 'numeric', month: 'long' });
  const actions = (
    <>
      <Link className="btn secondary small" href="/money/import">Import</Link>
      <Link className="btn small" href="/money?add=expense">Add expense</Link>
    </>
  );
  const header = <PageHeader title="Home" subtitle={subtitle} action={actions} />;
  if (error) return <>{header}<ErrorCard error={error} retry={reload} /></>;
  if (!data) return <>{header}<Loading /></>;

  const { summary, budgets, forecast, nudges, house, due } = data;
  const goal = data.goals.find((g) => g.status === 'active') ?? null;
  const spent = summary ? Math.abs(summary.expenses_minor) : null;
  const budgetTotal = budgets.reduce((s, b) => s + b.available_minor, 0);
  const watch = budgets.filter((b) => b.status !== 'ok').sort((a, b) => b.spent_minor / b.available_minor - a.spent_minor / a.available_minor).slice(0, 3);
  const fgts = house && house.fgts_balance_minor > 0 && house.use_fgts ? { label: 'FGTS', value: m.short(house.fgts_balance_minor) } : undefined;

  return (
    <>
      {header}
      <Columns>
        <div>
          {goal ? <GoalCard goal={goal} compact onChanged={reload} extraStat={fgts} /> : (
            <div className="card">
              <h2>Start your house fund</h2>
              <p className="muted small">Set a target and a deadline. The app works out how much to save each month and re-plans when a month goes differently.</p>
              <div className="actions"><button onClick={() => goalForm()}>Create goal</button></div>
            </div>
          )}

          <Section title="This month" action={<Link href="/money">Money</Link>} />
          <Group>
            <Row icon="money" color="var(--blue)" href="/money" title="Spent"
              sub={budgetTotal > 0 ? `Budget ${m.short(budgetTotal)}` : 'No budget set'}
              value={spent === null ? '—' : m.short(spent)} />
            {budgetTotal > 0 && spent !== null && (
              <div className="cell"><div className="cell-body" style={{ display: 'block' }}>
                <Bar value={spent / budgetTotal} tone={spent > budgetTotal ? 'bad' : spent > budgetTotal * 0.85 ? 'warn' : 'good'} />
              </div></div>
            )}
            {watch.map((b) => (
              <Row key={b.budget_id} icon="chart" color={b.status === 'over' ? 'var(--red)' : 'var(--orange)'} href="/money"
                title={b.category} sub={`${m.short(b.spent_minor)} of ${m.short(b.available_minor)}`}
                value={b.status === 'over' ? `${m.short(-b.remaining_minor)} over` : `${m.short(b.remaining_minor)} left`}
                valueClass={b.status === 'over' ? 'bad' : 'warn'} />
            ))}
            {forecast && forecast.days.length > 1 && (
              <Row icon="trend" color="var(--indigo)" href="/money" title="Lowest in 30 days"
                sub={fmtDate(forecast.lowest.date)} value={m.short(forecast.lowest.balance_minor)}
                valueClass={forecast.lowest.balance_minor < 0 ? 'bad' : ''} />
            )}
          </Group>

          {due.length > 0 && (
            <>
              <Section title="Due soon" action={<Link href={`/upkeep?area=${due[0]!.area === 'other' ? 'home' : due[0]!.area}`}>See all</Link>} />
              <Group>
                {due.slice(0, DUE_ROWS).map((d) => (
                  <Row key={d.item_id} href={`/upkeep/item?id=${encodeURIComponent(d.item_id)}`}
                    icon={d.area === 'health' ? 'heart' : 'wrench'} color={d.area === 'health' ? 'var(--red)' : 'var(--teal)'}
                    title={d.title}
                    sub={[d.asset_name ?? d.person_name, dueText({ next_due_date: d.due_date, next_due_km: d.due_km, archived_at: null }, today, settings.locale)].filter(Boolean).join(' · ')}
                    value={<StatusPill status={d.status} />} />
                ))}
              </Group>
            </>
          )}

          {nudges.length > 0 && <><Section title="Worth a look" /><NudgeList nudges={nudges} onChanged={reload} /></>}
        </div>

        <div>
          <Section title="Next 30 days" />
          <div className="card">
            {forecast && forecast.days.length > 1 ? (
              <>
                <div className="row" style={{ alignItems: 'baseline' }}>
                  <div>
                    <div className="small muted">Lowest balance</div>
                    <div className={`big ${forecast.lowest.balance_minor < 0 ? 'bad' : ''}`}>{m.short(forecast.lowest.balance_minor)}</div>
                  </div>
                  <div className="small muted">{fmtDate(forecast.lowest.date)}</div>
                </div>
                <ForecastChart forecast={forecast} />
                {forecast.stale_accounts.length > 0 && (
                  <p className="small muted">Update the balance of {forecast.stale_accounts.join(', ')} for a sharper forecast.</p>
                )}
              </>
            ) : (
              <p className="muted small">Import a Nubank statement or type today’s balance in Money → Accounts to see where your balance is heading.</p>
            )}
          </div>

          <Section title="Coming up" action={<Link href="/reminders">All</Link>} />
          <AgendaList items={data.items} limit={8} />

          <Section title="Gift idea" />
          <div className="card">
            <p className="muted small">Write “Name: idea” and it’s saved to that person.</p>
            <QuickGift />
          </div>
        </div>
      </Columns>
    </>
  );
}
