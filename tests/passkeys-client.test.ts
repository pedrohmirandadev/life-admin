// Pure helpers of lib/passkey-client.ts (the browser calls themselves need a real authenticator).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  b64urlToBytes, bytesToB64url, toCreationOptions, toRequestOptions, isStale, getFlag, setFlag, shouldOfferFaceId, type FlagStore,
} from '../lib/passkey-client.ts';

test('prepared options go stale after 4 minutes (or when the clock moved back)', () => {
  const p = { challenge_id: 'x', options: {}, fetchedAt: 1_000_000 };
  assert.equal(isStale(p, 1_000_000 + 4 * 60_000), false);
  assert.equal(isStale(p, 1_000_000 + 4 * 60_000 + 1), true);
  assert.equal(isStale(p, 999_999), true);
});

test('device flags survive a broken or missing storage', () => {
  const mem = new Map<string, string>();
  const ok: FlagStore = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => void mem.set(k, v), removeItem: (k) => void mem.delete(k) };
  assert.equal(getFlag('f', ok), false);
  setFlag('f', true, ok);
  assert.equal(getFlag('f', ok), true);
  setFlag('f', false, ok);
  assert.equal(getFlag('f', ok), false);
  const broken: FlagStore = { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('denied'); }, removeItem: () => { throw new Error('denied'); } };
  assert.doesNotThrow(() => setFlag('f', true, broken));
  assert.equal(getFlag('f', broken), false);
  assert.doesNotThrow(() => setFlag('f', true, null));
  assert.equal(getFlag('f', null), false);
});

test('shouldOfferFaceId: any passkey without a vault entry, prf_enabled is not required', () => {
  const base = { supported: true, passkeys: [{ credential_id: 'a' }], entryCredentialIds: [] as string[], unavailable: false, declined: false };
  assert.equal(shouldOfferFaceId(base), true);
  assert.equal(shouldOfferFaceId({ ...base, entryCredentialIds: ['a'] }), false);
  assert.equal(shouldOfferFaceId({ ...base, passkeys: [{ credential_id: 'a' }, { credential_id: 'b' }], entryCredentialIds: ['a'] }), true);
  assert.equal(shouldOfferFaceId({ ...base, passkeys: [] }), false);
  assert.equal(shouldOfferFaceId({ ...base, supported: false }), false);
  assert.equal(shouldOfferFaceId({ ...base, unavailable: true }), false);
  assert.equal(shouldOfferFaceId({ ...base, declined: true }), false);
});

test('client helpers: base64url round trip incl. url-unsafe bytes', () => {
  const bytes = Uint8Array.of(251, 255, 254, 0, 1, 62, 63, 250);
  const s = bytesToB64url(bytes);
  assert.ok(!/[+/=]/.test(s));
  assert.deepEqual(b64urlToBytes(s), bytes);
  assert.deepEqual(b64urlToBytes(''), new Uint8Array());
  for (let n = 0; n < 8; n++) { const b = crypto.getRandomValues(new Uint8Array(n)); assert.deepEqual(b64urlToBytes(bytesToB64url(b)), b); }
  assert.equal(bytesToB64url(bytes.buffer), s);
});

test('client helpers: option conversion decodes challenge, user id and credential ids', () => {
  const c = bytesToB64url(Uint8Array.of(1, 2, 3)), id = bytesToB64url(Uint8Array.of(9, 8));
  const create = toCreationOptions({
    challenge: c, rp: { id: 'h', name: 'Life Admin' }, user: { id, name: 'Life Admin', displayName: 'Life Admin' },
    pubKeyCredParams: [{ type: 'public-key', alg: -7 }], excludeCredentials: [{ type: 'public-key', id }], extensions: { prf: {} },
  });
  assert.deepEqual(new Uint8Array(create.challenge as ArrayBuffer), Uint8Array.of(1, 2, 3));
  assert.deepEqual(new Uint8Array(create.user.id as ArrayBuffer), Uint8Array.of(9, 8));
  assert.deepEqual(new Uint8Array(create.excludeCredentials![0]!.id as ArrayBuffer), Uint8Array.of(9, 8));
  assert.deepEqual(create.extensions, { prf: {} });
  const req = toRequestOptions({ challenge: c, rpId: 'h', userVerification: 'required' });
  assert.deepEqual(new Uint8Array(req.challenge as ArrayBuffer), Uint8Array.of(1, 2, 3));
  assert.equal(req.rpId, 'h');
  assert.deepEqual(req.allowCredentials, []);
});
