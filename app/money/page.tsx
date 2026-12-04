'use client';

import { Suspense, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { del, get, post, put } from '../../lib/api';
import { addMonthKey, daysBetween, fmtDate, fmtMonth } from '../../lib/format';
import { parseMoney } from '../../lib/money';
import type { Account, BudgetStatus, Category, FinanceSummary, Transaction } from '../../shared/types';
import { useApp, useT } from '../../components/app-context';
import { catLabel } from '../../lib/i18n/money';
import { str } from '../../components/FormDialog';
import {
  Bar, Columns, Empty, ErrorCard, Group, GroupHead, Loading, PageHeader, Row, Section, categoryLook, useLoad, useMoney,
} from '../../components/ui';

function MoneyOverview() {
  const { today, openForm, toast } = useApp();
  const t = useT();
  const m = useMoney();
  const params = useSearchParams();
  const [month, setMonth] = useState(today.slice(0, 7));
  const { data, error, reload } = useLoad(async () => {
    const [summary, tx, budgets, accounts, cats] = await Promise.all([
      get<FinanceSummary>(`/api/finance/summary?month=${month}`),
      get<{ transactions: Transaction[] }>(`/api/transactions?month=${month}`),
      get<{ budgets: BudgetStatus[] }>(`/api/budgets?month=${month}`),
      get<{ accounts: Account[] }>('/api/accounts'),
      get<{ categories: Category[] }>('/api/categories'),
    ]);
    return { summary, transactions: tx.transactions, budgets: budgets.budgets, accounts: accounts.accounts, categories: cats.categories };
  }, [month]);

  const catOptions = (cats: Category[]) => cats.map((c) => ({ value: c.id, label: catLabel(t, c.id, c.name) }));

  const addTransaction = (kind: 'expense' | 'income' = 'expense'): void => {
    if (!data) return;
    openForm({
      title: t('money.add_transaction'),
      fields: [
        { name: 'kind', label: t('money.type'), type: 'select', value: kind, options: [{ value: 'expense', label: t('money.expense') }, { value: 'income', label: t('money.income') }] },
        { name: 'amount', label: t('money.amount'), inputMode: 'decimal', required: true, placeholder: '0,00' },
        { name: 'category_id', label: t('money.category'), type: 'select', value: 'cat_groceries', options: catOptions(data.categories) },
        { name: 'note', label: t('money.note'), max: 500 },
        { name: 'account_id', label: t('money.account'), type: 'select', value: 'acc_main', options: data.accounts.map((a) => ({ value: a.id, label: a.name })) },
        { name: 'date', label: t('money.date'), type: 'date', value: today, required: true },
      ],
      onSubmit: async (v) => {
        const amount = Math.abs(parseMoney(v.amount));
        await post('/api/transactions', {
          date: str(v.date), amount_minor: v.kind === 'income' ? amount : -amount, category_id: str(v.category_id),
          note: str(v.note) || null, account_id: str(v.account_id),
        });
        toast(t('money.saved'));
        reload();
      },
    });
  };

  // /money?add=expense opens the form once the data is here.
  const opened = useRef(false);
  const add = params.get('add');
  useEffect(() => {
    if (add && data && !opened.current) { opened.current = true; addTransaction(add === 'income' ? 'income' : 'expense'); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [add, data]);

  const editTransaction = (tx: Transaction): void => {
    if (!data) return;
    openForm({
      title: tx.payee || tx.note || catLabel(t, tx.category_id, tx.category) || t('money.transaction'),
      intro: `${fmtDate(tx.date, { weekday: 'long', day: 'numeric', month: 'long' })} · ${m.money(tx.amount_minor)}${tx.account ? ` · ${tx.account}` : ''}`,
      fields: [
        { name: 'category_id', label: t('money.category'), type: 'select', value: tx.category_id, options: catOptions(data.categories),
          hint: tx.payee ? t('money.payee_rule_hint') : undefined },
        { name: 'payee', label: t('money.name'), value: tx.payee ?? '', max: 120 },
        { name: 'note', label: t('money.note'), value: tx.note ?? '', max: 500 },
      ],
      onSubmit: async (v) => {
        await put(`/api/transactions/${tx.id}`, { category_id: str(v.category_id), payee: str(v.payee) || null, note: str(v.note) || null });
        reload();
      },
      danger: {
        label: t('money.delete'),
        confirm: t('money.delete_tx_confirm'),
        run: async () => { await del(`/api/transactions/${tx.id}`); toast(t('common.deleted')); reload(); },
      },
    });
  };

  const dayLabel = (date: string): string => {
    const n = daysBetween(date, today);
    return n === 0 ? t('common.today') : n === 1 ? t('common.yesterday') : fmtDate(date, { weekday: 'long', day: 'numeric', month: 'long' });
  };

  const setBalance = (a: Account): void => openForm({
    title: t('money.balance_of', { name: a.name }),
    intro: a.type === 'credit' ? t('money.balance_intro_credit') : t('money.balance_intro'),
    fields: [{ name: 'balance', label: t('money.balance'), inputMode: 'decimal', required: true, value: m.input(a.balance_minor) }],
    onSubmit: async (v) => { await put(`/api/accounts/${a.id}`, { balance_minor: parseMoney(v.balance) }); toast(t('money.balance_saved')); reload(); },
  });

  const header = <PageHeader title={t('money.title')} action={<><Link className="btn secondary small" href="/money/import">{t('money.import')}</Link><button className="small" onClick={() => addTransaction()}>{t('money.add')}</button></>} />;
  if (error) return <>{header}<ErrorCard error={error} retry={reload} /></>;
  if (!data) return <>{header}<Loading /></>;
  const { summary, transactions, budgets, accounts } = data;

  const kindOf = new Map(data.categories.map((c) => [c.id, c.kind]));
  const byDay = new Map<string, Transaction[]>();
  for (const x of transactions) byDay.set(x.date, [...(byDay.get(x.date) ?? []), x]);

  return (
    <>
      {header}
      <div className="card">
        <div className="row">
          <button className="ghost" aria-label={t('money.prev_month')} onClick={() => setMonth(addMonthKey(month, -1))}>‹</button>
          <strong>{fmtMonth(month, true)}</strong>
          <button className="ghost" aria-label={t('money.next_month')} onClick={() => setMonth(addMonthKey(month, 1))}>›</button>
        </div>
        <div className="grid3">
          <div className="stat"><div className="label">{t('money.spent')}</div><div className="value">{m.short(-summary.expenses_minor)}</div></div>
          <div className="stat"><div className="label">{t('money.income')}</div><div className="value good">{m.short(summary.income_minor)}</div></div>
          <div className="stat"><div className="label">{t('money.left')}</div><div className={`value ${summary.net_minor < 0 ? 'bad' : ''}`}>{m.short(summary.net_minor)}</div></div>
        </div>
      </div>

      <Columns>
        <div>
          <Section title={t('money.budgets')} action={<Link href="/money/budgets">{t('money.edit')}</Link>} />
          <Group>
            {budgets.length ? budgets.map((b) => {
              const look = categoryLook(b.category_id, 'expense');
              return (
                <Row key={b.budget_id} icon={look.icon} color={look.color} title={catLabel(t, b.category_id, b.category)}
                  sub={t('money.x_of_y', { spent: m.short(b.spent_minor), limit: m.short(b.available_minor) })}
                  value={b.status === 'over' ? t('money.amount_over', { amount: m.short(-b.remaining_minor) }) : t('money.amount_left', { amount: m.short(b.remaining_minor) })}
                  valueClass={b.status === 'over' ? 'bad' : b.status === 'near' ? 'warn' : ''}>
                  <Bar value={b.available_minor > 0 ? b.spent_minor / b.available_minor : 1} tone={b.status === 'over' ? 'bad' : b.status === 'near' ? 'warn' : 'good'} />
                </Row>
              );
            }) : <Empty>{t('money.no_budgets_pre')} <Link href="/money/budgets">{t('money.set_one')}</Link>.</Empty>}
          </Group>

          <Section title={t('money.accounts')} />
          <Group>
            {accounts.map((a) => (
              <Row key={a.id} icon={a.type === 'credit' ? 'card' : 'money'} color={a.type === 'credit' ? 'var(--orange)' : 'var(--green)'}
                title={a.name} sub={a.anchor_date ? t('money.balance_set', { date: fmtDate(a.anchor_date) }) : t('money.balance_not_set')}
                value={m.money(a.balance_minor)} valueClass={a.balance_minor < 0 ? 'bad' : ''} onClick={() => setBalance(a)} />
            ))}
          </Group>
          <p className="group-foot">{t('money.tap_account')}</p>

          <Section title={t('money.more')} />
          <Group>
            <Row icon="repeat" color="var(--purple, var(--indigo))" href="/money/bills" title={t('money.bills_subs_income')} />
            <Row icon="trend" color="var(--indigo)" href="/money/forecast" title={t('money.forecast_30')} />
            <Row icon="piggy" color="var(--green)" href="/house" title={t('money.house_fund_goals')} />
          </Group>
        </div>

        <div>
          <Section title={t('money.transactions')} />
          {transactions.length ? [...byDay.entries()].map(([date, list]) => {
            const spentThatDay = list.reduce((sum, tx) => sum + (tx.amount_minor < 0 && kindOf.get(tx.category_id) === 'expense' ? tx.amount_minor : 0), 0);
            return (
              <div key={date}>
                <GroupHead title={dayLabel(date)} aside={spentThatDay ? m.money(spentThatDay) : undefined} />
                <Group>
                  {list.map((tx) => {
                    const look = categoryLook(tx.category_id, kindOf.get(tx.category_id));
                    const cat = catLabel(t, tx.category_id, tx.category);
                    const named = !!(tx.payee || tx.note);
                    const sub = [named ? cat : null, tx.account, tx.payee && tx.note ? tx.note : null].filter(Boolean).join(' · ');
                    return (
                      <Row key={tx.id} icon={look.icon} color={look.color} title={tx.payee || tx.note || cat || t('money.transaction')} sub={sub || undefined}
                        value={m.money(tx.amount_minor)} valueClass={tx.amount_minor > 0 ? 'good' : ''} onClick={() => editTransaction(tx)} />
                    );
                  })}
                </Group>
              </div>
            );
          }) : <Group><Empty>{t('money.no_transactions')} <button className="ghost" onClick={() => addTransaction()}>{t('money.add_first')}</button></Empty></Group>}
        </div>
      </Columns>
    </>
  );
}

export default function MoneyPage() {
  return <Suspense fallback={<Loading />}><MoneyOverview /></Suspense>;
}
