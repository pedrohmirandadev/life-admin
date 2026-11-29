'use client';

import { post, put } from '../lib/api';
import { firstDepositMonth } from '../lib/format';
import { parseMoney } from '../lib/money';
import type { Goal } from '../shared/types';
import { useApp } from './app-context';
import { str } from './FormDialog';
import { useMoney } from './ui';

/** Returns a function that opens the create/edit goal form. New goals start as the house fund. */
export function useGoalForm(onSaved: (created?: Goal) => void): (goal?: Goal) => void {
  const { openForm, toast, today } = useApp();
  const m = useMoney();
  return (goal?: Goal) => {
    const g = goal ?? {
      name: 'House fund', target_minor: 10_000_000, start_minor: 5_500_000, start_month: firstDepositMonth(today),
      target_month: '2027-12', monthly_return: '0.0075', deposit_day: 5, where_kept: 'Nubank CDB',
      return_mode: 'cdi' as const, cdi_percent: '1', tax_mode: 'taxed' as const,
    };
    openForm({
      title: goal ? 'Edit goal' : 'New savings goal',
      fields: [
        { name: 'name', label: 'Name', value: g.name, required: true, max: 80 },
        { name: 'target', label: 'Target amount', value: m.input(g.target_minor), inputMode: 'decimal', required: true },
        { name: 'start', label: 'Already saved', value: m.input(g.start_minor), inputMode: 'decimal' },
        { name: 'start_month', label: 'First deposit month', type: 'month', value: g.start_month, required: true },
        { name: 'target_month', label: 'Deadline month (last deposit)', type: 'month', value: g.target_month, required: true },
        { name: 'return_mode', label: 'Return', type: 'select', value: g.return_mode,
          options: [{ value: 'cdi', label: '% of CDI (updated automatically)' }, { value: 'fixed', label: 'Fixed % per month' }] },
        { name: 'cdi_percent', label: 'Share of CDI (%)', value: String(Math.round(Number(g.cdi_percent) * 10000) / 100), inputMode: 'decimal',
          hint: 'Used with “% of CDI”, e.g. 100 for a CDB paying 100% of CDI.' },
        { name: 'tax_mode', label: 'Income tax', type: 'select', value: g.tax_mode,
          options: [{ value: 'taxed', label: 'Taxed (CDB, Tesouro)' }, { value: 'exempt', label: 'Exempt (LCI, LCA, poupança)' }] },
        { name: 'rate', label: 'Fixed return per month (%)', value: String(Number(g.monthly_return) * 100), inputMode: 'decimal',
          hint: 'Used with “Fixed %”, and as a fallback until the CDI rate is known. Always an estimate.' },
        { name: 'deposit_day', label: 'Deposit day (payday)', type: 'number', value: g.deposit_day, min: 1, maxValue: 31 },
        { name: 'where_kept', label: 'Where the money is', value: g.where_kept ?? '', max: 80 },
      ],
      onSubmit: async (v) => {
        const pct = Number(str(v.rate).replace(',', '.') || '0');
        if (!Number.isFinite(pct) || pct < 0 || pct > 20) throw new Error('Return must be a percentage between 0 and 20');
        const mode = str(v.return_mode) === 'fixed' ? 'fixed' : 'cdi';
        const cdiPct = Number(str(v.cdi_percent).replace(',', '.') || '100');
        if (!Number.isFinite(cdiPct) || cdiPct <= 0 || cdiPct > 300) throw new Error('Share of CDI must be between 0 and 300');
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
        toast(goal ? 'Goal updated' : 'Goal created');
        onSaved(created ?? undefined);
      },
    });
  };
}
