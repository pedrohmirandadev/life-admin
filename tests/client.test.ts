// Tests for browser code that also runs in Node (WebCrypto + Intl are built in).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseMoney, formatMoney } from '../lib/money.ts';
import { get, post, getBytes, setUnauthorizedHandler, lastApiActivity, idleTooLong } from '../lib/api.ts';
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

test('api client: a locked 401 reports locked, a lost session does not, login failures are ignored', async () => {
  const real = globalThis.fetch;
  const calls: boolean[] = [];
  setUnauthorizedHandler((locked) => calls.push(locked));
  const reply = (status: number, body: object): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  try {
    globalThis.fetch = (async () => reply(401, { error: 'Locked', locked: true })) as typeof fetch;
    await assert.rejects(get('/api/goals'), /Locked/);
    globalThis.fetch = (async () => reply(401, { error: 'Please log in' })) as typeof fetch;
    await assert.rejects(get('/api/goals'), /log in/);
    await assert.rejects(post('/api/login', { password: 'x' }));
    await assert.rejects(post('/api/login/passkey/verify', {}));
    assert.deepEqual(calls, [true, false]);

    const before = Date.now();
    globalThis.fetch = (async () => reply(200, { ok: true })) as typeof fetch;
    await get('/api/goals');
    assert.ok(lastApiActivity() >= before);
    globalThis.fetch = (async () => new Response(new Uint8Array([1, 2]), { status: 200 })) as typeof fetch;
    await getBytes('/api/vault/docs/x/file');
    assert.ok(lastApiActivity() >= before);
  } finally {
    globalThis.fetch = real;
    setUnauthorizedHandler(() => {});
  }
});

test('idleTooLong: locks only after more than the limit, never before any activity', () => {
  const t = 1_000_000_000;
  assert.equal(idleTooLong(0, t, 5), false);
  assert.equal(idleTooLong(t - 300_000, t, 5), false);
  assert.equal(idleTooLong(t - 300_001, t, 5), true);
  assert.equal(idleTooLong(t + 120_000, t, 5), true, 'a clock moved backwards locks');
});
