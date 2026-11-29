'use client';

import { useState } from 'react';
import { del, get, post } from '../../lib/api';
import { fmtDate } from '../../lib/format';
import type { ApiToken } from '../../shared/types';
import { useApp } from '../../components/app-context';
import { str } from '../../components/FormDialog';
import { Empty, ErrorCard, Group, Loading, PageHeader, Row, Section, useLoad } from '../../components/ui';

interface Action {
  id: string;
  title: string;
  phrase: string;
  method: 'GET' | 'POST';
  path: string;
  /** Prompt shown by "Ask for Input"; null for actions that need no input. */
  ask: string | null;
  example: string;
}

const ACTIONS: Action[] = [
  { id: 'expense', title: 'Add an expense', phrase: 'Life expense', method: 'POST', path: '/api/siri/expense', ask: 'What did you spend?', example: '“45,90 mercado” or “card 120 uber”. Say “card” to use the credit card.' },
  { id: 'reminder', title: 'Add a reminder', phrase: 'Life reminder', method: 'POST', path: '/api/siri/reminder', ask: 'Remind you of what?', example: '“pagar IPTU sexta”, “call mom tomorrow”, “dentista 15/12”. Without a date it is tomorrow.' },
  { id: 'gift', title: 'Save a gift idea', phrase: 'Gift idea', method: 'POST', path: '/api/siri/gift', ask: 'Who and what?', example: '“Mãe: perfume”. The person must already exist in Gifts.' },
  { id: 'summary', title: 'Money summary', phrase: 'Money summary', method: 'GET', path: '/api/siri/summary', ask: null, example: 'Spent this month, lowest balance in 30 days and your next bill.' },
  { id: 'house', title: 'House fund progress', phrase: 'House fund', method: 'GET', path: '/api/siri/house', ask: null, example: 'How much you have saved and whether you are on track.' },
];

export default function ShortcutsPage() {
  const { openForm, toast, confirm } = useApp();
  const [lastKey, setLastKey] = useState<string | null>(null);
  const { data, error, reload } = useLoad(async () => (await get<{ tokens: ApiToken[] }>('/api/shortcuts/tokens')).tokens);
  const origin = typeof location === 'undefined' ? '' : location.origin;

  const copy = async (text: string): Promise<void> => {
    try { await navigator.clipboard.writeText(text); toast('Copied'); } catch { toast('Copy it by hand', 'bad'); }
  };

  const createKey = (): void => openForm({
    title: 'New Shortcuts key',
    fields: [{ name: 'name', label: 'Name', required: true, max: 60, placeholder: 'My iPhone' }],
    submitLabel: 'Create key',
    onSubmit: async (v) => {
      const r = await post<{ token: string; api_token: ApiToken }>('/api/shortcuts/tokens', { name: str(v.name) });
      setLastKey(r.token);
      reload();
    },
  });

  const revoke = async (k: ApiToken): Promise<void> => {
    if (!(await confirm(`Revoke “${k.name}”? Shortcuts using it will stop working.`, { confirmLabel: 'Revoke', danger: true }))) return;
    try {
      await del(`/api/shortcuts/tokens/${encodeURIComponent(k.id)}`);
      reload();
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not revoke the key', 'bad');
    }
  };

  const newKeyCard = lastKey ? (
    <div className="card">
      <h2>New key</h2>
      <p className="small warn">This is the only time you will see this key. Copy it now and paste it into your Shortcut. Anyone with it can add expenses and read your summary, so don’t share it. You can revoke it any time.</p>
      <code className="link">{lastKey}</code>
      <div className="actions">
        <button onClick={() => { void copy(lastKey); }}>Copy key</button>
        <button className="secondary" onClick={() => setLastKey(null)}>Done</button>
      </div>
    </div>
  ) : null;

  if (error) return <><PageHeader title="Siri & Shortcuts" />{newKeyCard}<ErrorCard error={error} retry={reload} /></>;
  if (!data) return <><PageHeader title="Siri & Shortcuts" />{newKeyCard}<Loading /></>;

  const keyText = lastKey ?? '<your key>';

  return (
    <>
      <PageHeader title="Siri & Shortcuts" subtitle="Talk to Life Admin: “Hey Siri, Life expense”" action={<button onClick={createKey}>New key</button>} />

      {newKeyCard}

      <Section title="Keys" />
      {data.length === 0 ? (
        <Empty>No keys yet. Create one, then build the Shortcuts below. Each key can be revoked on its own.</Empty>
      ) : (
        <Group>
          {data.map((k) => (
            <Row key={k.id} icon="bolt" color="var(--purple, var(--blue))" title={k.name}
              sub={`Created ${fmtDate(k.created_at.slice(0, 10))} · ${k.last_used_at ? `last used ${fmtDate(k.last_used_at.slice(0, 10))}` : 'never used'}`}
              onClick={() => { void revoke(k); }} value="Revoke" valueClass="bad" chevron={false} />
          ))}
        </Group>
      )}

      <Section title="Build the Shortcuts" />
      <div className="card">
        <p className="small">Each action is one Shortcut in the Shortcuts app on your iPhone. The shortcut’s name is what you say to Siri. {lastKey ? 'Your new key is filled in below until you tap Done.' : 'Replace <your key> with a key you copied when creating it.'}</p>
      </div>

      {ACTIONS.map((a) => (
        <div className="card" key={a.id}>
          <h2>{a.title}</h2>
          <p className="small muted">{a.example}</p>
          <ol className="steps small">
            <li>Open <b>Shortcuts</b> → tap <b>+</b> → name it <b>{a.phrase}</b>.</li>
            {a.ask && <li>Add <b>Ask for Input</b> (Input Type: Text, Prompt: “{a.ask}”).</li>}
            <li>Add <b>Get Contents of URL</b> and set the URL to <code>{origin}{a.path}</code>.</li>
            <li>Tap <b>Show More</b>. Method: <b>{a.method}</b>.</li>
            <li>Headers → add <code>Authorization</code> = <code>Bearer {keyText}</code>.</li>
            {a.method === 'POST' && <li>Headers → add <code>Content-Type</code> = <code>application/json</code>. Request Body: <b>JSON</b> → add a Text field named <code>text</code> and choose the variable <b>Provided Input</b>.</li>}
            <li>Add <b>Get Dictionary Value</b>: Get <b>Value</b> for <code>speech</code> in <b>Contents of URL</b>.</li>
            <li>Add <b>Speak Text</b> with the <b>Dictionary Value</b>.</li>
          </ol>
          <p className="small">Then say: <b>“Hey Siri, {a.phrase}”</b>{a.ask ? ` and answer when asked “${a.ask}”.` : '.'}</p>
          <div className="actions">
            <button className="secondary" onClick={() => { void copy(`${origin}${a.path}`); }}>Copy URL</button>
            {lastKey && <button className="secondary" onClick={() => { void copy(`Bearer ${lastKey}`); }}>Copy header value</button>}
          </div>
        </div>
      ))}
      <div className="card">
        <p className="small muted">Tip: add the Shortcut to your Home Screen or the Action Button for one-tap use. Siri runs it with your iPhone unlocked or locked depending on your Shortcuts settings.</p>
      </div>
    </>
  );
}
