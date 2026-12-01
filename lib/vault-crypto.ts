// Vault encryption, done entirely in the browser with WebCrypto. The server stores only
// ciphertext. Design (see .claude/skills/document-vault):
//   master key  = PBKDF2-SHA256(passphrase, random salt, 600k iterations) → AES-GCM-256, non-extractable
//   per document: random AES-GCM-256 data key; it encrypts the file and the sensitive fields
//   the data key is stored wrapped (encrypted) by the master key
//   every encryption uses a fresh random 96-bit IV; additional data binds each blob to its role

import type { PrfEntry, VaultDoc, VaultMeta } from '../shared/types.ts';
import { translate } from './i18n/index.ts';
import { dateLanguage } from './format.ts';

// User-facing error texts follow the UI language the app shell set.
const msg = (key: string): string => translate(dateLanguage(), key);

const subtle = globalThis.crypto.subtle;
const enc = new TextEncoder(), dec = new TextDecoder();
export const ITERATIONS = 600_000;
const CHECK = 'life-admin-vault-v1';

export interface VaultSetupValues { salt: string; iterations: number; check_iv: string; check_ct: string }
export interface EncryptedPayload {
  enc_meta: string;
  enc_meta_iv: string;
  wrapped_key: string;
  wrapped_key_iv: string;
  file_iv?: string;
}
type DocKeys = Pick<VaultDoc, 'wrapped_key' | 'wrapped_key_iv' | 'enc_meta' | 'enc_meta_iv'> & { file_iv?: string | null };

export function toB64(buf: ArrayBuffer | Uint8Array): string {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export function fromB64(s: string): Uint8Array<ArrayBuffer> {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

const newIv = (): Uint8Array<ArrayBuffer> => globalThis.crypto.getRandomValues(new Uint8Array(12));
const aad = (label: string): Uint8Array<ArrayBuffer> => enc.encode(`life-admin:${label}`);

async function deriveMaster(passphrase: string, salt: Uint8Array<ArrayBuffer>, iterations: number): Promise<CryptoKey> {
  const base = await subtle.importKey('raw', enc.encode(passphrase.normalize('NFKC')), 'PBKDF2', false, ['deriveKey']);
  return subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, base,
    { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

/** First-time setup: returns what the server stores (salt + an encrypted check value). */
export async function createVault(passphrase: string, iterations = ITERATIONS): Promise<{ setup: VaultSetupValues; key: CryptoKey }> {
  if (typeof passphrase !== 'string' || passphrase.length < 10) throw new Error(msg('vault.crypto.short'));
  const salt = globalThis.crypto.getRandomValues(new Uint8Array(16));
  const key = await deriveMaster(passphrase, salt, iterations);
  const checkIv = newIv();
  const ct = await subtle.encrypt({ name: 'AES-GCM', iv: checkIv, additionalData: aad('check') }, key, enc.encode(CHECK));
  return { setup: { salt: toB64(salt), iterations, check_iv: toB64(checkIv), check_ct: toB64(ct) }, key };
}

/** Unlock with the passphrase; throws if it is wrong. */
export async function unlockVault(passphrase: string, setup: { salt?: string; iterations?: string | number; check_iv?: string; check_ct?: string }): Promise<CryptoKey> {
  if (!setup.salt || !setup.iterations || !setup.check_iv || !setup.check_ct) throw new Error(msg('vault.crypto.not_setup'));
  const key = await deriveMaster(passphrase, fromB64(setup.salt), Number(setup.iterations));
  try {
    const pt = await subtle.decrypt({ name: 'AES-GCM', iv: fromB64(setup.check_iv), additionalData: aad('check') }, key, fromB64(setup.check_ct));
    if (dec.decode(pt) !== CHECK) throw new Error('mismatch');
  } catch {
    throw new Error(msg('vault.crypto.wrong'));
  }
  return key;
}

async function unwrapDataKey(master: CryptoKey, doc: DocKeys): Promise<CryptoKey> {
  const raw = await subtle.decrypt({ name: 'AES-GCM', iv: fromB64(doc.wrapped_key_iv), additionalData: aad('key') }, master, fromB64(doc.wrapped_key));
  return subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

/** Encrypt a new document. Returns the API payload plus the encrypted file bytes (or null). */
export async function encryptDocument(master: CryptoKey, meta: VaultMeta | Record<string, unknown>, fileBytes: Uint8Array<ArrayBuffer> | null = null):
  Promise<{ payload: EncryptedPayload; fileCipher: Uint8Array<ArrayBuffer> | null }> {
  const dataKeyRaw = globalThis.crypto.getRandomValues(new Uint8Array(32));
  const dataKey = await subtle.importKey('raw', dataKeyRaw, 'AES-GCM', false, ['encrypt', 'decrypt']);
  const keyIv = newIv(), metaIv = newIv();
  const wrapped = await subtle.encrypt({ name: 'AES-GCM', iv: keyIv, additionalData: aad('key') }, master, dataKeyRaw);
  dataKeyRaw.fill(0);
  const encMeta = await subtle.encrypt({ name: 'AES-GCM', iv: metaIv, additionalData: aad('meta') }, dataKey, enc.encode(JSON.stringify(meta)));
  const payload: EncryptedPayload = {
    enc_meta: toB64(encMeta), enc_meta_iv: toB64(metaIv),
    wrapped_key: toB64(wrapped), wrapped_key_iv: toB64(keyIv),
  };
  let fileCipher: Uint8Array<ArrayBuffer> | null = null;
  if (fileBytes) {
    const fileIv = newIv();
    fileCipher = new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv: fileIv, additionalData: aad('file') }, dataKey, fileBytes));
    payload.file_iv = toB64(fileIv);
  }
  return { payload, fileCipher };
}

/** Re-encrypt changed sensitive fields of an existing document (same data key). */
export async function reencryptMeta(master: CryptoKey, doc: DocKeys, meta: VaultMeta): Promise<Pick<EncryptedPayload, 'enc_meta' | 'enc_meta_iv'>> {
  const dataKey = await unwrapDataKey(master, doc);
  const metaIv = newIv();
  const encMeta = await subtle.encrypt({ name: 'AES-GCM', iv: metaIv, additionalData: aad('meta') }, dataKey, enc.encode(JSON.stringify(meta)));
  return { enc_meta: toB64(encMeta), enc_meta_iv: toB64(metaIv) };
}

export async function decryptMeta(master: CryptoKey, doc: DocKeys): Promise<VaultMeta> {
  const dataKey = await unwrapDataKey(master, doc);
  const pt = await subtle.decrypt({ name: 'AES-GCM', iv: fromB64(doc.enc_meta_iv), additionalData: aad('meta') }, dataKey, fromB64(doc.enc_meta));
  return JSON.parse(dec.decode(pt)) as VaultMeta;
}

export async function decryptFile(master: CryptoKey, doc: DocKeys, cipherBytes: Uint8Array<ArrayBuffer>): Promise<ArrayBuffer> {
  if (!doc.file_iv) throw new Error(msg('vault.crypto.no_file'));
  const dataKey = await unwrapDataKey(master, doc);
  return subtle.decrypt({ name: 'AES-GCM', iv: fromB64(doc.file_iv), additionalData: aad('file') }, dataKey, cipherBytes);
}

// ---- Face ID (passkey PRF) unlock ------------------------------------------------------------
// The master key bits are the same 256 bits PBKDF2 gives the passphrase path. After one passphrase
// unlock the browser wraps them with a key derived from the passkey's PRF output:
//   wrapKey = HKDF-SHA256(prfOutput, salt = empty, info = "life-admin vault prf v1") → AES-GCM-256
//   AAD     = "prf-v1:" + vaultSalt + ":" + credentialId   (a wrap for another vault or passkey never opens)
// The server only stores the wrapped blob; the PRF output and the raw bits never leave the browser,
// and callers zero the bits right after use.
const PRF_INFO = 'life-admin vault prf v1';
const prfAad = (vaultSalt: string, credentialId: string): Uint8Array<ArrayBuffer> => enc.encode(`prf-v1:${vaultSalt}:${credentialId}`);


/** The raw 256-bit master key bits (callers must `fill(0)` them after use). Throws "Wrong passphrase". */
export async function deriveMasterBits(passphrase: string, setup: { salt?: string; iterations?: string | number; check_iv?: string; check_ct?: string }): Promise<Uint8Array<ArrayBuffer>> {
  if (!setup.salt || !setup.iterations || !setup.check_iv || !setup.check_ct) throw new Error(msg('vault.crypto.not_setup'));
  const base = await subtle.importKey('raw', enc.encode(passphrase.normalize('NFKC')), 'PBKDF2', false, ['deriveBits']);
  const bits = new Uint8Array(await subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: fromB64(setup.salt), iterations: Number(setup.iterations) }, base, 256));
  try {
    const key = await subtle.importKey('raw', bits, 'AES-GCM', false, ['decrypt']);
    const pt = await subtle.decrypt({ name: 'AES-GCM', iv: fromB64(setup.check_iv), additionalData: aad('check') }, key, fromB64(setup.check_ct));
    if (dec.decode(pt) !== CHECK) throw new Error('mismatch');
  } catch {
    bits.fill(0);
    throw new Error(msg('vault.crypto.wrong'));
  }
  return bits;
}

/** The vault master key from its raw bits. Non-extractable, so page scripts can never read it back. */
export function importMasterKey(bits: Uint8Array): Promise<CryptoKey> {
  if (bits.length !== 32) throw new Error('Bad key length');
  return subtle.importKey('raw', bits as Uint8Array<ArrayBuffer>, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

async function prfWrapKey(prfOutput: ArrayBuffer): Promise<CryptoKey> {
  if (prfOutput.byteLength < 32) throw new Error('Bad PRF output');
  const base = await subtle.importKey('raw', prfOutput, 'HKDF', false, ['deriveKey']);
  return subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: enc.encode(PRF_INFO) }, base,
    { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

export async function wrapMasterBits(bits: Uint8Array, prfOutput: ArrayBuffer, vaultSalt: string, credentialId: string, prfSalt: string): Promise<PrfEntry> {
  const key = await prfWrapKey(prfOutput);
  const iv = newIv();
  const wrapped = await subtle.encrypt({ name: 'AES-GCM', iv, additionalData: prfAad(vaultSalt, credentialId) }, key, bits as Uint8Array<ArrayBuffer>);
  return { credential_id: credentialId, prf_salt: prfSalt, iv: toB64(iv), wrapped: toB64(wrapped) };
}

/** Confirm a key really is this vault's master key (decrypts the setup check value). Throws otherwise. */
export async function verifyMasterKey(key: CryptoKey, setup: { check_iv?: string; check_ct?: string }): Promise<void> {
  try {
    if (!setup.check_iv || !setup.check_ct) throw new Error('missing');
    const pt = await subtle.decrypt({ name: 'AES-GCM', iv: fromB64(setup.check_iv), additionalData: aad('check') }, key, fromB64(setup.check_ct));
    if (dec.decode(pt) !== CHECK) throw new Error('mismatch');
  } catch {
    throw new Error(msg('vault.crypto.face_failed'));
  }
}

/** Unwrap with the PRF output → the vault master key (non-extractable). Throws if the output, vault or passkey is wrong. */
export async function unwrapWithPrf(entry: PrfEntry, prfOutput: ArrayBuffer, vaultSalt: string): Promise<CryptoKey> {
  let bits: Uint8Array | null = null;
  try {
    const key = await prfWrapKey(prfOutput);
    bits = new Uint8Array(await subtle.decrypt({ name: 'AES-GCM', iv: fromB64(entry.iv), additionalData: prfAad(vaultSalt, entry.credential_id) }, key, fromB64(entry.wrapped)));
    return await importMasterKey(bits);
  } catch {
    throw new Error(msg('vault.crypto.face_failed'));
  } finally {
    bits?.fill(0);
  }
}
