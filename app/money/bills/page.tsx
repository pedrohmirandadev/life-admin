'use client';

import { del, get, post, put } from '../../../lib/api';
import { fmtDate } from '../../../lib/format';
import { parseMoney } from '../../../lib/money';
import type { Account, Bill, Category, Nudge } from '../../../shared/types';
import { useApp } from '../../../components/app-context';
import { str } from '../../../components/FormDialog';
import { AddRow, Chip, Empty, ErrorCard, Group, Loading, NudgeList, PageHeader, Row, Section, optional, useLoad, useMoney } from '../../../components/ui';

export default function BillsPage() {
  const { today, openForm, toast } = useApp();
  const m = useMoney();
  const { data, error, reload } = useLoad(async () => {
    const [b, c, a, n] = await Promise.all([
      get<{ bills: Bill[] }>('/api/bills'), get<{ categories: Category[] }>('/api/categories'), get<{ accounts: Account[] }>('/api/accounts'),
      optional(get<{ nudges: Nudge[] }>('/api/nudges')),
    ]);
    return { bills: b.bills, categories: c.categories, accounts: a.accounts, nudges: (n?.nudges ?? []).filter((x) => x.module === 'finance') };
  });
  const header = <PageHeader title="Bills & income" back={{ href: '/money', label: 'Money' }} />;
  if (error) return <>{header}<ErrorCard error={error} retry={reload} /></>;
  if (!data) return <>{header}<Loading /></>;

  const edit = (b?: Bill, kind: Bill['kind'] = 'bill'): void => openForm({
    title: b ? b.payee : kind === 'income' ? 'New income' : 'New bill or subscription',
    intro: 'You get a reminder 3 days before a bill and 7 days before a subscription renews.',
    fields: [
      { name: 'payee', label: 'Name', required: true, max: 120, value: b?.payee ?? '' },
      { name: 'kind', label: 'Type', type: 'select', value: b?.kind ?? kind, options: [{ value: 'bill', label: 'Bill' }, { value: 'subscription', label: 'Subscription' }, { value: 'income', label: 'Income' }] },
      { name: 'amount', label: 'Amount', inputMode: 'decimal', required: true, value: b ? m.input(b.amount_minor) : '' },
      { name: 'interval', label: 'Repeats', type: 'select', value: String(b?.interval_months ?? 1), options: [{ value: '1', label: 'Every month' }, { value: '12', label: 'Every year' }] },
      { name: 'day', label: 'Day of month', type: 'number', min: 1, maxValue: 31, value: b?.day_of_month ?? 10, required: true },
      { name: 'start', label: 'Starts', type: 'date', value: b?.start_date ?? today },
      { name: 'account_id', label: 'Paid from / received in', type: 'select', value: b?.account_id ?? 'acc_main', options: data.accounts.map((a) => ({ value: a.id, label: a.name })) },
      { name: 'match', label: 'Name on statements (optional)', max: 120, value: b?.match_pattern ?? '', hint: 'Used to match imported transactions.' },
      { name: 'active', label: 'Active', type: 'checkbox', value: b ? !!b.active : true },
    ],
    onSubmit: async (v) => {
      const body = {
        payee: str(v.payee), kind: str(v.kind), amount_minor: Math.abs(parseMoney(v.amount)), interval_months: Number(str(v.interval)),
        day_of_month: Number(str(v.day)), start_date: str(v.start) || today, account_id: str(v.account_id), match_pattern: str(v.match) || null,
        category_id: b && b.kind === str(v.kind) ? b.category_id : undefined,
      };
      if (b) await put(`/api/bills/${b.id}`, { ...body, active: v.active === true });
      else await post('/api/bills', body);
      toast('Saved');
      reload();
    },
    danger: b ? {
      label: 'Delete',
      confirm: `Delete ${b.payee}?`,
      run: async () => { await del(`/api/bills/${b.id}`); toast('Deleted'); reload(); },
    } : undefined,
  });

  const monthlyCost = (b: Bill): number => (b.interval_months === 12 ? Math.round(b.amount_minor / 12) : b.amount_minor);
  const yearlyCost = (b: Bill): number => (b.interval_months === 12 ? b.amount_minor : b.amount_minor * 12);
  const section = (title: string, kinds: Bill['kind'][], addKind: Bill['kind']) => {
    const list = data.bills.filter((b) => kinds.includes(b.kind));
    return (
      <>
        <Section title={title} />
        <Group>
          {list.length ? list.map((b) => (
            <Row key={b.id} icon={b.kind === 'income' ? 'income' : 'repeat'} color={b.kind === 'income' ? 'var(--green)' : b.kind === 'subscription' ? 'var(--indigo)' : 'var(--orange)'}
              title={<>{b.payee} {!b.active && <Chip tone="muted">Paused</Chip>} {b.interval_months === 12 && <Chip>Yearly</Chip>}</>}
              sub={b.next_date ? `Next ${fmtDate(b.next_date)}` : undefined}
              value={m.money(b.amount_minor)} valueClass={b.kind === 'income' ? 'good' : ''} onClick={() => edit(b)} />
          )) : <Empty>Nothing here yet.</Empty>}
          <AddRow label={addKind === 'income' ? 'Add income' : addKind === 'subscription' ? 'Add subscription' : 'Add bill'} onClick={() => edit(undefined, addKind)} />
        </Group>
      </>
    );
  };

  const subs = data.bills.filter((b) => b.kind === 'subscription' && b.active);
  return (
    <>
      {header}
      {data.nudges.length > 0 && <><Section title="Worth a look" /><NudgeList nudges={data.nudges} onChanged={reload} /></>}
      {section('Bills', ['bill'], 'bill')}
      {section('Subscriptions', ['subscription'], 'subscription')}
      {subs.length > 0 && (
        <p className="group-foot">Subscriptions cost {m.money(subs.reduce((s, b) => s + monthlyCost(b), 0))} a month — {m.money(subs.reduce((s, b) => s + yearlyCost(b), 0))} a year.</p>
      )}
      {section('Income', ['income'], 'income')}
    </>
  );
}
