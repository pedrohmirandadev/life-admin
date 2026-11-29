'use client';

import Link from 'next/link';
import { useApp } from '../../components/app-context';
import { PageHeader } from '../../components/ui';

const LINKS = [
  { href: '/reminders', title: 'Reminders', sub: 'Your own reminders and everything coming up' },
  { href: '/calendar', title: 'Apple Calendar', sub: 'Show bills, expiries, birthdays and deposits in Calendar' },
  { href: '/settings', title: 'Settings', sub: 'Currency, income, time zone, privacy' },
];

export default function MorePage() {
  const { logout } = useApp();
  return (
    <>
      <PageHeader title="More" />
      <div className="card">
        <ul className="list">
          {LINKS.map((l) => (
            <li key={l.href}><Link className="item" href={l.href}><div className="title">{l.title}</div><div className="sub">{l.sub}</div></Link></li>
          ))}
        </ul>
      </div>
      <button className="secondary full" onClick={() => void logout()}>Log out</button>
    </>
  );
}
