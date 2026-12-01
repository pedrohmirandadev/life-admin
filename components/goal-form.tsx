'use client';

import { post, put } from '../lib/api';
import { firstDepositMonth } from '../lib/format';
import { parseMoney } from '../lib/money';
import type { Goal } from '../shared/types';
import { useApp, useT } from './app-context';
import { str } from './FormDialog';
import { useMoney } from './ui';

/** Returns a function that opens the create/edit goal form. New goals start as the house fund. */
export function useGoalForm(onSaved: (created?: Goal) => void): (goal?: Goal) => void {
  const { openForm, toast, today } = useApp();
  const t = useT();
  const m = useMoney();
  return (goal?: Goal) => {
    const g = goal ?? {
      name: t('money.default_goal_name'), target_minor: 10_000_000, start_minor: 5_500_000, start_month: firstDepositMonth(today),
      target_month: '2027-12', monthly_return: '0.0075', deposit_day: 5, where_kept: 'Nubank CDB',
      return_mode: 'cdi' as const, cdi_percent: '1', tax_mode: 'taxed' as const,
    };
    openForm({
      title: goal ? t('money.edit_goal') : t('money.new_goal'),
      fields: [
        { name: 'name', label: t('money.name'), value: g.name, required: true, max: 80 },
        { name: 'target', label: t('money.target_amount'), value: m.input(g.target_minor), inputMode: 'decimal', required: true },
        { name: 'start', label: t('money.already_saved'), value: m.input(g.start_minor), inputMode: 'decimal' },
        { name: 'start_month', label: t('money.first_deposit_month'), type: 'month', value: g.start_month, required: true },
        { name: 'target_month', label: t('money.deadline_month'), type: 'month', value: g.target_month, required: true },
        { name: 'return_mode', label: t('money.return'), type: 'select', value: g.return_mode,
          options: [{ value: 'cdi', label: t('money.return_cdi') }, { value: 'fixed', label: t('money.return_fixed') }] },
        { name: 'cdi_percent', label: t('money.cdi_share_label'), value: String(Math.round(Number(g.cdi_percent) * 10000) / 100), inputMode: 'decimal',
          hint: t('money.cdi_share_hint') },
        { name: 'tax_mode', label: t('money.income_tax'), type: 'select', value: g.tax_mode,
          options: [{ value: 'taxed', label: t('money.tax_taxed') }, { value: 'exempt', label: t('money.tax_exempt') }] },
        { name: 'rate', label: t('money.fixed_return_label'), value: String(Number(g.monthly_return) * 100), inputMode: 'decimal',
          hint: t('money.fixed_return_hint') },
        { name: 'deposit_day', label: t('money.deposit_day'), type: 'number', value: g.deposit_day, min: 1, maxValue: 31 },
        { name: 'where_kept', label: t('money.where_kept'), value: g.where_kept ?? '', max: 80 },
      ],
      onSubmit: async (v) => {
        const pct = Number(str(v.rate).replace(',', '.') || '0');
        if (!Number.isFinite(pct) || pct < 0 || pct > 20) throw new Error(t('money.err_return'));
        const mode = str(v.return_mode) === 'fixed' ? 'fixed' : 'cdi';
        const cdiPct = Number(str(v.cdi_percent).replace(',', '.') || '100');
        if (!Number.isFinite(cdiPct) || cdiPct <= 0 || cdiPct > 300) throw new Error(t('money.err_cdi'));
        const body = {
          return_mode: mode, cdi_percent: (cdiPct / 100).toFixed(4).replace(/0+$/, '').replace(/\.$/, ''),
          tax_mode: str(v.tax_mode) === 'exempt' ? 'exempt' : 'taxed',
          name: str(v.name), target_minor: parseMoney(v.target), start_minor: str(v.start) ? parseMoney(v.start) : 0,
          start_month: str(v.start_month), target_month: str(v.target_month),
          monthly_return: (pct / 100).toFixed(6).replace(/0+$/, '').replace(/\.$/, '.0'),
          deposit_day: Number(str(v.deposit_day)) || 5, where_kept: str(v.where_kept) || null,
        };
        const created = goal ? null : (await post<{ goal: Goal }>('/api/goals', body)).goal;
        if (goal) await put(`/api/goals/${goal.id}`, body);
        toast(goal ? t('money.goal_updated') : t('money.goal_created'));
        onSaved(created ?? undefined);
      },
    });
  };
}
