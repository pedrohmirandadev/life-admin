// Task 7: CBOR decoder + WebAuthn verification (zero-dependency, WebCrypto only).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decodeCbor, decodeCborPrefix } from '../worker/integrations/cbor.ts';
import { coseToJwk, derToRawEcdsa, parseAuthData, verifyAssertion, verifyRegistration } from '../worker/integrations/webauthn.ts';
import {
  b64u, concat, encodeCbor, makeAssertion, makeRegistration, newAuthenticator, sha256, unb64u, FLAG_UP, FLAG_UV, FLAG_AT, type Cbor,
} from './fixtures/webauthn.ts';

const hex = (s: string): Uint8Array => Uint8Array.from(s.match(/../g) ?? [], (h) => parseInt(h, 16));

test('cbor: RFC 8949 Appendix A vectors', () => {
  const ints: [string, number][] = [
    ['00', 0], ['01', 1], ['0a', 10], ['17', 23], ['1818', 24], ['1819', 25], ['1864', 100], ['1903e8', 1000],
    ['1a000f4240', 1000000], ['1b000000e8d4a51000', 1000000000000], ['20', -1], ['29', -10], ['3863', -100], ['3903e7', -1000],
  ];
  for (const [h, v] of ints) assert.equal(decodeCbor(hex(h)), v, h);
  assert.deepEqual(decodeCbor(hex('40')), new Uint8Array());
  assert.deepEqual(decodeCbor(hex('4401020304')), Uint8Array.of(1, 2, 3, 4));
  assert.equal(decodeCbor(hex('60')), '');
  assert.equal(decodeCbor(hex('6161')), 'a');
  assert.equal(decodeCbor(hex('6449455446')), 'IETF');
  assert.equal(decodeCbor(hex('62c3bc')), 'ü');
  assert.deepEqual(decodeCbor(hex('80')), []);
  assert.deepEqual(decodeCbor(hex('83010203')), [1, 2, 3]);
  assert.deepEqual(decodeCbor(hex('8301820203820405')), [1, [2, 3], [4, 5]]);
  assert.deepEqual([...(decodeCbor(hex('a0')) as Map<unknown, unknown>)], []);
  assert.deepEqual([...(decodeCbor(hex('a201020304')) as Map<unknown, unknown>)], [[1, 2], [3, 4]]);
  assert.deepEqual([...(decodeCbor(hex('a26161016162820203')) as Map<unknown, unknown>)], [['a', 1], ['b', [2, 3]]]);
  assert.equal(decodeCbor(hex('f4')), false);
  assert.equal(decodeCbor(hex('f5')), true);
  assert.equal(decodeCbor(hex('f6')), null);
  assert.equal(decodeCbor(hex('f7')), undefined);
});

test('cbor: rejects indefinite length, floats, tags, trailing bytes, truncation, deep nesting', () => {
  assert.throws(() => decodeCbor(hex('5f42010243030405ff')), /indefinite/);
  assert.throws(() => decodeCbor(hex('9fff')), /indefinite/);
  assert.throws(() => decodeCbor(hex('f93c00')), /float/);
  assert.throws(() => decodeCbor(hex('c11a514b67b0')), /tags/);
  assert.throws(() => decodeCbor(hex('0001')), /trailing/);
  assert.throws(() => decodeCbor(hex('4401')), /end of data/);
  assert.throws(() => decodeCbor(hex('9affffffff')), /end of data/);
  assert.throws(() => decodeCbor(new Uint8Array([...new Array(20).fill(0x81), 0x00])), /deep/);
  const { value, length } = decodeCborPrefix(hex('0102'));
  assert.equal(value, 1);
  assert.equal(length, 1);
});

test('derToRawEcdsa: strips a leading 0x00 and left-pads short integers', () => {
  const r = new Uint8Array(32).fill(0x81), s = new Uint8Array(32).fill(0x11);
  const der = hex('30' + (2 + 33 + 2 + 32).toString(16) + '0221' + '00' + '81'.repeat(32) + '0220' + '11'.repeat(32));
  const raw = derToRawEcdsa(der);
  assert.equal(raw.length, 64);
  assert.deepEqual(raw.slice(0, 32), r);
  assert.deepEqual(raw.slice(32), s);
  const short = derToRawEcdsa(hex('3006' + '020101' + '020102'));
  assert.equal(short.length, 64);
  assert.equal(short[31], 1);
  assert.equal(short[63], 2);
  assert.equal(short[0], 0);
  assert.throws(() => derToRawEcdsa(hex('3000')), /Bad signature/);
  assert.throws(() => derToRawEcdsa(hex('0102')), /Bad signature/);
});

const RP = 'life.example.workers.dev', ORIGIN = 'https://life.example.workers.dev';
const reg = (a: Awaited<ReturnType<typeof newAuthenticator>>, response: { attestationObject: string; clientDataJSON: string }, over: Record<string, unknown> = {}) =>
  verifyRegistration({ ...response, expectedChallenge: 'chal-1', expectedOrigins: [ORIGIN], rpId: RP, ...over });

test('webauthn: generated P-256 round trip — registration then assertion', async () => {
  const a = await newAuthenticator(RP, ORIGIN);
  const r = await reg(a, await makeRegistration(a, 'chal-1'));
  assert.equal(r.alg, -7);
  assert.equal(r.credentialId, b64u(a.credentialId));
  assert.equal(r.jwk.kty, 'EC');
  assert.equal(r.signCount, 0);
  const out = await verifyAssertion({
    ...(await makeAssertion(a, 'chal-2', { signCount: 7 })), expectedChallenge: 'chal-2', expectedOrigins: [ORIGIN], rpId: RP,
    jwk: r.jwk, alg: r.alg, storedSignCount: 0,
  });
  assert.equal(out.signCount, 7);
});

test('webauthn: RS256 round trip', async () => {
  const pair = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: Uint8Array.of(1, 0, 1), hash: 'SHA-256' }, true, ['sign', 'verify']);
  const jwk = await crypto.subtle.exportKey('jwk', pair.publicKey);
  const cose = new Map<number | string, Cbor>([[1, 3], [3, -257], [-1, unb64u(jwk.n!)], [-2, unb64u(jwk.e!)]]);
  const credId = crypto.getRandomValues(new Uint8Array(16));
  const ad = concat(await sha256(new TextEncoder().encode(RP)), Uint8Array.of(FLAG_UP | FLAG_UV | FLAG_AT), new Uint8Array(4), new Uint8Array(16),
    Uint8Array.of(0, credId.length), credId, encodeCbor(cose));
  const cd = new TextEncoder().encode(JSON.stringify({ type: 'webauthn.create', challenge: 'c', origin: ORIGIN }));
  const att = encodeCbor(new Map<string, Cbor>([['fmt', 'none'], ['attStmt', new Map()], ['authData', ad]]));
  const r = await verifyRegistration({ attestationObject: b64u(att), clientDataJSON: b64u(cd), expectedChallenge: 'c', expectedOrigins: [ORIGIN], rpId: RP });
  assert.equal(r.alg, -257);
  const cd2 = new TextEncoder().encode(JSON.stringify({ type: 'webauthn.get', challenge: 'd', origin: ORIGIN }));
  const ad2 = concat(await sha256(new TextEncoder().encode(RP)), Uint8Array.of(FLAG_UP | FLAG_UV), Uint8Array.of(0, 0, 0, 2));
  const sig = new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', pair.privateKey, concat(ad2, await sha256(cd2))));
  const base = { authenticatorData: b64u(ad2), clientDataJSON: b64u(cd2), signature: b64u(sig), expectedChallenge: 'd', expectedOrigins: [ORIGIN], rpId: RP, jwk: r.jwk, alg: r.alg, storedSignCount: 1 };
  assert.equal((await verifyAssertion(base)).signCount, 2);
  const bad = sig.slice(); bad[10] ^= 1;
  await assert.rejects(verifyAssertion({ ...base, signature: b64u(bad) }), /Bad signature/);
});

test('coseToJwk: rejects other key types and curves', () => {
  assert.throws(() => coseToJwk(new Map<number, unknown>([[1, 1], [3, -8], [-1, 6], [-2, new Uint8Array(32)]])), /Unsupported key type/); // OKP
  assert.throws(() => coseToJwk(new Map<number, unknown>([[1, 2], [3, -7], [-1, 2], [-2, new Uint8Array(32)], [-3, new Uint8Array(32)]])), /Unsupported key type/); // P-384
  assert.throws(() => coseToJwk(new Map<number, unknown>([[1, 2], [3, -7], [-1, 1], [-2, new Uint8Array(31)], [-3, new Uint8Array(32)]])), /Unsupported key type/);
});

test('registration tamper cases each fail with their own message', async () => {
  const a = await newAuthenticator(RP, ORIGIN);
  await assert.rejects(reg(a, await makeRegistration(a, 'chal-1', { challenge: 'other' })), /Challenge mismatch/);
  await assert.rejects(reg(a, await makeRegistration(a, 'chal-1', { origin: 'https://evil.example' })), /Origin not allowed/);
  await assert.rejects(reg(a, await makeRegistration(a, 'chal-1', { type: 'webauthn.get' })), /Wrong ceremony type/);
  await assert.rejects(reg(a, await makeRegistration(a, 'chal-1', { rpId: 'evil.example' })), /RP ID mismatch/);
  await assert.rejects(reg(a, await makeRegistration(a, 'chal-1', { flags: FLAG_UP | FLAG_AT })), /User verification missing/);
  await assert.rejects(reg(a, await makeRegistration(a, 'chal-1', { flags: FLAG_UV | FLAG_AT })), /User presence missing/);
  await assert.rejects(reg(a, await makeRegistration(a, 'chal-1', { flags: FLAG_UP | FLAG_UV })), /No credential/);
  assert.equal((await reg(a, await makeRegistration(a, 'chal-1'), { expectedOrigins: ['http://localhost:3000', ORIGIN] })).alg, -7);
});

test('assertion tamper cases each fail with their own message', async () => {
  const a = await newAuthenticator(RP, ORIGIN);
  const { jwk, alg } = await reg(a, await makeRegistration(a, 'chal-1'));
  const run = async (o: Parameters<typeof makeAssertion>[2] = {}, over: Record<string, unknown> = {}) =>
    verifyAssertion({ ...(await makeAssertion(a, 'c', o)), expectedChallenge: 'c', expectedOrigins: [ORIGIN], rpId: RP, jwk, alg, storedSignCount: 0, ...over });
  assert.equal((await run()).signCount, 1);
  await assert.rejects(run({ challenge: 'x' }), /Challenge mismatch/);
  await assert.rejects(run({ origin: 'https://evil.example' }), /Origin not allowed/);
  await assert.rejects(run({ type: 'webauthn.create' }), /Wrong ceremony type/);
  await assert.rejects(run({ rpId: 'evil.example' }), /RP ID mismatch/);
  await assert.rejects(run({ flags: FLAG_UP }), /User verification missing/); // UV cleared
  await assert.rejects(run({ flags: FLAG_UV }), /User presence missing/);
  // flipped signature byte
  const good = await makeAssertion(a, 'c');
  const sig = unb64u(good.signature); sig[sig.length - 1] ^= 1;
  await assert.rejects(verifyAssertion({ ...good, signature: b64u(sig), expectedChallenge: 'c', expectedOrigins: [ORIGIN], rpId: RP, jwk, alg, storedSignCount: 0 }), /Bad signature|Bad signature/);
  // authenticator data altered after signing
  const ad = unb64u(good.authenticatorData); ad[36] ^= 1;
  await assert.rejects(verifyAssertion({ ...good, authenticatorData: b64u(ad), expectedChallenge: 'c', expectedOrigins: [ORIGIN], rpId: RP, jwk, alg, storedSignCount: 0 }), /Bad signature/);
  // a different key
  const other = await newAuthenticator(RP, ORIGIN);
  await assert.rejects(run({}, { jwk: other.publicJwk }), /Bad signature/);
});

test('assertion sign counter: backwards fails, equal fails, zero on either side accepted', async () => {
  const a = await newAuthenticator(RP, ORIGIN);
  const { jwk, alg } = await reg(a, await makeRegistration(a, 'chal-1'));
  const run = async (signCount: number, storedSignCount: number) =>
    verifyAssertion({ ...(await makeAssertion(a, 'c', { signCount })), expectedChallenge: 'c', expectedOrigins: [ORIGIN], rpId: RP, jwk, alg, storedSignCount });
  await assert.rejects(run(3, 5), /Sign count went backwards/);
  await assert.rejects(run(5, 5), /Sign count went backwards/);
  assert.equal((await run(6, 5)).signCount, 6);
  assert.equal((await run(0, 0)).signCount, 0);
  assert.equal((await run(0, 9)).signCount, 0); // authenticator does not count
  assert.equal((await run(4, 0)).signCount, 4);
});

test('parseAuthData: rejects short input and bad credential id length', () => {
  assert.throws(() => parseAuthData(new Uint8Array(10)), /too short/);
  const bad = new Uint8Array(60);
  bad[32] = FLAG_UP | FLAG_UV | FLAG_AT;
  bad[53] = 0xff; bad[54] = 0xff;
  assert.throws(() => parseAuthData(bad), /credential id length/);
});
