// Pure helpers of lib/passkey-client.ts (the browser calls themselves need a real authenticator).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { b64urlToBytes, bytesToB64url, toCreationOptions, toRequestOptions } from '../lib/passkey-client.ts';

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
