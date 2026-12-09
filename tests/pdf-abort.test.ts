// Locking the vault while the PDF reader is still starting (slow connection): opening must stop at once and the decrypted
// file must never be handed over. In its own file because pdf.js remembers the worker it loaded for the whole process.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openPdf } from '../lib/pdf.ts';

const NEVER_LOADS = 'data:text/javascript,await new Promise(() => {}) //';
const within = <T>(p: Promise<T>, ms: number): Promise<T> =>
  Promise.race([p, new Promise<never>((_, no) => { setTimeout(() => no(new Error('still waiting')), ms); })]);

test('stops at once when the vault locks before the reader has loaded, without copying the decrypted file', async () => {
  const bytes = new TextEncoder().encode('%PDF-1.4').buffer;
  let copies = 0;
  bytes.slice = (...a) => { copies++; return ArrayBuffer.prototype.slice.apply(bytes, a); };
  const lock = new AbortController();
  const opening = openPdf(bytes, { assets: NEVER_LOADS, signal: lock.signal });
  setTimeout(() => lock.abort(new Error('locked')), 300);
  await assert.rejects(within(opening, 3000), /locked/);
  assert.equal(copies, 0);
});

test('does nothing when the vault is already locked', async () => {
  await assert.rejects(within(openPdf(new ArrayBuffer(8), { assets: NEVER_LOADS, signal: AbortSignal.abort(new Error('locked')) }), 3000), /locked/);
});
