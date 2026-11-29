// Pure text parsers for the Siri endpoints: amounts, expense phrases, reminder dates.
// No I/O here so they are easy to test. Money is parsed as integer minor units, never floats.

import { addDays, fmt, isValidDate, weekday } from '../core/dates.ts';

/**
 * "45,90", "45.90", "R$ 1.234,56", "1.234" → minor units. A separator followed by 1-2 digits at the end is
 * the decimal mark; exactly three digits after a separator groups thousands. Anything else is rejected.
 */
export function parseAmountToken(input: string): number {
  const s = input.trim().replace(/R\$|US\$|\$/g, '').replace(/\s/g, '');
  if (!/^\d[\d.,]*$/.test(s)) throw new Error('not an amount');
  let intPart = s, frac = '';
  const lastSep = Math.max(s.lastIndexOf('.'), s.lastIndexOf(','));
  if (lastSep >= 0) {
    const after = s.slice(lastSep + 1);
    if (after.length > 0 && after.length <= 2) {
      intPart = s.slice(0, lastSep);
      frac = after;
    } else if (after.length !== 3) {
      throw new Error('ambiguous amount');
    }
  }
  const groups = intPart.split(/[.,]/);
  const head = groups[0] ?? '';
  if (groups.length > 1 && (groups.slice(1).some((g) => g.length !== 3) || head.length === 0 || head.length > 3)) {
    throw new Error('ambiguous amount');
  }
  const minor = Number(groups.join('')) * 100 + Number((frac + '00').slice(0, 2));
  if (!Number.isSafeInteger(minor)) throw new Error('amount too large');
  return minor;
}

const AMOUNT_RE = /(?:R\$|US\$|\$)?\s*\d[\d.,]*/g;
const CARD_WORDS = new Set(['card', 'cartao', 'credito', 'credit', 'nubank']);
const FILLER = new Set(['reais', 'real', 'r$', 'no', 'na', 'de', 'em', 'com', 'at', 'on', 'for', 'paid', 'gastei', 'paguei', 'spent']);

const plain = (s: string): string => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

export interface ParsedExpense { amountMinor: number; accountId: 'acc_main' | 'acc_card'; payee: string }

export function parseExpenseText(text: string): ParsedExpense {
  const matches = [...text.matchAll(AMOUNT_RE)].filter((m) => /\d/.test(m[0]));
  if (matches.length === 0) throw new Error('I did not hear an amount.');
  if (matches.length > 1) throw new Error('I heard more than one amount. Say just one.');
  const m = matches[0]!;
  let amountMinor: number;
  try {
    amountMinor = parseAmountToken(m[0].replace(/[.,]+$/, ''));
  } catch {
    throw new Error('That amount sounds ambiguous. Try something like 45,90.');
  }
  if (amountMinor <= 0) throw new Error('The amount must be more than zero.');
  const rest = (text.slice(0, m.index) + ' ' + text.slice((m.index ?? 0) + m[0].length)).split(/\s+/).filter(Boolean);
  let accountId: ParsedExpense['accountId'] = 'acc_main';
  const words: string[] = [];
  for (const w of rest) {
    const k = plain(w).replace(/[^\p{L}$]/gu, '');
    if (CARD_WORDS.has(k)) accountId = 'acc_card';
    else if (!FILLER.has(k)) words.push(w);
  }
  return { amountMinor, accountId, payee: words.join(' ').trim().slice(0, 120) };
}

// ---- reminder dates
const WEEKDAYS: Record<string, number> = {
  sunday: 0, domingo: 0, monday: 1, segunda: 1, 'segunda-feira': 1, tuesday: 2, terca: 2, 'terca-feira': 2,
  wednesday: 3, quarta: 3, 'quarta-feira': 3, thursday: 4, quinta: 4, 'quinta-feira': 4,
  friday: 5, sexta: 5, 'sexta-feira': 5, saturday: 6, sabado: 6,
};
const LEAD_IN = new Set(['on', 'next', 'by', 'for', 'na', 'no', 'em', 'para', 'pra', 'ate', 'dia', 'proxima', 'proximo']);
const LEAD_VERBS = /^(?:(?:please\s+)?remind me(?: to| of)?|(?:por favor\s+)?(?:me\s+)?lembr(?:ar|a|e)(?: de| que)?)\s+/i;

export interface ParsedReminder { title: string; date: string; matched: boolean }

/** Find a date phrase in `text`; returns the title with the phrase removed. Default: tomorrow. */
export function parseReminderText(text: string, today: string): ParsedReminder {
  const tokens = text.trim().replace(LEAD_VERBS, '').split(/\s+/).filter(Boolean);
  let date: string | null = null;
  let at = -1;
  const [ty] = today.split('-').map(Number) as [number];
  for (let i = 0; i < tokens.length && date === null; i++) {
    const raw = tokens[i]!;
    const k = plain(raw).replace(/[.,;!?]+$/, '');
    if (k === 'today' || k === 'hoje') date = today;
    else if (k === 'tomorrow' || k === 'amanha') date = addDays(today, 1);
    else if (k in WEEKDAYS) {
      const diff = ((WEEKDAYS[k]! - weekday(today) + 7) % 7) || 7;
      date = addDays(today, diff);
    } else {
      const d = /^(\d{1,2})\/(\d{1,2})(?:\/(\d{2}|\d{4}))?$/.exec(k);
      if (d) {
        const day = Number(d[1]), month = Number(d[2]);
        let y = d[3] ? (d[3].length === 2 ? 2000 + Number(d[3]) : Number(d[3])) : ty;
        let cand = fmt(y, month, day);
        if (!isValidDate(cand)) throw new Error('That date does not exist.');
        if (!d[3] && cand < today) {
          y += 1;
          cand = fmt(y, month, day);
          if (!isValidDate(cand)) throw new Error('That date does not exist.');
        }
        date = cand;
      }
    }
    if (date !== null) at = i;
  }
  if (date === null) {
    const title = tokens.join(' ');
    return { title, date: addDays(today, 1), matched: false };
  }
  let from = at;
  while (from > 0 && LEAD_IN.has(plain(tokens[from - 1]!))) from--;
  const title = [...tokens.slice(0, from), ...tokens.slice(at + 1)].join(' ').replace(/^[\s,:;-]+|[\s,:;-]+$/g, '');
  return { title, date, matched: true };
}
