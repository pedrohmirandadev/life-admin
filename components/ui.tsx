'use client';

import { useCallback, useEffect, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { formatMoney } from '../lib/money';
import { fmtDate, fmtMonth, relDay } from '../lib/format';
import { ApiError, post, put } from '../lib/api';
import { parseMoney, toInputValue } from '../lib/money';
import type { AgendaItem, GoalWithPlan } from '../shared/types';
import { useApp } from './app-context';

export function PageHeader({ title, action }: { title: string; action?: ReactNode }) {
  return (
    <header className="topbar">
      <h1>{title}</h1>
      <div>{action}</div>
    </header>
  );
}

export function Section({ title }: { title: string }) {
  return <div className="section-title">{title}</div>;
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="empty">{children}</div>;
}

export function ErrorCard({ error, retry }: { error: string; retry: () => void }) {
  return <div className="card"><p className="error">{error}</p><button onClick={retry}>Try again</button></div>;
}

export function Loading() {
  return <p className="muted center pad">Loading…</p>;
}

/** Load data on mount (and on reload()). */
export function useLoad<T>(load: () => Promise<T>, deps: unknown[] = []): { data: T | null; error: string | null; reload: () => void } {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const reload = useCallback(() => setTick((t) => t + 1), []);
  useEffect(() => {
    let alive = true;
    setError(null);
    load().then((d) => { if (alive) setData(d); }).catch((e: unknown) => {
      if (alive && !(e instanceof ApiError && e.status === 401)) setError(e instanceof Error ? e.message : 'Something went wrong');
    });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tick, ...deps]);
  return { data, error, reload };
}

export function useMoney(): { money: (m: number | null | undefined) => string; short: (m: number | null | undefined) => string; input: (m: number | null | undefined) => string } {
  const { settings } = useApp();
  return {
    money: (m) => formatMoney(m, settings.currency, settings.locale),
    short: (m) => formatMoney(m, settings.currency, settings.locale, { cents: false }),
    input: (m) => toInputValue(m, settings.locale),
  };
}

export function AgendaList({ items, limit = 50 }: { items: AgendaItem[]; limit?: number }) {
  const { today } = useApp();
  if (!items.length) return <Empty>Nothing coming up. Enjoy it.</Empty>;
  const out: ReactNode[] = [];
  let lastDay: string | null = null;
  for (const it of items.slice(0, limit)) {
    if (it.date !== lastDay) {
      out.push(<div key={`d-${it.date}`} className="agenda-day">{relDay(it.date, today)}</div>);
      lastDay = it.date;
    }
    out.push(
      <div key={it.id} className="row small">
        <div><span className={`dot ${it.module}`} />{it.title}</div>
        {it.time && <span className="muted num">{it.time}</span>}
      </div>,
    );
  }
  return <div>{out}</div>;
}

export function useLogDeposit(onDone: () => void): (goal: GoalWithPlan, month: string, current?: number | null) => void {
  const { openForm, toast } = useApp();
  const m = useMoney();
  return (goal, month, current = null) => openForm({
    title: `${fmtMonth(month, true)} deposit`,
    intro: `Plan: ${m.money(goal.plan.plan_deposit_minor)}. Enter 0 if you skipped this month.`,
    fields: [{
      name: 'amount', label: 'Amount saved', inputMode: 'decimal', required: true,
      value: current !== null ? m.input(current) : '', placeholder: m.input(goal.plan.needed_per_month_from_now_minor),
    }],
    onSubmit: async (v) => {
      await put(`/api/goals/${goal.id}/contributions/${month}`, { amount_minor: parseMoney(v.amount) });
      toast('Deposit saved');
      onDone();
    },
  });
}

export function GoalCard({ goal: g, compact = false, onChanged }: { goal: GoalWithPlan; compact?: boolean; onChanged?: () => void }) {
  const { settings, today } = useApp();
  const m = useMoney();
  const logDeposit = useLogDeposit(onChanged ?? (() => {}));
  const p = g.plan;
  const chip = {
    on_track: <span className="chip">On track</span>,
    behind: <span className="chip warn">Behind by {m.short(-p.gap_minor)}</span>,
    reached: <span className="chip">Goal reached</span>,
    not_started: <span className="chip muted">First deposit pending</span>,
  }[p.status];
  const income = settings.monthlyIncomeMinor;
  const share = income ? Math.round((p.needed_per_month_from_now_minor / income) * 100) : null;
  const beforeStart = !p.this_month && today.slice(0, 7) < g.start_month && p.months_remaining === p.months;
  const firstDay = `${g.start_month}-${String(Math.min(g.deposit_day, 28)).padStart(2, '0')}`;
  return (
    <div className="card">
      <div className="row"><h2>{g.name}</h2>{chip}</div>
      <div className="row">
        <div className="big num">{m.short(p.balance_now_minor)}</div>
        <div className="muted small num">of {m.short(g.target_minor)} · {Math.round(p.progress * 100)}%</div>
      </div>
      <progress max={1000} value={Math.round(p.progress * 1000)} />
      <div className="grid2">
        <div className="stat">
          <div className="label">Save per month</div>
          <div className="value">{m.money(p.needed_per_month_from_now_minor)}</div>
          {share !== null && <div className="label">{share}% of your income</div>}
        </div>
        <div className="stat">
          <div className="label">Deadline</div>
          <div className="value">{fmtMonth(g.target_month)}</div>
          <div className="label">{p.months_remaining} deposits left</div>
        </div>
      </div>
      {compact && (
        <div className="actions">
          {p.this_month && !p.this_month.logged && (
            <button onClick={() => logDeposit(g, p.this_month!.month)}>Log {fmtMonth(p.this_month.month)} deposit</button>
          )}
          {beforeStart && <span className="muted small">First deposit: {fmtDate(firstDay, { day: 'numeric', month: 'short' })}</span>}
          <Link className="btn secondary" href={`/money/goal?id=${encodeURIComponent(g.id)}`}>See plan</Link>
        </div>
      )}
    </div>
  );
}

export function useQuickGift(): (text: string, onDone?: () => void) => Promise<void> {
  const { toast, confirm } = useApp();
  const run = async (text: string, onDone?: () => void, extra: Record<string, unknown> = {}): Promise<void> => {
    if (!text.trim()) return;
    try {
      const r = await post<{ warning: string | null }>('/api/gifts/ideas', { text, ...extra });
      toast(r.warning || 'Idea saved', r.warning ? 'bad' : '');
      onDone?.();
    } catch (e) {
      if (e instanceof ApiError && e.status === 409 && e.data.needs_person) {
        if (await confirm(`No one called “${String(e.data.name)}” yet. Add them?`, { confirmLabel: 'Add person', danger: false })) {
          return run(text, onDone, { create_person: true });
        }
      } else if (e instanceof ApiError && e.status === 409 && e.data.needs_choice) {
        toast(`More than one ${String(e.data.name)} — add it from their page`, 'bad');
      } else {
        toast(e instanceof Error ? e.message : 'Could not save', 'bad');
      }
    }
  };
  return (text, onDone) => run(text, onDone);
}

export function QuickGift({ onSaved }: { onSaved?: () => void }) {
  const [text, setText] = useState('');
  const save = useQuickGift();
  return (
    <form className="inline-form" onSubmit={(e) => { e.preventDefault(); void save(text, () => { setText(''); onSaved?.(); }); }}>
      <input placeholder="Ana: blue scarf" autoComplete="off" maxLength={300} value={text} onChange={(e) => setText(e.target.value)} />
      <button type="submit">Add</button>
    </form>
  );
}
