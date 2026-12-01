'use client';

import { useState, type FormEvent, type ReactNode } from 'react';
import { useT } from './app-context';

export type FieldType = 'text' | 'number' | 'date' | 'month' | 'time' | 'password' | 'select' | 'textarea' | 'checkbox' | 'file';

export interface Field {
  name: string;
  label: string;
  type?: FieldType;
  value?: string | number | boolean | null;
  options?: { value: string; label: string }[];
  required?: boolean;
  hint?: string;
  placeholder?: string;
  inputMode?: 'decimal' | 'numeric' | 'text';
  max?: number;
  min?: number;
  maxValue?: number;
  accept?: string;
}

export type FormValues = Record<string, string | boolean | File | null>;

export interface FormSpec {
  title: string;
  intro?: string;
  fields: Field[];
  submitLabel?: string;
  extra?: ReactNode;
  onSubmit: (values: FormValues) => Promise<void>;
}

const initial = (fields: Field[]): FormValues =>
  Object.fromEntries(fields.map((f) => [f.name, f.type === 'checkbox' ? !!f.value : f.type === 'file' ? null : String(f.value ?? '')]));

/** Body of the shared modal dialog for a form. */
export function FormDialog({ spec, onClose }: { spec: FormSpec; onClose: () => void }) {
  const [values, setValues] = useState<FormValues>(() => initial(spec.fields));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const t = useT();
  const set = (name: string, v: string | boolean | File | null): void => setValues((old) => ({ ...old, [name]: v }));

  async function submit(e: FormEvent<HTMLFormElement>): Promise<void> {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const trimmed: FormValues = Object.fromEntries(Object.entries(values).map(([k, v]) => [k, typeof v === 'string' ? v.trim() : v]));
      await spec.onSubmit(trimmed);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('common.error'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form method="dialog" onSubmit={submit}>
      <h2>{spec.title}</h2>
      {spec.intro && <p className="muted small">{spec.intro}</p>}
      {spec.fields.map((f) => {
        const v = values[f.name];
        let input: ReactNode;
        if (f.type === 'select') {
          input = (
            <select name={f.name} value={String(v ?? '')} onChange={(e) => set(f.name, e.target.value)}>
              {(f.options ?? []).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          );
        } else if (f.type === 'textarea') {
          input = <textarea name={f.name} value={String(v ?? '')} maxLength={f.max ?? 1000} placeholder={f.placeholder} onChange={(e) => set(f.name, e.target.value)} />;
        } else if (f.type === 'checkbox') {
          input = <input type="checkbox" className="check" name={f.name} checked={!!v} onChange={(e) => set(f.name, e.target.checked)} />;
        } else if (f.type === 'file') {
          input = <input type="file" name={f.name} accept={f.accept} onChange={(e) => set(f.name, e.target.files?.[0] ?? null)} />;
        } else {
          input = (
            <input
              name={f.name} type={f.type ?? 'text'} value={String(v ?? '')} required={f.required} placeholder={f.placeholder}
              inputMode={f.inputMode} autoComplete="off" min={f.min} max={f.maxValue} maxLength={f.max}
              onChange={(e) => set(f.name, e.target.value)}
            />
          );
        }
        return (
          <label key={f.name} className={`field ${f.type === 'checkbox' ? 'row' : ''}`}>
            <span>{f.label}</span>
            {input}
            {f.hint && <div className="hint">{f.hint}</div>}
          </label>
        );
      })}
      {spec.extra}
      {error && <p className="error">{error}</p>}
      <div className="actions">
        <button type="submit" disabled={busy}>{busy ? t('common.saving') : spec.submitLabel ?? t('common.save')}</button>
        <button type="button" className="secondary" onClick={onClose}>{t('common.cancel')}</button>
      </div>
    </form>
  );
}

export const str = (v: FormValues[string]): string => (typeof v === 'string' ? v : '');
