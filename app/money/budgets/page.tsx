'use client';

import { del, get, put } from '../../../lib/api';
import { parseMoney } from '../../../lib/money';
import type { BudgetStatus, Category } from '../../../shared/types';
import { useApp } from '../../../components/app-context';
import { str } from '../../../components/FormDialog';
import { AddRow, Bar, Chip, Empty, ErrorCard, Group, Loading, PageHeader, Row, Section, categoryLook, useLoad, useMoney } from '../../../components/ui';

type Budgeted = BudgetStatus & { rollover?: number };

export default function BudgetsPage() {
  const { today, openForm, toast } = useApp();
  const m = useMoney();
  const month = today.slice(0, 7);
  const { data, error, reload } = useLoad(async () => {
    const [b, c] = await Promise.all([get<{ budgets: Budgeted[] }>(`/api/budgets?month=${month}`), get<{ categories: Category[] }>('/api/categories')]);
    return { budgets: b.budgets, categories: c.categories.filter((x) => x.kind === 'expense') };
  });
  const header = <PageHeader title="Budgets" back={{ href: '/money', label: 'Money' }} />;
  if (error) return <>{header}<ErrorCard error={error} retry={reload} /></>;
  if (!data) return <>{header}<Loading /></>;

  // A new budget may only pick a category that has none yet; the default must be one of those options,
  // or saving would silently overwrite the first category's existing budget.
  const unbudgeted = data.categories.filter((c) => !data.budgets.some((x) => x.category_id === c.id));
  const edit = (b?: Budgeted): void => openForm({
    title: b ? `Budget: ${b.category}` : 'New budget',
    intro: 'A standing monthly limit. With rollover, what you don’t spend (or overspend) carries into the next month.',
    fields: [
      { name: 'category_id', label: 'Category', type: 'select', value: b?.category_id ?? unbudgeted[0]?.id,
        options: (b ? data.categories.filter((c) => c.id === b.category_id) : unbudgeted).map((c) => ({ value: c.id, label: c.name })) },
      { name: 'limit', label: 'Limit per month', inputMode: 'decimal', required: true, value: b ? m.input(b.limit_minor) : '' },
      { name: 'rollover', label: 'Roll over unused amount', type: 'checkbox', value: b ? !!b.rollover : false },
    ],
    onSubmit: async (v) => {
      // Only send rollover when the user changed it; otherwise the server keeps what it has.
      const changed = v.rollover === true !== !!b?.rollover;
      await put(`/api/budgets/${str(v.category_id)}`, { limit_minor: parseMoney(v.limit), ...(changed ? { rollover: v.rollover === true } : {}) });
      toast('Saved');
      reload();
    },
    danger: b ? {
      label: 'Remove',
      confirm: `Remove the ${b.category} budget?`,
      run: async () => { await del(`/api/budgets/${b.category_id}`); toast('Removed'); reload(); },
    } : undefined,
  });

  return (
    <>
      {header}
      <Section title="This month" />
      <Group>
        {data.budgets.length ? data.budgets.map((b) => (
          <Row key={b.budget_id} icon={categoryLook(b.category_id, 'expense').icon} color={categoryLook(b.category_id, 'expense').color}
            title={b.category} sub={`${m.short(b.spent_minor)} of ${m.short(b.available_minor)}${b.carried_minor ? ` (${m.short(b.carried_minor)} carried)` : ''}`}
            value={b.remaining_minor >= 0 ? `${m.short(b.remaining_minor)} left` : `${m.short(-b.remaining_minor)} over`} onClick={() => edit(b)}>
            <Bar value={b.available_minor > 0 ? b.spent_minor / b.available_minor : 1} tone={b.status === 'over' ? 'bad' : b.status === 'near' ? 'warn' : 'good'} />
          </Row>
        )) : <Empty>No budgets yet. Add one for the categories you want to watch.</Empty>}
        {unbudgeted.length > 0 && <AddRow label="Add budget" onClick={() => edit()} />}
      </Group>
      <p className="group-foot"><Chip tone="muted">Tip</Chip> Budgets count every account, including the card.</p>
    </>
  );
}
