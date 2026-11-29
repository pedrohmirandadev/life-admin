'use client';

import { get } from '../lib/api';
import type { AgendaItem, GoalWithPlan } from '../shared/types';
import { AgendaList, ErrorCard, GoalCard, Loading, PageHeader, QuickGift, Section, useLoad } from '../components/ui';
import { useGoalForm } from '../components/goal-form';

export default function HomePage() {
  const { data, error, reload } = useLoad(async () => {
    const [{ goals }, { items }] = await Promise.all([
      get<{ goals: GoalWithPlan[] }>('/api/goals'),
      get<{ items: AgendaItem[] }>('/api/agenda?days=30'),
    ]);
    return { goals, items };
  });
  const goalForm = useGoalForm(reload);

  if (error) return <><PageHeader title="Home" /><ErrorCard error={error} retry={reload} /></>;
  if (!data) return <><PageHeader title="Home" /><Loading /></>;
  const active = data.goals.filter((g) => g.status === 'active');

  return (
    <>
      <PageHeader title="Home" />
      {active.length ? active.map((g) => <GoalCard key={g.id} goal={g} compact onChanged={reload} />) : (
        <div className="card">
          <h2>Start your house fund</h2>
          <p className="muted small">Set a target and a deadline. The app works out how much to save each month and re-plans when a month goes differently.</p>
          <button onClick={() => goalForm()}>Create goal</button>
        </div>
      )}
      <Section title="Coming up · 30 days" />
      <div className="card"><AgendaList items={data.items} limit={25} /></div>
      <Section title="Gift idea" />
      <div className="card">
        <p className="muted small">Write “Name: idea” and it’s saved to that person.</p>
        <QuickGift />
      </div>
    </>
  );
}
