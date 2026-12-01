'use client';

import { Fragment, useState } from 'react';
import { del, get, post } from '../../lib/api';
import { fmtDate } from '../../lib/format';
import type { ApiToken } from '../../shared/types';
import { useApp, useT } from '../../components/app-context';
import { str } from '../../components/FormDialog';
import { Empty, ErrorCard, Group, Loading, PageHeader, Row, Section, useLoad } from '../../components/ui';

interface Action {
  id: string;
  /** Dictionary keys (title, example). */
  titleKey: string;
  exampleKey: string;
  /** The Shortcut name Siri hears: stays English on purpose (the parser and phrases are English). */
  phrase: string;
  method: 'GET' | 'POST';
  path: string;
  /** Prompt shown by "Ask for Input" (English on purpose, like Siri's replies); null for actions that need no input. */
  ask: string | null;
}

const ACTIONS: Action[] = [
  { id: 'expense', titleKey: 'calendar.act_expense', exampleKey: 'calendar.act_expense_ex', phrase: 'Life expense', method: 'POST', path: '/api/siri/expense', ask: 'What did you spend?' },
  { id: 'reminder', titleKey: 'calendar.act_reminder', exampleKey: 'calendar.act_reminder_ex', phrase: 'Life reminder', method: 'POST', path: '/api/siri/reminder', ask: 'Remind you of what?' },
  { id: 'gift', titleKey: 'calendar.act_gift', exampleKey: 'calendar.act_gift_ex', phrase: 'Gift idea', method: 'POST', path: '/api/siri/gift', ask: 'Who and what?' },
  { id: 'summary', titleKey: 'calendar.act_summary', exampleKey: 'calendar.act_summary_ex', phrase: 'Money summary', method: 'GET', path: '/api/siri/summary', ask: null },
  { id: 'house', titleKey: 'calendar.act_house', exampleKey: 'calendar.act_house_ex', phrase: 'House fund', method: 'GET', path: '/api/siri/house', ask: null },
];

/** Renders `<b>…</b>` and `<code>…</code>` in a dictionary text as React elements (never as HTML). */
function Rich({ text }: { text: string }) {
  const parts = text.split(/(<b>.*?<\/b>|<code>.*?<\/code>)/g);
  return (
    <>
      {parts.map((p, i) => {
        const m = /^<(b|code)>(.*)<\/\1>$/.exec(p);
        if (!m) return <Fragment key={i}>{p}</Fragment>;
        return m[1] === 'b' ? <b key={i}>{m[2]}</b> : <code key={i}>{m[2]}</code>;
      })}
    </>
  );
}

export default function ShortcutsPage() {
  const { openForm, toast, confirm } = useApp();
  const t = useT();
  const [lastKey, setLastKey] = useState<string | null>(null);
  const { data, error, reload } = useLoad(async () => (await get<{ tokens: ApiToken[] }>('/api/shortcuts/tokens')).tokens);
  const origin = typeof location === 'undefined' ? '' : location.origin;

  const copy = async (text: string): Promise<void> => {
    try { await navigator.clipboard.writeText(text); toast(t('calendar.copied')); } catch { toast(t('calendar.copy_by_hand'), 'bad'); }
  };

  const createKey = (): void => openForm({
    title: t('calendar.sc_form_title'),
    fields: [{ name: 'name', label: t('calendar.sc_name'), required: true, max: 60, placeholder: t('calendar.sc_name_ph') }],
    submitLabel: t('calendar.sc_create_key'),
    onSubmit: async (v) => {
      const r = await post<{ token: string; api_token: ApiToken }>('/api/shortcuts/tokens', { name: str(v.name) });
      setLastKey(r.token);
      reload();
    },
  });

  const revoke = async (k: ApiToken): Promise<void> => {
    if (!(await confirm(t('calendar.sc_revoke_confirm', { name: k.name }), { confirmLabel: t('calendar.sc_revoke'), danger: true }))) return;
    try {
      await del(`/api/shortcuts/tokens/${encodeURIComponent(k.id)}`);
      reload();
    } catch (e) {
      toast(e instanceof Error ? e.message : t('calendar.sc_revoke_fail'), 'bad');
    }
  };

  const newKeyCard = lastKey ? (
    <div className="card">
      <h2>{t('calendar.sc_key_card')}</h2>
      <p className="small warn">{t('calendar.sc_key_warn')}</p>
      <code className="link">{lastKey}</code>
      <div className="actions">
        <button onClick={() => { void copy(lastKey); }}>{t('calendar.sc_copy_key')}</button>
        <button className="secondary" onClick={() => setLastKey(null)}>{t('calendar.sc_done')}</button>
      </div>
    </div>
  ) : null;

  if (error) return <><PageHeader title={t('calendar.sc_title')} />{newKeyCard}<ErrorCard error={error} retry={reload} /></>;
  if (!data) return <><PageHeader title={t('calendar.sc_title')} />{newKeyCard}<Loading /></>;

  const keyText = lastKey ?? t('calendar.sc_your_key');

  return (
    <>
      <PageHeader title={t('calendar.sc_title')} subtitle={t('calendar.sc_subtitle')} action={<button onClick={createKey}>{t('calendar.sc_new_key')}</button>} />

      {newKeyCard}

      <Section title={t('calendar.sc_keys')} />
      {data.length === 0 ? (
        <Empty>{t('calendar.sc_no_keys')}</Empty>
      ) : (
        <Group>
          {data.map((k) => (
            <Row key={k.id} icon="bolt" color="var(--purple, var(--blue))" title={k.name}
              sub={t('calendar.sc_key_sub', { created: fmtDate(k.created_at.slice(0, 10)), used: k.last_used_at ? t('calendar.sc_last_used', { date: fmtDate(k.last_used_at.slice(0, 10)) }) : t('calendar.sc_never_used') })}
              onClick={() => { void revoke(k); }} value={t('calendar.sc_revoke')} valueClass="bad" chevron={false} />
          ))}
        </Group>
      )}

      <Section title={t('calendar.sc_build')} />
      <div className="card">
        <p className="small">{t('calendar.sc_build_intro')} {lastKey ? t('calendar.sc_key_filled') : t('calendar.sc_key_replace')}</p>
        <p className="small muted">{t('calendar.sc_english_note')}</p>
      </div>

      {ACTIONS.map((a) => (
        <div className="card" key={a.id}>
          <h2>{t(a.titleKey)}</h2>
          <p className="small muted">{t(a.exampleKey)}</p>
          <ol className="steps small">
            <li><Rich text={t('calendar.step_open', { phrase: a.phrase })} /></li>
            {a.ask && <li><Rich text={t('calendar.step_ask', { ask: a.ask })} /></li>}
            <li><Rich text={t('calendar.step_url', { url: `${origin}${a.path}` })} /></li>
            <li><Rich text={t('calendar.step_method', { method: a.method })} /></li>
            <li><Rich text={t('calendar.step_auth', { key: keyText })} /></li>
            {a.method === 'POST' && <li><Rich text={t('calendar.step_body')} /></li>}
            <li><Rich text={t('calendar.step_dict')} /></li>
            <li><Rich text={t('calendar.step_speak')} /></li>
          </ol>
          <p className="small"><Rich text={a.ask ? t('calendar.then_say_ask', { phrase: a.phrase, ask: a.ask }) : t('calendar.then_say', { phrase: a.phrase })} /></p>
          <div className="actions">
            <button className="secondary" onClick={() => { void copy(`${origin}${a.path}`); }}>{t('calendar.copy_url')}</button>
            {lastKey && <button className="secondary" onClick={() => { void copy(`Bearer ${lastKey}`); }}>{t('calendar.copy_header')}</button>}
          </div>
        </div>
      ))}
      <div className="card">
        <h2>{t('calendar.wp_title')}</h2>
        <p className="small muted">{t('calendar.wp_intro')}</p>
        <ol className="steps small">
          <li><Rich text={t('calendar.wp_s1')} /></li>
          <li><Rich text={t('calendar.wp_s2')} /></li>
          <li><Rich text={t('calendar.wp_s3', { url: `${origin}/api/siri/wallet` })} /></li>
          <li><Rich text={t('calendar.wp_s4')} /></li>
          <li><Rich text={t('calendar.wp_s5', { key: keyText })} /></li>
          <li><Rich text={t('calendar.wp_s6')} /></li>
          <li><Rich text={t('calendar.wp_s7')} /></li>
          <li><Rich text={t('calendar.wp_s8')} /></li>
          <li><Rich text={t('calendar.wp_s9')} /></li>
          <li><Rich text={t('calendar.wp_s10')} /></li>
        </ol>
        <ul className="small muted">
          <li>{t('calendar.wp_note1')}</li>
          <li>{t('calendar.wp_note2')}</li>
          <li>{t('calendar.wp_note3')}</li>
        </ul>
        <div className="actions">
          <button className="secondary" onClick={() => { void copy(`${origin}/api/siri/wallet`); }}>{t('calendar.wp_copy_url')}</button>
          {lastKey && <button className="secondary" onClick={() => { void copy(`Bearer ${lastKey}`); }}>{t('calendar.copy_header')}</button>}
        </div>
      </div>
      <div className="card">
        <h2>{t('calendar.wp_title')}</h2>
        <p className="small muted">{t('calendar.wp_intro')}</p>
        <ol className="steps small">
          <li><Rich text={t('calendar.wp_s1')} /></li>
          <li><Rich text={t('calendar.wp_s2')} /></li>
          <li><Rich text={t('calendar.wp_s3', { url: `${origin}/api/siri/wallet` })} /></li>
          <li><Rich text={t('calendar.wp_s4')} /></li>
          <li><Rich text={t('calendar.wp_s5', { key: keyText })} /></li>
          <li><Rich text={t('calendar.wp_s6')} /></li>
          <li><Rich text={t('calendar.wp_s7')} /></li>
          <li><Rich text={t('calendar.wp_s8')} /></li>
          <li><Rich text={t('calendar.wp_s9')} /></li>
          <li><Rich text={t('calendar.wp_s10')} /></li>
        </ol>
        <ul className="small muted">
          <li>{t('calendar.wp_note1')}</li>
          <li>{t('calendar.wp_note2')}</li>
          <li>{t('calendar.wp_note3')}</li>
        </ul>
        <div className="actions">
          <button className="secondary" onClick={() => { void copy(`${origin}/api/siri/wallet`); }}>{t('calendar.wp_copy_url')}</button>
          {lastKey && <button className="secondary" onClick={() => { void copy(`Bearer ${lastKey}`); }}>{t('calendar.copy_header')}</button>}
        </div>
      </div>
      <div className="card">
        <p className="small muted">{t('calendar.tip')}</p>
      </div>
    </>
  );
}
