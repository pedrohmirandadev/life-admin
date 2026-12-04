'use client';

import { Suspense, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { del, get, post, put } from '../../../lib/api';
import { fmtDate } from '../../../lib/format';
import { parseMoney } from '../../../lib/money';
import type { GiftIdea, PersonWithNext } from '../../../shared/types';
import { useApp } from '../../../components/app-context';
import { str } from '../../../components/FormDialog';
import { AddRow, Empty, ErrorCard, Group, Loading, PageHeader, Row, Section, useLoad, useMoney, whenFromNow } from '../../../components/ui';

function Person() {
  const id = useSearchParams()?.get('id') ?? '';
  const router = useRouter();
  const { openForm, toast, confirm, today } = useApp();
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

  /** Run a row action; on failure say so instead of failing silently. */
  const act = async (fn: () => Promise<unknown>): Promise<void> => {
    try { await fn(); reload(); } catch (e) { toast(e instanceof Error ? e.message : 'Could not do that', 'bad'); }
  };

  const IDEA_LOOK = {
    idea: { icon: 'gift', color: 'var(--pink)' },
    bought: { icon: 'bag', color: 'var(--orange)' },
    given: { icon: 'check', color: 'var(--green)' },
  } as const;

  return (
    <>
      <PageHeader title={p.name} subtitle={p.relationship ?? undefined} />

      <Section title="Dates" />
      <Group>
        {p.occasions.map((o) => (
          <Row key={o.id} icon={o.type === 'birthday' ? 'gift' : 'calendar'} color={o.type === 'birthday' ? 'var(--pink)' : 'var(--red)'}
            title={o.type === 'birthday' ? 'Birthday' : o.label || o.type}
            sub={o.next_date ? `${fmtDate(o.next_date, { day: 'numeric', month: 'long' })} · ${whenFromNow(o.next_date, today).toLowerCase()} · reminder ${o.lead_days} days before` : undefined}
            value={
              <button type="button" className="x-btn" aria-label="Delete this date" onClick={async () => {
                if (await confirm('Delete this date?')) await act(() => del(`/api/occasions/${o.id}`));
              }}>×</button>
            } />
        ))}
        <AddRow label="Add date" onClick={addOccasion} />
      </Group>

      <Section title="Gift ideas" />
      <Group>
        <div className="cell">
          <div className="cell-body">
            <form className="inline-form" style={{ flex: 1 }} onSubmit={async (e) => {
              e.preventDefault();
              if (!ideaText.trim()) return;
              await act(async () => {
                const r = await post<{ warning: string | null }>('/api/gifts/ideas', { person_id: p.id, text: ideaText });
                if (r.warning) toast(r.warning, 'bad');
                setIdeaText('');
              });
            }}>
              <input placeholder="New idea" aria-label="New gift idea" maxLength={300} value={ideaText} onChange={(e) => setIdeaText(e.target.value)} />
              <button type="submit">Add</button>
            </form>
          </div>
        </div>
        {data.ideas.length === 0 && <Empty>No ideas yet.</Empty>}
        {data.ideas.map((i) => {
          const look = IDEA_LOOK[i.status];
          const status = i.status === 'given' ? `Given${i.given_at ? ` ${fmtDate(i.given_at, { month: 'short', year: 'numeric' })}` : ''}`
            : i.status === 'bought' ? 'Bought' : null;
          return (
            <Row key={i.id} icon={look.icon} color={look.color} title={i.text}
              sub={[i.est_minor ? `About ${m.money(i.est_minor)}` : null, status].filter(Boolean).join(' · ') || undefined}
              value={
                <>
                  {i.status === 'idea' && <button type="button" className="small secondary" onClick={() => markBought(i)}>Bought</button>}
                  {i.status === 'bought' && <button type="button" className="small secondary" onClick={() => void act(() => put(`/api/gifts/ideas/${i.id}`, { status: 'given' }))}>Given</button>}
                  <button type="button" className="x-btn" aria-label={`Delete “${i.text}”`} onClick={async () => {
                    if (await confirm('Delete this idea?')) await act(() => del(`/api/gifts/ideas/${i.id}`));
                  }}>×</button>
                </>
              } />
          );
        })}
      </Group>

      <Group>
        <button type="button" className="cell destructive-row" onClick={async () => {
          if (!(await confirm(`Delete ${p.name}, their dates and gift ideas?`))) return;
          try { await del(`/api/people/${p.id}`); router.push('/gifts'); } catch (e) { toast(e instanceof Error ? e.message : 'Could not delete', 'bad'); }
        }}>Delete person</button>
      </Group>
    </>
  );
}

export default function PersonPage() {
  return <Suspense fallback={<Loading />}><Person /></Suspense>;
}
