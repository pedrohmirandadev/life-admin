'use client';

import { createContext, useCallback, useContext, type ReactNode } from 'react';
import type { Settings } from '../shared/types';
import { translate } from '../lib/i18n';
import type { FormSpec } from './FormDialog';

export interface ConfirmOptions { confirmLabel?: string; danger?: boolean }

export interface AppApi {
  settings: Settings;
  setSettings: (s: Settings) => void;
  today: string;
  toast: (message: string, kind?: 'bad' | '') => void;
  openForm: (spec: FormSpec) => void;
  confirm: (message: string, opts?: ConfirmOptions) => Promise<boolean>;
  /** Show any content in the shared dialog (closes with closeDialog). */
  showDialog: (content: ReactNode) => void;
  closeDialog: () => void;
  vaultKey: CryptoKey | null;
  setVaultKey: (k: CryptoKey | null) => void;
  /**
   * The session is idle-locked (lock screen showing). Pages are unmounted while locked, so to react to a lock listen
   * for the window event `life-admin:lock` (fired on every lock and sign-out); the shell already clears vaultKey.
   */
  locked: boolean;
  logout: () => Promise<void>;
}

export const AppContext = createContext<AppApi | null>(null);

export function useApp(): AppApi {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('useApp must be used inside <AppShell>');
  return ctx;
}

export type TFunction = (key: string, vars?: Record<string, string | number>) => string;

/**
 * v4: `const t = useT()` → `t('money.title')`, `t('gifts.ideas', { count: 3 })` in settings.uiLanguage.
 * Re-renders with the new language as soon as settings change (no reload). Outside the shell (login) → English.
 */
export function useT(): TFunction {
  const lang = useContext(AppContext)?.settings.uiLanguage ?? 'en';
  return useCallback<TFunction>((key, vars) => translate(lang, key, vars), [lang]);
}
