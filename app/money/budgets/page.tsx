'use client';

import { del, get, put } from '../../../lib/api';
import { parseMoney } from '../../../lib/money';
import type { BudgetStatus, Category } from '../../../shared/types';
import { useApp, useT } from '../../../components/app-context';
import { catLabel } from '../../../lib/i18n/money';
import { str } from '../../../components/FormDialog';
import { AddRow, Bar, Chip, Empty, ErrorCard, Group, Loading, PageHeader, Row, Section, categoryLook, useLoad, useMoney } from '../../../components/ui';

type Budgeted = BudgetStatus & { rollover?: number };

export default function BudgetsPage() {
  const { today, openForm, toast } = useApp();
  const t = useT();
  const m = useMoney();
  const month = today.slice(0, 7);
  const { data, error, reload } = useLoad(async () => {
    const [b, c] = await Promise.all([get<{ budgets: Budgeted[] }>(`/api/budgets?month=${month}`), get<{ categories: Category[] }>('/api/categories')]);
    return { budgets: b.budgets, categories: c.categories.filter((x) => x.kind === 'expense') };
  });
  const header = <PageHeader title={t('money.budgets')} back={{ href: '/money', label: t('money.title') }} />;
  if (error) return <>{header}<ErrorCard error={error} retry={reload} /></>;
  if (!data) return <>{header}<Loading /></>;

  // A new budget may only pick a category that has none yet; the default must be one of those options,
  // or saving would silently overwrite the first category's existing budget.
  const unbudgeted = data.categories.filter((c) => !data.budgets.some((x) => x.category_id === c.id));
  const edit = (b?: Budgeted): void => openForm({
    title: b ? t('money.budget_named', { name: catLabel(t, b.category_id, b.category) }) : t('money.new_budget'),
    intro: t('money.budget_intro'),
    fields: [
      { name: 'category_id', label: t('money.category'), type: 'select', value: b?.category_id ?? unbudgeted[0]?.id,
        options: (b ? data.categories.filter((c) => c.id === b.category_id) : unbudgeted).map((c) => ({ value: c.id, label: catLabel(t, c.id, c.name) })) },
      { name: 'limit', label: t('money.limit_per_month'), inputMode: 'decimal', required: true, value: b ? m.input(b.limit_minor) : '' },
      { name: 'rollover', label: t('money.rollover'), type: 'checkbox', value: b ? !!b.rollover : false },
    ],
    onSubmit: async (v) => {
      // Only send rollover when the user changed it; otherwise the server keeps what it has.
      const changed = v.rollover === true !== !!b?.rollover;
      await put(`/api/budgets/${str(v.category_id)}`, { limit_minor: parseMoney(v.limit), ...(changed ? { rollover: v.rollover === true } : {}) });
      toast(t('money.saved'));
      reload();
    },
    danger: b ? {
      label: t('money.remove'),
      confirm: t('money.remove_budget_confirm', { name: catLabel(t, b.category_id, b.category) }),
      run: async () => { await del(`/api/budgets/${b.category_id}`); toast(t('common.removed')); reload(); },
    } : undefined,
  });

  return (
    <>
      {header}
      <Section title={t('money.this_month')} />
      <Group>
        {data.budgets.length ? data.budgets.map((b) => (
          <Row key={b.budget_id} icon={categoryLook(b.category_id, 'expense').icon} color={categoryLook(b.category_id, 'expense').color}
            title={catLabel(t, b.category_id, b.category)} sub={`${t('money.x_of_y', { spent: m.short(b.spent_minor), limit: m.short(b.available_minor) })}${b.carried_minor ? ` (${t('money.carried', { amount: m.short(b.carried_minor) })})` : ''}`}
            value={b.remaining_minor >= 0 ? t('money.amount_left', { amount: m.short(b.remaining_minor) }) : t('money.amount_over', { amount: m.short(-b.remaining_minor) })} onClick={() => edit(b)}>
            <Bar value={b.available_minor > 0 ? b.spent_minor / b.available_minor : 1} tone={b.status === 'over' ? 'bad' : b.status === 'near' ? 'warn' : 'good'} />
          </Row>
        )) : <Empty>{t('money.no_budgets_hint')}</Empty>}
        {unbudgeted.length > 0 && <AddRow label={t('money.add_budget')} onClick={() => edit()} />}
      </Group>
      <p className="group-foot"><Chip tone="muted">{t('money.tip')}</Chip> {t('money.budgets_tip')}</p>
    </>
  );
}
