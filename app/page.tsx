'use client';

import Link from 'next/link';
import { get } from '../lib/api';
import { fmtDate } from '../lib/format';
import { allowanceCard, type AllowanceCardView } from '../lib/allowance-card';
import { catLabel } from '../lib/i18n/money';
import type { AgendaItem, Allowance, BudgetStatus, DueItem, FinanceSummary, Forecast, GoalWithPlan, HousePlan, Nudge } from '../shared/types';
import { useApp, useT } from '../components/app-context';
import {
  AgendaList, Bar, Columns, ErrorCard, ForecastChart, GoalCard, Group, Loading, NudgeList, PageHeader, QuickGift, Row, Section,
  optional, useLoad, useMoney,
} from '../components/ui';
import { useGoalForm } from '../components/goal-form';
import { dueText, StatusPill } from './upkeep/shared';

const DUE_ROWS = 5;

/** "R$ 420 left this week" + "of R$ 650", or a prompt when there is no income / the plan doesn't fit. Opens the review. */
function AllowanceRow({ view }: { view: AllowanceCardView }) {
  const t = useT();
  const m = useMoney();
  if (view.kind === 'no_income') {
    return <Row icon="income" color="var(--gray)" href="/settings" title={t('shell.home.set_income')} sub={t('shell.home.set_income_text')} />;
  }
  if (view.kind === 'over_committed') {
    return <Row icon="alert" color="var(--orange)" href="/review" title={t('shell.home.left_this_week', { amount: m.short(0) })}
      sub={t('shell.home.plan_doesnt_fit', { gap: m.short(view.gap_minor) })} />;
  }
  const over = view.kind === 'over';
  return (
    <Row icon="check" color={over ? 'var(--red)' : 'var(--green)'} href="/review"
      title={<span className={over ? 'bad' : ''} style={{ fontSize: 20, fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>{over ? t('shell.home.over_this_week', { amount: m.short(view.over_minor) }) : t('shell.home.left_this_week', { amount: m.short(view.left_minor) })}</span>}
      sub={t('shell.home.of_amount', { amount: m.short(view.of_minor) })} />
  );
}

export default function HomePage() {
  const { today, settings } = useApp();
  const t = useT();
  const m = useMoney();
  const month = today.slice(0, 7);
  const showAllowance = settings.showAllowanceOnHome;
  const { data, error, reload } = useLoad(async () => {
    const [{ goals }, { items }, summary, budgets, forecast, nudges, house, due, allowance] = await Promise.all([
      get<{ goals: GoalWithPlan[] }>('/api/goals'),
      get<{ items: AgendaItem[] }>('/api/agenda?days=30'),
      optional(get<FinanceSummary>(`/api/finance/summary?month=${month}`)),
      optional(get<{ budgets: BudgetStatus[] }>(`/api/budgets?month=${month}`)),
      optional(get<Forecast>('/api/forecast?days=30')),
      optional(get<{ nudges: Nudge[] }>('/api/nudges')),
      optional(get<{ plan: HousePlan }>('/api/house')),
      optional(get<{ items: DueItem[] }>('/api/upkeep/due?days=30')),
      showAllowance ? optional(get<{ allowance: Allowance }>('/api/review/allowance')) : Promise.resolve(null),
    ]);
    return {
      goals, items, summary, budgets: budgets?.budgets ?? [], forecast, nudges: nudges?.nudges ?? [], house: house?.plan ?? null,
      due: due?.items ?? [], allowance: allowance?.allowance ?? null,
    };
  }, [month, showAllowance]);
  const goalForm = useGoalForm(reload);

  const subtitle = fmtDate(today, { weekday: 'long', day: 'numeric', month: 'long' });
  const actions = (
    <>
      <Link className="btn secondary small" href="/money/import">{t('shell.home.import')}</Link>
      <Link className="btn small" href="/money?add=expense">{t('shell.home.add_expense')}</Link>
    </>
  );
  const header = <PageHeader title={t('shell.nav.home')} subtitle={subtitle} action={actions} />;
  if (error) return <>{header}<ErrorCard error={error} retry={reload} /></>;
  if (!data) return <>{header}<Loading /></>;

  const { summary, budgets, forecast, nudges, house, due, allowance } = data;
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
          {showAllowance && allowance && (
            <>
              <Section title={t('shell.home.week')} action={<Link href="/review">{t('shell.home.review')}</Link>} />
              <Group><AllowanceRow view={allowanceCard(allowance)} /></Group>
            </>
          )}

          {goal ? <GoalCard goal={goal} compact onChanged={reload} extraStat={fgts} /> : (
            <div className="card">
              <h2>{t('shell.home.start_fund')}</h2>
              <p className="muted small">{t('shell.home.start_fund_text')}</p>
              <div className="actions"><button onClick={() => goalForm()}>{t('shell.home.create_goal')}</button></div>
            </div>
          )}

          <Section title={t('shell.home.this_month')} action={<Link href="/money">{t('shell.nav.money')}</Link>} />
          <Group>
            <Row icon="money" color="var(--blue)" href="/money" title={t('shell.home.spent')}
              sub={budgetTotal > 0 ? t('shell.home.budget', { amount: m.short(budgetTotal) }) : t('shell.home.no_budget')}
              value={spent === null ? '—' : m.short(spent)} />
            {budgetTotal > 0 && spent !== null && (
              <div className="cell"><div className="cell-body" style={{ display: 'block' }}>
                <Bar value={spent / budgetTotal} tone={spent > budgetTotal ? 'bad' : spent > budgetTotal * 0.85 ? 'warn' : 'good'} />
              </div></div>
            )}
            {watch.map((b) => (
              <Row key={b.budget_id} icon="chart" color={b.status === 'over' ? 'var(--red)' : 'var(--orange)'} href="/money"
                title={catLabel(t, b.category_id, b.category)} sub={t('shell.home.of', { spent: m.short(b.spent_minor), limit: m.short(b.available_minor) })}
                value={b.status === 'over' ? t('shell.home.over', { amount: m.short(-b.remaining_minor) }) : t('shell.home.left', { amount: m.short(b.remaining_minor) })}
                valueClass={b.status === 'over' ? 'bad' : 'warn'} />
            ))}
            {forecast && forecast.days.length > 1 && (
              <Row icon="trend" color="var(--indigo)" href="/money" title={t('shell.home.lowest_30')}
                sub={fmtDate(forecast.lowest.date)} value={m.short(forecast.lowest.balance_minor)}
                valueClass={forecast.lowest.balance_minor < 0 ? 'bad' : ''} />
            )}
          </Group>

          {due.length > 0 && (
            <>
              <Section title={t('shell.home.due_soon')} action={<Link href={`/upkeep?area=${due[0]!.area === 'other' ? 'home' : due[0]!.area}`}>{t('shell.home.see_all')}</Link>} />
              <Group>
                {due.slice(0, DUE_ROWS).map((d) => (
                  <Row key={d.item_id} href={`/upkeep/item?id=${encodeURIComponent(d.item_id)}`}
                    icon={d.area === 'health' ? 'heart' : 'wrench'} color={d.area === 'health' ? 'var(--red)' : 'var(--teal)'}
                    title={d.title}
                    sub={[d.asset_name ?? d.person_name, dueText({ next_due_date: d.due_date, next_due_km: d.due_km, archived_at: null }, today, settings.locale, t)].filter(Boolean).join(' · ')}
                    value={<StatusPill status={d.status} />} />
                ))}
              </Group>
            </>
          )}

          {nudges.length > 0 && <><Section title={t('shell.home.worth_a_look')} /><NudgeList nudges={nudges} onChanged={reload} /></>}
        </div>

        <div>
          <Section title={t('shell.home.next_30')} />
          <div className="card">
            {forecast && forecast.days.length > 1 ? (
              <>
                <div className="row" style={{ alignItems: 'baseline' }}>
                  <div>
                    <div className="small muted">{t('shell.home.lowest_balance')}</div>
                    <div className={`big ${forecast.lowest.balance_minor < 0 ? 'bad' : ''}`}>{m.short(forecast.lowest.balance_minor)}</div>
                  </div>
                  <div className="small muted">{fmtDate(forecast.lowest.date)}</div>
                </div>
                <ForecastChart forecast={forecast} />
                {forecast.stale_accounts.length > 0 && (
                  <p className="small muted">{t('shell.home.stale', { names: forecast.stale_accounts.join(', ') })}</p>
                )}
              </>
            ) : (
              <p className="muted small">{t('shell.home.no_forecast')}</p>
            )}
          </div>

          <Section title={t('shell.home.coming_up')} action={<Link href="/reminders">{t('shell.home.all')}</Link>} />
          <AgendaList items={data.items} limit={8} />

          <Section title={t('shell.home.gift_idea')} />
          <div className="card">
            <p className="muted small">{t('shell.home.gift_hint')}</p>
            <QuickGift />
          </div>
        </div>
      </Columns>
    </>
  );
}
