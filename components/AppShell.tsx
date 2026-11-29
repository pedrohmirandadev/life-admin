'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { get, post, setUnauthorizedHandler } from '../lib/api';
import { todayIn } from '../lib/format';
import type { Settings } from '../shared/types';
import { AppContext, type AppApi, type ConfirmOptions } from './app-context';
import { FormDialog, type FormSpec } from './FormDialog';

const VAULT_LOCK_MS = 2 * 60 * 1000;

const TABS = [
  { href: '/', label: 'Home', icon: '⌂', match: (p: string) => p === '/' },
  { href: '/money', label: 'Money', icon: '◎', match: (p: string) => p.startsWith('/money') },
  { href: '/vault', label: 'Vault', icon: '▣', match: (p: string) => p.startsWith('/vault') },
  { href: '/gifts', label: 'Gifts', icon: '✦', match: (p: string) => p.startsWith('/gifts') },
  { href: '/more', label: 'More', icon: '≡', match: (p: string) => ['/more', '/reminders', '/calendar', '/settings'].some((x) => p.startsWith(x)) },
];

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
    <form className="card login" onSubmit={submit}>
      <h2>Welcome back</h2>
      <p className="muted small">Your money, documents, reminders and gifts — in one private place.</p>
      <label className="field">
        <span>Password</span>
        <input type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
      </label>
      {error && <p className="error">{error}</p>}
      <button type="submit" className="full">Log in</button>
    </form>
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
        <nav className="tabbar">
          {TABS.map((t) => (
            <Link key={t.href} href={t.href} className={t.match(pathname) ? 'active' : ''}>
              <span className="ico" aria-hidden="true">{t.icon}</span>{t.label}
            </Link>
          ))}
        </nav>
      )}
      {toastMsg && <div className={`toast ${toastMsg.kind}`} role="status">{toastMsg.text}</div>}
      <dialog ref={dialogRef} onClose={closeDialog} onCancel={closeDialog}>
        {dialog}
      </dialog>
    </>
  );
  return api ? <AppContext.Provider value={api}>{tree}</AppContext.Provider> : tree;
}
