'use client';

import { useState } from 'react';
import Link from 'next/link';
import { del, get, post } from '../../lib/api';
import { addMonthKey, fmtDate, fmtMonth } from '../../lib/format';
import { parseMoney } from '../../lib/money';
import type { Bill, Category, FinanceSummary, GoalWithPlan, Transaction } from '../../shared/types';
import { useApp } from '../../components/app-context';
import { str } from '../../components/FormDialog';
import { Empty, ErrorCard, GoalCard, Loading, PageHeader, Section, useLoad, useMoney } from '../../components/ui';
import { useGoalForm } from '../../components/goal-form';

export default function MoneyPage() {
  const { today, openForm, toast, confirm } = useApp();
  const m = useMoney();
  const [month, setMonth] = useState(today.slice(0, 7));
  const { data, error, reload } = useLoad(async () => {
    const [summary, tx, goals, bills, cats] = await Promise.all([
      get<FinanceSummary>(`/api/finance/summary?month=${month}`),
      get<{ transactions: Transaction[] }>(`/api/transactions?month=${month}`),
      get<{ goals: GoalWithPlan[] }>('/api/goals'),
      get<{ bills: Bill[] }>('/api/bills'),
      get<{ categories: Category[] }>('/api/categories'),
    ]);
    return { summary, transactions: tx.transactions, goals: goals.goals, bills: bills.bills, categories: cats.categories };
  }, [month]);
  const goalForm = useGoalForm(reload);

  const addTransaction = (): void => {
    if (!data) return;
    openForm({
      title: 'Add transaction',
      fields: [
        { name: 'kind', label: 'Type', type: 'select', value: 'expense', options: [{ value: 'expense', label: 'Expense' }, { value: 'income', label: 'Income' }] },
        { name: 'amount', label: 'Amount', inputMode: 'decimal', required: true, placeholder: '0,00' },
        { name: 'category_id', label: 'Category', type: 'select', value: 'cat_groceries', options: data.categories.map((c) => ({ value: c.id, label: c.name })) },
        { name: 'date', label: 'Date', type: 'date', value: today, required: true },
        { name: 'payee', label: 'Where / who', max: 120 },
        { name: 'note', label: 'Note', max: 500 },
      ],
      onSubmit: async (v) => {
        const amount = Math.abs(parseMoney(v.amount));
        await post('/api/transactions', {
          date: str(v.date), amount_minor: v.kind === 'income' ? amount : -amount, category_id: str(v.category_id),
          payee: str(v.payee) || null, note: str(v.note) || null,
        });
        toast('Saved');
        reload();
      },
    });
  };

  const addBill = (): void => {
    if (!data) return;
    openForm({
      title: 'Bill or subscription',
      intro: 'You’ll be reminded 3 days before a bill and 7 days before a subscription renews.',
      fields: [
        { name: 'payee', label: 'Name', required: true, max: 120, placeholder: 'Rent, Netflix, phone…' },
        { name: 'kind', label: 'Type', type: 'select', value: 'bill', options: [{ value: 'bill', label: 'Bill' }, { value: 'subscription', label: 'Subscription' }] },
        { name: 'amount', label: 'Amount per month', inputMode: 'decimal', required: true },
        { name: 'day', label: 'Due day of month', type: 'number', min: 1, maxValue: 31, value: 10, required: true },
        { name: 'category_id', label: 'Category', type: 'select', value: 'cat_utilities',
          options: data.categories.filter((c) => c.kind === 'expense').map((c) => ({ value: c.id, label: c.name })) },
      ],
      onSubmit: async (v) => {
        await post('/api/bills', {
          payee: str(v.payee), kind: str(v.kind), amount_minor: Math.abs(parseMoney(v.amount)),
          day_of_month: Number(str(v.day)), category_id: str(v.category_id),
        });
        toast('Saved');
        reload();
      },
    });
  };

  const header = <PageHeader title="Money" action={<button className="ghost" onClick={addTransaction}>+ Add</button>} />;
  if (error) return <>{header}<ErrorCard error={error} retry={reload} /></>;
  if (!data) return <>{header}<Loading /></>;
  const { summary, transactions, goals, bills } = data;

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
          <div className="stat"><div className="label">Income</div><div className="value good">{m.short(summary.income_minor)}</div></div>
          <div className="stat"><div className="label">Spent</div><div className="value">{m.short(-summary.expenses_minor)}</div></div>
          <div className="stat"><div className="label">Left over</div><div className={`value ${summary.net_minor < 0 ? 'bad' : ''}`}>{m.short(summary.net_minor)}</div></div>
        </div>
      </div>

      <Section title="Goals" />
      {goals.length ? goals.map((g) => (
        <Link key={g.id} className="plain" href={`/money/goal?id=${encodeURIComponent(g.id)}`}><GoalCard goal={g} /></Link>
      )) : <div className="card"><button onClick={() => goalForm()}>Create a savings goal</button></div>}

      <Section title="Transactions" />
      <div className="card">
        {transactions.length ? (
          <ul className="list">
            {transactions.map((t) => (
              <li key={t.id} className="row">
                <div>
                  <div className="title">{t.payee || t.category}</div>
                  <div className="sub">{fmtDate(t.date)} · {t.category}{t.note ? ` · ${t.note}` : ''}</div>
                </div>
                <div className="row">
                  <span className={`num ${t.amount_minor > 0 ? 'good' : ''}`}>{m.money(t.amount_minor)}</span>
                  <button className="danger" aria-label="Delete" onClick={async () => {
                    if (await confirm('Delete this transaction?')) { await del(`/api/transactions/${t.id}`); reload(); }
                  }}>×</button>
                </div>
              </li>
            ))}
          </ul>
        ) : <Empty>No transactions this month.</Empty>}
        <button className="secondary full" onClick={addTransaction}>Add transaction</button>
      </div>

      <Section title="Bills & subscriptions" />
      <div className="card">
        {bills.length ? (
          <ul className="list">
            {bills.map((b) => (
              <li key={b.id} className="row">
                <div>
                  <div className="title">{b.payee}</div>
                  <div className="sub">{b.kind === 'subscription' ? 'Subscription' : 'Bill'} · day {b.day_of_month}{b.active ? '' : ' · paused'}</div>
                </div>
                <div className="row">
                  <span className="num">{m.money(b.amount_minor)}</span>
                  <button className="danger" aria-label="Delete" onClick={async () => {
                    if (await confirm(`Delete ${b.payee}?`)) { await del(`/api/bills/${b.id}`); reload(); }
                  }}>×</button>
                </div>
              </li>
            ))}
          </ul>
        ) : <Empty>Add rent, phone, streaming… you’ll get a reminder before each one.</Empty>}
        {summary.subscriptions_month_minor > 0 && (
          <p className="muted small">Subscriptions cost {m.money(summary.subscriptions_month_minor)} a month ({m.money(summary.subscriptions_year_minor)} a year).</p>
        )}
        <button className="secondary full" onClick={addBill}>Add bill or subscription</button>
      </div>
    </>
  );
}
