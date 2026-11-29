'use client';

import { Suspense, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { del, get, post, put } from '../../lib/api';
import { addMonthKey, fmtDate, fmtMonth } from '../../lib/format';
import { parseMoney } from '../../lib/money';
import type { Account, BudgetStatus, Category, FinanceSummary, Transaction } from '../../shared/types';
import { useApp } from '../../components/app-context';
import { str } from '../../components/FormDialog';
import { Bar, Columns, Empty, ErrorCard, Group, Loading, PageHeader, Row, Section, useLoad, useMoney } from '../../components/ui';

function MoneyOverview() {
  const { today, openForm, toast, confirm } = useApp();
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

  const catOptions = (cats: Category[]) => cats.map((c) => ({ value: c.id, label: c.name }));

  const addTransaction = (kind: 'expense' | 'income' = 'expense'): void => {
    if (!data) return;
    openForm({
      title: 'Add transaction',
      fields: [
        { name: 'kind', label: 'Type', type: 'select', value: kind, options: [{ value: 'expense', label: 'Expense' }, { value: 'income', label: 'Income' }] },
        { name: 'amount', label: 'Amount', inputMode: 'decimal', required: true, placeholder: '0,00' },
        { name: 'category_id', label: 'Category', type: 'select', value: 'cat_groceries', options: catOptions(data.categories) },
        { name: 'note', label: 'Note', max: 500 },
        { name: 'account_id', label: 'Account', type: 'select', value: 'acc_main', options: data.accounts.map((a) => ({ value: a.id, label: a.name })) },
        { name: 'date', label: 'Date', type: 'date', value: today, required: true },
      ],
      onSubmit: async (v) => {
        const amount = Math.abs(parseMoney(v.amount));
        await post('/api/transactions', {
          date: str(v.date), amount_minor: v.kind === 'income' ? amount : -amount, category_id: str(v.category_id),
          note: str(v.note) || null, account_id: str(v.account_id),
        });
        toast('Saved');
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

  const changeCategory = (t: Transaction): void => {
    if (!data) return;
    openForm({
      title: t.payee || t.category || 'Transaction',
      intro: `${fmtDate(t.date)} · ${m.money(t.amount_minor)}. The app remembers the category for this payee.`,
      fields: [{ name: 'category_id', label: 'Category', type: 'select', value: t.category_id, options: catOptions(data.categories) }],
      submitLabel: 'Save',
      onSubmit: async (v) => { await put(`/api/transactions/${t.id}`, { category_id: str(v.category_id) }); reload(); },
    });
  };

  const setBalance = (a: Account): void => openForm({
    title: `Balance of ${a.name}`,
    intro: a.type === 'credit' ? 'Enter what you owe as a negative number (for example -1.250,00).' : 'The balance you see in the bank app right now.',
    fields: [{ name: 'balance', label: 'Balance', inputMode: 'decimal', required: true, value: m.input(a.balance_minor) }],
    onSubmit: async (v) => { await put(`/api/accounts/${a.id}`, { balance_minor: parseMoney(v.balance) }); toast('Balance saved'); reload(); },
  });

  const header = <PageHeader title="Money" action={<><Link className="btn secondary small" href="/money/import">Import</Link><button className="small" onClick={() => addTransaction()}>Add</button></>} />;
  if (error) return <>{header}<ErrorCard error={error} retry={reload} /></>;
  if (!data) return <>{header}<Loading /></>;
  const { summary, transactions, budgets, accounts } = data;

  const byDay = new Map<string, Transaction[]>();
  for (const t of transactions) byDay.set(t.date, [...(byDay.get(t.date) ?? []), t]);

  return (
    <>
      {header}
      <div className="card">
        <div className="row">
          <button className="ghost" aria-label="Previous month" onClick={() => setMonth(addMonthKey(month, -1))}>‹</button>
          <strong>{fmtMonth(month, true)}</strong>
          <button className="ghost" aria-label="Next month" onClick={() => setMonth(addMonthKey(month, 1))}>›</button>
        </div>
        <div className="grid3">
          <div className="stat"><div className="label">Spent</div><div className="value">{m.short(-summary.expenses_minor)}</div></div>
          <div className="stat"><div className="label">Income</div><div className="value good">{m.short(summary.income_minor)}</div></div>
          <div className="stat"><div className="label">Left</div><div className={`value ${summary.net_minor < 0 ? 'bad' : ''}`}>{m.short(summary.net_minor)}</div></div>
        </div>
      </div>

      <Columns>
        <div>
          <Section title="Budgets" action={<Link href="/money/budgets">Edit</Link>} />
          <Group>
            {budgets.length ? budgets.map((b) => (
              <div key={b.budget_id} className="cell"><div className="cell-body" style={{ display: 'block' }}>
                <div className="row"><span>{b.category}</span><span className={b.status === 'over' ? 'bad' : ''}>{m.short(b.spent_minor)} of {m.short(b.available_minor)}</span></div>
                <Bar value={b.available_minor > 0 ? b.spent_minor / b.available_minor : 1} tone={b.status === 'over' ? 'bad' : b.status === 'near' ? 'warn' : 'good'} />
              </div></div>
            )) : <Empty>No budgets yet. <Link href="/money/budgets">Set one</Link>.</Empty>}
          </Group>

          <Section title="Accounts" />
          <Group>
            {accounts.map((a) => (
              <Row key={a.id} icon={a.type === 'credit' ? 'card' : 'money'} color={a.type === 'credit' ? 'var(--orange)' : 'var(--green)'}
                title={a.name} sub={a.anchor_date ? `Balance set ${fmtDate(a.anchor_date)}` : 'Balance not set'}
                value={m.money(a.balance_minor)} valueClass={a.balance_minor < 0 ? 'bad' : ''} onClick={() => setBalance(a)} />
            ))}
          </Group>
          <p className="group-foot">Tap an account to set its balance.</p>

          <Section title="More" />
          <Group>
            <Row icon="repeat" color="var(--purple, var(--indigo))" href="/money/bills" title="Bills, subscriptions & income" />
            <Row icon="trend" color="var(--indigo)" href="/money/forecast" title="30-day forecast" />
            <Row icon="piggy" color="var(--green)" href="/house" title="House fund & goals" />
          </Group>
        </div>

        <div>
          <Section title="Transactions" />
          {transactions.length ? [...byDay.entries()].map(([date, list]) => (
            <div key={date}>
              <p className="group-foot">{fmtDate(date)}</p>
              <Group>
                {list.map((t) => (
                  <Row key={t.id} icon="card" color="var(--gray)" title={t.payee || t.category} sub={`${t.category}${t.account ? ` · ${t.account}` : ''}${t.note ? ` · ${t.note}` : ''}`}
                    value={m.money(t.amount_minor)} valueClass={t.amount_minor > 0 ? 'good' : ''} onClick={() => changeCategory(t)}>
                    <button className="small secondary" aria-label="Delete" onClick={async (e) => {
                      e.stopPropagation();
                      if (await confirm('Delete this transaction?')) { await del(`/api/transactions/${t.id}`); reload(); }
                    }}>Delete</button>
                  </Row>
                ))}
              </Group>
            </div>
          )) : <Group><Empty>No transactions this month.</Empty></Group>}
        </div>
      </Columns>
    </>
  );
}

export default function MoneyPage() {
  return <Suspense fallback={<Loading />}><MoneyOverview /></Suspense>;
}
