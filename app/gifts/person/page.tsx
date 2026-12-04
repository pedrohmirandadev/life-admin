'use client';

import { Suspense, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { del, get, post, put } from '../../../lib/api';
import { fmtDate } from '../../../lib/format';
import { parseMoney } from '../../../lib/money';
import type { GiftIdea, PersonWithNext } from '../../../shared/types';
import { useApp, useT } from '../../../components/app-context';
import { str } from '../../../components/FormDialog';
import { AddRow, Empty, ErrorCard, Group, Loading, PageHeader, Row, Section, useLoad, useMoney, whenFromNow } from '../../../components/ui';

function Person() {
  const id = useSearchParams()?.get('id') ?? '';
  const router = useRouter();
  const { openForm, toast, confirm, today } = useApp();
  const t = useT();
  const m = useMoney();
  const [ideaText, setIdeaText] = useState('');
  const { data, error, reload } = useLoad(async () => {
    const [{ people }, { ideas }] = await Promise.all([
      get<{ people: PersonWithNext[] }>('/api/people'),
      get<{ ideas: GiftIdea[] }>(`/api/gifts/ideas?person_id=${encodeURIComponent(id)}`),
    ]);
    return { person: people.find((x) => x.id === id) ?? null, ideas };
  }, [id]);

  if (error) return <><PageHeader title={t('gifts.person')} /><ErrorCard error={error} retry={reload} /></>;
  if (!data) return <><PageHeader title={t('gifts.person')} /><Loading /></>;
  const p = data.person;
  if (!p) return <><PageHeader title={t('gifts.person')} /><Empty>{t('gifts.not_found')}</Empty></>;

  const addOccasion = (): void => openForm({
    title: t('gifts.add_date_for', { name: p.name }),
    fields: [
      { name: 'type', label: t('gifts.kind'), type: 'select', value: 'birthday', options: [
        { value: 'birthday', label: t('gifts.kind_birthday') }, { value: 'anniversary', label: t('gifts.kind_anniversary') },
        { value: 'holiday', label: t('gifts.kind_holiday') }, { value: 'custom', label: t('gifts.kind_custom') }] },
      { name: 'label', label: t('gifts.label_other'), max: 80 },
      { name: 'date', label: t('gifts.field_date'), type: 'date', required: true, hint: t('gifts.date_hint') },
      { name: 'lead', label: t('gifts.lead_label'), type: 'number', value: 14, min: 0, maxValue: 90 },
    ],
    onSubmit: async (v) => {
      const [y, mo, d] = str(v.date).split('-').map(Number);
      await post(`/api/people/${p.id}/occasions`, {
        type: str(v.type), label: str(v.label) || null, month: mo, day: d, year: v.type === 'birthday' ? y : null, lead_days: Number(str(v.lead)) || 0,
      });
      toast(t('gifts.saved'));
      reload();
    },
  });

  const editPerson = (): void => openForm({
    title: t('gifts.edit'),
    fields: [
      { name: 'name', label: t('gifts.field_name'), required: true, max: 80, value: p.name },
      { name: 'relationship', label: t('gifts.field_relationship'), max: 60, value: p.relationship ?? '', placeholder: t('gifts.relationship_placeholder') },
      { name: 'pet', label: t('gifts.is_pet'), type: 'checkbox', value: p.kind === 'pet' },
      { name: 'species', label: t('gifts.species'), type: 'select', value: p.species ?? 'dog', options: [
        { value: 'dog', label: t('gifts.species_dog') }, { value: 'cat', label: t('gifts.species_cat') },
        { value: 'other', label: t('gifts.species_other') }] },
    ],
    onSubmit: async (v) => {
      await put(`/api/people/${p.id}`, {
        name: str(v.name), relationship: str(v.relationship) || null,
        kind: v.pet ? 'pet' : 'person', species: v.pet ? str(v.species) || null : null,
      });
      toast(t('gifts.saved'));
      reload();
    },
  });

  const markBought = (i: GiftIdea): void => openForm({
    title: t('gifts.mark_bought'),
    fields: [
      { name: 'paid', label: t('gifts.price_paid'), inputMode: 'decimal', value: i.est_minor ? m.input(i.est_minor) : '' },
      { name: 'record', label: t('gifts.record_expense'), type: 'checkbox', value: true },
    ],
    onSubmit: async (v) => {
      const paid = str(v.paid);
      await put(`/api/gifts/ideas/${i.id}`, { status: 'bought', record_expense: !!v.record && !!paid, ...(paid ? { paid_minor: parseMoney(paid) } : {}) });
      toast(t('gifts.marked_bought'));
      reload();
    },
  });

  /** Run a row action; on failure say so instead of failing silently. */
  const act = async (fn: () => Promise<unknown>): Promise<void> => {
    try { await fn(); reload(); } catch (e) { toast(e instanceof Error ? e.message : t('common.could_not_do'), 'bad'); }
  };

  const IDEA_LOOK = {
    idea: { icon: 'gift', color: 'var(--pink)' },
    bought: { icon: 'bag', color: 'var(--orange)' },
    given: { icon: 'check', color: 'var(--green)' },
  } as const;

  return (
    <>
      <PageHeader title={`${p.kind === 'pet' ? '🐾 ' : ''}${p.name}`} subtitle={p.relationship ?? undefined}
        action={<button className="ghost" onClick={editPerson}>{t('gifts.edit')}</button>} />

      <Section title={t('gifts.dates')} />
      <Group>
        {p.occasions.map((o) => (
          <Row key={o.id} icon={o.type === 'birthday' ? 'gift' : 'calendar'} color={o.type === 'birthday' ? 'var(--pink)' : 'var(--red)'}
            title={o.type === 'birthday' ? t('gifts.birthday') : o.label || t(`gifts.kind_${o.type}`)}
            sub={o.next_date ? `${fmtDate(o.next_date, { day: 'numeric', month: 'long' })} · ${whenFromNow(o.next_date, today).toLowerCase()} · ${t('gifts.reminder_days_before', { count: o.lead_days })}` : undefined}
            value={
              <button type="button" className="x-btn" aria-label={t('gifts.delete_date')} onClick={async () => {
                if (await confirm(t('gifts.delete_date_confirm'))) await act(() => del(`/api/occasions/${o.id}`));
              }}>×</button>
            } />
        ))}
        <AddRow label={t('gifts.add_date')} onClick={addOccasion} />
      </Group>

      <Section title={t('gifts.gift_ideas')} />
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
              <input placeholder={t('gifts.new_idea')} aria-label={t('gifts.new_idea')} maxLength={300} value={ideaText} onChange={(e) => setIdeaText(e.target.value)} />
              <button type="submit">{t('gifts.add')}</button>
            </form>
          </div>
        </div>
        {data.ideas.length === 0 && <Empty>{t('gifts.no_ideas')}</Empty>}
        {data.ideas.map((i) => {
          const look = IDEA_LOOK[i.status];
          const status = i.status === 'given' ? (i.given_at ? t('gifts.given_on', { date: fmtDate(i.given_at, { month: 'short', year: 'numeric' }) }) : t('gifts.given'))
            : i.status === 'bought' ? t('gifts.bought') : null;
          return (
            <Row key={i.id} icon={look.icon} color={look.color} title={i.text}
              sub={[i.est_minor ? `~${m.money(i.est_minor)}` : null, status].filter(Boolean).join(' · ') || undefined}
              value={
                <>
                  {i.status === 'idea' && <button type="button" className="small secondary" onClick={() => markBought(i)}>{t('gifts.bought')}</button>}
                  {i.status === 'bought' && <button type="button" className="small secondary" onClick={() => void act(() => put(`/api/gifts/ideas/${i.id}`, { status: 'given' }))}>{t('gifts.given')}</button>}
                  <button type="button" className="x-btn" aria-label={t('gifts.delete_idea', { text: i.text })} onClick={async () => {
                    if (await confirm(t('gifts.delete_idea_confirm'))) await act(() => del(`/api/gifts/ideas/${i.id}`));
                  }}>×</button>
                </>
              } />
          );
        })}
      </Group>

      <Group>
        <button type="button" className="cell destructive-row" onClick={async () => {
          if (!(await confirm(t('gifts.delete_person_confirm', { name: p.name })))) return;
          try { await del(`/api/people/${p.id}`); router.push('/gifts'); } catch (e) { toast(e instanceof Error ? e.message : t('common.could_not_do'), 'bad'); }
        }}>{p.kind === 'pet' ? t('gifts.delete_pet') : t('gifts.delete_person')}</button>
      </Group>
    </>
  );
}

export default function PersonPage() {
  return <Suspense fallback={<Loading />}><Person /></Suspense>;
}
