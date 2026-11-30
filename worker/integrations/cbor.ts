// Minimal CBOR decoder (RFC 8949) for WebAuthn attestation objects and COSE keys.
// Supports major types 0-5 and the simple values false/true/null/undefined, definite lengths only.
// Anything else (indefinite lengths, floats, tags, deep nesting, trailing bytes) throws.

const MAX_DEPTH = 16;
const MAX_ITEMS = 10_000;

class Reader {
  pos = 0;
  items = 0;
  readonly b: Uint8Array;
  constructor(b: Uint8Array) { this.b = b; }
  need(n: number): void {
    if (n < 0 || this.pos + n > this.b.length) throw new Error('CBOR: unexpected end of data');
  }
  byte(): number {
    this.need(1);
    return this.b[this.pos++]!;
  }
  take(n: number): Uint8Array {
    this.need(n);
    const out = this.b.subarray(this.pos, this.pos + n);
    this.pos += n;
    return out;
  }
}

function readArg(r: Reader, info: number): number {
  if (info < 24) return info;
  if (info === 24) return r.byte();
  if (info === 25) { const v = r.take(2); return (v[0]! << 8) | v[1]!; }
  if (info === 26) { const v = r.take(4); return v[0]! * 2 ** 24 + (v[1]! << 16) + (v[2]! << 8) + v[3]!; }
  if (info === 27) {
    const v = r.take(8);
    const hi = v[0]! * 2 ** 24 + (v[1]! << 16) + (v[2]! << 8) + v[3]!;
    const lo = v[4]! * 2 ** 24 + (v[5]! << 16) + (v[6]! << 8) + v[7]!;
    const n = hi * 2 ** 32 + lo;
    if (!Number.isSafeInteger(n)) throw new Error('CBOR: integer too large');
    return n;
  }
  throw new Error(info === 31 ? 'CBOR: indefinite length not supported' : 'CBOR: invalid additional info');
}

function readItem(r: Reader, depth: number): unknown {
  if (depth > MAX_DEPTH) throw new Error('CBOR: nesting too deep');
  if (++r.items > MAX_ITEMS) throw new Error('CBOR: too many items');
  const head = r.byte();
  const major = head >> 5, info = head & 31;
  if (major === 7) {
    if (info === 20) return false;
    if (info === 21) return true;
    if (info === 22) return null;
    if (info === 23) return undefined;
    throw new Error('CBOR: unsupported simple value or float');
  }
  if (major === 6) throw new Error('CBOR: tags not supported');
  const n = readArg(r, info);
  switch (major) {
    case 0: return n;
    case 1: return -1 - n;
    case 2: return new Uint8Array(r.take(n)); // copy
    case 3: return new TextDecoder('utf-8', { fatal: true }).decode(r.take(n));
    case 4: {
      if (n > r.b.length - r.pos) throw new Error('CBOR: unexpected end of data');
      const arr: unknown[] = [];
      for (let i = 0; i < n; i++) arr.push(readItem(r, depth + 1));
      return arr;
    }
    case 5: {
      if (n > r.b.length - r.pos) throw new Error('CBOR: unexpected end of data');
      const map = new Map<number | string, unknown>();
      for (let i = 0; i < n; i++) {
        const k = readItem(r, depth + 1);
        if (typeof k !== 'number' && typeof k !== 'string') throw new Error('CBOR: map keys must be integers or text');
        if (map.has(k)) throw new Error('CBOR: duplicate map key');
        map.set(k, readItem(r, depth + 1));
      }
      return map;
    }
    default: throw new Error('CBOR: unsupported type');
  }
}

/** Decode one item from the start of `bytes`; also reports the bytes used (authData embeds a COSE key). */
export function decodeCborPrefix(bytes: Uint8Array): { value: unknown; length: number } {
  const r = new Reader(bytes);
  const value = readItem(r, 0);
  return { value, length: r.pos };
}

export function decodeCbor(bytes: Uint8Array): unknown {
  const { value, length } = decodeCborPrefix(bytes);
  if (length !== bytes.length) throw new Error('CBOR: trailing bytes');
  return value;
}
