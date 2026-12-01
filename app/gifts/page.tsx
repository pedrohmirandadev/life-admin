'use client';

import Link from 'next/link';
import { get, post } from '../../lib/api';
import type { PersonWithNext } from '../../shared/types';
import { useApp, useT } from '../../components/app-context';
import { str } from '../../components/FormDialog';
import { Empty, ErrorCard, Loading, PageHeader, QuickGift, useLoad } from '../../components/ui';

export default function GiftsPage() {
  const { openForm, toast } = useApp();
  const t = useT();
  const { data, error, reload } = useLoad(async () => (await get<{ people: PersonWithNext[] }>('/api/people')).people);

  const addPerson = (): void => openForm({
    title: t('gifts.add_person'),
    fields: [
      { name: 'name', label: t('gifts.field_name'), required: true, max: 80 },
      { name: 'relationship', label: t('gifts.field_relationship'), max: 60, placeholder: t('gifts.relationship_placeholder') },
      { name: 'pet', label: t('gifts.is_pet'), type: 'checkbox', value: false },
      { name: 'species', label: t('gifts.species'), type: 'select', value: 'dog', options: [
        { value: 'dog', label: t('gifts.species_dog') }, { value: 'cat', label: t('gifts.species_cat') },
        { value: 'other', label: t('gifts.species_other') }] },
      { name: 'bday', label: t('gifts.field_birthday'), type: 'date' },
    ],
    onSubmit: async (v) => {
      const { person } = await post<{ person: { id: string } }>('/api/people', {
        name: str(v.name), relationship: str(v.relationship) || null,
        ...(v.pet ? { kind: 'pet', species: str(v.species) || null } : {}),
      });
      if (str(v.bday)) {
        const [y, m, d] = str(v.bday).split('-').map(Number);
        await post(`/api/people/${person.id}/occasions`, { type: 'birthday', month: m, day: d, year: y });
      }
      toast(t('gifts.saved'));
      reload();
    },
  });

  const header = <PageHeader title={t('gifts.title')} action={<button className="ghost" onClick={addPerson}>{t('gifts.add_person_short')}</button>} />;
  if (error) return <>{header}<ErrorCard error={error} retry={reload} /></>;
  if (!data) return <>{header}<Loading /></>;

  return (
    <>
      {header}
      <div className="card"><h2>{t('gifts.quick_idea')}</h2><QuickGift onSaved={reload} /></div>
      <div className="card">
        {data.length ? (
          <ul className="list">
            {data.map((p) => (
              <li key={p.id}>
                <Link className="item row" href={`/gifts/person?id=${encodeURIComponent(p.id)}`}>
                  <div>
                    <div className="title">{p.kind === 'pet' && <span title={t('gifts.pet_badge')} role="img" aria-label={t('gifts.pet_badge')}>🐾 </span>}{p.name}</div>
                    <div className="sub">
                      {p.next
                        ? `${p.next.type === 'birthday' ? t('gifts.birthday') : p.next.label || t(`gifts.kind_${p.next.type}`)} ${p.next.days_until === 0 ? t('gifts.today') : t('gifts.in_days', { count: p.next.days_until ?? 0 })}`
                        : t('gifts.no_dates')}
                    </div>
                  </div>
                  <span className="chip muted">{t('gifts.ideas', { count: p.ideas_count })}</span>
                </Link>
              </li>
            ))}
          </ul>
        ) : <Empty>{t('gifts.empty_people')}</Empty>}
        <button className="secondary full" onClick={addPerson}>{t('gifts.add_person')}</button>
      </div>
    </>
  );
}
