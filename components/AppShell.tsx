'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { get, post, setUnauthorizedHandler } from '../lib/api';
import { todayIn } from '../lib/format';
import type { Settings } from '../shared/types';
import { AppContext, type AppApi, type ConfirmOptions } from './app-context';
import { FormDialog, type FormSpec } from './FormDialog';
import { Icon, type IconName } from './ui';

const VAULT_LOCK_MS = 2 * 60 * 1000;

interface NavItem { href: string; label: string; icon: IconName; color: string }

/** Everything reachable from the sidebar (wide screens) and from Home/More (phone). */
export const NAV_MAIN: NavItem[] = [
  { href: '/', label: 'Home', icon: 'home', color: 'var(--blue)' },
  { href: '/money', label: 'Money', icon: 'money', color: 'var(--green)' },
  { href: '/house', label: 'House', icon: 'house', color: 'var(--orange)' },
  { href: '/vault', label: 'Vault', icon: 'vault', color: 'var(--indigo)' },
  { href: '/gifts', label: 'Gifts', icon: 'gift', color: 'var(--pink)' },
  { href: '/reminders', label: 'Reminders', icon: 'bell', color: 'var(--red)' },
];
export const NAV_EXTRA: NavItem[] = [
  { href: '/calendar', label: 'Apple Calendar', icon: 'calendar', color: 'var(--gray)' },
  { href: '/notifications', label: 'Notifications', icon: 'bell', color: 'var(--red)' },
  { href: '/shortcuts', label: 'Siri & Shortcuts', icon: 'mic', color: 'var(--purple)' },
  { href: '/settings', label: 'Settings', icon: 'gear', color: 'var(--gray)' },
];

/** Phone tab bar. "More" covers every section without a tab of its own. */
const TABS: { href: string; label: string; icon: IconName }[] = [
  { href: '/', label: 'Home', icon: 'home' },
  { href: '/money', label: 'Money', icon: 'money' },
  { href: '/house', label: 'House', icon: 'house' },
  { href: '/vault', label: 'Vault', icon: 'vault' },
  { href: '/more', label: 'More', icon: 'more' },
];

const isActive = (href: string, path: string): boolean => (href === '/' ? path === '/' : path === href || path.startsWith(`${href}/`));
const tabActive = (href: string, path: string): boolean => {
  if (href === '/more') return !TABS.some((t) => t.href !== '/more' && isActive(t.href, path));
  return isActive(href, path);
};

type AuthState = 'loading' | 'out' | 'in' | 'error';

function Login({ onDone }: { onDone: () => void }) {
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  async function submit(e: FormEvent<HTMLFormElement>): Promise<void> {
    e.preventDefault();
    setError(null);
    try {
      await post('/api/login', { password });
      onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not log in');
    }
  }
  return (
    <div className="login">
      <img src="/icons/icon-192.png" alt="" />
      <h2>Life Admin</h2>
      <p className="muted small">Your money, house plan, documents, reminders and gifts, in one private place.</p>
      <form className="card" onSubmit={submit}>
        <label className="field">
          <span>Password</span>
          <input type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
        </label>
        {error && <p className="error">{error}</p>}
        <button type="submit" className="full">Log in</button>
      </form>
    </div>
  );
}

export function AppShell({ children }: { children: ReactNode }) {
  const pathname = usePathname() ?? '/';
  const [auth, setAuth] = useState<AuthState>('loading');
  const [settings, setSettings] = useState<Settings | null>(null);
  const [fatal, setFatal] = useState<string | null>(null);
  const [toastMsg, setToastMsg] = useState<{ text: string; kind: string } | null>(null);
  const [dialog, setDialog] = useState<ReactNode>(null);
  const [vaultKey, setVaultKeyState] = useState<CryptoKey | null>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const confirmResolver = useRef<((v: boolean) => void) | null>(null);
  const lockTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const boot = useCallback(async (): Promise<void> => {
    try {
      const s = await get<{ authenticated: boolean }>('/api/session');
      if (!s.authenticated) { setAuth('out'); return; }
      setSettings((await get<{ settings: Settings }>('/api/settings')).settings);
      setAuth('in');
    } catch (err) {
      setFatal(err instanceof Error ? err.message : 'Could not reach the server');
      setAuth('error');
    }
  }, []);

  useEffect(() => {
    setUnauthorizedHandler(() => setAuth('out'));
    void boot();
  }, [boot]);

  // Dialog element follows the `dialog` state.
  useEffect(() => {
    const el = dialogRef.current;
    if (!el) return;
    if (dialog && !el.open) el.showModal();
    if (!dialog && el.open) el.close();
  }, [dialog]);

  const closeDialog = useCallback((): void => {
    setDialog(null);
    if (confirmResolver.current) { confirmResolver.current(false); confirmResolver.current = null; }
  }, []);

  // Vault auto-lock: after 2 minutes without a tap, or as soon as the app is hidden.
  const setVaultKey = useCallback((k: CryptoKey | null): void => {
    setVaultKeyState(k);
    if (lockTimer.current) clearTimeout(lockTimer.current);
    if (k) lockTimer.current = setTimeout(() => setVaultKeyState(null), VAULT_LOCK_MS);
  }, []);
  useEffect(() => {
    if (!vaultKey) return;
    const bump = (): void => {
      if (lockTimer.current) clearTimeout(lockTimer.current);
      lockTimer.current = setTimeout(() => setVaultKeyState(null), VAULT_LOCK_MS);
    };
    const hide = (): void => { if (document.hidden) setVaultKeyState(null); };
    document.addEventListener('pointerdown', bump, { passive: true });
    document.addEventListener('keydown', bump);
    document.addEventListener('visibilitychange', hide);
    return () => {
      document.removeEventListener('pointerdown', bump);
      document.removeEventListener('keydown', bump);
      document.removeEventListener('visibilitychange', hide);
    };
  }, [vaultKey]);

  useEffect(() => {
    if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('/sw.js').catch(() => {});
  }, []);

  const api = useMemo<AppApi | null>(() => {
    if (!settings) return null;
    return {
      settings,
      setSettings,
      today: todayIn(settings.timezone),
      toast: (text, kind = '') => {
        setToastMsg({ text, kind });
        if (toastTimer.current) clearTimeout(toastTimer.current);
        toastTimer.current = setTimeout(() => setToastMsg(null), 2800);
      },
      openForm: (spec: FormSpec) => setDialog(<FormDialog key={Math.random()} spec={spec} onClose={() => setDialog(null)} />),
      confirm: (message: string, { confirmLabel = 'Delete', danger = true }: ConfirmOptions = {}) => new Promise<boolean>((resolve) => {
        confirmResolver.current = resolve;
        const done = (v: boolean): void => { confirmResolver.current = null; setDialog(null); resolve(v); };
        setDialog(
          <div className="dialog-body">
            <p>{message}</p>
            <div className="actions">
              <button className={danger ? 'danger' : ''} onClick={() => done(true)}>{confirmLabel}</button>
              <button className="secondary" onClick={() => done(false)}>Cancel</button>
            </div>
          </div>,
        );
      }),
      showDialog: (content) => setDialog(content),
      closeDialog,
      vaultKey,
      setVaultKey,
      logout: async () => {
        await post('/api/logout');
        setVaultKey(null);
        setAuth('out');
      },
    };
  }, [settings, vaultKey, closeDialog, setVaultKey]);

  let body: ReactNode;
  if (auth === 'loading') body = <p className="muted center pad">Loading…</p>;
  else if (auth === 'error') body = <div className="card"><p className="error">{fatal}</p><button onClick={() => void boot()}>Try again</button></div>;
  else if (auth === 'out') body = <Login onDone={() => { setAuth('loading'); void boot(); }} />;
  else body = api ? children : null;

  const tree = (
    <>
      <main>{body}</main>
      {auth === 'in' && (
        <>
          <aside className="sidebar" aria-label="Sections">
            <div className="brand"><img src="/icons/icon-192.png" alt="" />Life Admin</div>
            {[NAV_MAIN, NAV_EXTRA].map((items, i) => (
              <nav key={i}>
                {items.map((n) => (
                  <Link key={n.href} href={n.href} className={isActive(n.href, pathname) ? 'active' : ''} aria-current={isActive(n.href, pathname) ? 'page' : undefined}>
                    <span className="sq" style={{ background: n.color }}><Icon name={n.icon} /></span>{n.label}
                  </Link>
                ))}
              </nav>
            ))}
            <div className="sidebar-foot">
              <span>{vaultKey ? 'Vault unlocked' : 'Vault locked'}</span>
              <button className="ghost" onClick={() => void api?.logout()}>Log out</button>
            </div>
          </aside>
          <nav className="tabbar" aria-label="Tabs">
            {TABS.map((t) => (
              <Link key={t.href} href={t.href} className={tabActive(t.href, pathname) ? 'active' : ''} aria-current={tabActive(t.href, pathname) ? 'page' : undefined}>
                <Icon name={t.icon} />{t.label}
              </Link>
            ))}
          </nav>
        </>
      )}
      {toastMsg && <div className={`toast ${toastMsg.kind}`} role="status">{toastMsg.text}</div>}
      <dialog ref={dialogRef} onClose={closeDialog} onCancel={closeDialog}>
        {dialog}
      </dialog>
    </>
  );
  return api ? <AppContext.Provider value={api}>{tree}</AppContext.Provider> : tree;
}
