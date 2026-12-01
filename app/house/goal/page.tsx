'use client';

import { Suspense } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { del, get } from '../../../lib/api';
import { fmtMonth } from '../../../lib/format';
import type { GoalWithPlan } from '../../../shared/types';
import { useApp, useT } from '../../../components/app-context';
import { Empty, ErrorCard, GoalCard, Loading, PageHeader, useLoad, useLogDeposit, useMoney } from '../../../components/ui';
import { useGoalForm } from '../../../components/goal-form';

function GoalPlan() {
  const id = useSearchParams()?.get('id') ?? '';
  const router = useRouter();
  const { today, confirm } = useApp();
  const t = useT();
  const m = useMoney();
  const { data, error, reload } = useLoad(async () => ({ goal: (await get<{ goals: GoalWithPlan[] }>('/api/goals')).goals.find((g) => g.id === id) ?? null }), [id]);
  const goalForm = useGoalForm(reload);
  const logDeposit = useLogDeposit(reload);

  if (error) return <><PageHeader title={t('money.goal')} /><ErrorCard error={error} retry={reload} /></>;
  if (!data) return <><PageHeader title={t('money.goal')} /><Loading /></>;
  if (!data.goal) return <><PageHeader title={t('money.goal')} /><Empty>{t('money.goal_not_found')}</Empty></>;
  const g = data.goal;
  const current = today.slice(0, 7);

  return (
    <>
      <PageHeader title={g.name} action={<button className="ghost" onClick={() => goalForm(g)}>{t('money.edit')}</button>} />
      <GoalCard goal={g} onChanged={reload} />
      <div className="card">
        <h2>{t('money.monthly_plan')}</h2>
        <p className="muted small">
          {t('money.plan_intro', { rate: (Number(g.plan.monthly_return_used ?? g.monthly_return) * 100).toFixed(2).replace('.', ',') })}
          {g.plan.rate_source === 'cdi' ? ` (${t('money.cdi_share', { percent: Math.round(Number(g.cdi_percent) * 100), tax: g.tax_mode === 'exempt' ? t('money.tax_exempt_short') : t('money.after_tax') })})` : ''}
          {g.plan.rate_source === 'cdi_unavailable' ? ` (${t('money.cdi_unavailable_short')})` : ''}
          {g.where_kept ? ` · ${g.where_kept}` : ''}. {t('money.returns_estimates')}
        </p>
        <div className="table-wrap">
          <table className="plan">
            <thead><tr><th>{t('money.col_month')}</th><th>{t('money.col_plan')}</th><th>{t('money.col_saved')}</th><th>{t('money.col_balance')}</th><th>{t('money.col_vs_plan')}</th></tr></thead>
            <tbody>
              {g.plan.rows.map((r) => (
                <tr key={r.month} className={`tap ${r.month === current ? 'current' : ''}`} onClick={() => logDeposit(g, r.month, r.actual_deposit_minor)}>
                  <td>{fmtMonth(r.month)}</td>
                  <td>{m.short(r.plan_deposit_minor)}</td>
                  <td>{r.actual_deposit_minor === null ? <span className="muted">{t('money.tap')}</span> : m.short(r.actual_deposit_minor)}</td>
                  <td>{m.short(r.actual_balance_minor ?? r.plan_balance_minor)}</td>
                  <td className={r.gap_minor === null ? 'muted' : r.gap_minor < 0 ? 'bad' : 'good'}>
                    {r.gap_minor === null ? '—' : `${r.gap_minor >= 0 ? '+' : '−'}${m.short(Math.abs(r.gap_minor))}`}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="muted small">{t('money.interest_if_plan', { amount: m.short(g.plan.interest_minor) })}</p>
      </div>
      <div className="actions">
        <button className="danger" onClick={async () => {
          if (await confirm(t('money.delete_goal_confirm', { name: g.name }))) { await del(`/api/goals/${g.id}`); router.push('/house'); }
        }}>{t('money.delete_goal')}</button>
      </div>
    </>
  );
}

export default function GoalPage() {
  return <Suspense fallback={<Loading />}><GoalPlan /></Suspense>;
}
