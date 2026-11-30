// Test-only WebAuthn builder: generates a P-256 key and hand-builds registration / assertion
// responses the way an authenticator would, with a tiny CBOR encoder.

const te = new TextEncoder();

export function b64u(bytes: ArrayBuffer | Uint8Array): string {
  let s = '';
  for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b);
  return btoa(s).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}
export function unb64u(s: string): Uint8Array<ArrayBuffer> {
  const bin = atob(s.replaceAll('-', '+').replaceAll('_', '/'));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

export function concat(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

function head(major: number, n: number): Uint8Array {
  if (n < 24) return Uint8Array.of((major << 5) | n);
  if (n < 256) return Uint8Array.of((major << 5) | 24, n);
  if (n < 65536) return Uint8Array.of((major << 5) | 25, n >> 8, n & 255);
  return Uint8Array.of((major << 5) | 26, (n >>> 24) & 255, (n >> 16) & 255, (n >> 8) & 255, n & 255);
}

export type Cbor = number | string | Uint8Array | boolean | null | Cbor[] | Map<number | string, Cbor>;

export function encodeCbor(v: Cbor): Uint8Array {
  if (v === null) return Uint8Array.of(0xf6);
  if (v === true) return Uint8Array.of(0xf5);
  if (v === false) return Uint8Array.of(0xf4);
  if (typeof v === 'number') return v >= 0 ? head(0, v) : head(1, -1 - v);
  if (typeof v === 'string') { const b = te.encode(v); return concat(head(3, b.length), b); }
  if (v instanceof Uint8Array) return concat(head(2, v.length), v);
  if (Array.isArray(v)) return concat(head(4, v.length), ...v.map(encodeCbor));
  return concat(head(5, v.size), ...[...v].flatMap(([k, x]) => [encodeCbor(k), encodeCbor(x)]));
}

export async function sha256(data: Uint8Array): Promise<Uint8Array<ArrayBuffer>> {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', data as Uint8Array<ArrayBuffer>));
}

/** ASN.1 DER encoding of a raw r‖s ECDSA signature (what authenticators send). */
export function rawToDer(raw: Uint8Array): Uint8Array {
  const int = (x: Uint8Array): Uint8Array => {
    let i = 0;
    while (i < x.length - 1 && x[i] === 0) i++;
    let v = x.subarray(i);
    if (v[0]! & 0x80) v = concat(Uint8Array.of(0), v);
    return concat(Uint8Array.of(0x02, v.length), v);
  };
  const body = concat(int(raw.subarray(0, 32)), int(raw.subarray(32)));
  return concat(Uint8Array.of(0x30, body.length), body);
}

export const FLAG_UP = 0x01, FLAG_UV = 0x04, FLAG_AT = 0x40;

export interface Authenticator {
  rpId: string;
  origin: string;
  credentialId: Uint8Array<ArrayBuffer>;
  privateKey: CryptoKey;
  publicJwk: JsonWebKey;
}

export async function newAuthenticator(rpId: string, origin: string): Promise<Authenticator> {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  return {
    rpId, origin, privateKey: pair.privateKey,
    publicJwk: await crypto.subtle.exportKey('jwk', pair.publicKey),
    credentialId: crypto.getRandomValues(new Uint8Array(32)),
  };
}

export interface Opts { flags?: number; signCount?: number; extra?: Uint8Array; type?: string; origin?: string; rpId?: string; challenge?: string }

function authData(a: Authenticator, rpIdHash: Uint8Array, flags: number, signCount: number, attested: boolean, extra?: Uint8Array): Uint8Array {
  const counter = Uint8Array.of((signCount >>> 24) & 255, (signCount >> 16) & 255, (signCount >> 8) & 255, signCount & 255);
  const parts = [rpIdHash, Uint8Array.of(flags), counter];
  if (attested) {
    const x = unb64u(a.publicJwk.x!), y = unb64u(a.publicJwk.y!);
    const cose = new Map<number | string, Cbor>([[1, 2], [3, -7], [-1, 1], [-2, x], [-3, y]]);
    parts.push(new Uint8Array(16), Uint8Array.of(a.credentialId.length >> 8, a.credentialId.length & 255), a.credentialId, encodeCbor(cose));
  }
  if (extra) parts.push(extra);
  return concat(...parts);
}

export async function makeRegistration(a: Authenticator, challenge: string, o: Opts = {}) {
  const clientDataJSON = te.encode(JSON.stringify({ type: o.type ?? 'webauthn.create', challenge: o.challenge ?? challenge, origin: o.origin ?? a.origin }));
  const ad = authData(a, await sha256(te.encode(o.rpId ?? a.rpId)), o.flags ?? (FLAG_UP | FLAG_UV | FLAG_AT), o.signCount ?? 0, true, o.extra);
  const attestationObject = encodeCbor(new Map<string, Cbor>([['fmt', 'none'], ['attStmt', new Map()], ['authData', ad]]));
  return { attestationObject: b64u(attestationObject), clientDataJSON: b64u(clientDataJSON) };
}

export async function makeAssertion(a: Authenticator, challenge: string, o: Opts = {}) {
  const clientDataJSON = te.encode(JSON.stringify({ type: o.type ?? 'webauthn.get', challenge: o.challenge ?? challenge, origin: o.origin ?? a.origin }));
  const ad = authData(a, await sha256(te.encode(o.rpId ?? a.rpId)), o.flags ?? (FLAG_UP | FLAG_UV), o.signCount ?? 1, false);
  const signed = concat(ad, await sha256(clientDataJSON));
  const raw = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, a.privateKey, signed));
  return { authenticatorData: b64u(ad), clientDataJSON: b64u(clientDataJSON), signature: b64u(rawToDer(raw)) };
}

/** The `credential` JSON the browser client posts (see lib/passkey-client.ts). */
export async function registrationCredential(a: Authenticator, challenge: string, o: Opts = {}) {
  return { id: b64u(a.credentialId), rawId: b64u(a.credentialId), type: 'public-key', response: await makeRegistration(a, challenge, o) };
}
export async function assertionCredential(a: Authenticator, challenge: string, o: Opts = {}) {
  return { id: b64u(a.credentialId), rawId: b64u(a.credentialId), type: 'public-key', response: await makeAssertion(a, challenge, o) };
}
