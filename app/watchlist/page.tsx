'use client';

import { useEffect, useState } from 'react';
import { get, post, put, del } from '../../lib/api';
import type { TmdbSearchResult, WatchItem, WatchProvider, WatchStatus } from '../../shared/types';
import { useApp, useT } from '../../components/app-context';
import { Chip, Empty, ErrorCard, Group, Loading, PageHeader, Row, Segmented, useLoad } from '../../components/ui';

type Tab = 'want' | 'watching' | 'watched';
const TAB_VALUES: Tab[] = ['want', 'watching', 'watched'];
const STATUSES: WatchStatus[] = ['want', 'watching', 'watched', 'dropped'];
const IMG = 'https://image.tmdb.org/t/p';
const GROUPS: { key: 'stream' | 'rent' | 'buy'; types: WatchProvider['type'][] }[] = [
  { key: 'stream', types: ['flatrate', 'free', 'ads'] },
  { key: 'rent', types: ['rent'] },
  { key: 'buy', types: ['buy'] },
];

function useWide(): boolean {
  const [wide, setWide] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia('(min-width: 900px)');
    const update = (): void => setWide(mq.matches);
    update();
    mq.addEventListener('change', update);
    return () => mq.removeEventListener('change', update);
  }, []);
  return wide;
}

function Poster({ path, size, width, title }: { path: string | null; size: 'w185' | 'w342'; width: number; title: string }) {
  const box = { width, height: Math.round(width * 1.5), borderRadius: 8, flex: 'none' as const, background: 'var(--fill)', objectFit: 'cover' as const };
  // eslint-disable-next-line @next/next/no-img-element
  return path ? <img src={`${IMG}/${size}${path}`} alt={title} loading="lazy" style={box} /> : <div style={box} aria-hidden="true" />;
}

type TFn = ReturnType<typeof useT>;
const meta = (i: { year: number | string | null; media: 'movie' | 'tv' }, t: TFn): string => [i.year, t(i.media === 'tv' ? 'watchlist.media.tv' : 'watchlist.media.movie')].filter(Boolean).join(' · ');

function Stars({ value, onChange }: { value: number | null; onChange: (v: number | null) => void }) {
  const t = useT();
  return (
    <div role="radiogroup" aria-label={t('watchlist.rating')} style={{ display: 'flex', gap: 2 }}>
      {[1, 2, 3, 4, 5].map((n) => (
        <button key={n} type="button" role="radio" aria-checked={value === n} aria-label={t('watchlist.stars', { count: n })}
          className="ghost" style={{ fontSize: 26, color: value !== null && n <= value ? 'var(--orange)' : 'var(--muted)' }}
          onClick={() => onChange(value === n ? null : n)}>
          {value !== null && n <= value ? '★' : '☆'}
        </button>
      ))}
    </div>
  );
}

function ProviderGroups({ providers }: { providers: WatchProvider[] }) {
  const t = useT();
  if (!providers.length) return <p className="muted">{t('watchlist.no_providers')}</p>;
  return (
    <>
      {GROUPS.map((g) => {
        const list = providers.filter((p) => g.types.includes(p.type));
        if (!list.length) return null;
        return (
          <div key={g.key} style={{ marginBottom: 8 }}>
            <div className="muted" style={{ fontSize: 13, marginBottom: 4 }}>{t(`watchlist.group.${g.key}`)}</div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>{list.map((p) => <Chip key={`${g.key}-${p.id}`}>{p.name}</Chip>)}</div>
          </div>
        );
      })}
    </>
  );
}

function DetailSheet({ item, onChanged }: { item: WatchItem; onChanged: () => void }) {
  const t = useT();
  const { closeDialog, toast, confirm } = useApp();
  const [cur, setCur] = useState(item);
  const [status, setStatus] = useState<WatchStatus>(item.status);
  const [rating, setRating] = useState<number | null>(item.rating);
  const [watchedOn, setWatchedOn] = useState(item.watched_on ?? '');
  const [progress, setProgress] = useState(item.progress ?? '');
  const [notes, setNotes] = useState(item.notes ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const guard = async (fn: () => Promise<void>): Promise<void> => {
    setBusy(true);
    setError(null);
    try { await fn(); } catch (e) { setError(e instanceof Error ? e.message : t('watchlist.error.generic')); } finally { setBusy(false); }
  };

  const save = (): Promise<void> => guard(async () => {
    const body: Record<string, string | number | null> = { status, rating, notes: notes || null };
    if (status === 'watched') body.watched_on = watchedOn || null;
    else if (cur.status === 'watched') body.watched_on = null;
    if (cur.media === 'tv') body.progress = progress || null;
    await put(`/api/watchlist/${cur.id}`, body);
    toast(t('watchlist.saved'));
    onChanged();
    closeDialog();
  });

  const refresh = (): Promise<void> => guard(async () => {
    const { item: next } = await post<{ item: WatchItem }>(`/api/watchlist/${cur.id}/refresh`);
    setCur(next);
    onChanged();
    toast(t('watchlist.providers_updated'));
  });

  const remove = async (): Promise<void> => {
    if (!(await confirm(t('watchlist.remove_confirm', { title: cur.title }), { confirmLabel: t('watchlist.remove'), danger: true }))) return;
    await guard(async () => {
      await del(`/api/watchlist/${cur.id}`);
      toast(t('watchlist.removed'));
      onChanged();
      closeDialog();
    });
  };

  return (
    <div className="dialog-body">
      <div style={{ display: 'flex', gap: 12 }}>
        <Poster path={cur.poster_path} size="w185" width={90} title={cur.title} />
        <div>
          <h2>{cur.title}</h2>
          <div className="muted">{meta(cur, t)}</div>
          {cur.genres.length > 0 && <div className="muted" style={{ fontSize: 13 }}>{cur.genres.join(', ')}</div>}
        </div>
      </div>

      <label className="field"><span>{t('watchlist.status_label')}</span>
        <select value={status} onChange={(e) => setStatus(e.target.value as WatchStatus)}>
          {STATUSES.map((s) => <option key={s} value={s}>{t(`watchlist.status.${s}`)}</option>)}
        </select>
      </label>
      <div className="field"><span className="muted" style={{ fontSize: 13 }}>{t('watchlist.rating')}</span><Stars value={rating} onChange={setRating} /></div>
      <label className="field"><span>{t('watchlist.watched_on')}</span>
        <input type="date" value={watchedOn} onChange={(e) => setWatchedOn(e.target.value)} />
      </label>
      {cur.media === 'tv' && (
        <label className="field"><span>{t('watchlist.progress')}</span>
          <input value={progress} maxLength={60} placeholder={t('watchlist.progress.placeholder')} onChange={(e) => setProgress(e.target.value)} />
        </label>
      )}
      <label className="field"><span>{t('watchlist.notes')}</span>
        <textarea value={notes} maxLength={4000} onChange={(e) => setNotes(e.target.value)} />
      </label>

      <h3 style={{ margin: '14px 0 6px', fontSize: 16 }}>{t('watchlist.where_to_watch')}</h3>
      <ProviderGroups providers={cur.providers} />
      <p className="muted" style={{ fontSize: 12 }}>{cur.providers_checked_on ? t('watchlist.checked', { date: cur.providers_checked_on }) : t('watchlist.not_checked')}</p>
      {cur.tmdb_id !== null && <button type="button" className="secondary small" disabled={busy} onClick={() => void refresh()}>{t('watchlist.refresh')}</button>}

      {error && <p className="error">{error}</p>}
      <div className="actions">
        <button type="button" disabled={busy} onClick={() => void save()}>{t('watchlist.save')}</button>
        <button type="button" className="secondary" onClick={closeDialog}>{t('watchlist.close')}</button>
        <button type="button" className="danger" disabled={busy} onClick={() => void remove()}>{t('watchlist.delete')}</button>
      </div>
    </div>
  );
}

function SearchSheet({ onChanged }: { onChanged: () => void }) {
  const t = useT();
  const { closeDialog, toast } = useApp();
  const [q, setQ] = useState('');
  const [results, setResults] = useState<TmdbSearchResult[] | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [searching, setSearching] = useState(false);
  const [name, setName] = useState('');
  const [media, setMedia] = useState<'movie' | 'tv'>('movie');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const term = q.trim();
    if (term.length < 2) { setResults(null); setMessage(null); return; }
    let live = true;
    const timer = setTimeout(async () => {
      setSearching(true);
      try {
        const r = await get<{ results: TmdbSearchResult[] }>(`/api/watchlist/search?q=${encodeURIComponent(term)}`);
        if (!live) return;
        setResults(r.results);
        setMessage(null);
        setUnavailable(false);
      } catch (e) {
        if (!live) return;
        setResults(null);
        setMessage(e instanceof Error ? e.message : t('watchlist.search.unavailable'));
        setUnavailable(true);
        setName((n) => n || term);
      } finally {
        if (live) setSearching(false);
      }
    }, 400);
    return () => { live = false; clearTimeout(timer); };
  }, [q, t]);

  const add = async (body: Record<string, string | number>): Promise<void> => {
    setError(null);
    try {
      await post('/api/watchlist', body);
      toast(t('watchlist.added'));
      onChanged();
      closeDialog();
    } catch (e) {
      setError(e instanceof Error ? e.message : t('watchlist.add_failed'));
    }
  };

  return (
    <div className="dialog-body">
      <h2>{t('watchlist.search.heading')}</h2>
      <label className="field"><span>{t('watchlist.search.label')}</span>
        <input autoFocus value={q} placeholder={t('watchlist.search.placeholder')} maxLength={100} onChange={(e) => setQ(e.target.value)} />
      </label>
      {searching && <p className="muted">{t('watchlist.searching')}</p>}
      {message && <p className="error">{message}</p>}
      {results && !results.length && !searching && <p className="muted">{t('watchlist.no_results')}</p>}
      {results && results.length > 0 && (
        <Group>
          {results.map((r) => (
            <Row key={`${r.media}-${r.tmdb_id}`} lead={<Poster path={r.poster_path} size="w185" width={40} title={r.title} />}
              title={r.title} sub={meta(r, t)}
              onClick={() => void add({ tmdb_id: r.tmdb_id, media: r.media })} />
          ))}
        </Group>
      )}
      {error && <p className="error">{error}</p>}

      {(unavailable || (results && !results.length && !searching)) && (
        <form onSubmit={(e) => { e.preventDefault(); if (name.trim()) void add({ title: name.trim(), media }); }} style={{ padding: 0 }}>
          <h3 style={{ margin: '12px 0 4px', fontSize: 16 }}>{t('watchlist.add_by_name')}</h3>
          <label className="field"><span>{t('watchlist.name')}</span><input value={name} maxLength={200} onChange={(e) => setName(e.target.value)} /></label>
          <label className="field"><span>{t('watchlist.type')}</span>
            <select value={media} onChange={(e) => setMedia(e.target.value as 'movie' | 'tv')}>
              <option value="movie">{t('watchlist.media.movie')}</option>
              <option value="tv">{t('watchlist.media.tv')}</option>
            </select>
          </label>
          <button type="submit" disabled={!name.trim()}>{t('watchlist.add_by_name')}</button>
        </form>
      )}
      <div className="actions"><button type="button" className="secondary" onClick={closeDialog}>{t('watchlist.close')}</button></div>
    </div>
  );
}

export default function WatchlistPage() {
  const t = useT();
  const { showDialog } = useApp();
  const [tab, setTab] = useState<Tab>('want');
  const wide = useWide();
  const tabs = TAB_VALUES.map((v) => ({ value: v, label: t(`watchlist.tab.${v}`) }));
  const { data, error, reload } = useLoad(async () => {
    const items = (await get<{ items: WatchItem[] }>(`/api/watchlist?status=${tab}`)).items;
    // Dropped titles live at the end of Watched, so they can be reopened or deleted.
    if (tab !== 'watched') return items;
    return [...items, ...(await get<{ items: WatchItem[] }>('/api/watchlist?status=dropped')).items];
  }, [tab]);

  const header = (
    <PageHeader title={t('watchlist.title')} action={<button className="ghost" aria-label={t('watchlist.add_title')} onClick={() => showDialog(<SearchSheet onChanged={reload} />)}>+</button>} />
  );
  const open = (i: WatchItem): void => showDialog(<DetailSheet item={i} onChanged={reload} />);

  let body;
  if (error) body = <ErrorCard error={error} retry={reload} />;
  else if (!data) body = <Loading />;
  else if (!data.length) body = <Empty>{t(`watchlist.empty.${tab}`)}</Empty>;
  else if (wide) {
    body = (
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))', gap: 16, marginBottom: 16 }}>
        {data.map((i) => (
          <button key={i.id} type="button" className="ghost" onClick={() => open(i)} style={{ textAlign: 'left', padding: 0, display: 'block' }}>
            <Poster path={i.poster_path} size="w342" width={150} title={i.title} />
            <div style={{ color: 'var(--text)', fontWeight: 600, marginTop: 6 }}>{i.title}</div>
            <div className="muted" style={{ fontSize: 13 }}>{meta(i, t)} {i.status === 'dropped' && <Chip tone="muted">{t('watchlist.status.dropped')}</Chip>}</div>
          </button>
        ))}
      </div>
    );
  } else {
    body = (
      <Group>
        {data.map((i) => (
          <Row key={i.id} lead={<Poster path={i.poster_path} size="w185" width={46} title={i.title} />} title={i.title}
            sub={[meta(i, t), i.providers.slice(0, 3).map((p) => p.name).join(', ')].filter(Boolean).join(' · ')}
            value={i.status === 'dropped' ? <Chip tone="muted">{t('watchlist.status.dropped')}</Chip> : i.rating ? '★'.repeat(i.rating) : undefined} onClick={() => open(i)} />
        ))}
      </Group>
    );
  }

  return (
    <>
      {header}
      <Segmented options={tabs} value={tab} onChange={setTab} />
      {body}
      <p className="muted" style={{ fontSize: 12, textAlign: 'center', margin: '16px 8px' }}>
        {/* i18n-ignore-next-line */}
        This product uses the TMDB API but is not endorsed or certified by TMDB.<br />
        {/* i18n-ignore */}Streaming data by JustWatch
      </p>
    </>
  );
}
