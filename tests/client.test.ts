// Tests for browser code that also runs in Node (WebCrypto + Intl are built in).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseMoney, formatMoney } from '../lib/money.ts';
import {
  createVault, unlockVault, encryptDocument, decryptMeta, decryptFile, reencryptMeta, toB64, fromB64,
} from '../lib/vault-crypto.ts';

test('money input: both Brazilian and US styles, ambiguity rejected', () => {
  assert.equal(parseMoney('2.874,43'), 287_443);
  assert.equal(parseMoney('2,874.43'), 287_443);
  assert.equal(parseMoney('2874.43'), 287_443);
  assert.equal(parseMoney('2874,4'), 287_440);
  assert.equal(parseMoney('R$ 100.000'), 10_000_000);
  assert.equal(parseMoney('55000'), 5_500_000);
  assert.equal(parseMoney('-15,99'), -1_599);
  assert.throws(() => parseMoney('12,3456'));
  assert.throws(() => parseMoney('1.23.4'));
  assert.throws(() => parseMoney('abc'));
  assert.throws(() => parseMoney(''));
  // Ambiguous groupings are rejected, never guessed.
  assert.throws(() => parseMoney('1.234,567'));
  assert.throws(() => parseMoney('0,500'));
  assert.throws(() => parseMoney('0.999'));
  assert.throws(() => parseMoney('1,234,56'));
  assert.throws(() => parseMoney('1.234.56'));
  assert.throws(() => parseMoney('1.234,567.89'));
  assert.equal(parseMoney('1.234.567,89'), 123_456_789);
  assert.equal(parseMoney('1,234,567.89'), 123_456_789);
  assert.equal(parseMoney('0,50'), 50);
  assert.equal(parseMoney('1.234'), 123_400);
  assert.equal(formatMoney(287_443, 'BRL', 'pt-BR').replace(/\s/g, ' '), 'R$ 2.874,43');
});

const ITER = 100_000; // faster for tests; the app uses 600k

test('vault crypto: round trip, wrong passphrase, tamper detection', async () => {
  const { setup } = await createVault('a long test passphrase', ITER);
  const key = await unlockVault('a long test passphrase', setup);
  await assert.rejects(unlockVault('the wrong passphrase!!', setup), /Wrong passphrase/);

  const meta = { title: 'My passport', number: 'FZ123456', notes: 'renew at PF', fileName: 'passport.pdf', mime: 'application/pdf' };
  const file = new TextEncoder().encode('%PDF-1.7 MARKER-PLAINTEXT-42 secret page');
  const { payload, fileCipher } = await encryptDocument(key, meta, file);

  // Nothing sent to the server contains the plaintext.
  const sent = JSON.stringify(payload) + new TextDecoder('latin1').decode(fileCipher!);
  for (const secret of ['FZ123456', 'MARKER-PLAINTEXT-42', 'passport.pdf', 'renew at PF']) assert.ok(!sent.includes(secret), secret);

  const doc = { ...payload };
  assert.deepEqual(await decryptMeta(key, doc), meta);
  assert.deepEqual(new Uint8Array(await decryptFile(key, doc, fileCipher!)), file);

  const tampered = new Uint8Array(fileCipher!);
  tampered[5] ^= 1;
  await assert.rejects(decryptFile(key, doc, tampered));

  // A blob can't be swapped into another role (additional data binds it).
  await assert.rejects(decryptMeta(key, { ...doc, enc_meta: toB64(fileCipher!), enc_meta_iv: doc.file_iv! }));

  const other = await unlockVault('another long passphrase', (await createVault('another long passphrase', ITER)).setup);
  await assert.rejects(decryptMeta(other, doc));

  const updated = await reencryptMeta(key, doc, { ...meta, notes: 'updated' });
  assert.equal((await decryptMeta(key, { ...doc, ...updated })).notes, 'updated');
});

test('vault crypto: IVs never repeat', async () => {
  const { setup } = await createVault('a long test passphrase', ITER);
  const key = await unlockVault('a long test passphrase', setup);
  const seen = new Set<string>();
  for (let i = 0; i < 300; i++) {
    const { payload } = await encryptDocument(key, { i });
    for (const v of [payload.enc_meta_iv, payload.wrapped_key_iv]) {
      assert.ok(!seen.has(v));
      seen.add(v);
    }
  }
  assert.equal(fromB64(toB64(new Uint8Array([0, 255, 128]))).join(','), '0,255,128');
});
