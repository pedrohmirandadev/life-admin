'use client';

import { Suspense } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { del, get } from '../../../lib/api';
import { fmtMonth } from '../../../lib/format';
import type { GoalWithPlan } from '../../../shared/types';
import { useApp } from '../../../components/app-context';
import { Empty, ErrorCard, GoalCard, Loading, PageHeader, useLoad, useLogDeposit, useMoney } from '../../../components/ui';
import { useGoalForm } from '../../../components/goal-form';

function GoalPlan() {
  const id = useSearchParams()?.get('id') ?? '';
  const router = useRouter();
  const { today, confirm } = useApp();
  const m = useMoney();
  const { data, error, reload } = useLoad(async () => ({ goal: (await get<{ goals: GoalWithPlan[] }>('/api/goals')).goals.find((g) => g.id === id) ?? null }), [id]);
  const goalForm = useGoalForm(reload);
  const logDeposit = useLogDeposit(reload);

  if (error) return <><PageHeader title="Goal" /><ErrorCard error={error} retry={reload} /></>;
  if (!data) return <><PageHeader title="Goal" /><Loading /></>;
  if (!data.goal) return <><PageHeader title="Goal" /><Empty>Goal not found.</Empty></>;
  const g = data.goal;
  const current = today.slice(0, 7);

  return (
    <>
      <PageHeader title={g.name} action={<button className="ghost" onClick={() => goalForm(g)}>Edit</button>} />
      <GoalCard goal={g} onChanged={reload} />
      <div className="card">
        <h2>Monthly plan</h2>
        <p className="muted small">
          Tap a month to log what you saved. Return used: about {(Number(g.plan.monthly_return_used ?? g.monthly_return) * 100).toFixed(2).replace('.', ',')}% a month
          {g.plan.rate_source === 'cdi' ? ` (${Math.round(Number(g.cdi_percent) * 100)}% of CDI${g.tax_mode === 'exempt' ? ', tax-exempt' : ' after tax'})` : ''}
          {g.plan.rate_source === 'cdi_unavailable' ? ' (CDI not available yet, using your fixed estimate)' : ''}
          {g.where_kept ? ` · ${g.where_kept}` : ''}. Returns are estimates, not guarantees.
        </p>
        <div className="table-wrap">
          <table className="plan">
            <thead><tr><th>Month</th><th>Plan</th><th>Saved</th><th>Balance</th><th>vs plan</th></tr></thead>
            <tbody>
              {g.plan.rows.map((r) => (
                <tr key={r.month} className={`tap ${r.month === current ? 'current' : ''}`} onClick={() => logDeposit(g, r.month, r.actual_deposit_minor)}>
                  <td>{fmtMonth(r.month)}</td>
                  <td>{m.short(r.plan_deposit_minor)}</td>
                  <td>{r.actual_deposit_minor === null ? <span className="muted">tap</span> : m.short(r.actual_deposit_minor)}</td>
                  <td>{m.short(r.actual_balance_minor ?? r.plan_balance_minor)}</td>
                  <td className={r.gap_minor === null ? 'muted' : r.gap_minor < 0 ? 'bad' : 'good'}>
                    {r.gap_minor === null ? '—' : `${r.gap_minor >= 0 ? '+' : '−'}${m.short(Math.abs(r.gap_minor))}`}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="muted small">Interest earned if you follow the plan: about {m.short(g.plan.interest_minor)}.</p>
      </div>
      <div className="actions">
        <button className="danger" onClick={async () => {
          if (await confirm(`Delete “${g.name}” and its history?`)) { await del(`/api/goals/${g.id}`); router.push('/house'); }
        }}>Delete goal</button>
      </div>
    </>
  );
}

export default function GoalPage() {
  return <Suspense fallback={<Loading />}><GoalPlan /></Suspense>;
}
