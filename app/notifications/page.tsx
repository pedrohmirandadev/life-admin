'use client';

import { useEffect, useState } from 'react';
import { del, get, post } from '../../lib/api';
import type { PushStatus } from '../../shared/types';
import { useApp } from '../../components/app-context';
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
  const { data, error, reload } = useLoad(() => get<PushStatus>('/api/push'));
  const [env, setEnv] = useState<Env | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => setEnv(detect()), []);

  const header = <PageHeader title="Notifications" subtitle="Alerts on this device" back={{ href: '/more', label: 'More' }} />;
  if (error) return <>{header}<ErrorCard error={error} retry={reload} /></>;
  if (!data || !env) return <>{header}<Loading /></>;

  const needsInstall = env.ios && !env.standalone;

  const turnOn = async (): Promise<void> => {
    if (!data.public_key) return;
    setBusy(true);
    try {
      // Permission must be requested straight from the tap.
      const permission = await Notification.requestPermission();
      if (permission !== 'granted') { toast('Notifications are blocked. Allow them in Settings.'); return; }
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
        label: env.ios ? 'iPhone' : /Mac/.test(navigator.userAgent) ? 'Mac' : 'Computer',
      });
      toast('Notifications are on');
      setEnv(detect());
      reload();
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not turn on notifications');
    } finally { setBusy(false); }
  };

  const remove = async (id: string, label: string | null): Promise<void> => {
    if (!(await confirm(`Remove ${label || 'this device'}?`))) return;
    await del(`/api/push/devices/${id}`);
    reload();
  };

  const sendTest = async (): Promise<void> => {
    setBusy(true);
    try {
      const r = await post<{ sent: number; failed: number }>('/api/push/test');
      toast(r.sent ? `Sent to ${r.sent} device${r.sent === 1 ? '' : 's'}` : 'No device received it');
      reload();
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not send');
    } finally { setBusy(false); }
  };

  return (
    <>
      {header}
      {!data.configured && (
        <>
          <Section title="Setup needed" />
          <Group>
            <Row title="Push keys are not set on the server" sub="Run node scripts/vapid-keys.ts, then run the wrangler secret put lines it prints (VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT) and deploy." />
          </Group>
        </>
      )}

      {needsInstall && (
        <>
          <Section title="Add to Home Screen first" />
          <Group>
            <Row title="iPhone needs the installed app" sub="Open this site in Safari, tap Share, then Add to Home Screen (iOS 16.4 or later). Open the app from the Home Screen and come back here." />
          </Group>
        </>
      )}

      {!env.supported && !needsInstall && (
        <Group><Row title="This browser cannot receive notifications" sub="Try Safari on iPhone (installed) or a current desktop browser." /></Group>
      )}

      <Section title="This device" />
      <Group>
        <Row
          title="Turn on notifications"
          sub={env.permission === 'denied' ? 'Blocked in the system settings for this app.' : `Permission: ${env.permission}`}
          onClick={data.configured && env.supported && !needsInstall && !busy && env.permission !== 'denied' ? () => { void turnOn(); } : undefined}
        />
      </Group>

      <Section title="Devices" action={data.devices.length ? <button className="ghost" disabled={busy || !data.configured} onClick={() => { void sendTest(); }}>Send a test</button> : undefined} />
      {data.devices.length ? (
        <Group>
          {data.devices.map((d) => (
            <Row
              key={d.id}
              icon="bell"
              title={d.label || 'Device'}
              sub={d.failures ? `${d.failures} recent failure${d.failures === 1 ? '' : 's'}` : d.last_ok_at ? `Last delivered ${d.last_ok_at.slice(0, 10)}` : 'Added'}
              value={<button className="ghost" onClick={() => { void remove(d.id, d.label); }}>Remove</button>}
            />
          ))}
        </Group>
      ) : <Empty>No devices yet.</Empty>}
    </>
  );
}
