// WebAuthn (passkey) verification with WebCrypto only. attestation 'none': we do not trust or
// verify attestation statements; what matters is that the same key later signs login challenges.
// No secrets, keys or signatures are ever logged here.

import { decodeCbor, decodeCborPrefix } from './cbor.ts';

const te = new TextEncoder(), td = new TextDecoder();
export type CoseAlg = -7 | -257;

// ---- base64url -------------------------------------------------------------------
export function b64urlEncode(bytes: ArrayBuffer | Uint8Array): string {
  let s = '';
  for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b);
  return btoa(s).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

export function b64urlDecode(s: string): Uint8Array<ArrayBuffer> {
  if (typeof s !== 'string' || !/^[A-Za-z0-9_-]*$/.test(s)) throw new Error('Invalid base64url');
  const pad = s.length % 4 === 0 ? '' : '='.repeat(4 - (s.length % 4));
  const bin = atob(s.replaceAll('-', '+').replaceAll('_', '/') + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

const sha256 = async (d: Uint8Array): Promise<Uint8Array<ArrayBuffer>> =>
  new Uint8Array(await crypto.subtle.digest('SHA-256', d as Uint8Array<ArrayBuffer>));

function concat(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a[i]! ^ b[i]!;
  return d === 0;
}

// ---- authenticator data ----------------------------------------------------------
export interface AuthData {
  rpIdHash: Uint8Array;
  up: boolean;
  uv: boolean;
  signCount: number;
  credentialId?: Uint8Array;
  publicKey?: Map<number, unknown>;
}

export function parseAuthData(bytes: Uint8Array): AuthData {
  if (bytes.length < 37) throw new Error('Authenticator data too short');
  const flags = bytes[32]!;
  const out: AuthData = {
    rpIdHash: bytes.slice(0, 32),
    up: (flags & 0x01) !== 0,
    uv: (flags & 0x04) !== 0,
    signCount: ((bytes[33]! << 24) | (bytes[34]! << 16) | (bytes[35]! << 8) | bytes[36]!) >>> 0,
  };
  if (flags & 0x40) { // attested credential data
    if (bytes.length < 55) throw new Error('Authenticator data too short');
    const idLen = (bytes[53]! << 8) | bytes[54]!;
    if (idLen === 0 || idLen > 1023 || 55 + idLen > bytes.length) throw new Error('Bad credential id length');
    out.credentialId = bytes.slice(55, 55 + idLen);
    const { value, length } = decodeCborPrefix(bytes.subarray(55 + idLen));
    if (55 + idLen + length !== bytes.length && !(flags & 0x80)) throw new Error('Unexpected data after the credential key');
    if (!(value instanceof Map)) throw new Error('Bad credential public key');
    for (const k of value.keys()) if (typeof k !== 'number') throw new Error('Bad credential public key');
    out.publicKey = value as Map<number, unknown>;
  }
  return out;
}

// ---- COSE → JWK ------------------------------------------------------------------
function bytesField(m: Map<number, unknown>, k: number): Uint8Array {
  const v = m.get(k);
  if (!(v instanceof Uint8Array)) throw new Error('Unsupported key type');
  return v;
}

export function coseToJwk(cose: Map<number, unknown>): { jwk: JsonWebKey; alg: -7 | -257 } {
  const kty = cose.get(1), alg = cose.get(3);
  if (kty === 2 && cose.get(-1) === 1 && alg === -7) {
    const x = bytesField(cose, -2), y = bytesField(cose, -3);
    if (x.length !== 32 || y.length !== 32) throw new Error('Unsupported key type');
    return { jwk: { kty: 'EC', crv: 'P-256', x: b64urlEncode(x), y: b64urlEncode(y), ext: true }, alg: -7 };
  }
  if (kty === 3 && alg === -257) {
    const n = bytesField(cose, -1), e = bytesField(cose, -2);
    const nTrim = n[0] === 0 ? n.subarray(1) : n;
    if (nTrim.length < 256) throw new Error('Unsupported key type'); // < 2048 bits
    if (e.length !== 3 || e[0] !== 1 || e[1] !== 0 || e[2] !== 1) throw new Error('Unsupported key type'); // e = 65537 only
    return { jwk: { kty: 'RSA', alg: 'RS256', n: b64urlEncode(nTrim), e: b64urlEncode(e), ext: true }, alg: -257 };
  }
  throw new Error('Unsupported key type');
}

// ---- ECDSA signature: ASN.1 DER → raw r‖s ----------------------------------------
export function derToRawEcdsa(der: Uint8Array): Uint8Array {
  let p = 0;
  const readLen = (): number => {
    let n = der[p++]!;
    if (n === undefined) throw new Error('Bad signature');
    if (n & 0x80) {
      const c = n & 0x7f;
      if (c < 1 || c > 2) throw new Error('Bad signature');
      n = 0;
      for (let i = 0; i < c; i++) n = (n << 8) | (der[p++] ?? 0);
    }
    return n;
  };
  if (der[p++] !== 0x30) throw new Error('Bad signature');
  const total = readLen();
  if (p + total !== der.length) throw new Error('Bad signature');
  const out = new Uint8Array(64);
  for (let part = 0; part < 2; part++) {
    if (der[p++] !== 0x02) throw new Error('Bad signature');
    const len = readLen();
    if (len < 1 || p + len > der.length) throw new Error('Bad signature');
    let v = der.subarray(p, p + len);
    p += len;
    while (v.length > 32 && v[0] === 0) v = v.subarray(1);
    if (v.length > 32) throw new Error('Bad signature');
    out.set(v, part * 32 + (32 - v.length));
  }
  if (p !== der.length) throw new Error('Bad signature');
  return out;
}

// ---- verification ----------------------------------------------------------------
interface ClientData { type: string; challenge: string; origin: string; crossOrigin?: boolean }

function parseClientData(b64: string, type: 'webauthn.create' | 'webauthn.get', expectedChallenge: string, expectedOrigins: string[]): Uint8Array<ArrayBuffer> {
  const raw = b64urlDecode(b64);
  let cd: ClientData;
  try { cd = JSON.parse(td.decode(raw)) as ClientData; } catch { throw new Error('Bad clientDataJSON'); }
  if (!cd || typeof cd !== 'object') throw new Error('Bad clientDataJSON');
  if (cd.crossOrigin === true) throw new Error('Cross-origin requests are not allowed');
  if (cd.type !== type) throw new Error('Wrong ceremony type');
  if (typeof cd.challenge !== 'string' || !equalBytes(te.encode(cd.challenge), te.encode(expectedChallenge))) throw new Error('Challenge mismatch');
  if (typeof cd.origin !== 'string' || !expectedOrigins.includes(cd.origin)) throw new Error('Origin not allowed');
  return raw;
}

async function checkAuthData(ad: AuthData, rpId: string): Promise<void> {
  if (!equalBytes(ad.rpIdHash, await sha256(te.encode(rpId)))) throw new Error('RP ID mismatch');
  if (!ad.up) throw new Error('User presence missing');
  if (!ad.uv) throw new Error('User verification missing');
}

export async function verifyRegistration(input: {
  attestationObject: string; clientDataJSON: string; expectedChallenge: string; expectedOrigins: string[]; rpId: string;
}): Promise<{ credentialId: string; jwk: JsonWebKey; alg: -7 | -257; signCount: number }> {
  parseClientData(input.clientDataJSON, 'webauthn.create', input.expectedChallenge, input.expectedOrigins);
  const att = decodeCbor(b64urlDecode(input.attestationObject));
  if (!(att instanceof Map)) throw new Error('Bad attestation object');
  const authDataBytes = att.get('authData');
  if (!(authDataBytes instanceof Uint8Array)) throw new Error('Bad attestation object');
  const ad = parseAuthData(authDataBytes);
  await checkAuthData(ad, input.rpId);
  if (!ad.credentialId || !ad.publicKey) throw new Error('No credential in attestation');
  const { jwk, alg } = coseToJwk(ad.publicKey);
  return { credentialId: b64urlEncode(ad.credentialId), jwk, alg, signCount: ad.signCount };
}

export async function verifyAssertion(input: {
  authenticatorData: string; clientDataJSON: string; signature: string; expectedChallenge: string;
  expectedOrigins: string[]; rpId: string; jwk: JsonWebKey; alg: -7 | -257; storedSignCount: number;
}): Promise<{ signCount: number }> {
  const cdRaw = parseClientData(input.clientDataJSON, 'webauthn.get', input.expectedChallenge, input.expectedOrigins);
  const adBytes = b64urlDecode(input.authenticatorData);
  const ad = parseAuthData(adBytes);
  await checkAuthData(ad, input.rpId);

  const signed = concat(adBytes, await sha256(cdRaw));
  const sig = b64urlDecode(input.signature);
  let ok: boolean;
  if (input.alg === -7) {
    const key = await crypto.subtle.importKey('jwk', input.jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
    ok = await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, derToRawEcdsa(sig) as Uint8Array<ArrayBuffer>, signed);
  } else if (input.alg === -257) {
    const key = await crypto.subtle.importKey('jwk', input.jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
    ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, sig, signed);
  } else throw new Error('Unsupported key type');
  if (!ok) throw new Error('Bad signature');

  if (ad.signCount !== 0 && input.storedSignCount !== 0 && ad.signCount <= input.storedSignCount) {
    throw new Error('Sign count went backwards');
  }
  return { signCount: ad.signCount };
}
