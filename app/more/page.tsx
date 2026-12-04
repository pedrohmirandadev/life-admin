'use client';

import { useApp, useT } from '../../components/app-context';
import { Group, PageHeader, Row } from '../../components/ui';
import { NAV_EXTRA, NAV_MAIN, ON_TABS } from '../../lib/nav';

export default function MorePage() {
  const { logout } = useApp();
  const t = useT();
  return (
    <>
      <PageHeader title={t('shell.nav.more')} />
      <Group>
        {NAV_MAIN.filter((n) => !ON_TABS.has(n.href)).map((n) => <Row key={n.href} href={n.href} icon={n.icon} color={n.color} title={t(n.labelKey)} />)}
      </Group>
      <Group>
        {NAV_EXTRA.map((n) => <Row key={n.href} href={n.href} icon={n.icon} color={n.color} title={t(n.labelKey)} />)}
      </Group>
      <button className="secondary full" onClick={() => void logout()}>{t('shell.log_out')}</button>
    </>
  );
}
