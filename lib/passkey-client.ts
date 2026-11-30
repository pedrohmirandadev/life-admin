// Browser side of Face ID (WebAuthn passkeys). The pure helpers also run under Node for tests.
// The PRF output is returned to the caller for immediate use and must not be stored or logged.

import { get, post } from './api.ts';
import type { PasskeyInfo, PrfEntry } from '../shared/types.ts';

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

function explain(e: unknown): Error {
  if (e instanceof DOMException && (e.name === 'NotAllowedError' || e.name === 'AbortError')) return new Error('Face ID was cancelled');
  return e instanceof Error ? e : new Error('Face ID failed');
}

/** Create a passkey (Face ID / Touch ID) and store its public key on the server. */
export async function registerPasskey(label: string): Promise<PasskeyInfo> {
  if (!passkeysSupported()) throw new Error('This browser does not support passkeys');
  const { challenge_id, options } = await post<{ challenge_id: string; options: CreationJson }>('/api/passkeys/register/options', {});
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
export async function loginWithPasskey(): Promise<void> {
  if (!passkeysSupported()) throw new Error('This browser does not support passkeys');
  const { challenge_id, options } = await post<{ challenge_id: string; options: RequestJson }>('/api/login/passkey/options', {});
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
