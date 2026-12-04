'use client';

import { get, post } from '../../lib/api';
import { fmtDate } from '../../lib/format';
import type { PersonWithNext } from '../../shared/types';
import { useApp, useT } from '../../components/app-context';
import { str } from '../../components/FormDialog';
import {
  AddRow, Avatar, Chip, Empty, ErrorCard, Group, Loading, PageHeader, QuickGift, Row, Section, useLoad, whenFromNow,
} from '../../components/ui';

export default function GiftsPage() {
  const { openForm, toast, today } = useApp();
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

  const occasionName = (p: PersonWithNext): string =>
    !p.next ? '' : p.next.type === 'birthday' ? t('gifts.birthday') : p.next.label || t(`gifts.kind_${p.next.type}`);

  return (
    <>
      {header}
      <div className="card">
        <p className="muted small" style={{ margin: '0 0 10px' }}>{t('gifts.quick_hint')}</p>
        <QuickGift onSaved={reload} />
      </div>
      <Section title={t('gifts.people')} />
      <Group>
        {data.length === 0 && <Empty>{t('gifts.empty_people')}</Empty>}
        {data.map((p) => (
          <Row key={p.id} lead={<Avatar name={p.name} />} href={`/gifts/person?id=${encodeURIComponent(p.id)}`}
            title={<>{p.kind === 'pet' && <span title={t('gifts.pet_badge')} role="img" aria-label={t('gifts.pet_badge')}>🐾 </span>}{p.name}</>}
            sub={!p.next?.next_date ? t('gifts.no_dates')
              : (p.next.days_until ?? 0) < 14 ? `${occasionName(p)} ${whenFromNow(p.next.next_date, today).toLowerCase()}`
                : t('gifts.on_date', { occasion: occasionName(p), date: fmtDate(p.next.next_date, { day: 'numeric', month: 'long' }) })}
            value={p.ideas_count ? <Chip tone="muted">{t('gifts.ideas', { count: p.ideas_count })}</Chip> : undefined} />
        ))}
        <AddRow label={t('gifts.add_person')} onClick={addPerson} />
      </Group>
    </>
  );
}
