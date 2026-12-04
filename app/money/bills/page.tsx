'use client';

import { del, get, post, put } from '../../../lib/api';
import { fmtDate } from '../../../lib/format';
import { parseMoney } from '../../../lib/money';
import type { Account, Bill, Category, Nudge } from '../../../shared/types';
import { useApp, useT } from '../../../components/app-context';
import { str } from '../../../components/FormDialog';
import { AddRow, Chip, Empty, ErrorCard, Group, Loading, NudgeList, PageHeader, Row, Section, optional, useLoad, useMoney } from '../../../components/ui';

export default function BillsPage() {
  const { today, openForm, toast } = useApp();
  const t = useT();
  const m = useMoney();
  const { data, error, reload } = useLoad(async () => {
    const [b, c, a, n] = await Promise.all([
      get<{ bills: Bill[] }>('/api/bills'), get<{ categories: Category[] }>('/api/categories'), get<{ accounts: Account[] }>('/api/accounts'),
      optional(get<{ nudges: Nudge[] }>('/api/nudges')),
    ]);
    return { bills: b.bills, categories: c.categories, accounts: a.accounts, nudges: (n?.nudges ?? []).filter((x) => x.module === 'finance') };
  });
  const header = <PageHeader title={t('money.bills_income')} back={{ href: '/money', label: t('money.title') }} />;
  if (error) return <>{header}<ErrorCard error={error} retry={reload} /></>;
  if (!data) return <>{header}<Loading /></>;

  const edit = (b?: Bill, kind: Bill['kind'] = 'bill'): void => openForm({
    title: b ? b.payee : kind === 'income' ? t('money.new_income') : t('money.new_bill'),
    intro: t('money.bill_intro'),
    fields: [
      { name: 'payee', label: t('money.name'), required: true, max: 120, value: b?.payee ?? '' },
      { name: 'kind', label: t('money.type'), type: 'select', value: b?.kind ?? kind, options: [{ value: 'bill', label: t('money.bill') }, { value: 'subscription', label: t('money.subscription') }, { value: 'income', label: t('money.income') }] },
      { name: 'amount', label: t('money.amount'), inputMode: 'decimal', required: true, value: b ? m.input(b.amount_minor) : '' },
      { name: 'interval', label: t('money.repeats'), type: 'select', value: String(b?.interval_months ?? 1), options: [{ value: '1', label: t('money.every_month') }, { value: '12', label: t('money.every_year') }] },
      { name: 'day', label: t('money.day_of_month'), type: 'number', min: 1, maxValue: 31, value: b?.day_of_month ?? 10, required: true },
      { name: 'start', label: t('money.starts'), type: 'date', value: b?.start_date ?? today },
      { name: 'account_id', label: t('money.paid_from'), type: 'select', value: b?.account_id ?? 'acc_main', options: data.accounts.map((a) => ({ value: a.id, label: a.name })) },
      { name: 'match', label: t('money.statement_name'), max: 120, value: b?.match_pattern ?? '', hint: t('money.statement_name_hint') },
      { name: 'active', label: t('money.active'), type: 'checkbox', value: b ? !!b.active : true },
    ],
    onSubmit: async (v) => {
      const body = {
        payee: str(v.payee), kind: str(v.kind), amount_minor: Math.abs(parseMoney(v.amount)), interval_months: Number(str(v.interval)),
        day_of_month: Number(str(v.day)), start_date: str(v.start) || today, account_id: str(v.account_id), match_pattern: str(v.match) || null,
        category_id: b && b.kind === str(v.kind) ? b.category_id : undefined,
      };
      if (b) await put(`/api/bills/${b.id}`, { ...body, active: v.active === true });
      else await post('/api/bills', body);
      toast(t('money.saved'));
      reload();
    },
    danger: b ? {
      label: t('money.delete'),
      confirm: t('money.delete_named', { name: b.payee }),
      run: async () => { await del(`/api/bills/${b.id}`); toast(t('common.deleted')); reload(); },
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
              title={<>{b.payee} {!b.active && <Chip tone="muted">{t('money.paused')}</Chip>} {b.interval_months === 12 && <Chip>{t('money.yearly')}</Chip>}</>}
              sub={b.next_date ? t('money.next_date', { date: fmtDate(b.next_date) }) : undefined}
              value={m.money(b.amount_minor)} valueClass={b.kind === 'income' ? 'good' : ''} onClick={() => edit(b)} />
          )) : <Empty>{t('money.nothing_yet')}</Empty>}
          <AddRow label={t(addKind === 'income' ? 'money.add_income_row' : addKind === 'subscription' ? 'money.add_subscription' : 'money.add_bill')} onClick={() => edit(undefined, addKind)} />
        </Group>
      </>
    );
  };

  const subs = data.bills.filter((b) => b.kind === 'subscription' && b.active);
  return (
    <>
      {header}
      {data.nudges.length > 0 && <><Section title={t('money.worth_a_look')} /><NudgeList nudges={data.nudges} onChanged={reload} /></>}
      {section(t('money.bills'), ['bill'], 'bill')}
      {section(t('money.subscriptions'), ['subscription'], 'subscription')}
      {subs.length > 0 && (
        <p className="group-foot">{t('money.subs_cost', { month: m.money(subs.reduce((s, b) => s + monthlyCost(b), 0)), year: m.money(subs.reduce((s, b) => s + yearlyCost(b), 0)) })}</p>
      )}
      {section(t('money.income_section'), ['income'], 'income')}
    </>
  );
}
