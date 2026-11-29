'use client';

import { useApp } from '../../components/app-context';
import { NAV_EXTRA, NAV_MAIN } from '../../components/AppShell';
import { Group, PageHeader, Row } from '../../components/ui';

const ON_TABS = new Set(['/', '/money', '/house', '/vault']);

export default function MorePage() {
  const { logout } = useApp();
  return (
    <>
      <PageHeader title="More" />
      <Group>
        {NAV_MAIN.filter((n) => !ON_TABS.has(n.href)).map((n) => <Row key={n.href} href={n.href} icon={n.icon} color={n.color} title={n.label} />)}
      </Group>
      <Group>
        {NAV_EXTRA.map((n) => <Row key={n.href} href={n.href} icon={n.icon} color={n.color} title={n.label} />)}
      </Group>
      <button className="secondary full" onClick={() => void logout()}>Log out</button>
    </>
  );
}
