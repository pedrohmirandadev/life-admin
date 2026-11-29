'use client';

import Link from 'next/link';
import { get, post } from '../../lib/api';
import type { PersonWithNext } from '../../shared/types';
import { useApp } from '../../components/app-context';
import { str } from '../../components/FormDialog';
import { Empty, ErrorCard, Loading, PageHeader, QuickGift, useLoad } from '../../components/ui';

export default function GiftsPage() {
  const { openForm, toast } = useApp();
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

  const header = <PageHeader title="Gifts" action={<button className="ghost" onClick={addPerson}>+ Person</button>} />;
  if (error) return <>{header}<ErrorCard error={error} retry={reload} /></>;
  if (!data) return <>{header}<Loading /></>;

  return (
    <>
      {header}
      <div className="card"><h2>Quick idea</h2><QuickGift onSaved={reload} /></div>
      <div className="card">
        {data.length ? (
          <ul className="list">
            {data.map((p) => (
              <li key={p.id}>
                <Link className="item row" href={`/gifts/person?id=${encodeURIComponent(p.id)}`}>
                  <div>
                    <div className="title">{p.name}</div>
                    <div className="sub">
                      {p.next
                        ? `${p.next.type === 'birthday' ? 'Birthday' : p.next.label || p.next.type} ${p.next.days_until === 0 ? 'today' : `in ${p.next.days_until} days`}`
                        : 'No dates yet'}
                    </div>
                  </div>
                  <span className="chip muted">{p.ideas_count} idea{p.ideas_count === 1 ? '' : 's'}</span>
                </Link>
              </li>
            ))}
          </ul>
        ) : <Empty>Add the people you buy gifts for and their birthdays.</Empty>}
        <button className="secondary full" onClick={addPerson}>Add person</button>
      </div>
    </>
  );
}
