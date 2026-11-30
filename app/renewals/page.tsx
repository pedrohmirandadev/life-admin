'use client';

import { get } from '../../lib/api';
import { fmtDate } from '../../lib/format';
import type { RenewalRow } from '../../shared/types';
import { useApp } from '../../components/app-context';
import { Chip, Empty, ErrorCard, Group, Loading, MODULE_ICON, PageHeader, Row, useLoad } from '../../components/ui';
import { dueText } from '../upkeep/shared';

/** Where a renewal opens: the vault document or the upkeep item it came from. */
function renewalHref(r: RenewalRow): string | undefined {
  const id = encodeURIComponent(r.sourceRef.entityId);
  if (r.sourceRef.module === 'vault') return `/vault?doc=${id}`;
  if (r.sourceRef.module === 'upkeep') return `/upkeep/item?id=${id}`;
  return undefined;
}

export default function RenewalsPage() {
  const { today } = useApp();
  const { data, error, reload } = useLoad(() => get<{ renewals: RenewalRow[] }>('/api/upkeep/renewals'));

  const header = <PageHeader title="Renewals" subtitle="Documents, insurance, taxes and plans" />;
  if (error) return <>{header}<ErrorCard error={error} retry={reload} /></>;
  if (!data) return <>{header}<Loading /></>;

  // The API sorts by date, so overdue rows (past dates) already come first.
  const rows = [...data.renewals].sort((a, b) => Number(b.overdue) - Number(a.overdue) || a.date.localeCompare(b.date));
  return (
    <>
      {header}
      {rows.length ? (
        <Group>
          {rows.map((r) => {
            const mi = MODULE_ICON[r.module];
            return (
              <Row key={`${r.sourceRef.module}:${r.sourceRef.entityId}:${r.kind}:${r.date}`} icon={mi.icon} color={mi.color}
                title={r.title}
                sub={`${fmtDate(r.date, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })} · ${dueText({ next_due_date: r.date, next_due_km: null, archived_at: null }, today)}`}
                value={r.overdue ? <Chip tone="bad">Overdue</Chip> : undefined}
                valueClass={r.overdue ? 'bad' : ''}
                href={renewalHref(r)} />
            );
          })}
        </Group>
      ) : <Group><Empty>Nothing to renew in the next year.</Empty></Group>}
    </>
  );
}
