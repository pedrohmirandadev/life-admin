'use client';

// Flats for sale (v5 house hunting). "Search now" asks Chaves na Mão's official MCP service from this browser, one
// neighbourhood at a time, only when tapped; every listing it returns is stored by the Worker with its price history.
import { Suspense, useEffect, useRef, useState, type ReactNode } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { del, get, post, put } from '../../../lib/api';
import { cooldownUntil, planCalls, runSearch, type RunSummary } from '../../../lib/chavesnamao-client';
import { thumbUrl } from '../../../shared/listings-config';
import { fmtDate, fmtMonth } from '../../../lib/format';
import { parseMoney } from '../../../lib/money';
import type {
  DownPaymentBasis, ListingAreaKey, ListingDetail, ListingIngestResult, ListingNeighbourhood, ListingsResponse, ListingView, ListingVisit,
} from '../../../shared/types';
import { useApp, useT, type TFunction } from '../../../components/app-context';
import { Chip, Empty, ErrorCard, Group, Loading, PageHeader, Row, Section, Segmented, useLoad, useMoney } from '../../../components/ui';

type Area = 'all' | ListingAreaKey;
type Filter = 'all' | 'new' | 'cheaper' | 'saved' | 'hidden';
const AREAS: Area[] = ['all', 'guarulhos', 'north', 'east'];
const FILTERS: Filter[] = ['all', 'new', 'cheaper', 'saved'];
const ALL_AREAS: ListingAreaKey[] = ['guarulhos', 'north', 'east'];
const COOLDOWN_KEY = 'la:listings:cooldown';
type Money = ReturnType<typeof useMoney>;

const pct = (share: number): number => Math.round(share * 100);

/** A photo at Chaves na Mão's 64:45 shape; `width: 'full'` fills the sheet. */
function Thumb({ url, width, alt }: { url: string | null; width: number | 'full'; alt: string }) {
  const size = width === 'full' ? { width: '100%', aspectRatio: '64 / 45' } : { width, height: Math.round((width * 45) / 64) };
  const box = { ...size, display: 'block', borderRadius: 8, flex: 'none' as const, background: 'var(--fill)', objectFit: 'cover' as const };
  // eslint-disable-next-line @next/next/no-img-element
  return url ? <img src={url} alt={alt} loading="lazy" referrerPolicy="no-referrer" style={box} /> : <div style={box} aria-hidden="true" />;
}

/** "Santana · 78 m² · 3 beds · 1 parking space" */
function facts(l: ListingView, t: TFunction): string {
  return [
    l.neighbourhood,
    `${l.area_m2} m²`,
    l.bedrooms !== null ? t('listings.bed', { count: l.bedrooms }) : '',
    l.parking !== null ? t('listings.car', { count: l.parking }) : '',
  ].filter(Boolean).join(' · ');
}

/** "R$ 5.064/m² · 18% below area" */
function perM2(l: ListingView, t: TFunction, m: Money): string {
  const parts = [t('listings.per_m2', { price: m.short(l.price_per_m2_minor) })];
  if (l.vs_area !== null) {
    const p = pct(Math.abs(l.vs_area));
    parts.push(p === 0 ? t('listings.vs_equal') : t(l.vs_area < 0 ? 'listings.vs_below' : 'listings.vs_above', { pct: p }));
  }
  return parts.join(' · ');
}

function DownChip({ l, basis, t, m }: { l: ListingView; basis: DownPaymentBasis | null; t: TFunction; m: Money }) {
  const d = l.down_payment;
  if (!d || !basis) return null;
  const month = fmtMonth(basis.month);
  return d.ok
    ? <Chip tone="good">{t('listings.down_ok', { pct: pct(d.share), month })}</Chip>
    : <Chip tone="bad">{t('listings.down_short', { pct: pct(d.share), amount: m.short(d.shortfall_minor), month })}</Chip>;
}

function Badges({ l, t, m }: { l: ListingView; t: TFunction; m: Money }) {
  return (
    <>
      {l.suspect && <Chip tone="warn">{t('listings.badge.suspect')}</Chip>}
      {l.is_new && <Chip tone="good">{t('listings.badge.new')}</Chip>}
      {l.is_cheaper && <Chip tone="good">{t('listings.badge.cheaper')} · {t('listings.was', { price: m.short(l.previous_price_minor) })}</Chip>}
      {l.status === 'saved' && <Chip>{t('listings.badge.saved')}</Chip>}
      {l.near_metro && <Chip tone="muted">{t('listings.badge.metro')}</Chip>}
    </>
  );
}

/** A grouped-list line that opens a page on Chaves na Mão in a new tab. */
function ExternalRow({ href, title, sub, value }: { href: string; title: ReactNode; sub?: ReactNode; value?: ReactNode }) {
  return (
    <a className="cell" href={href} target="_blank" rel="noopener noreferrer">
      <div className="cell-body">
        <div className="cell-text">
          <div className="cell-title">{title}</div>
          {sub && <div className="cell-sub">{sub}</div>}
        </div>
        <div className="cell-value">{value} ↗</div>
      </div>
    </a>
  );
}

function DetailSheet({ id, onChanged }: { id: string; onChanged: () => void }) {
  const t = useT();
  const m = useMoney();
  const { closeDialog, toast, today } = useApp();
  const { data, error, reload } = useLoad(() => get<ListingDetail>(`/api/listings/${encodeURIComponent(id)}`), [id]);
  const [notes, setNotes] = useState<string | null>(null);
  const [condo, setCondo] = useState<string | null>(null);
  const [date, setDate] = useState('');
  const [time, setTime] = useState('10:00');
  const [visitNotes, setVisitNotes] = useState('');
  const [deleting, setDeleting] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  if (error) return <div className="dialog-body"><ErrorCard error={error} retry={reload} /></div>;
  if (!data) return <div className="dialog-body"><Loading /></div>;
  const { listing: l, prices, visits, cost } = data;
  const notesValue = notes ?? l.notes ?? '';
  const condoValue = condo ?? (l.condo_iptu_minor !== null ? m.input(l.condo_iptu_minor) : '');

  const guard = async (fn: () => Promise<void>): Promise<void> => {
    setBusy(true);
    setProblem(null);
    try { await fn(); reload(); onChanged(); } catch (e) { setProblem(e instanceof Error ? e.message : t('listings.error')); } finally { setBusy(false); }
  };

  const setStatus = (status: 'active' | 'saved' | 'hidden'): Promise<void> => guard(async () => {
    await put(`/api/listings/${l.id}`, { status });
    const was = l.status;
    toast(t(status === 'saved' ? 'listings.toast.saved' : status === 'hidden' ? 'listings.toast.hidden' : was === 'hidden' ? 'listings.toast.shown' : 'listings.toast.unsaved'));
  });

  const saveDetails = (): Promise<void> => guard(async () => {
    let condoMinor: number | null = null;
    if (condoValue.trim()) {
      try { condoMinor = parseMoney(condoValue); } catch { throw new Error(t('listings.bad_amount')); }
    }
    await put(`/api/listings/${l.id}`, { notes: notesValue.trim() || null, condo_iptu_minor: condoMinor });
    setNotes(null);
    setCondo(null);
    toast(t('listings.toast.details'));
  });

  const addVisit = (): Promise<void> => guard(async () => {
    await post(`/api/listings/${l.id}/visits`, { date, time, notes: visitNotes.trim() || null });
    setDate('');
    setVisitNotes('');
    toast(t('listings.visit_added'));
  });

  const deleteVisit = (v: ListingVisit): Promise<void> => guard(async () => {
    await del(`/api/listings/visits/${v.id}`);
    setDeleting(null);
  });

  return (
    <div className="dialog-body">
      <Thumb url={l.image_url} width="full" alt={l.title} />
      <h2 style={{ marginTop: 10 }}>{m.short(l.price_minor)}</h2>
      <div className="muted">{facts(l, t)}</div>
      <div className="muted small">{l.title}</div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, margin: '8px 0' }}><Badges l={l} t={t} m={m} /></div>
      <a className="btn" href={l.url} target="_blank" rel="noopener noreferrer">{t('listings.open')} ↗</a>

      <Group>
        <Row title={t('listings.price_per_m2')} sub={perM2(l, t, m)} value={m.short(l.price_per_m2_minor)} />
        {l.down_payment && <DownRow l={l} t={t} m={m} />}
        {cost && (
          <Row title={t('listings.monthly_cost')}
            sub={cost.condo_iptu_minor !== null
              ? t('listings.monthly_cost_sub', { inst: m.short(cost.first_installment_minor), system: cost.system === 'sac' ? 'SAC' : 'Price', condo: m.short(cost.condo_iptu_minor) })
              : t('listings.monthly_cost_sub_no_condo', { inst: m.short(cost.first_installment_minor), system: cost.system === 'sac' ? 'SAC' : 'Price' })}
            value={t('listings.monthly_cost_value', { total: m.short(cost.monthly_total_minor) })} />
        )}
      </Group>

      <div className="actions">
        {l.status === 'saved'
          ? <button type="button" className="secondary" disabled={busy} onClick={() => void setStatus('active')}>{t('listings.unsave')}</button>
          : <button type="button" disabled={busy || l.status === 'hidden'} onClick={() => void setStatus('saved')}>{t('listings.save')}</button>}
        {l.status === 'hidden'
          ? <button type="button" className="secondary" disabled={busy} onClick={() => void setStatus('active')}>{t('listings.unhide')}</button>
          : <button type="button" className="secondary" disabled={busy} onClick={() => void setStatus('hidden')}>{t('listings.hide')}</button>}
      </div>

      <label className="field"><span>{t('listings.condo_iptu')}</span>
        <input inputMode="decimal" value={condoValue} maxLength={20} onChange={(e) => setCondo(e.target.value)} />
      </label>
      <label className="field"><span>{t('listings.notes')}</span>
        <textarea value={notesValue} maxLength={2000} onChange={(e) => setNotes(e.target.value)} />
      </label>
      <button type="button" className="secondary small" disabled={busy || (notes === null && condo === null)} onClick={() => void saveDetails()}>{t('listings.save_details')}</button>

      <h3 style={{ margin: '16px 0 6px', fontSize: 16 }}>{t('listings.schedule')}</h3>
      {visits.length > 0 && (
        <Group>
          {visits.map((v) => (
            <Row key={v.id} icon="calendar" color="var(--blue)" title={t('listings.visit_at', { date: fmtDate(v.date), time: v.time })} sub={v.notes ?? undefined}
              value={deleting === v.id
                ? <button type="button" className="danger small" disabled={busy} onClick={() => void deleteVisit(v)}>{t('listings.delete_visit')}</button>
                : v.date >= today ? <button type="button" className="ghost small" aria-label={t('listings.delete_visit')} onClick={() => setDeleting(v.id)}>✕</button> : undefined} />
          ))}
        </Group>
      )}
      {deleting && <p className="muted small">{t('listings.delete_visit_confirm')}</p>}
      <div style={{ display: 'flex', gap: 8 }}>
        <label className="field" style={{ flex: 1 }}><span>{t('listings.visit_date')}</span>
          <input type="date" value={date} min={today} onChange={(e) => setDate(e.target.value)} />
        </label>
        <label className="field" style={{ width: 120 }}><span>{t('listings.visit_time')}</span>
          <input type="time" value={time} onChange={(e) => setTime(e.target.value)} />
        </label>
      </div>
      <label className="field"><span>{t('listings.visit_notes')}</span>
        <input value={visitNotes} maxLength={500} onChange={(e) => setVisitNotes(e.target.value)} />
      </label>
      <button type="button" className="small" disabled={busy || !date || !/^\d\d:\d\d$/.test(time)} onClick={() => void addVisit()}>{t('listings.add_visit')}</button>

      {prices.length > 0 && (
        <>
          <h3 style={{ margin: '16px 0 6px', fontSize: 16 }}>{t('listings.price_history')}</h3>
          <Group>
            {[...prices].reverse().map((p, i) => (
              <Row key={`${p.seen_at}-${i}`} title={fmtDate(p.seen_at.slice(0, 10), { day: 'numeric', month: 'short', year: 'numeric' })} value={m.short(p.price_minor)} />
            ))}
          </Group>
        </>
      )}
      <p className="muted small">{t('listings.seen', {
        first: fmtDate(l.first_seen_at.slice(0, 10), { day: 'numeric', month: 'short', year: 'numeric' }),
        last: fmtDate(l.last_seen_at.slice(0, 10), { day: 'numeric', month: 'short', year: 'numeric' }),
      })}</p>

      {problem && <p className="error">{problem}</p>}
      <div className="actions"><button type="button" className="secondary" onClick={closeDialog}>{t('listings.close')}</button></div>
    </div>
  );
}

function DownRow({ l, t, m }: { l: ListingView; t: TFunction; m: Money }) {
  const d = l.down_payment!;
  return (
    <Row title={t('listings.down_payment')}
      value={d.ok
        ? t('listings.down_value_ok', { amount: m.short(d.down_payment_minor), pct: pct(d.share) })
        : t('listings.down_value_short', { amount: m.short(d.down_payment_minor), pct: pct(d.share), short: m.short(d.shortfall_minor) })}
      valueClass={d.ok ? 'good' : 'bad'} />
  );
}

function useCooldown(): [number, (until: number) => void, number] {
  const [until, setUntil] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const saved = Number(localStorage.getItem(COOLDOWN_KEY) ?? 0);
    if (Number.isFinite(saved)) setUntil(saved);
  }, []);
  useEffect(() => {
    if (until <= Date.now()) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [until]);
  const set = (u: number): void => { localStorage.setItem(COOLDOWN_KEY, String(u)); setUntil(u); setNow(Date.now()); };
  return [until, set, now];
}

const mmss = (ms: number): string => {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

function SummaryCard({ sum, t }: { sum: RunSummary; t: TFunction }) {
  return (
    <div className="card">
      <p>{t('listings.summary', { stored: sum.stored, new: sum.new, cheaper: sum.cheaper })}</p>
      {sum.stopped && <p className="error">{t(`listings.stopped.${sum.stopped}`, { searched: sum.searched, total: sum.total })}</p>}
      {sum.empty.length > 0 && <p className="muted small">{t('listings.empty_hoods', { names: sum.empty.join(', ') })}</p>}
    </div>
  );
}

function ListingsPage() {
  const t = useT();
  const m = useMoney();
  const { showDialog, toast } = useApp();
  const router = useRouter();
  const visitParam = useSearchParams()?.get('visit') ?? '';
  const [area, setArea] = useState<Area>('all');
  const [filter, setFilter] = useState<Filter>('all');
  const [metroOnly, setMetroOnly] = useState(false);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<string | null>(null);
  const [summary, setSummary] = useState<RunSummary | null>(null);
  const [cooldown, setCooldown, now] = useCooldown();
  const { data, error, reload } = useLoad(() => get<ListingsResponse>(`/api/listings?filter=${filter}&area=${area}`), [filter, area]);
  const openedVisit = useRef(false);

  const open = (id: string): void => showDialog(<DetailSheet id={id} onChanged={reload} />);

  // A visit alert (push) links to ?visit=<id>: open that visit's listing once, then drop the parameter.
  useEffect(() => {
    if (!visitParam || !data || openedVisit.current) return;
    openedVisit.current = true;
    const v = data.visits.find((x) => x.id === visitParam);
    if (v) open(v.listing_id);
    router.replace('/house/listings');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visitParam, data]);

  const coolingMs = cooldown - now;
  const search = async (): Promise<void> => {
    if (running || cooldown > Date.now()) return;
    const calls = planCalls(area === 'all' ? ALL_AREAS : [area]);
    setRunning(true);
    setSummary(null);
    let sum: RunSummary | null = null;
    try {
      sum = await runSearch(calls, {
        fetch: window.fetch.bind(window),
        // Recorded before the first call: closing or reloading mid-tap still waits out the cool-down.
        onStart: () => setCooldown(cooldownUntil(Date.now(), null)),
        ingest: (b) => post<ListingIngestResult>('/api/listings/ingest', { ...b }),
        onProgress: (done, total, label) => setProgress(t('listings.searching', { name: label, done, total })),
      });
    } catch (e) {
      toast(e instanceof Error ? e.message : t('listings.error'), 'bad');
    } finally {
      setCooldown(cooldownUntil(Date.now(), sum?.stopped ?? null));
      setRunning(false);
      setProgress(null);
      setSummary(sum);
      reload();
    }
  };

  const header = <PageHeader title={t('listings.title')} subtitle={t('listings.subtitle')} />;
  const inArea = <T extends { area_key: ListingAreaKey }>(x: T): boolean => area === 'all' || x.area_key === area;
  const showMetro = area !== 'guarulhos';

  let list: ReactNode;
  if (error) list = <ErrorCard error={error} retry={reload} />;
  else if (!data) list = <Loading />;
  else {
    const rows = data.listings.filter(inArea).filter((l) => !(showMetro && metroOnly) || l.near_metro);
    list = (
      <>
        {filter === 'hidden' && <Group><Row icon="back" title={t('listings.back_to_list')} onClick={() => setFilter('all')} /></Group>}
        {!rows.length
          ? <Empty>{filter === 'all' && !data.listings.length ? t('listings.empty') : t('listings.empty_filter')}</Empty>
          : (
            <Group>
              {rows.map((l) => (
                <Row key={l.id} lead={<Thumb url={l.image_url ? thumbUrl(l.image_url) : null} width={64} alt={l.title} />}
                  title={facts(l, t)} sub={perM2(l, t, m)} value={m.short(l.price_minor)} onClick={() => open(l.id)}>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 4 }}>
                    <DownChip l={l} basis={data.basis} t={t} m={m} />
                    <Badges l={l} t={t} m={m} />
                  </div>
                </Row>
              ))}
            </Group>
          )}
        {data.total_count > data.listings.length && (
          <p className="muted small">{t('listings.showing_best', { shown: data.listings.length, total: data.total_count })}</p>
        )}
        {filter !== 'hidden' && data.hidden_count > 0 && (
          <Group><Row title={t('listings.hidden_n', { count: data.hidden_count })} onClick={() => setFilter('hidden')} /></Group>
        )}
        <SeeAll hoods={data.neighbourhoods.filter(inArea)} t={t} />
      </>
    );
  }

  return (
    <>
      {header}
      <Segmented options={AREAS.map((a) => ({ value: a, label: t(`listings.area.${a}`) }))} value={area} onChange={setArea} />
      {showMetro && (
        <Group>
          <Row title={t('listings.near_metro_only')}
            value={<input type="checkbox" className="check" aria-label={t('listings.near_metro_only')} checked={metroOnly} onChange={(e) => setMetroOnly(e.target.checked)} />} />
        </Group>
      )}
      <div className="card">
        <button type="button" disabled={running || coolingMs > 0} onClick={() => void search()}>
          {coolingMs > 0 && !running ? t('listings.wait', { time: mmss(coolingMs) }) : t('listings.search_now')}
        </button>
        <p className="muted small" role="status">{progress ?? t('listings.search_hint')}</p>
      </div>
      {summary && <SummaryCard sum={summary} t={t} />}
      {data && !data.basis && data.listings.length > 0 && <p className="muted small">{t('listings.no_basis')}</p>}

      {data && data.visits.filter(visitInArea(area, data)).length > 0 && (
        <>
          <Section title={t('listings.visits')} />
          <Group>
            {data.visits.filter(visitInArea(area, data)).map((v) => (
              <Row key={v.id} icon="calendar" color="var(--blue)" title={t('listings.visit_at', { date: fmtDate(v.date), time: v.time })}
                sub={v.neighbourhood} onClick={() => open(v.listing_id)} />
            ))}
          </Group>
        </>
      )}

      <Segmented options={FILTERS.map((f) => ({ value: f, label: t(`listings.filter.${f}`) }))} value={filter === 'hidden' ? 'all' : filter} onChange={setFilter} />
      {list}
      <p className="muted" style={{ fontSize: 12, textAlign: 'center', margin: '16px 8px' }}>{t('listings.attribution')}</p>
    </>
  );
}

/** Visits follow the area choice too (a visit's listing may no longer be in the list: then it always shows). */
function visitInArea(area: Area, data: ListingsResponse): (v: ListingVisit & { neighbourhood: string }) => boolean {
  const areaOf = new Map(data.listings.map((l) => [l.id, l.area_key]));
  return (v) => area === 'all' || (areaOf.get(v.listing_id) ?? area) === area;
}

function SeeAll({ hoods, t }: { hoods: ListingNeighbourhood[]; t: TFunction }) {
  // No count: Chaves na Mão's total is unreliable for some names (e.g. 16,103 for Vila Carrão, the whole city's figure),
  // and its neighbourhood page does not carry the price and size filters.
  const links = hoods.filter((h) => h.search_url);
  if (!links.length) return null;
  return (
    <>
      <Section title={t('listings.see_all_title')} />
      <Group>
        {links.map((h) => (
          <ExternalRow key={`${h.area_key}-${h.neighbourhood}`} href={h.search_url!} title={h.neighbourhood} />
        ))}
      </Group>
    </>
  );
}

export default function Page() {
  return <Suspense fallback={<Loading />}><ListingsPage /></Suspense>;
}
