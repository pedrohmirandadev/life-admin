// Vault crypto: PRF wrap/unwrap (Face ID unlock) on top of the passphrase path.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as vc from '../lib/vault-crypto.ts';

const PASS = 'correct horse battery staple';
const ITER = 1000; // fast for tests
const rand = (n: number): Uint8Array<ArrayBuffer> => crypto.getRandomValues(new Uint8Array(n));

async function setup() {
  const { setup: s, key } = await vc.createVault(PASS, ITER);
  return { s, key, values: { ...s, iterations: String(s.iterations) } };
}

test('prf wrap round-trip: unwrapped key decrypts a doc made with the passphrase key', async () => {
  const { s, key } = await setup();
  const { payload } = await vc.encryptDocument(key, { title: 'Passport', number: 'X1234567' });
  const bits = await vc.deriveMasterBits(PASS, s);
  const prf = rand(32);
  const entry = await vc.wrapMasterBits(bits, prf.buffer, s.salt, 'cred-1', vc.toB64(rand(32)));
  bits.fill(0);
  assert.ok(bits.every((b) => b === 0), 'bits zeroed by the caller');
  assert.equal(entry.credential_id, 'cred-1');
  const unwrapped = await vc.unwrapWithPrf(entry, prf.buffer, s.salt);
  const meta = await vc.decryptMeta(unwrapped, { ...payload });
  assert.equal(meta.number, 'X1234567');
  // and the other direction: a doc encrypted with the Face ID key opens with the passphrase key
  const again = await vc.encryptDocument(unwrapped, { title: 'Visa' });
  assert.equal((await vc.decryptMeta(key, again.payload)).title, 'Visa');
});

test('prf entry holds no plaintext key bits', async () => {
  const { s } = await setup();
  const bits = await vc.deriveMasterBits(PASS, s);
  const entry = await vc.wrapMasterBits(bits, rand(32).buffer, s.salt, 'c', 'AAAA');
  assert.ok(!JSON.stringify(entry).includes(vc.toB64(bits)));
  assert.equal(vc.fromB64(entry.wrapped).length, 32 + 16);
});

test('prf entry for a different vault salt is rejected', async () => {
  const a = await setup(), b = await setup();
  const bits = await vc.deriveMasterBits(PASS, a.s);
  const prf = rand(32);
  const entry = await vc.wrapMasterBits(bits, prf.buffer, a.s.salt, 'cred-1', 'AAAA');
  await assert.rejects(vc.unwrapWithPrf(entry, prf.buffer, b.s.salt), /Face ID could not unlock/);
});

test('prf entry moved to another credential id is rejected', async () => {
  const { s } = await setup();
  const bits = await vc.deriveMasterBits(PASS, s);
  const prf = rand(32);
  const entry = await vc.wrapMasterBits(bits, prf.buffer, s.salt, 'cred-1', 'AAAA');
  await assert.rejects(vc.unwrapWithPrf({ ...entry, credential_id: 'cred-2' }, prf.buffer, s.salt), /Face ID could not unlock/);
});

test('wrong prf output rejected; tampered wrapped blob rejected', async () => {
  const { s } = await setup();
  const bits = await vc.deriveMasterBits(PASS, s);
  const prf = rand(32);
  const entry = await vc.wrapMasterBits(bits, prf.buffer, s.salt, 'cred-1', 'AAAA');
  await assert.rejects(vc.unwrapWithPrf(entry, rand(32).buffer, s.salt), /Face ID could not unlock/);
  const w = vc.fromB64(entry.wrapped); w[3]! ^= 1;
  await assert.rejects(vc.unwrapWithPrf({ ...entry, wrapped: vc.toB64(w) }, prf.buffer, s.salt), /Face ID could not unlock/);
  await assert.rejects(vc.unwrapWithPrf(entry, new ArrayBuffer(8), s.salt), /Face ID could not unlock/);
});

test('deriveMasterBits: wrong passphrase throws; right one matches the unlock key', async () => {
  const { s, key, values } = await setup();
  await assert.rejects(vc.deriveMasterBits('wrong passphrase!!', values), /Wrong passphrase/);
  const bits = await vc.deriveMasterBits(PASS, values);
  assert.equal(bits.length, 32);
  const { payload } = await vc.encryptDocument(key, { title: 't' });
  assert.equal((await vc.decryptMeta(await vc.importMasterKey(bits), payload)).title, 't');
  assert.equal(typeof s.salt, 'string');
});

test('imported key is non-extractable', async () => {
  const k = await vc.importMasterKey(rand(32));
  assert.equal(k.extractable, false);
  await assert.rejects(crypto.subtle.exportKey('raw', k));
  await assert.rejects(async () => vc.importMasterKey(rand(16)), /Bad key length/);
});

test('verifyMasterKey accepts the vault key and rejects any other key', async () => {
  const { s, key } = await setup();
  await vc.verifyMasterKey(key, s);
  await assert.rejects(vc.verifyMasterKey(await vc.importMasterKey(rand(32)), s), /Face ID could not unlock/);
  await assert.rejects(vc.verifyMasterKey(key, {}), /Face ID could not unlock/);
});

test('unwrapped key is non-extractable', async () => {
  const { s } = await setup();
  const bits = await vc.deriveMasterBits(PASS, s);
  const prf = rand(32);
  const key = await vc.unwrapWithPrf(await vc.wrapMasterBits(bits, prf.buffer, s.salt, 'c', 'AAAA'), prf.buffer, s.salt);
  assert.equal(key.extractable, false);
});
