// Client-side money helpers. Amounts travel as integer minor units; floats only for display.

export function formatMoney(minor: number | null | undefined, currency = 'BRL', locale = 'pt-BR', { cents = true } = {}): string {
  if (minor === null || minor === undefined) return '—';
  return new Intl.NumberFormat(locale, {
    style: 'currency', currency,
    minimumFractionDigits: cents ? 2 : 0, maximumFractionDigits: cents ? 2 : 0,
  }).format(minor / 100);
}

/**
 * Parse what a person typed ("2.874,43", "2,874.43", "2874.43", "R$ 1.000") into minor units.
 * A separator followed by 1–2 digits at the end is the decimal mark; one followed by exactly
 * three digits groups thousands. Anything else is rejected rather than guessed.
 */
export function parseMoney(input: unknown): number {
  let s = String(input ?? '').trim().replace(/[\s ]|R\$|US\$|\$|€|£/g, '');
  if (!s) throw new Error('Enter an amount');
  let negative = false;
  if (s.startsWith('-')) { negative = true; s = s.slice(1); }
  if (!/^[\d.,]+$/.test(s)) throw new Error('Use only digits, dots and commas');
  let intPart = s, frac = '';
  const lastSep = Math.max(s.lastIndexOf('.'), s.lastIndexOf(','));
  if (lastSep >= 0) {
    const after = s.slice(lastSep + 1);
    if (after.length > 0 && after.length <= 2) {
      intPart = s.slice(0, lastSep);
      frac = after;
    } else if (after.length !== 3) {
      throw new Error('That amount looks ambiguous');
    }
  }
  const groups = intPart.split(/[.,]/);
  const head = groups[0] ?? '';
  if (groups.length > 1 && (groups.slice(1).some((g) => g.length !== 3) || head.length === 0 || head.length > 3)) {
    throw new Error('That amount looks ambiguous');
  }
  const digits = groups.join('');
  if (!/^\d+$/.test(digits)) throw new Error('Enter an amount');
  const minor = Number(digits) * 100 + Number((frac + '00').slice(0, 2));
  if (!Number.isSafeInteger(minor)) throw new Error('Amount too large');
  return negative ? -minor : minor;
}

export const toInputValue = (minor: number | null | undefined, locale = 'pt-BR'): string =>
  minor === null || minor === undefined ? '' : new Intl.NumberFormat(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(minor / 100);
