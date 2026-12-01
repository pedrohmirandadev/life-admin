'use client';

import { useEffect, useState } from 'react';
import { del, get, post } from '../../lib/api';
import type { PushStatus } from '../../shared/types';
import { useApp, useT } from '../../components/app-context';
import { Empty, ErrorCard, Group, Loading, PageHeader, Row, Section, useLoad } from '../../components/ui';

function urlBase64ToBytes(s: string): Uint8Array<ArrayBuffer> {
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

const bytesToB64u = (buf: ArrayBuffer | null): string =>
  btoa(String.fromCharCode(...new Uint8Array(buf ?? new ArrayBuffer(0)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

interface Env { ios: boolean; standalone: boolean; supported: boolean; permission: NotificationPermission | 'unsupported' }

function detect(): Env {
  const ua = navigator.userAgent;
  const ios = /iPhone|iPad|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const standalone = window.matchMedia('(display-mode: standalone)').matches || (navigator as unknown as { standalone?: boolean }).standalone === true;
  const supported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  return { ios, standalone, supported, permission: 'Notification' in window ? Notification.permission : 'unsupported' };
}

export default function NotificationsPage() {
  const { toast, confirm } = useApp();
  const t = useT();
  const { data, error, reload } = useLoad(() => get<PushStatus>('/api/push'));
  const [env, setEnv] = useState<Env | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => setEnv(detect()), []);

  const header = <PageHeader title={t('reminders.notif_title')} subtitle={t('reminders.notif_subtitle')} back={{ href: '/more', label: t('reminders.notif_back_more') }} />;
  if (error) return <>{header}<ErrorCard error={error} retry={reload} /></>;
  if (!data || !env) return <>{header}<Loading /></>;

  const needsInstall = env.ios && !env.standalone;

  const turnOn = async (): Promise<void> => {
    if (!data.public_key) return;
    setBusy(true);
    try {
      // Permission must be requested straight from the tap.
      const permission = await Notification.requestPermission();
      if (permission !== 'granted') { toast(t('reminders.notif_blocked_toast')); return; }
      const reg = await navigator.serviceWorker.ready;
      const key = urlBase64ToBytes(data.public_key);
      let sub = await reg.pushManager.getSubscription();
      // After a VAPID key change the old subscription is useless (the push service answers 403): replace it.
      const old = sub?.options.applicationServerKey;
      if (sub && (!old || bytesToB64u(old) !== data.public_key)) {
        await sub.unsubscribe();
        sub = null;
      }
      sub = sub ?? await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
      await post('/api/push/subscribe', {
        endpoint: sub.endpoint,
        keys: { p256dh: bytesToB64u(sub.getKey('p256dh')), auth: bytesToB64u(sub.getKey('auth')) },
        label: env.ios ? t('reminders.notif_device_iphone') : /Mac/.test(navigator.userAgent) ? t('reminders.notif_device_mac') : t('reminders.notif_device_computer'),
      });
      toast(t('reminders.notif_on_toast'));
      setEnv(detect());
      reload();
    } catch (e) {
      toast(e instanceof Error ? e.message : t('reminders.notif_enable_failed'));
    } finally { setBusy(false); }
  };

  const remove = async (id: string, label: string | null): Promise<void> => {
    if (!(await confirm(t('reminders.notif_remove_confirm', { name: label || t('reminders.notif_this_device') })))) return;
    await del(`/api/push/devices/${id}`);
    reload();
  };

  const sendTest = async (): Promise<void> => {
    setBusy(true);
    try {
      const r = await post<{ sent: number; failed: number }>('/api/push/test');
      toast(r.sent ? t('reminders.notif_sent', { count: r.sent }) : t('reminders.notif_none_received'));
      reload();
    } catch (e) {
      toast(e instanceof Error ? e.message : t('reminders.notif_send_failed'));
    } finally { setBusy(false); }
  };

  return (
    <>
      {header}
      {!data.configured && (
        <>
          <Section title={t('reminders.notif_setup_needed')} />
          <Group>
            <Row title={t('reminders.notif_keys_missing')} sub={t('reminders.notif_keys_missing_sub')} />
          </Group>
        </>
      )}

      {needsInstall && (
        <>
          <Section title={t('reminders.notif_install_first')} />
          <Group>
            <Row title={t('reminders.notif_install_title')} sub={t('reminders.notif_install_sub')} />
          </Group>
        </>
      )}

      {!env.supported && !needsInstall && (
        <Group><Row title={t('reminders.notif_unsupported')} sub={t('reminders.notif_unsupported_sub')} /></Group>
      )}

      <Section title={t('reminders.notif_this_device_section')} />
      <Group>
        <Row
          title={t('reminders.notif_turn_on')}
          sub={env.permission === 'denied' ? t('reminders.notif_denied_sub') : t('reminders.notif_permission', { state: t(`reminders.notif_perm_${env.permission}`) })}
          onClick={data.configured && env.supported && !needsInstall && !busy && env.permission !== 'denied' ? () => { void turnOn(); } : undefined}
        />
      </Group>

      <Section title={t('reminders.notif_devices')} action={data.devices.length ? <button className="ghost" disabled={busy || !data.configured} onClick={() => { void sendTest(); }}>{t('reminders.notif_send_test')}</button> : undefined} />
      {data.devices.length ? (
        <Group>
          {data.devices.map((d) => (
            <Row
              key={d.id}
              icon="bell"
              title={d.label || t('reminders.notif_device')}
              sub={d.failures ? t('reminders.notif_failures', { count: d.failures }) : d.last_ok_at ? t('reminders.notif_last_delivered', { date: d.last_ok_at.slice(0, 10) }) : t('reminders.notif_added')}
              value={<button className="ghost" onClick={() => { void remove(d.id, d.label); }}>{t('common.remove')}</button>}
            />
          ))}
        </Group>
      ) : <Empty>{t('reminders.notif_no_devices')}</Empty>}
    </>
  );
}
