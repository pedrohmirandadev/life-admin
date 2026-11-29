// Text helpers shared by modules.

// Card-processor prefixes Brazilian statements put before the real merchant ("IFD*iFood", "PG *Spotify").
const PROCESSOR_PREFIX = /^(ifd|pg|mp|pag|ec|dl|pp|ebn|ebanx|paypal|mercpago|mercadopago|pagseguro|sumup|stone)\s*\*\s*/;

/**
 * Make statement payees comparable: lowercase, no accents, no processor prefix,
 * digits and punctuation removed, spaces collapsed. "PG *Spotify" → "spotify".
 */
export function normalizePayee(input: string | null | undefined): string {
  let s = String(input ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
  s = s.replace(PROCESSOR_PREFIX, '');
  return s.replace(/[^a-z]+/g, ' ').trim().replace(/\s+/g, ' ');
}
