// Browser side of Face ID (WebAuthn passkeys). The pure helpers also run under Node for tests.
// The PRF output is returned to the caller for immediate use and must not be stored or logged.

import { get, post } from './api.ts';
import type { PasskeyInfo, PrfEntry } from '../shared/types.ts';
import { translate } from './i18n/index.ts';
import { dateLanguage } from './format.ts';

// Messages follow the UI language the app shell set (same source as the date words).
const msg = (key: string): string => translate(dateLanguage(), key);

export function bytesToB64url(bytes: ArrayBuffer | Uint8Array): string {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let s = '';
  for (const x of b) s += String.fromCharCode(x);
  return btoa(s).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

export function b64urlToBytes(s: string): Uint8Array<ArrayBuffer> {
  const pad = s.length % 4 === 0 ? '' : '='.repeat(4 - (s.length % 4));
  const bin = atob(s.replaceAll('-', '+').replaceAll('_', '/') + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

const stdB64ToBytes = (s: string): Uint8Array<ArrayBuffer> => b64urlToBytes(s.replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, ''));
const bytesToStdB64 = (b: Uint8Array): string => btoa(String.fromCharCode(...b));

interface CredDescriptorJson { type: string; id: string }
interface CreationJson {
  challenge: string;
  rp: { id: string; name: string };
  user: { id: string; name: string; displayName: string };
  pubKeyCredParams: { type: 'public-key'; alg: number }[];
  authenticatorSelection?: AuthenticatorSelectionCriteria;
  attestation?: AttestationConveyancePreference;
  timeout?: number;
  excludeCredentials?: CredDescriptorJson[];
  extensions?: Record<string, unknown>;
}
interface RequestJson {
  challenge: string;
  rpId?: string;
  userVerification?: UserVerificationRequirement;
  timeout?: number;
  allowCredentials?: CredDescriptorJson[];
  extensions?: Record<string, unknown>;
}

/** Server JSON (base64url strings) → what navigator.credentials.create wants (ArrayBuffers). */
export function toCreationOptions(json: CreationJson): PublicKeyCredentialCreationOptions {
  return {
    ...json,
    challenge: b64urlToBytes(json.challenge),
    user: { ...json.user, id: b64urlToBytes(json.user.id) },
    excludeCredentials: (json.excludeCredentials ?? []).map((c) => ({ type: 'public-key' as const, id: b64urlToBytes(c.id) })),
    extensions: (json.extensions ?? {}) as AuthenticationExtensionsClientInputs,
  };
}

export function toRequestOptions(json: RequestJson): PublicKeyCredentialRequestOptions {
  const out: PublicKeyCredentialRequestOptions = {
    ...json,
    challenge: b64urlToBytes(json.challenge),
    allowCredentials: (json.allowCredentials ?? []).map((c) => ({ type: 'public-key' as const, id: b64urlToBytes(c.id) })),
    extensions: (json.extensions ?? {}) as AuthenticationExtensionsClientInputs,
  };
  return out;
}

export const passkeysSupported = (): boolean => typeof window !== 'undefined' && !!window.PublicKeyCredential && !!navigator.credentials;

/** Safari reports a refused gesture, a timeout and a user cancel all as NotAllowedError, so say so honestly. */
function explain(e: unknown): Error {
  if (e instanceof DOMException && (e.name === 'NotAllowedError' || e.name === 'AbortError')) return new Error(msg('vault.pk.cancelled'));
  return e instanceof Error ? e : new Error(msg('vault.pk.failed'));
}

/** Options fetched ahead of the tap, so `navigator.credentials.*` runs inside the user gesture (Safari). */
export interface Prepared { challenge_id: string; options: unknown; fetchedAt: number }
const PREPARED_MAX_AGE_MS = 4 * 60_000; // server challenges live 5 minutes

export async function prepareRegistration(): Promise<Prepared> {
  const r = await post<{ challenge_id: string; options: unknown }>('/api/passkeys/register/options', {});
  return { challenge_id: r.challenge_id, options: r.options, fetchedAt: Date.now() };
}

export async function prepareLogin(): Promise<Prepared> {
  const r = await post<{ challenge_id: string; options: unknown }>('/api/login/passkey/options', {});
  return { challenge_id: r.challenge_id, options: r.options, fetchedAt: Date.now() };
}

export const isStale = (p: Prepared, now = Date.now()): boolean => now - p.fetchedAt > PREPARED_MAX_AGE_MS || now < p.fetchedAt;

// ---- non-secret device flags (localStorage; failures are ignored) -------------------------------
export const FLAG_PRF_UNAVAILABLE = 'la:prf-unavailable';
export const FLAG_OFFER_DECLINED = 'la:faceid-vault-declined';
/** sessionStorage flag set by the Security page: lock the vault, ask for the passphrase, then enrol Face ID. */
export const FLAG_ENROL = 'la:enrol-faceid';
export interface FlagStore { getItem(k: string): string | null; setItem(k: string, v: string): void; removeItem(k: string): void }
const store = (): FlagStore | null => { try { return typeof localStorage === 'undefined' ? null : localStorage; } catch { return null; } };
export function getFlag(key: string, s: FlagStore | null = store()): boolean {
  try { return s?.getItem(key) === '1'; } catch { return false; }
}
export function setFlag(key: string, on = true, s: FlagStore | null = store()): void {
  try { if (on) s?.setItem(key, '1'); else s?.removeItem(key); } catch { /* storage unavailable: the offer may reappear, that's all */ }
}

/** Offer Face ID for the vault when passkeys are supported and some passkey has no vault entry yet (`prf_enabled` is only a hint). */
export function shouldOfferFaceId(i: {
  supported: boolean; passkeys: { credential_id?: string }[]; entryCredentialIds: string[]; unavailable: boolean; declined: boolean;
}): boolean {
  if (!i.supported || i.unavailable || i.declined) return false;
  const have = new Set(i.entryCredentialIds);
  return i.passkeys.some((p) => !(p.credential_id && have.has(p.credential_id)));
}

/** Create a passkey (Face ID / Touch ID) and store its public key on the server. */
export async function registerPasskey(label: string, prepared?: Prepared): Promise<PasskeyInfo> {
  if (!passkeysSupported()) throw new Error(msg('vault.pk.unsupported'));
  // Use options fetched before the tap when they are fresh; otherwise fetch now (may cost the gesture on Safari).
  const p = prepared && !isStale(prepared) ? prepared : await prepareRegistration();
  const challenge_id = p.challenge_id, options = p.options as CreationJson;
  let cred: PublicKeyCredential;
  try {
    cred = (await navigator.credentials.create({ publicKey: toCreationOptions(options) })) as PublicKeyCredential;
  } catch (e) { throw explain(e); }
  const r = cred.response as AuthenticatorAttestationResponse;
  const ext = cred.getClientExtensionResults() as { prf?: { enabled?: boolean } };
  const { passkey } = await post<{ passkey: PasskeyInfo }>('/api/passkeys/register/verify', {
    challenge_id, label, prf_enabled: ext.prf?.enabled === true,
    credential: { id: cred.id, rawId: bytesToB64url(cred.rawId), type: cred.type, response: { attestationObject: bytesToB64url(r.attestationObject), clientDataJSON: bytesToB64url(r.clientDataJSON) } },
  });
  return passkey;
}

/** Sign in with a passkey; the server sets the same session cookie as the password login. */
export async function loginWithPasskey(prepared?: Prepared): Promise<void> {
  if (!passkeysSupported()) throw new Error(msg('vault.pk.unsupported'));
  const p = prepared && !isStale(prepared) ? prepared : await prepareLogin();
  const challenge_id = p.challenge_id, options = p.options as RequestJson;
  let cred: PublicKeyCredential;
  try {
    cred = (await navigator.credentials.get({ publicKey: toRequestOptions(options) })) as PublicKeyCredential;
  } catch (e) { throw explain(e); }
  const r = cred.response as AuthenticatorAssertionResponse;
  await post('/api/login/passkey/verify', {
    challenge_id,
    credential: { id: cred.id, rawId: bytesToB64url(cred.rawId), type: cred.type, response: { authenticatorData: bytesToB64url(r.authenticatorData), clientDataJSON: bytesToB64url(r.clientDataJSON), signature: bytesToB64url(r.signature) } },
  });
}

/**
 * Ask the passkey for its PRF output (a secret only this device + passkey can produce).
 * With `entries`, evaluates each entry's own salt (`evalByCredential`). With no entries, pass `freshSalt`
 * (random bytes) to enrol a new wrap; the caller stores that salt in the entry. Null when there is no PRF result.
 */
export async function prfForVault(entries: PrfEntry[], freshSalt?: Uint8Array): Promise<{ credentialId: string; output: ArrayBuffer } | null> {
  if (!passkeysSupported()) return null;
  const challenge = crypto.getRandomValues(new Uint8Array(32));
  let prf: Record<string, unknown>;
  if (entries.length) prf = { evalByCredential: Object.fromEntries(entries.map((e) => [e.credential_id, { first: stdB64ToBytes(e.prf_salt) }])) };
  else if (freshSalt) prf = { eval: { first: freshSalt } };
  else return null;
  let cred: PublicKeyCredential | null;
  try {
    cred = (await navigator.credentials.get({
      publicKey: {
        challenge, rpId: window.location.hostname, userVerification: 'required', timeout: 60_000,
        allowCredentials: entries.map((e) => ({ type: 'public-key' as const, id: b64urlToBytes(e.credential_id) })),
        extensions: { prf } as AuthenticationExtensionsClientInputs,
      },
    })) as PublicKeyCredential | null;
  } catch { return null; }
  if (!cred) return null;
  const first = (cred.getClientExtensionResults() as { prf?: { results?: { first?: ArrayBuffer } } }).prf?.results?.first;
  if (!first || first.byteLength < 32) return null;
  return { credentialId: cred.id, output: first };
}

export const newPrfSalt = (): { bytes: Uint8Array<ArrayBuffer>; b64: string } => {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return { bytes, b64: bytesToStdB64(bytes) };
};

export const listPasskeys = async (): Promise<PasskeyInfo[]> => (await get<{ passkeys: PasskeyInfo[] }>('/api/passkeys')).passkeys;
