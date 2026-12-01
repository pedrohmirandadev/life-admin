'use client';

import { Suspense, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { del, get, post, put } from '../../lib/api';
import { fmtDate, fmtMonth, relDay } from '../../lib/format';
import type { Allowance, Category, MonthReview, Transaction, WeekReview, YearReview } from '../../shared/types';

// v4 contract change: category rows carry category_id (the architect updates shared/types.ts at integration).
type CatSpend = { category_id: string; category: string; spent_minor: number };
type WeekData = Omit<WeekReview, 'by_category'> & { by_category: CatSpend[] };
type MonthData = Omit<MonthReview, 'top_categories' | 'budgets_over'> & { top_categories: CatSpend[]; budgets_over: { category_id: string; category: string }[] };
type YearData = Omit<YearReview, 'top_categories'> & { top_categories: CatSpend[] };

/** Built-in categories are stored in English; translate by id, fall back to the stored name. */
function useCatName(): (id: string, name: string) => string {
  const t = useT();
  return (id, name) => { const k = `money.cat.${id}`; const s = t(k); return s === k ? name : s; };
}
import { useApp, useT, type TFunction } from '../../components/app-context';
import { str } from '../../components/FormDialog';
import { Bar, Chip, Columns, Empty, ErrorCard, Group, Loading, MODULE_ICON, PageHeader, Row, Section, Segmented, useLoad, useMoney } from '../../components/ui';
import { isDateKey, isMonthKey, isYearKey, mondayOf, shiftDays, shiftMonth } from './dates';

type Period = 'week' | 'month' | 'year';
type Money = ReturnType<typeof useMoney>;

const signed = (m: Money, v: number): string => `${v > 0 ? '+' : ''}${m.money(v)}`;

// ---------------------------------------------------------------- shared pieces
function PeriodNav({ label, onPrev, onNext, canNext }: { label: string; onPrev: () => void; onNext: () => void; canNext: boolean }) {
  const t = useT();
  return (
    <div className="card">
      <div className="row">
        <button className="ghost" aria-label={t('review.nav.prev')} onClick={onPrev}>‹</button>
        <strong>{label}</strong>
        <button className="ghost" aria-label={t('review.nav.next')} onClick={onNext} disabled={!canNext}>›</button>
      </div>
    </div>
  );
}

function MarkReviewed({ period, keyOf, reviewedAt, onChanged }: { period: Period; keyOf: string; reviewedAt: string | null; onChanged: () => void }) {
  const t = useT();
  const { toast } = useApp();
  const [busy, setBusy] = useState(false);
  const run = async (undo: boolean): Promise<void> => {
    setBusy(true);
    try {
      if (undo) await del(`/api/review/${period}/${keyOf}/done`);
      else { await post(`/api/review/${period}/${keyOf}/done`); toast(t('review.toast.marked')); }
      onChanged();
    } catch (e) {
      toast(e instanceof Error ? e.message : t('review.error'), 'bad');
    } finally { setBusy(false); }
  };
  return reviewedAt ? (
    <div className="row" style={{ margin: '4px 0 24px' }}>
      <Chip tone="good">{t('review.reviewed')}</Chip>
      <button className="secondary" disabled={busy} onClick={() => void run(true)}>{t('review.unmark')}</button>
    </div>
  ) : (
    <div className="actions" style={{ marginBottom: 24 }}>
      <button disabled={busy} onClick={() => void run(false)}>{t(period === 'week' ? 'review.mark.week' : period === 'month' ? 'review.mark.month' : 'review.mark.year')}</button>
    </div>
  );
}

function Stat({ label, value, tone = '' }: { label: string; value: ReactNode; tone?: string }) {
  return <div className="stat"><div className="label">{label}</div><div className={`value ${tone}`}>{value}</div></div>;
}

// ---------------------------------------------------------------- allowance
function WhySheet({ a }: { a: Allowance }) {
  const t = useT();
  const m = useMoney();
  const { closeDialog } = useApp();
  return (
    <div className="dialog-body">
      <h2>{t('review.why.title')}</h2>
      <p className="muted">{t('review.why.explain')}</p>
      <Group>
        <Row title={t('review.why.income')} value={a.income_minor === null ? t('review.why.unknown') : m.money(a.income_minor)} />
        {a.committed.map((l, i) => (
          <Row key={`${l.label_key}:${i}`} title={t(l.label_key, l.label_vars)} value={m.money(-l.amount_minor)} />
        ))}
        {a.free_month_minor !== null && <Row title={t('review.why.free')} value={m.money(a.free_month_minor)} valueClass={a.free_month_minor < 0 ? 'bad' : ''} />}
      </Group>
      {a.base_minor !== null && (
        <Group>
          <Row title={t('review.why.base')} value={m.money(a.base_minor)} />
          <Row title={t('review.why.carry')} value={signed(m, a.carry_minor)} />
          <Row title={t('review.why.available')} value={m.money(a.available_minor)} />
          <Row title={t('review.why.spent')} value={m.money(-a.spent_minor)} />
          <Row title={t('review.why.left')} value={m.money(a.left_minor)} valueClass={(a.left_minor ?? 0) < 0 ? 'bad' : 'good'} />
        </Group>
      )}
      <div className="actions"><button className="secondary" onClick={closeDialog}>{t('common.close')}</button></div>
    </div>
  );
}

function AllowanceCard({ a, title, preview = false }: { a: Allowance; title: string; preview?: boolean }) {
  const t = useT();
  const m = useMoney();
  const { showDialog } = useApp();
  return (
    <div className="card">
      <p className="muted" style={{ margin: 0 }}>{title}</p>
      {a.status === 'no_income' && (
        <>
          <p>{t('review.allow.no_income')}</p>
          <div className="actions"><Link className="btn secondary" href="/settings">{t('review.allow.open_settings')}</Link></div>
        </>
      )}
      {a.status === 'over_committed' && (
        <>
          <div className="big">{m.money(0)}</div>
          <p>{t('review.allow.over_committed')}</p>
          <p className="muted">{t('review.allow.gap', { gap: m.money(a.gap_minor) })}</p>
        </>
      )}
      {a.status === 'ok' && (
        <>
          <div className={`big ${(a.left_minor ?? 0) < 0 ? 'bad' : ''}`}>{m.money(a.left_minor)}</div>
          <p style={{ margin: '2px 0' }}>{t((a.left_minor ?? 0) < 0 ? 'review.allow.overspent' : 'review.allow.left_of', { available: m.money(Math.max(0, a.available_minor ?? 0)) })}</p>
          {!preview && <p className="muted" style={{ margin: '2px 0' }}>{t('review.allow.detail', { spent: m.money(a.spent_minor), carry: signed(m, a.carry_minor) })}</p>}
          {preview && a.carry_minor !== 0 && <p className="muted" style={{ margin: '2px 0' }}>{t('review.allow.carried', { carry: signed(m, a.carry_minor) })}</p>}
        </>
      )}
      {a.status !== 'no_income' && (
        <div className="actions"><button className="secondary" onClick={() => showDialog(<WhySheet a={a} />)}>{t('review.allow.why')}</button></div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- week
function weekRange(start: string, end: string): string {
  return `${fmtDate(start, { day: 'numeric', month: 'short' })} – ${fmtDate(end, { day: 'numeric', month: 'short' })}`;
}

function Warnings({ w }: { w: WeekReview['warning'] }) {
  const t = useT();
  const m = useMoney();
  const rows: ReactNode[] = [];
  if (w.tight_date) rows.push(<Row key="tight" icon="trend" color="var(--orange)" title={t('review.warn.tight', { date: fmtDate(w.tight_date, { day: 'numeric', month: 'short' }), amount: m.money(w.tight_balance_minor) })} href="/money/forecast" />);
  if (w.import_age_days === null) rows.push(<Row key="import" icon="money" color="var(--orange)" title={t('review.warn.import_never')} sub={t('review.warn.import_link')} href="/money/import" />);
  else if (w.import_age_days >= 7) rows.push(<Row key="import" icon="money" color="var(--orange)" title={t('review.warn.import_age', { count: w.import_age_days })} sub={t('review.warn.import_link')} href="/money/import" />);
  else if (w.import_age_days === 0) rows.push(<Row key="import" icon="money" color="var(--green)" title={t('review.warn.import_today')} />);
  else rows.push(<Row key="import" icon="money" color="var(--green)" title={t('review.warn.import_age', { count: w.import_age_days })} />);
  if (w.stale_accounts.length) rows.push(<Row key="stale" icon="money" color="var(--orange)" title={t('review.warn.stale', { names: w.stale_accounts.join(', ') })} href="/money" />);
  return <Group>{rows}</Group>;
}

function Tidy({ w, categories, reload }: { w: WeekData; categories: Category[]; reload: () => void }) {
  const t = useT();
  const cat = useCatName();
  const m = useMoney();
  const { openForm, toast } = useApp();
  const pick = (tx: Transaction): void => openForm({
    title: tx.payee || tx.category || t('review.tidy.pick'),
    intro: `${fmtDate(tx.date)} · ${m.money(tx.amount_minor)}. ${t('review.tidy.hint')}`,
    fields: [{ name: 'category_id', label: t('review.tidy.category'), type: 'select', value: tx.category_id, options: categories.map((c) => ({ value: c.id, label: cat(c.id, c.name) })) }],
    submitLabel: t('common.save'),
    onSubmit: async (v) => { await put(`/api/transactions/${tx.id}`, { category_id: str(v.category_id) }); toast(t('common.saved')); reload(); },
  });
  const { uncategorised, uncategorised_count, unmatched_bills } = w.tidy;
  if (!uncategorised.length && !unmatched_bills.length) return <Group><Empty>{t('review.tidy.empty')}</Empty></Group>;
  return (
    <Group>
      {unmatched_bills.map((b) => (
        <Row key={`${b.id}:${b.due}`} icon="repeat" color="var(--orange)" href="/money/bills"
          title={t('review.tidy.unmatched', { name: b.payee })} sub={t('review.tidy.unmatched_sub', { date: fmtDate(b.due, { day: 'numeric', month: 'short' }) })} />
      ))}
      {uncategorised.map((tx) => (
        <Row key={tx.id} icon="money" color="var(--gray)" onClick={() => pick(tx)}
          title={tx.payee || t('review.tidy.no_payee')} sub={fmtDate(tx.date, { day: 'numeric', month: 'short' })} value={m.money(tx.amount_minor)} valueClass={tx.amount_minor < 0 ? '' : 'good'} />
      ))}
      {uncategorised_count > uncategorised.length && (
        <Row title={t('review.tidy.more', { count: uncategorised_count - uncategorised.length })} href="/money" />
      )}
    </Group>
  );
}

function WeekView({ start, onGo }: { start: string | null; onGo: (key: string) => void }) {
  const t = useT();
  const cat = useCatName();
  const m = useMoney();
  const { today } = useApp();
  const { data, error, reload } = useLoad(async () => {
    const [week, cats] = await Promise.all([
      get<WeekData>(`/api/review/week${start ? `?start=${start}` : ''}`),
      get<{ categories: Category[] }>('/api/categories'),
    ]);
    return { week, categories: cats.categories };
  }, [start]);

  if (error) return <ErrorCard error={error} retry={reload} />;
  if (!data) return <Loading />;
  const w = data.week;
  const current = mondayOf(today);
  const range = weekRange(w.start, w.end);

  return (
    <>
      <PeriodNav label={range} onPrev={() => onGo(shiftDays(w.start, -7))} onNext={() => onGo(shiftDays(w.start, 7))} canNext={w.start < current} />
      <AllowanceCard a={w.result} title={t(w.start === current ? 'review.week.this' : 'review.week.other', { range })} />
      <Warnings w={w.warning} />

      <Columns>
        <div>
          {w.next.status !== 'no_income' && (
            <>
              <Section title={t('review.sec.next_week')} />
              <AllowanceCard a={w.next} title={weekRange(w.next.week_start, w.next.week_end)} preview />
            </>
          )}

          <Section title={t('review.sec.spending')} />
          <Group>
            {w.by_category.length ? w.by_category.map((c) => <Row key={c.category_id} title={cat(c.category_id, c.category)} value={m.money(c.spent_minor)} />) : <Empty>{t('review.spending.none')}</Empty>}
          </Group>

          {w.budgets.length > 0 && (
            <>
              <Section title={t('review.sec.budgets')} action={<Link href="/money/budgets">{t('review.edit')}</Link>} />
              <Group>
                {w.budgets.map((b) => (
                  <div key={b.budget_id} className="cell"><div className="cell-body" style={{ display: 'block' }}>
                    <div className="row"><span>{cat(b.category_id, b.category)}</span><span className={b.status === 'over' ? 'bad' : ''}>{t('review.budget.of', { spent: m.short(b.spent_minor), available: m.short(b.available_minor) })}</span></div>
                    <Bar value={b.available_minor > 0 ? b.spent_minor / b.available_minor : 1} tone={b.status === 'over' ? 'bad' : 'warn'} />
                  </div></div>
                ))}
              </Group>
            </>
          )}

          <Section title={t('review.sec.goals')} />
          <Group>
            {w.goals.length ? w.goals.map((g) => (
              <Row key={g.id} icon="piggy" color="var(--green)" href={`/house/goal?id=${encodeURIComponent(g.id)}`}
                title={g.name} sub={t('review.goal.deposit', { amount: m.money(g.deposit_this_month_minor) })}
                value={<Chip tone={g.status === 'behind' ? 'warn' : g.status === 'reached' ? 'good' : 'muted'}>{t(`review.goal.status.${g.status}`)} · {Math.round(g.progress * 100)}%</Chip>} />
            )) : <Empty>{t('review.goals.none')}</Empty>}
          </Group>
        </div>

        <div>
          <Section title={t('review.sec.next7')} />
          <Group>
            {w.next7.length ? w.next7.map((it) => {
              const mi = MODULE_ICON[it.module];
              return (
                <Row key={it.id} icon={mi.icon} color={mi.color} title={it.title} sub={relDay(it.date, today)}
                  value={it.no_gift_idea ? <Chip tone="warn">{t('review.next7.no_idea')}</Chip> : undefined} />
              );
            }) : <Empty>{t('review.next7.none')}</Empty>}
          </Group>

          <Section title={t('review.sec.tidy')} />
          <Tidy w={w} categories={data.categories} reload={reload} />

          {w.watched.length > 0 && (
            <>
              <Section title={t('review.sec.films')} />
              <Group>{w.watched.map((f) => <Row key={f.id} icon="bell" color="var(--purple, var(--indigo))" href="/watchlist" title={f.title} />)}</Group>
            </>
          )}
        </div>
      </Columns>

      <MarkReviewed period="week" keyOf={w.start} reviewedAt={w.reviewed_at} onChanged={reload} />
    </>
  );
}

// ---------------------------------------------------------------- month
const AREA_KEY = { home: 'review.area.home', car: 'review.area.car', health: 'review.area.health', other: 'review.area.other' } as const;

function TopCategories({ rows }: { rows: CatSpend[] }) {
  const t = useT();
  const cat = useCatName();
  const m = useMoney();
  const max = Math.max(1, ...rows.map((r) => r.spent_minor));
  return (
    <Group>
      {rows.length ? rows.map((c) => (
        <div key={c.category_id} className="cell"><div className="cell-body" style={{ display: 'block' }}>
          <div className="row"><span>{cat(c.category_id, c.category)}</span><span>{m.money(c.spent_minor)}</span></div>
          <Bar value={c.spent_minor / max} />
        </div></div>
      )) : <Empty>{t('review.spending.none')}</Empty>}
    </Group>
  );
}

function MonthView({ month, onGo }: { month: string | null; onGo: (key: string) => void }) {
  const t = useT();
  const cat = useCatName();
  const m = useMoney();
  const { today } = useApp();
  const { data, error, reload } = useLoad(() => get<MonthData>(`/api/review/month${month ? `?month=${month}` : ''}`), [month]);
  if (error) return <ErrorCard error={error} retry={reload} />;
  if (!data) return <Loading />;
  const r = data;
  return (
    <>
      <PeriodNav label={fmtMonth(r.month, true)} onPrev={() => onGo(shiftMonth(r.month, -1))} onNext={() => onGo(shiftMonth(r.month, 1))} canNext={r.month < today.slice(0, 7)} />
      <div className="card">
        <div className="grid3">
          <Stat label={t('review.stat.spent')} value={m.short(r.spent_minor)} />
          <Stat label={t('review.stat.income')} value={m.short(r.income_minor)} tone="good" />
          <Stat label={t('review.stat.saved')} value={m.short(r.saved_minor)} />
        </div>
      </div>
      <Group>
        <Row icon="trend" color="var(--green)" title={t('review.month.weeks')} value={r.weeks_total ? t('review.month.weeks_value', { within: r.weeks_within, total: r.weeks_total }) : t('review.month.weeks_none')} />
      </Group>

      <Columns>
        <div>
          <Section title={t('review.sec.top_categories')} />
          <TopCategories rows={r.top_categories} />

          {r.budgets_over.length > 0 && (
            <>
              <Section title={t('review.sec.budgets_over')} />
              <Group>{r.budgets_over.map((c) => <Row key={c.category_id} icon="money" color="var(--red)" title={cat(c.category_id, c.category)} href="/money/budgets" />)}</Group>
            </>
          )}

          <Section title={t('review.sec.goals')} />
          <Group>
            {r.goals.length ? r.goals.map((g) => (
              <Row key={g.id} icon="piggy" color="var(--green)" href={`/house/goal?id=${encodeURIComponent(g.id)}`} title={g.name}
                value={<Chip tone={g.status === 'behind' ? 'warn' : g.status === 'reached' ? 'good' : 'muted'}>{t(`review.goal.status.${g.status}`)} · {Math.round(g.progress * 100)}%</Chip>} />
            )) : <Empty>{t('review.goals.none')}</Empty>}
          </Group>
        </div>

        <div>
          <Section title={t('review.sec.upkeep')} />
          <Group>
            {r.upkeep_done.length ? r.upkeep_done.map((u, i) => (
              <Row key={`${u.done_on}:${i}`} icon="wrench" color="var(--teal)" title={u.title}
                sub={`${u.owner ? `${u.owner} · ` : ''}${t(AREA_KEY[u.area])}`} value={fmtDate(u.done_on, { day: 'numeric', month: 'short' })} />
            )) : <Empty>{t('review.upkeep.none')}</Empty>}
          </Group>

          {r.birthdays.length > 0 && (
            <>
              <Section title={t('review.sec.birthdays')} />
              <Group>
                {r.birthdays.map((b) => (
                  <Row key={`${b.person}:${b.date}`} icon="gift" color="var(--pink)" title={b.person} sub={fmtDate(b.date, { day: 'numeric', month: 'short' })}
                    value={<Chip tone={b.gift_given ? 'good' : 'muted'}>{t(b.gift_given ? 'review.birthday.given' : 'review.birthday.not_given')}</Chip>} />
                ))}
              </Group>
            </>
          )}

          {r.watched.length > 0 && (
            <>
              <Section title={t('review.sec.films_month')} />
              <Group>{r.watched.map((f) => <Row key={f.id} icon="bell" color="var(--purple, var(--indigo))" href="/watchlist" title={f.title} value={f.rating ? '★'.repeat(f.rating) : undefined} />)}</Group>
            </>
          )}
        </div>
      </Columns>

      <MarkReviewed period="month" keyOf={r.month} reviewedAt={r.reviewed_at} onChanged={reload} />
    </>
  );
}

// ---------------------------------------------------------------- year
function YearView({ year, onGo }: { year: string | null; onGo: (key: string) => void }) {
  const t = useT();
  const m = useMoney();
  const { today } = useApp();
  const { data, error, reload } = useLoad(() => get<YearData>(`/api/review/year${year ? `?year=${year}` : ''}`), [year]);
  if (error) return <ErrorCard error={error} retry={reload} />;
  if (!data) return <Loading />;
  const r = data;
  const max = Math.max(1, ...r.months.map((x) => Math.max(x.spent_minor, x.saved_minor)));
  const last = r.house_fund?.filter((x) => x.actual_balance_minor !== null).at(-1) ?? null;
  const areas = (['home', 'car', 'health', 'other'] as const).filter((a) => r.upkeep_by_area[a] > 0);
  return (
    <>
      <PeriodNav label={r.year} onPrev={() => onGo(String(Number(r.year) - 1))} onNext={() => onGo(String(Number(r.year) + 1))} canNext={Number(r.year) < Number(today.slice(0, 4))} />
      <div className="card">
        <div className="grid3">
          <Stat label={t('review.stat.spent')} value={m.short(r.spent_minor)} />
          <Stat label={t('review.stat.income')} value={m.short(r.income_minor)} tone="good" />
          <Stat label={t('review.stat.saved')} value={m.short(r.saved_minor)} />
        </div>
        {r.best_month && <p className="muted" style={{ marginBottom: 0 }}>{t('review.year.best', { month: fmtMonth(r.best_month, true) })}</p>}
      </div>

      <Columns>
        <div>
          <Section title={t('review.sec.months')} />
          <Group>
            {r.months.map((x) => (
              <div key={x.month} className="cell"><div className="cell-body" style={{ display: 'block' }}>
                <div className="row"><span>{fmtMonth(x.month)}</span><span className="muted">{t('review.year.month_line', { spent: m.short(x.spent_minor), saved: m.short(x.saved_minor) })}</span></div>
                <Bar value={x.spent_minor / max} />
                <Bar value={x.saved_minor / max} tone="good" />
              </div></div>
            ))}
          </Group>
          <p className="group-foot">{t('review.year.legend')}</p>
        </div>

        <div>
          <Section title={t('review.sec.top_categories')} />
          <TopCategories rows={r.top_categories} />

          {r.house_fund && (
            <>
              <Section title={t('review.sec.house')} />
              <Group>
                {last ? (
                  <Row icon="piggy" color="var(--green)" href="/house" title={t('review.house.balance')} sub={t('review.house.plan', { plan: m.short(last.plan_balance_minor) })} value={m.short(last.actual_balance_minor)} />
                ) : <Empty>{t('review.house.none')}</Empty>}
              </Group>
            </>
          )}

          {r.top_films.length > 0 && (
            <>
              <Section title={t('review.sec.top_films')} />
              <Group>{r.top_films.map((f) => <Row key={f.id} icon="bell" color="var(--purple, var(--indigo))" href="/watchlist" title={f.title} value={'★'.repeat(f.rating)} />)}</Group>
            </>
          )}

          <Section title={t('review.sec.upkeep_year')} />
          <Group>
            {areas.length ? areas.map((a) => <Row key={a} icon="wrench" color="var(--teal)" title={t(AREA_KEY[a])} value={t('review.year.done', { count: r.upkeep_by_area[a] })} />) : <Empty>{t('review.upkeep.none')}</Empty>}
          </Group>
        </div>
      </Columns>

      <MarkReviewed period="year" keyOf={r.year} reviewedAt={r.reviewed_at} onChanged={reload} />
    </>
  );
}

// ---------------------------------------------------------------- page
function periodOptions(t: TFunction): { value: Period; label: string }[] {
  return [{ value: 'week', label: t('review.seg.week') }, { value: 'month', label: t('review.seg.month') }, { value: 'year', label: t('review.seg.year') }];
}

function Review() {
  const t = useT();
  const params = useSearchParams();
  // Deep link from a push: /review?period=week&key=2026-11-30
  const p0 = params.get('period');
  const k0 = params.get('key');
  const [period, setPeriod] = useState<Period>(p0 === 'month' || p0 === 'year' ? p0 : 'week');
  const [key, setKey] = useState<string | null>(
    (p0 === 'month' && isMonthKey(k0)) || (p0 === 'year' && isYearKey(k0)) || ((p0 === 'week' || !p0) && isDateKey(k0)) ? k0 : null);

  const choose = (p: Period): void => { setPeriod(p); setKey(null); };
  return (
    <>
      <PageHeader title={t('review.title')} subtitle={t('review.subtitle')} />
      <Segmented options={periodOptions(t)} value={period} onChange={choose} />
      <div style={{ height: 12 }} />
      {period === 'week' && <WeekView start={key} onGo={setKey} />}
      {period === 'month' && <MonthView month={key} onGo={setKey} />}
      {period === 'year' && <YearView year={key} onGo={setKey} />}
    </>
  );
}

export default function ReviewPage() {
  return <Suspense fallback={<Loading />}><Review /></Suspense>;
}
