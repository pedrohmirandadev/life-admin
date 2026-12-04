'use client';

import { get, post } from '../../lib/api';
import { fmtDate } from '../../lib/format';
import type { PersonWithNext } from '../../shared/types';
import { useApp } from '../../components/app-context';
import { str } from '../../components/FormDialog';
import {
  AddRow, Avatar, Chip, Empty, ErrorCard, Group, Loading, PageHeader, QuickGift, Row, Section, useLoad, whenFromNow,
} from '../../components/ui';

export default function GiftsPage() {
  const { openForm, toast, today } = useApp();
  const { data, error, reload } = useLoad(async () => (await get<{ people: PersonWithNext[] }>('/api/people')).people);

  const addPerson = (): void => openForm({
    title: 'Add person',
    fields: [
      { name: 'name', label: 'Name', required: true, max: 80 },
      { name: 'relationship', label: 'Relationship', max: 60, placeholder: 'Mother, friend, partner…' },
      { name: 'bday', label: 'Birthday (optional)', type: 'date' },
    ],
    onSubmit: async (v) => {
      const { person } = await post<{ person: { id: string } }>('/api/people', { name: str(v.name), relationship: str(v.relationship) || null });
      if (str(v.bday)) {
        const [y, m, d] = str(v.bday).split('-').map(Number);
        await post(`/api/people/${person.id}/occasions`, { type: 'birthday', month: m, day: d, year: y });
      }
      toast('Saved');
      reload();
    },
  });

  const header = <PageHeader title="Gifts" action={<button className="ghost" onClick={addPerson}>Add person</button>} />;
  if (error) return <>{header}<ErrorCard error={error} retry={reload} /></>;
  if (!data) return <>{header}<Loading /></>;

  const occasionName = (p: PersonWithNext): string =>
    !p.next ? '' : p.next.type === 'birthday' ? 'Birthday' : p.next.label || p.next.type[0]!.toUpperCase() + p.next.type.slice(1);

  return (
    <>
      {header}
      <div className="card">
        <p className="muted small" style={{ margin: '0 0 10px' }}>Write “Name: idea” and it’s saved to that person.</p>
        <QuickGift onSaved={reload} />
      </div>
      <Section title="People" />
      <Group>
        {data.length === 0 && <Empty>Add the people you buy gifts for, with their birthdays.</Empty>}
        {data.map((p) => (
          <Row key={p.id} lead={<Avatar name={p.name} />} href={`/gifts/person?id=${encodeURIComponent(p.id)}`} title={p.name}
            sub={!p.next?.next_date ? 'No dates yet'
              : (p.next.days_until ?? 0) < 14 ? `${occasionName(p)} ${whenFromNow(p.next.next_date, today).toLowerCase()}`
                : `${occasionName(p)} on ${fmtDate(p.next.next_date, { day: 'numeric', month: 'long' })}`}
            value={p.ideas_count ? <Chip tone="muted">{p.ideas_count} idea{p.ideas_count === 1 ? '' : 's'}</Chip> : undefined} />
        ))}
        <AddRow label="Add person" onClick={addPerson} />
      </Group>
    </>
  );
}
