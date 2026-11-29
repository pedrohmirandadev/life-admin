// Statement parsers: Nubank account CSV, Nubank card CSV, OFX 1.x (SGML) and 2.x (XML).
// Pure functions. Amounts are parsed from strings straight into integer minor units — never floats.

import { badRequest } from '../core/http.ts';
import { isValidDate } from '../core/dates.ts';
import type { ImportSource } from '../../shared/types.ts';

export interface ParsedRow {
  /** 1-based line (CSV) or transaction number (OFX) — what the preview shows and overrides refer to. */
  line: number;
  date: string | null;
  /** Signed: expenses negative, income positive. */
  amountMinor: number | null;
  payee: string | null;
  note: string | null;
  /** The source's own id (Identificador, FITID); null when the layer must hash one. */
  ref: string | null;
  error?: string;
}

export interface ParsedFile {
  source: ImportSource;
  rows: ParsedRow[];
  balance: { amountMinor: number; date: string } | null;
}

/** "-45.90", "45,90", "1.234,56", "1,234.56", "R$ 1.000,5" → minor units. Ambiguous input throws. */
export function parseAmount(input: string): number {
  let s = String(input ?? '').replace(/[\s ]|R\$|US\$|\$/g, '');
  let sign = 1;
  if (s.startsWith('-')) { sign = -1; s = s.slice(1); } else if (s.startsWith('+')) s = s.slice(1);
  if (s.startsWith('(') && s.endsWith(')')) { sign = -1; s = s.slice(1, -1); }
  if (!/^[\d.,]+$/.test(s) || !/\d/.test(s)) throw new Error(`Not an amount: "${input}"`);
  const lastDot = s.lastIndexOf('.'), lastComma = s.lastIndexOf(',');
  const last = Math.max(lastDot, lastComma);
  let intPart = s, frac = '';
  if (last >= 0) {
    const sep = s[last]!;
    const after = s.slice(last + 1);
    const other = sep === '.' ? ',' : '.';
    const sepCount = s.split(sep).length - 1;
    if (s.includes(other) || (sepCount === 1 && after.length >= 1 && after.length <= 2)) {
      // The last separator is the decimal mark.
      if (sepCount > 1 || after.length < 1 || after.length > 2) throw new Error(`Ambiguous amount: "${input}"`);
      intPart = s.slice(0, last);
      frac = after;
    } else if (!(sepCount > 1 && after.length === 3)) {
      throw new Error(`Ambiguous amount: "${input}"`); // "1.234" could be 1234 or 1,234
    }
  }
  const groups = intPart.split(/[.,]/);
  const head = groups[0] ?? '';
  if (groups.length > 1 && (groups.slice(1).some((g) => g.length !== 3) || head.length === 0 || head.length > 3)) {
    throw new Error(`Ambiguous amount: "${input}"`);
  }
  const digits = groups.join('');
  if (!/^\d+$/.test(digits)) throw new Error(`Not an amount: "${input}"`);
  const minor = Number(digits) * 100 + Number((frac + '00').slice(0, 2));
  if (!Number.isSafeInteger(minor)) throw new Error('Amount too large');
  return sign * minor;
}

// ---------------------------------------------------------------- CSV
export interface CsvRow { line: number; cells: string[] }

/** Small RFC 4180 reader (quotes, doubled quotes, CRLF, BOM). Delimiter `,` or `;` from the first line. */
export function parseCsv(text: string): CsvRow[] {
  const src = text.replace(/^﻿/, '');
  const firstLine = src.split(/\r?\n/, 1)[0] ?? '';
  const delim = (firstLine.match(/;/g)?.length ?? 0) > (firstLine.match(/,/g)?.length ?? 0) ? ';' : ',';
  const rows: CsvRow[] = [];
  let cells: string[] = [], cur = '', quoted = false, line = 1, startLine = 1, any = false;
  const endRecord = (): void => {
    cells.push(cur);
    if (any || cells.length > 1 || cells[0]!.trim() !== '') rows.push({ line: startLine, cells: cells.map((c) => c.trim()) });
    cells = []; cur = ''; any = false;
  };
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]!;
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') { cur += '"'; i++; } else quoted = false;
      } else { if (ch === '\n') line++; cur += ch; }
    } else if (ch === '"') { quoted = true; any = true; }
    else if (ch === delim) { cells.push(cur); cur = ''; any = true; }
    else if (ch === '\n') { endRecord(); line++; startLine = line; }
    else if (ch !== '\r') cur += ch;
  }
  if (cur !== '' || cells.length || any) endRecord();
  return rows;
}

const plain = (s: string): string => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();

function parseCsvDate(s: string): string | null {
  const t = s.trim();
  let iso: string | null = null;
  let m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(t);
  if (m) iso = `${m[3]}-${m[2]}-${m[1]}`;
  m = /^(\d{4})-(\d{2})-(\d{2})/.exec(t);
  if (m) iso = `${m[1]}-${m[2]}-${m[3]}`;
  return iso && isValidDate(iso) ? iso : null;
}

const HEAD_PREFIX = /^(transferencia|compra|pagamento|pix|debito|credito|resgate|aplicacao|estorno|saque|deposito|boleto)/;

/** "Transferência enviada pelo Pix - NAME - •••.123.456-•• - BANCO" → "NAME". */
function cleanDescription(desc: string): string {
  const parts = desc.split(' - ').map((p) => p.trim()).filter(Boolean);
  if (parts.length >= 2 && HEAD_PREFIX.test(plain(parts[0]!))) return parts[1]!;
  return desc.trim();
}

function findColumns(header: string[], names: Record<string, string[]>): Record<string, number> {
  const norm = header.map(plain);
  const out: Record<string, number> = {};
  for (const [key, aliases] of Object.entries(names)) out[key] = norm.findIndex((h) => aliases.includes(h));
  return out;
}

function fail(row: ParsedRow, error: string): ParsedRow {
  return { ...row, error };
}

export function parseNubankAccountCsv(text: string): ParsedFile {
  const csv = parseCsv(text);
  const col = findColumns(csv[0]?.cells ?? [], { date: ['data'], amount: ['valor'], id: ['identificador'], desc: ['descricao', 'descricao '] });
  if (col.date! < 0 || col.amount! < 0) throw badRequest('This does not look like a Nubank account statement (Data, Valor, Identificador, Descrição)');
  const rows: ParsedRow[] = csv.slice(1).map((r) => {
    const row: ParsedRow = { line: r.line, date: null, amountMinor: null, payee: null, note: null, ref: null };
    const desc = col.desc! >= 0 ? (r.cells[col.desc!] ?? '') : '';
    row.payee = cleanDescription(desc).slice(0, 120) || null;
    row.note = desc && desc !== row.payee ? desc.slice(0, 500) : null;
    row.ref = (col.id! >= 0 ? r.cells[col.id!] : '')?.slice(0, 120) || null;
    row.date = parseCsvDate(r.cells[col.date!] ?? '');
    if (!row.date) return fail(row, 'Unreadable date');
    try { row.amountMinor = parseAmount(r.cells[col.amount!] ?? ''); } catch (e) { return fail(row, (e as Error).message); }
    if (row.amountMinor === 0) return fail(row, 'Zero amount');
    return row;
  });
  return { source: 'nubank_account_csv', rows, balance: null };
}

const CARD_PAYMENT = /pagamento (recebido|de fatura|da fatura|on ?line)|pagto/;

export function parseNubankCardCsv(text: string): ParsedFile {
  const csv = parseCsv(text);
  const col = findColumns(csv[0]?.cells ?? [], { date: ['date', 'data'], title: ['title', 'descricao', 'description'], amount: ['amount', 'valor'] });
  if (col.date! < 0 || col.title! < 0 || col.amount! < 0) throw badRequest('This does not look like a Nubank card statement (date, title, amount)');
  const rows: ParsedRow[] = csv.slice(1).map((r) => {
    const title = r.cells[col.title!] ?? '';
    const row: ParsedRow = { line: r.line, date: null, amountMinor: null, payee: title.slice(0, 120) || null, note: null, ref: null };
    row.date = parseCsvDate(r.cells[col.date!] ?? '');
    if (!row.date) return fail(row, 'Unreadable date');
    let amount: number;
    try { amount = parseAmount(r.cells[col.amount!] ?? ''); } catch (e) { return fail(row, (e as Error).message); }
    if (amount === 0) return fail(row, 'Zero amount');
    // Card files list purchases as positive and payments/refunds as negative: flip. Payments are always credits.
    row.amountMinor = CARD_PAYMENT.test(plain(title)) ? Math.abs(amount) : -amount;
    return row;
  });
  return { source: 'nubank_card_csv', rows, balance: null };
}

// ---------------------------------------------------------------- OFX
const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const decode = (s: string): string =>
  s.replace(/&(#\d+|#x[0-9a-f]+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });

function tag(block: string, name: string): string | null {
  const m = new RegExp(`<${name}>([^<\\r\\n]*)`, 'i').exec(block);
  if (!m) return null;
  const v = decode(m[1]!.trim());
  return v === '' ? null : v;
}

function ofxDate(s: string | null): string | null {
  const m = /^(\d{4})(\d{2})(\d{2})/.exec(s ?? '');
  if (!m) return null;
  const iso = `${m[1]}-${m[2]}-${m[3]}`;
  return isValidDate(iso) ? iso : null;
}

export function parseOfx(text: string): ParsedFile {
  const rows: ParsedRow[] = [];
  const re = /<STMTTRN>([\s\S]*?)(?=<\/STMTTRN>|<STMTTRN>|<\/BANKTRANLIST>|<\/CCSTMTRS>|<\/STMTRS>|$)/gi;
  let m: RegExpExecArray | null;
  let n = 0;
  while ((m = re.exec(text))) {
    const block = m[1]!;
    n++;
    const name = tag(block, 'NAME'), memo = tag(block, 'MEMO');
    const row: ParsedRow = {
      line: n, date: ofxDate(tag(block, 'DTPOSTED')), amountMinor: null,
      payee: (name ?? memo)?.slice(0, 120) ?? null, note: name && memo && memo !== name ? memo.slice(0, 500) : null,
      ref: tag(block, 'FITID')?.slice(0, 120) ?? null,
    };
    if (!row.date) { rows.push(fail(row, 'Unreadable date')); continue; }
    try { row.amountMinor = parseAmount(tag(block, 'TRNAMT') ?? ''); } catch (e) { rows.push(fail(row, (e as Error).message)); continue; }
    if (row.amountMinor === 0) { rows.push(fail(row, 'Zero amount')); continue; }
    rows.push(row);
  }
  let balance: ParsedFile['balance'] = null;
  const lb = /<LEDGERBAL>([\s\S]*?)(?:<\/LEDGERBAL>|$)/i.exec(text);
  if (lb) {
    const date = ofxDate(tag(lb[1]!, 'DTASOF'));
    try {
      const amountMinor = parseAmount(tag(lb[1]!, 'BALAMT') ?? '');
      if (date) balance = { amountMinor, date };
    } catch { /* no usable balance */ }
  }
  return { source: 'ofx', rows, balance };
}

// ---------------------------------------------------------------- detection
export function detectSource(content: string): ImportSource {
  const text = content.replace(/^﻿/, '').trimStart();
  if (/^(OFXHEADER|<\?xml|<\?OFX|<OFX)/i.test(text) || /<OFX[\s>]/i.test(text.slice(0, 4000))) return 'ofx';
  const header = (text.split(/\r?\n/, 1)[0] ?? '').split(/[,;]/).map(plain);
  if (header.includes('identificador') && header.includes('valor') && header.includes('data')) return 'nubank_account_csv';
  if (header.includes('date') && header.includes('title') && header.includes('amount')) return 'nubank_card_csv';
  throw badRequest('Unrecognised file. Use a Nubank CSV (account or card) or an OFX statement.');
}

export function parseStatement(content: string, source: ImportSource): ParsedFile {
  if (source === 'ofx') return parseOfx(content);
  return source === 'nubank_card_csv' ? parseNubankCardCsv(content) : parseNubankAccountCsv(content);
}
