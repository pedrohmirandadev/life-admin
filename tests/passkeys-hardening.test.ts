// QA hardening: stricter COSE / authData / clientData checks.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { coseToJwk, verifyRegistration } from '../worker/integrations/webauthn.ts';
import { b64u, makeRegistration, newAuthenticator, FLAG_UP, FLAG_UV, FLAG_AT } from './fixtures/webauthn.ts';

const RP = 'life.example.workers.dev', ORIGIN = 'https://life.example.workers.dev';
const reg = (r: { attestationObject: string; clientDataJSON: string }) =>
  verifyRegistration({ ...r, expectedChallenge: 'c', expectedOrigins: [ORIGIN], rpId: RP });

test('coseToJwk requires alg and RSA e = 65537', () => {
  const ec = [[1, 2], [-1, 1], [-2, new Uint8Array(32)], [-3, new Uint8Array(32)]] as [number, unknown][];
  assert.throws(() => coseToJwk(new Map<number, unknown>(ec)), /Unsupported key type/); // no alg
  assert.equal(coseToJwk(new Map<number, unknown>([...ec, [3, -7]])).alg, -7);
  const n = new Uint8Array(256).fill(7);
  const rsa = (e: Uint8Array): Map<number, unknown> => new Map<number, unknown>([[1, 3], [3, -257], [-1, n], [-2, e]]);
  assert.equal(coseToJwk(rsa(Uint8Array.of(1, 0, 1))).alg, -257);
  assert.throws(() => coseToJwk(rsa(Uint8Array.of(3))), /Unsupported key type/);
  assert.throws(() => coseToJwk(new Map<number, unknown>([[1, 3], [-1, n], [-2, Uint8Array.of(1, 0, 1)]])), /Unsupported key type/);
});

test('trailing bytes after the credential key are rejected unless the ED flag is set', async () => {
  const a = await newAuthenticator(RP, ORIGIN);
  const extra = Uint8Array.of(0xa0); // an empty CBOR map as "extensions"
  await assert.rejects(reg(await makeRegistration(a, 'c', { extra })), /Unexpected data/);
  assert.equal((await reg(await makeRegistration(a, 'c', { extra, flags: FLAG_UP | FLAG_UV | FLAG_AT | 0x80 }))).alg, -7);
});

test('clientData.crossOrigin = true is rejected', async () => {
  const a = await newAuthenticator(RP, ORIGIN);
  const r = await makeRegistration(a, 'c');
  const cd = JSON.stringify({ type: 'webauthn.create', challenge: 'c', origin: ORIGIN, crossOrigin: true });
  await assert.rejects(reg({ ...r, clientDataJSON: b64u(new TextEncoder().encode(cd)) }), /Cross-origin/);
  const ok = JSON.stringify({ type: 'webauthn.create', challenge: 'c', origin: ORIGIN, crossOrigin: false });
  assert.equal((await reg({ ...r, clientDataJSON: b64u(new TextEncoder().encode(ok)) })).alg, -7);
});
