'use client';

// Shared UI in the "native iPhone" style: large titles, grouped lists with coloured icon squares,
// rings, bars and charts. Builders compose pages from these instead of writing new CSS.

import { useCallback, useEffect, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { formatMoney } from '../lib/money';
import { fmtDate, fmtMonth, relDay } from '../lib/format';
import { api, ApiError, post, put } from '../lib/api';
import { parseMoney, toInputValue } from '../lib/money';
import type { AgendaItem, Forecast, GoalWithPlan, ModuleName, Nudge, NudgeAction } from '../shared/types';
import { useApp, useT } from './app-context';

// ---------------------------------------------------------------- icons
const ICONS = {
  home: <path d="M3.5 11 12 4l8.5 7v9h-6v-6h-5v6h-6z" />,
  money: <path d="M3.5 7.5h14a3 3 0 0 1 3 3v6.5a3 3 0 0 1-3 3h-11a3 3 0 0 1-3-3zM3.5 7.5l11-3.5v3.5M16 14h2" />,
  house: <path d="M4 20V10l8-6 8 6v10M9.5 20v-5.5h5V20M2.5 20h19" />,
  vault: <><rect x="5" y="10.5" width="14" height="10" rx="2.5" /><path d="M8.5 10.5V7.5a3.5 3.5 0 0 1 7 0v3M12 14.5v2.5" /></>,
  gift: <><rect x="4" y="9" width="16" height="11" rx="1.5" /><path d="M4 13h16M12 9v11M12 9c-1.5-3.5-5.5-4-5.5-1.8C6.5 9 10 9 12 9c2 0 5.5 0 5.5-1.8C17.5 5 13.5 5.5 12 9" /></>,
  bell: <path d="M6.5 16.5V11a5.5 5.5 0 0 1 11 0v5.5l1.5 1.5H5zM10 20.5h4" />,
  calendar: <><rect x="4" y="5.5" width="16" height="14.5" rx="2.5" /><path d="M4 10h16M8.5 3.5v4M15.5 3.5v4" /></>,
  gear: <><circle cx="12" cy="12" r="3" /><path d="M12 3v2.5M12 18.5V21M3 12h2.5M18.5 12H21M5.6 5.6l1.8 1.8M16.6 16.6l1.8 1.8M5.6 18.4l1.8-1.8M16.6 7.4l1.8-1.8" /></>,
  more: <><circle cx="6" cy="12" r="1.6" fill="currentColor" stroke="none" /><circle cx="12" cy="12" r="1.6" fill="currentColor" stroke="none" /><circle cx="18" cy="12" r="1.6" fill="currentColor" stroke="none" /></>,
  trend: <path d="M4 7l6 6 4-4 6 6M20 10.5V15h-4.5" />,
  import: <path d="M12 4v11M7.5 10.5 12 15l4.5-4.5M5 19.5h14" />,
  card: <><rect x="3" y="6" width="18" height="13" rx="2.5" /><path d="M3 10.5h18M7 15h3" /></>,
  plus: <path d="M12 5v14M5 12h14" />,
  chevron: <path d="M9 5l7 7-7 7" />,
  back: <path d="M15 5l-7 7 7 7" />,
  mic: <><rect x="9" y="3.5" width="6" height="11" rx="3" /><path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v2.5" /></>,
  sparkle: <path d="M12 4l1.8 4.7 4.7 1.8-4.7 1.8L12 17l-1.8-4.7-4.7-1.8 4.7-1.8z" />,
  alert: <><path d="M12 4 2.8 19.5h18.4z" /><path d="M12 10v4.5M12 17.2v.3" /></>,
  check: <path d="M5 12.5l4.5 4.5L19 7.5" />,
  repeat: <path d="M17 3.5l3 3-3 3M4 11.5v-1a4 4 0 0 1 4-4h12M7 20.5l-3-3 3-3M20 12.5v1a4 4 0 0 1-4 4H4" />,
  chart: <path d="M4 19.5h16M7 16v-5M12 16V7M17 16v-8" />,
  doc: <><path d="M6.5 3.5h7l4 4v13h-11z" /><path d="M13.5 3.5v4h4M9 12.5h6M9 16h6" /></>,
  person: <><circle cx="12" cy="8.5" r="3.5" /><path d="M5 20c.8-3.6 3.6-5.5 7-5.5s6.2 1.9 7 5.5" /></>,
  bolt: <path d="M13 3 5 13.5h6L10 21l8-10.5h-6z" />,
  income: <path d="M12 20V6M6.5 11.5 12 6l5.5 5.5M5 3.5h14" />,
  wrench: <path d="M14.5 4.5a4.5 4.5 0 0 0-4.3 5.8L4.5 16a2 2 0 0 0 2.8 2.8l5.7-5.7a4.5 4.5 0 0 0 5.8-4.3l-2.6 2.6-2.6-.6-.6-2.6z" />,
  heart: <path d="M12 19.5s-7.5-4.6-7.5-10A4.2 4.2 0 0 1 12 7a4.2 4.2 0 0 1 7.5 2.5c0 5.4-7.5 10-7.5 10z" />,
  film: <><rect x="3.5" y="5" width="17" height="14" rx="2.5" /><path d="M3.5 9.5h17M3.5 14.5h17M8 5v14M16 5v14" /></>,
  shield: <><path d="M12 3.5 5 6v5.5c0 4.4 3 7.6 7 9 4-1.4 7-4.6 7-9V6z" /><path d="M9 12l2.2 2.2L15.5 10" /></>,
  piggy: <><path d="M5 11.5a6 5 0 0 1 11.5-2H19v3l-1.8 1.2-.7 3.3h-2.5l-.5-1.5h-4l-.5 1.5H6.5L6 15.5a5 5 0 0 1-1-4z" /><path d="M9 7.5h4" /></>,
} as const;

export type IconName = keyof typeof ICONS;

export function Icon({ name, className }: { name: IconName; className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8}
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{ICONS[name]}</svg>
  );
}

/** Coloured rounded square with a white icon, like iOS Settings rows. */
export function IconSq({ name, color = 'var(--gray)' }: { name: IconName; color?: string }) {
  return <span className="sq" style={{ background: color }}><Icon name={name} /></span>;
}

export const MODULE_ICON: Record<ModuleName, { icon: IconName; color: string }> = {
  finance: { icon: 'money', color: 'var(--green)' },
  vault: { icon: 'vault', color: 'var(--indigo)' },
  reminders: { icon: 'bell', color: 'var(--orange)' },
  gifts: { icon: 'gift', color: 'var(--pink)' },
  upkeep: { icon: 'wrench', color: 'var(--teal)' },
};

// ---------------------------------------------------------------- page structure
export function PageHeader({ title, subtitle, action, back }: { title: string; subtitle?: string; action?: ReactNode; back?: { href: string; label: string } }) {
  return (
    <>
      {back && <Link className="back" href={back.href}><Icon name="back" className="chev" />{back.label}</Link>}
      <header className="page-head">
        <div>
          {subtitle && <p className="sub">{subtitle}</p>}
          <h1>{title}</h1>
        </div>
        {action && <div className="head-actions">{action}</div>}
      </header>
    </>
  );
}

export function Section({ title, action }: { title: string; action?: ReactNode }) {
  return <h2 className="section-title"><span>{title}</span>{action && <span className="section-action">{action}</span>}</h2>;
}

/** Two columns on wide screens, one on the phone. */
export function Columns({ children }: { children: ReactNode }) {
  return <div className="cols">{children}</div>;
}

export function Group({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <div className={`group ${className}`}>{children}</div>;
}

export interface RowProps {
  icon?: IconName;
  color?: string;
  /** Replaces the icon square, e.g. a date column. */
  lead?: ReactNode;
  title: ReactNode;
  sub?: ReactNode;
  value?: ReactNode;
  valueClass?: string;
  href?: string;
  onClick?: () => void;
  chevron?: boolean;
  children?: ReactNode;
}

/** One line in a grouped list. Becomes a link or a button when href/onClick is given. */
export function Row({ icon, color, lead, title, sub, value, valueClass = '', href, onClick, chevron, children }: RowProps) {
  const showChev = chevron ?? !!(href || onClick);
  const inner = (
    <>
      {lead ?? (icon ? <IconSq name={icon} color={color} /> : null)}
      <div className="cell-body">
        <div className="cell-text">
          <div className="cell-title">{title}</div>
          {sub && <div className="cell-sub">{sub}</div>}
          {children}
        </div>
        {(value !== undefined || showChev) && (
          <div className={`cell-value ${valueClass}`}>{value}{showChev && <Icon name="chevron" className="chev" />}</div>
        )}
      </div>
    </>
  );
  if (href) return <Link className="cell" href={href}>{inner}</Link>;
  if (onClick) {
    // A div with button semantics, so rows may contain their own buttons (a <button> can't nest one).
    return (
      <div role="button" tabIndex={0} className="cell tap"
        onClick={(e) => { if (!(e.target as HTMLElement).closest('button, a, input, select, textarea')) onClick(); }}
        onKeyDown={(e) => { if ((e.key === 'Enter' || e.key === ' ') && e.target === e.currentTarget) { e.preventDefault(); onClick(); } }}>
        {inner}
      </div>
    );
  }
  return <div className="cell">{inner}</div>;
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="empty">{children}</div>;
}

export function ErrorCard({ error, retry }: { error: string; retry: () => void }) {
  const t = useT();
  return <div className="card"><p className="error">{error}</p><div className="actions"><button className="secondary" onClick={retry}>{t('common.try_again')}</button></div></div>;
}

export function Loading() {
  const t = useT();
  return <p className="muted center pad">{t('common.loading')}</p>;
}

// ---------------------------------------------------------------- small visuals
export function Ring({ value, size = 84, color = 'var(--green)', label }: { value: number; size?: number; color?: string; label?: string }) {
  const r = 34, c = 2 * Math.PI * r;
  const v = Math.max(0, Math.min(1, value));
  return (
    <svg className="ring" viewBox="0 0 84 84" width={size} height={size} role="img" aria-label={label ?? `${Math.round(v * 100)}%`}>
      <circle cx="42" cy="42" r={r} fill="none" stroke="var(--fill)" strokeWidth="11" />
      {v > 0 && <circle cx="42" cy="42" r={r} fill="none" stroke={color} strokeWidth="11" strokeLinecap="round"
        strokeDasharray={`${(c * v).toFixed(1)} ${c.toFixed(1)}`} transform="rotate(-90 42 42)" />}
      <text x="42" y="47.5" textAnchor="middle" fontSize="16">{label ?? `${Math.round(v * 100)}%`}</text>
    </svg>
  );
}

export function Bar({ value, tone = '' }: { value: number; tone?: '' | 'good' | 'warn' | 'bad' }) {
  return <div className={`bar ${tone}`}><i style={{ width: `${Math.max(0, Math.min(1, value)) * 100}%` }} /></div>;
}

export function Chip({ children, tone = '' }: { children: ReactNode; tone?: '' | 'good' | 'warn' | 'bad' | 'muted' }) {
  return <span className={`chip ${tone}`}>{children}</span>;
}

export function Segmented<T extends string>({ options, value, onChange }: { options: { value: T; label: string }[]; value: T; onChange: (v: T) => void }) {
  return (
    <div className="seg" role="tablist">
      {options.map((o) => (
        <button key={o.value} type="button" role="tab" aria-selected={o.value === value} className={o.value === value ? 'on' : ''} onClick={() => onChange(o.value)}>{o.label}</button>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------- data hooks
/** Load data on mount (and on reload()). */
export function useLoad<T>(load: () => Promise<T>, deps: unknown[] = []): { data: T | null; error: string | null; reload: () => void } {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const t = useT();
  const reload = useCallback(() => setTick((t) => t + 1), []);
  useEffect(() => {
    let alive = true;
    setError(null);
    load().then((d) => { if (alive) setData(d); }).catch((e: unknown) => {
      if (alive && !(e instanceof ApiError && e.status === 401)) setError(e instanceof Error ? e.message : t('common.error'));
    });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tick, ...deps]);
  return { data, error, reload };
}

/** Resolve to null instead of failing — for optional parts of a page. */
export async function optional<T>(p: Promise<T>): Promise<T | null> {
  try { return await p; } catch (e) { if (e instanceof ApiError && e.status === 401) throw e; return null; }
}

export function useMoney(): { money: (m: number | null | undefined) => string; short: (m: number | null | undefined) => string; input: (m: number | null | undefined) => string } {
  const { settings } = useApp();
  return {
    money: (m) => formatMoney(m, settings.currency, settings.locale),
    short: (m) => formatMoney(m, settings.currency, settings.locale, { cents: false }),
    input: (m) => toInputValue(m, settings.locale),
  };
}

// ---------------------------------------------------------------- agenda
export function AgendaList({ items, limit = 50 }: { items: AgendaItem[]; limit?: number }) {
  const { today } = useApp();
  const t = useT();
  if (!items.length) return <Group><Empty>{t('common.nothing_coming')}</Empty></Group>;
  return (
    <Group>
      {items.slice(0, limit).map((it) => {
        const mi = MODULE_ICON[it.module];
        return <Row key={it.id} icon={mi.icon} color={mi.color} title={it.title} sub={relDay(it.date, today)} value={it.time ?? undefined} />;
      })}
    </Group>
  );
}

// ---------------------------------------------------------------- forecast chart
/** Step chart of the next days' balance with the lowest point marked. */
export function ForecastChart({ forecast, height = 150 }: { forecast: Forecast; height?: number }) {
  const m = useMoney();
  const t = useT();
  const days = forecast.days;
  if (days.length < 2) return <Empty>{t('common.forecast.empty')}</Empty>;
  const W = 600, H = height, top = 22, bottom = H - 22;
  const vals = days.map((d) => d.balance_minor);
  const lo = Math.min(0, ...vals), hi = Math.max(0, ...vals);
  const span = hi - lo || 1;
  const x = (i: number): number => (i / (days.length - 1)) * W;
  const y = (v: number): number => bottom - ((v - lo) / span) * (bottom - top);
  let d = `M0 ${y(forecast.start_balance_minor).toFixed(1)}`;
  days.forEach((day, i) => { d += ` H${x(i).toFixed(1)} V${y(day.balance_minor).toFixed(1)}`; });
  const lowIdx = Math.max(0, days.findIndex((day) => day.date === forecast.lowest.date));
  const lx = x(lowIdx), ly = y(forecast.lowest.balance_minor);
  const negative = forecast.lowest.balance_minor < 0;
  const anchor = lx < 60 ? 'start' : lx > W - 60 ? 'end' : 'middle';
  return (
    <svg className="chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={t('common.forecast.aria', { amount: m.short(forecast.lowest.balance_minor), date: fmtDate(forecast.lowest.date) })}>
      {lo < 0 && <line x1="0" x2={W} y1={y(0)} y2={y(0)} stroke="var(--red)" strokeDasharray="3 4" opacity=".6" />}
      <path d={`${d} V${bottom} H0 Z`} fill={negative ? 'var(--red)' : 'var(--blue)'} opacity=".08" />
      <path d={d} fill="none" stroke={negative ? 'var(--red)' : 'var(--blue)'} strokeWidth="2.2" strokeLinejoin="round" />
      <circle cx={lx} cy={ly} r="4.5" fill="var(--card)" stroke={negative ? 'var(--red)' : 'var(--blue)'} strokeWidth="2.2" />
      <text x={lx} y={Math.max(12, ly - 10)} textAnchor={anchor} style={{ fill: 'var(--text)', fontWeight: 600 }}>{m.short(forecast.lowest.balance_minor)}</text>
      <text x="0" y={H - 4}>{t('common.today')}</text>
      <text x={W} y={H - 4} textAnchor="end">{fmtDate(forecast.to, { day: 'numeric', month: 'short' })}</text>
    </svg>
  );
}

// ---------------------------------------------------------------- nudges
const NUDGE_ICON: Record<Nudge['kind'], IconName> = {
  subscription_suggest: 'repeat', price_increase: 'repeat', renewal_soon: 'calendar',
  budget_near: 'chart', budget_over: 'chart', low_balance: 'trend', stale_balance: 'money',
  fgts_update: 'house', goal_behind: 'piggy', other: 'sparkle',
  upkeep_km_due: 'wrench', upkeep_odometer: 'wrench',
  review_week: 'check', review_month: 'chart', review_year: 'sparkle',
};
const SEVERITY_COLOR: Record<Nudge['severity'], string> = { info: 'var(--blue)', warn: 'var(--orange)', bad: 'var(--red)' };

/** Nudges with their action buttons. Actions call the API, then dismiss the nudge when they say so. */
export function NudgeList({ nudges, onChanged }: { nudges: Nudge[]; onChanged: () => void }) {
  const { toast } = useApp();
  const t = useT();
  const [busy, setBusy] = useState<string | null>(null);
  if (!nudges.length) return null;
  const dismiss = async (n: Nudge, snoozeDays?: number): Promise<void> => {
    await post(`/api/nudges/${encodeURIComponent(n.id)}/dismiss`, snoozeDays ? { snooze_days: snoozeDays } : {});
  };
  const run = async (n: Nudge, a: NudgeAction): Promise<void> => {
    setBusy(n.id);
    try {
      await api(a.method, a.path, a.body ?? {});
      if (a.dismisses) await dismiss(n);
      toast(t('common.done'));
      onChanged();
    } catch (e) {
      toast(e instanceof Error ? e.message : t('common.could_not_do'), 'bad');
    } finally {
      setBusy(null);
    }
  };
  return (
    <Group>
      {nudges.map((n) => (
        <div key={n.id} className="cell nudge">
          <IconSq name={NUDGE_ICON[n.kind] ?? 'sparkle'} color={SEVERITY_COLOR[n.severity]} />
          <div className="cell-body">
            <div className="cell-text">
              <div className="cell-title">{n.title}</div>
              {n.body && <div className="cell-sub">{n.body}</div>}
              {n.actions.length > 0 && (
                <div className="nudge-actions">
                  {n.actions.map((a) => (
                    <button key={a.label} type="button" disabled={busy === n.id}
                      className={`small ${a.style === 'primary' ? '' : a.style === 'danger' ? 'destructive' : 'secondary'}`}
                      onClick={() => void run(n, a)}>{a.label}</button>
                  ))}
                </div>
              )}
            </div>
            <button type="button" className="nudge-x" aria-label={t('common.dismiss')} title={t('common.dismiss')} disabled={busy === n.id}
              onClick={async () => { await dismiss(n); onChanged(); }}>×</button>
          </div>
        </div>
      ))}
    </Group>
  );
}

// ---------------------------------------------------------------- goals
export function useLogDeposit(onDone: () => void): (goal: GoalWithPlan, month: string, current?: number | null) => void {
  const { openForm, toast } = useApp();
  const m = useMoney();
  const t = useT();
  return (goal, month, current = null) => openForm({
    title: t('common.goal.deposit_title', { month: fmtMonth(month, true) }),
    intro: t('common.goal.deposit_intro', { amount: m.money(goal.plan.plan_deposit_minor) }),
    fields: [{
      name: 'amount', label: t('common.goal.amount_saved'), inputMode: 'decimal', required: true,
      value: current !== null ? m.input(current) : '', placeholder: m.input(goal.plan.needed_per_month_from_now_minor),
    }],
    onSubmit: async (v) => {
      await put(`/api/goals/${goal.id}/contributions/${month}`, { amount_minor: parseMoney(v.amount) });
      toast(t('common.goal.deposit_saved'));
      onDone();
    },
  });
}

export const goalHref = (id: string): string => `/house/goal?id=${encodeURIComponent(id)}`;

export function GoalCard({ goal: g, compact = false, onChanged, extraStat }: {
  goal: GoalWithPlan; compact?: boolean; onChanged?: () => void; extraStat?: { label: string; value: string };
}) {
  const { settings, today } = useApp();
  const m = useMoney();
  const t = useT();
  const logDeposit = useLogDeposit(onChanged ?? (() => {}));
  const p = g.plan;
  const status = {
    on_track: { text: t('common.goal.on_track'), cls: 'good' },
    behind: { text: t('common.goal.behind', { amount: m.short(-p.gap_minor) }), cls: 'warn' },
    reached: { text: t('common.goal.reached'), cls: 'good' },
    not_started: { text: t('common.goal.not_started'), cls: 'muted' },
  }[p.status];
  const income = settings.monthlyIncomeMinor;
  const share = income ? Math.round((p.needed_per_month_from_now_minor / income) * 100) : null;
  const beforeStart = !p.this_month && today.slice(0, 7) < g.start_month && p.months_remaining === p.months;
  const firstDay = `${g.start_month}-${String(Math.min(g.deposit_day, 28)).padStart(2, '0')}`;
  return (
    <div className="card">
      <div className="hero">
        <Ring value={p.progress} color={p.status === 'behind' ? 'var(--orange)' : 'var(--green)'} />
        <div>
          <div className="hero-label">{g.name}</div>
          <div className="hero-amount">{m.short(p.balance_now_minor)}</div>
          <div className="hero-sub">{t('common.goal.of_target', { target: m.short(g.target_minor), month: fmtMonth(g.target_month) })}</div>
          <div className={`hero-status ${status.cls}`}>{status.text}</div>
        </div>
      </div>
      {compact && (
        <div className="actions">
          {p.this_month && !p.this_month.logged && (
            <button className="small" onClick={() => logDeposit(g, p.this_month!.month)}>{t('common.goal.log_deposit', { month: fmtMonth(p.this_month.month) })}</button>
          )}
          {beforeStart && <span className="muted small">{t('common.goal.first_deposit', { date: fmtDate(firstDay, { day: 'numeric', month: 'short' }) })}</span>}
          <Link className="btn secondary small" href={goalHref(g.id)}>{t('common.goal.see_plan')}</Link>
        </div>
      )}
      <div className="stats">
        <div>
          <div className="label">{t('common.goal.per_month')}</div>
          <div className="value">{m.short(p.needed_per_month_from_now_minor)}</div>
          {share !== null && <div className="label">{t('common.goal.share', { percent: share })}</div>}
        </div>
        {extraStat
          ? <div><div className="label">{extraStat.label}</div><div className="value">{extraStat.value}</div></div>
          : <div><div className="label">{t('common.goal.deadline')}</div><div className="value">{fmtMonth(g.target_month)}</div></div>}
        <div><div className="label">{t('common.goal.deposits_left')}</div><div className="value">{p.months_remaining}</div></div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- gifts quick capture
export function useQuickGift(): (text: string, onDone?: () => void) => Promise<void> {
  const { toast, confirm } = useApp();
  const t = useT();
  const run = async (text: string, onDone?: () => void, extra: Record<string, unknown> = {}): Promise<void> => {
    if (!text.trim()) return;
    try {
      const r = await post<{ warning: string | null }>('/api/gifts/ideas', { text, ...extra });
      toast(r.warning || t('common.gift.saved'), r.warning ? 'bad' : '');
      onDone?.();
    } catch (e) {
      if (e instanceof ApiError && e.status === 409 && e.data.needs_person) {
        if (await confirm(t('common.gift.needs_person', { name: String(e.data.name) }), { confirmLabel: t('common.gift.add_person'), danger: false })) {
          return run(text, onDone, { create_person: true });
        }
      } else if (e instanceof ApiError && e.status === 409 && e.data.needs_choice) {
        toast(t('common.gift.more_than_one', { name: String(e.data.name) }), 'bad');
      } else {
        toast(e instanceof Error ? e.message : t('common.could_not_save'), 'bad');
      }
    }
  };
  return (text, onDone) => run(text, onDone);
}

export function QuickGift({ onSaved }: { onSaved?: () => void }) {
  const [text, setText] = useState('');
  const t = useT();
  const save = useQuickGift();
  return (
    <form className="inline-form" onSubmit={(e) => { e.preventDefault(); void save(text, () => { setText(''); onSaved?.(); }); }}>
      <input placeholder={t('common.gift.placeholder')} aria-label={t('common.gift.aria')} autoComplete="off" maxLength={300} value={text} onChange={(e) => setText(e.target.value)} />
      <button type="submit">{t('common.add')}</button>
    </form>
  );
}
