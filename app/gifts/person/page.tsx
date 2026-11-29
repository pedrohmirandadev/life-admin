'use client';

import { Suspense, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { del, get, post, put } from '../../../lib/api';
import { fmtDate } from '../../../lib/format';
import { parseMoney } from '../../../lib/money';
import type { GiftIdea, PersonWithNext } from '../../../shared/types';
import { useApp } from '../../../components/app-context';
import { str } from '../../../components/FormDialog';
import { Empty, ErrorCard, Loading, PageHeader, useLoad, useMoney } from '../../../components/ui';

function Person() {
  const id = useSearchParams()?.get('id') ?? '';
  const router = useRouter();
  const { openForm, toast, confirm } = useApp();
  const m = useMoney();
  const [ideaText, setIdeaText] = useState('');
  const { data, error, reload } = useLoad(async () => {
    const [{ people }, { ideas }] = await Promise.all([
      get<{ people: PersonWithNext[] }>('/api/people'),
      get<{ ideas: GiftIdea[] }>(`/api/gifts/ideas?person_id=${encodeURIComponent(id)}`),
    ]);
    return { person: people.find((x) => x.id === id) ?? null, ideas };
  }, [id]);

  if (error) return <><PageHeader title="Person" /><ErrorCard error={error} retry={reload} /></>;
  if (!data) return <><PageHeader title="Person" /><Loading /></>;
  const p = data.person;
  if (!p) return <><PageHeader title="Person" /><Empty>Person not found.</Empty></>;

  const addOccasion = (): void => openForm({
    title: `Add a date for ${p.name}`,
    fields: [
      { name: 'type', label: 'Kind', type: 'select', value: 'birthday', options: [
        { value: 'birthday', label: 'Birthday' }, { value: 'anniversary', label: 'Anniversary' },
        { value: 'holiday', label: 'Holiday (e.g. Christmas)' }, { value: 'custom', label: 'Other' }] },
      { name: 'label', label: 'Name (for holiday / other)', max: 80 },
      { name: 'date', label: 'Date', type: 'date', required: true, hint: 'The year only matters for birthdays (to know the age).' },
      { name: 'lead', label: 'Remind me to buy a gift … days before', type: 'number', value: 14, min: 0, maxValue: 90 },
    ],
    onSubmit: async (v) => {
      const [y, mo, d] = str(v.date).split('-').map(Number);
      await post(`/api/people/${p.id}/occasions`, {
        type: str(v.type), label: str(v.label) || null, month: mo, day: d, year: v.type === 'birthday' ? y : null, lead_days: Number(str(v.lead)) || 0,
      });
      toast('Saved');
      reload();
    },
  });

  const markBought = (i: GiftIdea): void => openForm({
    title: 'Mark as bought',
    fields: [
      { name: 'paid', label: 'Price paid', inputMode: 'decimal', value: i.est_minor ? m.input(i.est_minor) : '' },
      { name: 'record', label: 'Add to this month’s expenses (Gifts)', type: 'checkbox', value: true },
    ],
    onSubmit: async (v) => {
      const paid = str(v.paid);
      await put(`/api/gifts/ideas/${i.id}`, { status: 'bought', record_expense: !!v.record && !!paid, ...(paid ? { paid_minor: parseMoney(paid) } : {}) });
      toast('Marked as bought');
      reload();
    },
  });

  return (
    <>
      <PageHeader title={p.name} />
      <div className="card">
        <h2>Dates</h2>
        {p.occasions.length ? (
          <ul className="list">
            {p.occasions.map((o) => (
              <li key={o.id} className="row">
                <div>
                  <div className="title">{o.type === 'birthday' ? 'Birthday' : o.label || o.type}</div>
                  <div className="sub">{o.next_date ? `${fmtDate(o.next_date, { day: 'numeric', month: 'long' })} · in ${o.days_until} days` : ''} · reminder {o.lead_days} days before</div>
                </div>
                <button className="danger" aria-label="Delete" onClick={async () => {
                  if (await confirm('Delete this date?')) { await del(`/api/occasions/${o.id}`); reload(); }
                }}>×</button>
              </li>
            ))}
          </ul>
        ) : <Empty>No dates yet.</Empty>}
        <button className="secondary full" onClick={addOccasion}>Add date</button>
      </div>

      <div className="card">
        <h2>Gift ideas</h2>
        <form className="inline-form" onSubmit={async (e) => {
          e.preventDefault();
          if (!ideaText.trim()) return;
          const r = await post<{ warning: string | null }>('/api/gifts/ideas', { person_id: p.id, text: ideaText });
          if (r.warning) toast(r.warning, 'bad');
          setIdeaText('');
          reload();
        }}>
          <input placeholder="New idea" maxLength={300} value={ideaText} onChange={(e) => setIdeaText(e.target.value)} />
          <button type="submit">Add</button>
        </form>
        {data.ideas.length ? (
          <ul className="list">
            {data.ideas.map((i) => (
              <li key={i.id} className="row">
                <div>
                  <div className="title">{i.text}</div>
                  <div className="sub">{[i.est_minor ? `~${m.money(i.est_minor)}` : null, i.status !== 'idea' ? i.status : null].filter(Boolean).join(' · ')}</div>
                </div>
                <div className="row">
                  {i.status === 'idea' && <button className="ghost" onClick={() => markBought(i)}>Bought</button>}
                  {i.status === 'bought' && <button className="ghost" onClick={async () => { await put(`/api/gifts/ideas/${i.id}`, { status: 'given' }); reload(); }}>Given</button>}
                  {i.status === 'given' && <span className="chip muted">Given {i.given_at ? fmtDate(i.given_at, { month: 'short', year: 'numeric' }) : ''}</span>}
                  <button className="danger" aria-label="Delete" onClick={async () => { await del(`/api/gifts/ideas/${i.id}`); reload(); }}>×</button>
                </div>
              </li>
            ))}
          </ul>
        ) : <Empty>No ideas yet.</Empty>}
      </div>

      <div className="actions">
        <button className="danger" onClick={async () => {
          if (await confirm(`Delete ${p.name}, their dates and gift ideas?`)) { await del(`/api/people/${p.id}`); router.push('/gifts'); }
        }}>Delete person</button>
      </div>
    </>
  );
}

export default function PersonPage() {
  return <Suspense fallback={<Loading />}><Person /></Suspense>;
}
