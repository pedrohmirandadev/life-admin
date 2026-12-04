// Pure text parsers for the Siri endpoints: amounts, expense phrases, reminder dates.
// No I/O here so they are easy to test. Money is parsed as integer minor units, never floats.

import { addDays, fmt, isValidDate, weekday } from '../core/dates.ts';

/**
 * "45,90", "45.90", "R$ 1.234,56", "1.234" → minor units. Rules:
 * - both '.' and ',' present: the last one is the decimal mark (1-2 digits after it), the other groups thousands;
 * - one kind once: 1-2 digits after = decimal, exactly 3 = thousands, anything else rejected;
 * - one kind repeated: thousands only;
 * - thousands groups are exactly 3 digits after a 1-3 digit head, and the head is never "0".
 */
export function parseAmountToken(input: string): number {
  const s = input.trim().replace(/R\$|US\$|\$/g, '').replace(/\s/g, '');
  if (!/^\d[\d.,]*$/.test(s)) throw new Error('not an amount');
  const last = Math.max(s.lastIndexOf('.'), s.lastIndexOf(','));
  let intPart = s, frac = '';
  let thousands: string | null = null;
  if (last >= 0) {
    const dec = s[last]!;
    const after = s.slice(last + 1);
    const hasBoth = s.includes('.') && s.includes(',');
    const count = s.split(dec).length - 1;
    if (hasBoth) {
      if (after.length < 1 || after.length > 2 || count !== 1) throw new Error('ambiguous amount');
      thousands = dec === '.' ? ',' : '.';
      intPart = s.slice(0, last);
      frac = after;
    } else if (count > 1) {
      thousands = dec;
    } else if (after.length >= 1 && after.length <= 2) {
      intPart = s.slice(0, last);
      frac = after;
    } else if (after.length === 3) {
      thousands = dec;
    } else {
      throw new Error('ambiguous amount');
    }
  }
  let digits = intPart;
  if (thousands) {
    const groups = intPart.split(thousands);
    const head = groups[0]!;
    if (groups.length < 2 || !/^\d{1,3}$/.test(head) || head === '0' || groups.slice(1).some((g) => !/^\d{3}$/.test(g))) {
      throw new Error('ambiguous amount');
    }
    digits = groups.join('');
  }
  if (!/^\d+$/.test(digits)) throw new Error('ambiguous amount');
  const minor = Number(digits) * 100 + Number((frac + '00').slice(0, 2));
  if (!Number.isSafeInteger(minor)) throw new Error('amount too large');
  return minor;
}

const AMOUNT_RE = /(?:R\$|US\$|\$)?\s*\d[\d.,]*/g;
const CARD_WORDS = new Set(['card', 'cartao', 'credito', 'credit']);
const DEBIT_WORDS = new Set(['debito', 'debit']);
const FILLER = new Set(['reais', 'real', 'r$', 'no', 'na', 'de', 'em', 'com', 'at', 'on', 'for', 'paid', 'gastei', 'paguei', 'spent']);

const plain = (s: string): string => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const trimPunct = (s: string): string => s.replace(/^[\s.,;:!?]+|[\s.,;:!?]+$/g, '');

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
  let card = false, debit = false;
  const words: string[] = [];
  for (const w of rest) {
    const k = plain(w).replace(/[^\p{L}$]/gu, '');
    if (DEBIT_WORDS.has(k)) debit = true;
    else if (CARD_WORDS.has(k)) card = true;
    else if (!FILLER.has(k) && !/^[-+−]+$/.test(w)) words.push(w);
  }
  return { amountMinor, accountId: card && !debit ? 'acc_card' : 'acc_main', payee: trimPunct(words.join(' ')).slice(0, 120) };
}

// ---- Apple Pay (Wallet automation) fields
export type WalletAmount = { ok: true; minor: number } | { ok: false; reason: 'missing' | 'invalid' | 'zero' | 'foreign' };

const FOREIGN_RE = /US\$|€|£|¥|(^|[^R])\$|\b(?!BRL\b)[A-Z]{3}\b/;

/** The Wallet "amount": "R$ 1.234,56" (normal or no-break space), "R$45.90" or a JSON number. BRL only; integer minor units. */
export function parseWalletAmount(input: unknown): WalletAmount {
  let raw: string;
  if (typeof input === 'number') {
    if (!Number.isFinite(input)) return { ok: false, reason: 'invalid' };
    if (input === 0) return { ok: false, reason: 'zero' };
    raw = String(input); // never multiplied: parsed as text
    // Negative, exponent form or 3+ decimals (1.234 would be read as thousands) are not a price.
    if (input < 0 || !/^\d+(\.\d{1,2})?$/.test(raw)) return { ok: false, reason: 'invalid' };
  } else if (typeof input === 'string') {
    raw = input.trim();
    if (!raw) return { ok: false, reason: 'missing' };
  } else {
    return { ok: false, reason: 'missing' };
  }
  if (FOREIGN_RE.test(raw)) return { ok: false, reason: 'foreign' };
  let minor: number;
  try { minor = parseAmountToken(raw.replace(/BRL/g, '')); } catch { return { ok: false, reason: 'invalid' }; }
  return minor === 0 ? { ok: false, reason: 'zero' } : { ok: true, minor };
}

/** Which app account a Wallet card maps to: credit (default) → acc_card, debit → acc_main, anything else null. */
export function walletAccount(input: unknown): 'acc_card' | 'acc_main' | null {
  if (input === undefined || input === null) return 'acc_card';
  if (typeof input !== 'string') return null;
  const k = plain(input.trim()).trim();
  if (k === '' || ['credito', 'credit', 'card', 'cartao'].includes(k)) return 'acc_card';
  if (['debito', 'debit', 'main', 'conta'].includes(k)) return 'acc_main';
  return null;
}

/** Free text from the Wallet (merchant, card): trimmed, whitespace collapsed, cut to `max`; empty → null. */
export function cleanWalletText(input: unknown, max: number): string | null {
  if (typeof input !== 'string') return null;
  const s = Array.from(input.replace(/\s+/g, ' ').trim()).slice(0, max).join('').trim();
  return s || null;
}

// ---- reminder dates
const WEEKDAYS: Record<string, number> = {
  sunday: 0, domingo: 0, monday: 1, segunda: 1, 'segunda-feira': 1, tuesday: 2, terca: 2, 'terca-feira': 2,
  wednesday: 3, quarta: 3, 'quarta-feira': 3, thursday: 4, quinta: 4, 'quinta-feira': 4,
  friday: 5, sexta: 5, 'sexta-feira': 5, saturday: 6, sabado: 6,
};
// Full names always count as a month. Abbreviations are everyday words too ("set", "out", "mar", "ago"),
// so they only count after "de"/"of" ("10 de dez") or before a year ("dec 15, 2027").
const MONTHS_FULL: Record<string, number> = {
  janeiro: 1, january: 1, fevereiro: 2, february: 2, marco: 3, march: 3, abril: 4, april: 4, maio: 5, may: 5,
  junho: 6, june: 6, julho: 7, july: 7, agosto: 8, august: 8, setembro: 9, september: 9, outubro: 10, october: 10,
  novembro: 11, november: 11, dezembro: 12, december: 12,
};
const MONTHS_ABBR: Record<string, number> = {
  jan: 1, fev: 2, feb: 2, mar: 3, abr: 4, apr: 4, mai: 5, jun: 6, jul: 7, ago: 8, aug: 8, set: 9, sep: 9, sept: 9,
  out: 10, oct: 10, nov: 11, dez: 12, dec: 12,
};
const UNITS = new Set(['kg', 'g', 'l', 'ml', 'litro', 'litros', 'kilo', 'kilos', 'quilo', 'quilos', 'xicara', 'xicaras', 'cup', 'cups']);
const LEAD_IN = new Set(['on', 'next', 'by', 'for', 'na', 'no', 'em', 'para', 'pra', 'ate', 'dia', 'proxima', 'proximo', 'este', 'esta']);
const LEAD_VERBS = /^(?:(?:please\s+)?remind me(?: to| of)?|(?:por favor\s+)?(?:me\s+)?lembr(?:ar|a|e)(?: de| que)?)\s+/i;

export interface ParsedReminder { title: string; date: string; matched: boolean }

const key = (t: string | undefined): string => plain(t ?? '').replace(/[.,;!?]+$/, '');

/** Build a date from day/month/optional year; invalid or explicitly past dates throw a speakable error. */
function makeDate(day: number, month: number, year: number | null, today: string): string {
  const ty = Number(today.slice(0, 4));
  const bad = new Error('That date does not exist. Please say a valid date.');
  if (year !== null) {
    const d = fmt(year, month, day);
    if (!isValidDate(d)) throw bad;
    if (d < today) throw new Error('That date is in the past. Please say a future date.');
    return d;
  }
  let d = fmt(ty, month, day);
  if (!isValidDate(d)) throw bad;
  if (d < today) {
    d = fmt(ty + 1, month, day);
    if (!isValidDate(d)) throw bad;
  }
  return d;
}

const yearOf = (t: string | undefined): number | null => (t && /^\d{4}$/.test(key(t)) ? Number(key(t)) : null);

/** An explicit date starting at token i: dd/mm[/yy(yy)], "15 de dezembro [de 2027]", "december 15[, 2027]". */
function explicitDateAt(tokens: string[], i: number, today: string): { date: string; len: number } | null {
  const k = key(tokens[i]);
  const slash = /^(\d{1,2})\/(\d{1,2})(?:\/(\d{2}|\d{4}))?$/.exec(k);
  if (slash) {
    if (UNITS.has(key(tokens[i + 1]))) return null; // "1/2 kg" is a quantity, not a date
    const y = slash[3] ? (slash[3].length === 2 ? 2000 + Number(slash[3]) : Number(slash[3])) : null;
    return { date: makeDate(Number(slash[1]), Number(slash[2]), y, today), len: 1 };
  }
  const ORD = /^(\d{1,2})(?:st|nd|rd|th|º|ª)?$/;
  const day = ORD.exec(k);
  if (day) {
    let j = i + 1;
    const linked = ['de', 'of'].includes(key(tokens[j]));
    if (linked) j++;
    const name = key(tokens[j]);
    const full = MONTHS_FULL[name];
    const abbr = MONTHS_ABBR[name];
    const mo = full ?? abbr;
    if (!mo) return null;
    j++;
    let y: number | null = null;
    if (key(tokens[j]) === 'de' && yearOf(tokens[j + 1])) { y = yearOf(tokens[j + 1]); j += 2; }
    else if (yearOf(tokens[j])) { y = yearOf(tokens[j]); j++; }
    if (full === undefined && !linked && y === null) return null;
    return { date: makeDate(Number(day[1]), mo, y, today), len: j - i };
  }
  const full = MONTHS_FULL[k];
  const abbr = MONTHS_ABBR[k];
  const dm = ORD.exec(key(tokens[i + 1]));
  if ((full ?? abbr) && dm) {
    let j = i + 2;
    let y: number | null = null;
    if (yearOf(tokens[j])) { y = yearOf(tokens[j]); j++; }
    if (full === undefined && y === null) return null;
    return { date: makeDate(Number(dm[1]), (full ?? abbr)!, y, today), len: j - i };
  }
  return null;
}

/** Find a date phrase in `text`; returns the title with the phrase removed. Default: tomorrow. */
export function parseReminderText(text: string, today: string): ParsedReminder {
  const tokens = text.trim().replace(LEAD_VERBS, '').split(/\s+/).filter(Boolean);
  let found: { date: string; at: number; len: number } | null = null;

  // Priority: explicit date > today/tomorrow > weekday.
  for (let i = 0; i < tokens.length && !found; i++) {
    const e = explicitDateAt(tokens, i, today);
    if (e) found = { date: e.date, at: i, len: e.len };
  }
  for (let i = 0; i < tokens.length && !found; i++) {
    const k = key(tokens[i]);
    if (k === 'today' || k === 'hoje') found = { date: today, at: i, len: 1 };
    else if (k === 'tomorrow' || k === 'amanha') found = { date: addDays(today, 1), at: i, len: 1 };
  }
  for (let i = 0; i < tokens.length && !found; i++) {
    const k = key(tokens[i]);
    const wd = WEEKDAYS[k];
    if (wd === undefined) continue;
    if (key(tokens[i + 1]) === 'via') continue; // "segunda via do boleto" = second copy, not Monday
    const len = key(tokens[i + 1]) === 'feira' && !k.includes('-') ? 2 : 1;
    found = { date: addDays(today, ((wd - weekday(today) + 7) % 7) || 7), at: i, len };
  }
  if (!found) return { title: tokens.join(' '), date: addDays(today, 1), matched: false };

  let from = found.at;
  while (from > 0 && LEAD_IN.has(key(tokens[from - 1]))) from--;
  const title = trimPunct([...tokens.slice(0, from), ...tokens.slice(found.at + found.len)].join(' ')).replace(/^[-\s]+|[-\s]+$/g, '');
  return { title, date: found.date, matched: true };
}
