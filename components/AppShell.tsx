'use client';

import { Suspense, useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import Link from 'next/link';
import { usePathname, useSearchParams } from 'next/navigation';
import { ApiError, get, idleTooLong, lastApiActivity, post, setUnauthorizedHandler } from '../lib/api';
import { setDateLanguage, todayIn } from '../lib/format';
import { syncThemeColor } from '../lib/theme';
import { getFlag, isStale, loginWithPasskey, passkeysSupported, prepareLogin, setFlag, type Prepared } from '../lib/passkey-client';
import type { PasskeyInfo, Settings } from '../shared/types';
import { AppContext, type AppApi, type ConfirmOptions } from './app-context';
import { FormDialog, type FormSpec } from './FormDialog';
import { Icon, type IconName } from './ui';

const VAULT_LOCK_MS = 2 * 60 * 1000;
/** Window event fired whenever the app locks or signs out; screens holding secrets drop them (CONTRACTS v3.1). */
export const LOCK_EVENT = 'life-admin:lock';
/** Non-secret device flag cached at the last unlock: a passkey exists, so offer Face ID first. */
const FLAG_HAS_PASSKEY = 'la:has-passkey';
const PREPARE_EVERY_MS = 3 * 60_000; // login challenges live 5 minutes; keep a fresh one ready for the tap

interface NavItem {
  href: string; label: string; icon: IconName; color: string;
  /** Custom "is this the current page" test, for links that carry a query string. */
  match?: (path: string, query: URLSearchParams | null) => boolean;
}
const upkeepArea = (q: URLSearchParams | null): string => q?.get('area') || 'home';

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
  { href: '/upkeep?area=home', label: 'Home & Car', icon: 'wrench', color: 'var(--teal)', match: (p, q) => p === '/upkeep' && upkeepArea(q) !== 'health' },
  { href: '/upkeep?area=health', label: 'Health', icon: 'heart', color: 'var(--red)', match: (p, q) => p === '/upkeep' && upkeepArea(q) === 'health' },
  { href: '/renewals', label: 'Renewals', icon: 'repeat', color: 'var(--orange)' },
  { href: '/watchlist', label: 'Watchlist', icon: 'film', color: 'var(--purple)' },
  { href: '/calendar', label: 'Apple Calendar', icon: 'calendar', color: 'var(--gray)' },
  { href: '/notifications', label: 'Notifications', icon: 'bell', color: 'var(--red)' },
  { href: '/shortcuts', label: 'Siri & Shortcuts', icon: 'mic', color: 'var(--purple)' },
  { href: '/security', label: 'Security', icon: 'shield', color: 'var(--blue)' },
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

const navActive = (n: NavItem, path: string, q: URLSearchParams | null): boolean => (n.match ? n.match(path, q) : isActive(n.href, path));

function SideNav({ pathname, query }: { pathname: string; query: URLSearchParams | null }) {
  return (
    <>
      {[NAV_MAIN, NAV_EXTRA].map((items, i) => (
        <nav key={i}>
          {items.map((n) => {
            const on = navActive(n, pathname, query);
            return (
              <Link key={n.href} href={n.href} className={on ? 'active' : ''} aria-current={on ? 'page' : undefined}>
                <span className="sq" style={{ background: n.color }}><Icon name={n.icon} /></span>{n.label}
              </Link>
            );
          })}
        </nav>
      ))}
    </>
  );
}
/** useSearchParams must sit inside <Suspense> in a static export; the fallback just ignores the query. */
function SideNavWithQuery({ pathname }: { pathname: string }) {
  return <SideNav pathname={pathname} query={useSearchParams()} />;
}

type AuthState = 'loading' | 'out' | 'locked' | 'in' | 'error';

/**
 * Sign-in screen (`out`) and lock screen (`locked`). Face ID comes first once a passkey exists on this device.
 * The passkey options are fetched before the tap: Safari only shows Face ID when navigator.credentials.get runs
 * straight from the user's gesture, with no awaited fetch in between.
 */
function Login({ mode, onDone, onSignOut }: { mode: 'out' | 'locked'; onDone: () => void; onSignOut: () => void }) {
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [supported, setSupported] = useState(false);
  const [hasPasskey, setHasPasskey] = useState(false);
  const prepared = useRef<Prepared | undefined>(undefined);

  const prepare = useCallback((): void => {
    prepared.current = undefined;
    prepareLogin().then((p) => { prepared.current = p; }).catch(() => { /* the tap will fetch options itself */ });
  }, []);

  useEffect(() => {
    const ok = passkeysSupported();
    setSupported(ok);
    setHasPasskey(ok && getFlag(FLAG_HAS_PASSKEY));
    if (!ok) return;
    prepare();
    const timer = setInterval(prepare, PREPARE_EVERY_MS);
    const back = (): void => { if (!document.hidden && (!prepared.current || isStale(prepared.current))) prepare(); };
    document.addEventListener('visibilitychange', back);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', back); };
  }, [prepare]);

  async function submit(e: FormEvent<HTMLFormElement>): Promise<void> {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await post('/api/login', { password });
      setPassword('');
      onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not log in');
    } finally { setBusy(false); }
  }

  // No await before loginWithPasskey: it calls navigator.credentials.get first when `p` is fresh.
  function faceId(): void {
    const p = prepared.current;
    prepared.current = undefined; // single-use challenge
    setError(null);
    setBusy(true);
    loginWithPasskey(p).then(() => {
      setFlag(FLAG_HAS_PASSKEY);
      onDone();
    }, (err: unknown) => {
      setError(err instanceof Error ? err.message : 'Face ID sign-in failed');
      prepare();
    }).finally(() => setBusy(false));
  }

  const locked = mode === 'locked';
  const faceLabel = locked ? 'Unlock with Face ID' : 'Sign in with Face ID';
  const faceFirst = supported && hasPasskey;
  const faceButton = supported && (
    <button type="button" className={faceFirst ? 'full' : 'secondary full'} disabled={busy} onClick={faceId}>{faceLabel}</button>
  );
  return (
    <div className="login">
      <img src="/icons/icon-192.png" alt="" />
      <h2>{locked ? 'Locked' : 'Life Admin'}</h2>
      <p className="muted small">
        {locked ? 'Life Admin locked itself after a while without use.' : 'Your money, house plan, documents, reminders and gifts, in one private place.'}
      </p>
      <div className="card">
        {faceFirst && faceButton}
        <form onSubmit={(e) => void submit(e)}>
          <label className="field">
            <span>Password</span>
            <input type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
          </label>
          <button type="submit" className={faceFirst ? 'secondary full' : 'full'} disabled={busy}>
            {locked ? 'Unlock with password' : 'Log in'}
          </button>
        </form>
        {!faceFirst && faceButton}
        {error && <p className="error">{error}</p>}
      </div>
      {locked && <button type="button" className="ghost" onClick={onSignOut}>Log out</button>}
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
      const s = await get<{ authenticated: boolean; locked?: boolean }>('/api/session');
      if (!s.authenticated) { setAuth(s.locked ? 'locked' : 'out'); return; }
      setSettings((await get<{ settings: Settings }>('/api/settings')).settings);
      setAuth('in');
      // Remember (non-secret) whether a passkey exists, so the lock screen can offer Face ID first.
      get<{ passkeys: PasskeyInfo[] }>('/api/passkeys').then((r) => setFlag(FLAG_HAS_PASSKEY, r.passkeys.length > 0), () => {});
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) return; // the unauthorized handler already switched screens
      setFatal(err instanceof Error ? err.message : 'Could not reach the server');
      setAuth('error');
    }
  }, []);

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

  /**
   * The app locks (idle session) or the session ends: drop the vault key here (the vault page only listens while
   * mounted), close any open sheet (it may show a decrypted document) and tell every screen via LOCK_EVENT.
   */
  const endSession = useCallback((locked: boolean): void => {
    setVaultKey(null);
    closeDialog();
    window.dispatchEvent(new Event(LOCK_EVENT));
    setAuth((prev) => (prev === 'out' ? prev : locked ? 'locked' : 'out'));
  }, [setVaultKey, closeDialog]);

  useEffect(() => {
    setUnauthorizedHandler((locked) => endSession(locked));
    void boot();
  }, [boot, endSession]);

  // Back in the foreground after more than lockAfterMinutes without API activity: lock straight away, so stale
  // screens never show (the server would refuse the next call anyway).
  useEffect(() => {
    if (auth !== 'in' || !settings) return;
    const check = (): void => {
      if (document.hidden) return;
      if (idleTooLong(lastApiActivity(), Date.now(), settings.lockAfterMinutes)) endSession(true);
    };
    document.addEventListener('visibilitychange', check);
    window.addEventListener('pageshow', check);
    return () => { document.removeEventListener('visibilitychange', check); window.removeEventListener('pageshow', check); };
  }, [auth, settings, endSession]);

  useEffect(() => {
    if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('/sw.js').catch(() => {});
  }, []);

  // v4: the status-bar colour follows the device theme chosen in Settings → Appearance (lib/theme.ts).
  useEffect(() => { syncThemeColor(); }, []);

  const api = useMemo<AppApi | null>(() => {
    if (!settings) return null;
    // Date words follow the UI language; set before the pages render with the new settings.
    setDateLanguage(settings.uiLanguage);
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
      locked: auth === 'locked',
      logout: async () => {
        await post('/api/logout');
        endSession(false);
      },
    };
  }, [settings, vaultKey, closeDialog, setVaultKey, auth, endSession]);

  const signOut = (): void => { post('/api/logout').catch(() => {}).finally(() => endSession(false)); };
  const reopen = (): void => { setAuth('loading'); void boot(); };

  let body: ReactNode;
  if (auth === 'loading') body = <p className="muted center pad">Loading…</p>;
  else if (auth === 'error') body = <div className="card"><p className="error">{fatal}</p><button onClick={() => void boot()}>Try again</button></div>;
  else if (auth === 'out' || auth === 'locked') body = <Login key={auth} mode={auth} onDone={reopen} onSignOut={signOut} />;
  else body = api ? children : null;

  const tree = (
    <>
      <main>{body}</main>
      {auth === 'in' && (
        <>
          <aside className="sidebar" aria-label="Sections">
            <div className="brand"><img src="/icons/icon-192.png" alt="" />Life Admin</div>
            <Suspense fallback={<SideNav pathname={pathname} query={null} />}>
              <SideNavWithQuery pathname={pathname} />
            </Suspense>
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
