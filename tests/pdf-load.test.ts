// The PDF reader's own script runs in a browser worker. Node has none, so this stand-in runs the real script over a
// message channel, or fails to download like a lost connection would.
import { after, afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { copyPdfjs } from '../scripts/copy-pdfjs.ts';
import { PdfLoadError, PdfPasswordError, openPdf } from '../lib/pdf.ts';

const dir = mkdtempSync(join(tmpdir(), 'pdfjs-'));
copyPdfjs(dir);
const assets = `${dir}/`;
const file = (): ArrayBuffer => new Uint8Array(readFileSync(new URL('./fixtures/locked.pdf', import.meta.url))).buffer;

let script: 'arrives' | 'fails' | 'is slow' = 'arrives';
let made: FakeWorker[] = [];
class FakeWorker extends EventTarget {
  stopped = false;
  stuck = false;
  port: MessagePort | null = null;
  constructor(src: string) {
    super();
    made.push(this);
    if (script === 'fails') setImmediate(() => this.dispatchEvent(new Event('error')));
    if (script === 'arrives') void this.run(src);
  }
  async run(src: string): Promise<void> {
    const { WorkerMessageHandler } = await import(src);
    if (this.stopped) return;
    const { port1, port2 } = new MessageChannel();
    this.port = port1;
    port1.onmessage = (e) => { if (!this.stuck) this.dispatchEvent(new MessageEvent('message', { data: e.data })); };
    port2.start();
    WorkerMessageHandler.initializeFromPort(port2);
  }
  postMessage(data: unknown, transfer: Transferable[] = []): void { this.port!.postMessage(data, transfer); }
  terminate(): void { this.stopped = true; this.port?.close(); }
}
const g = globalThis as { Worker?: unknown };
g.Worker = FakeWorker;
after(() => { delete g.Worker; rmSync(dir, { recursive: true, force: true }); });
beforeEach(() => { made = []; });
afterEach(() => made.forEach((w) => w.terminate())); // an open channel would keep a failed run from ending

test('a reader that failed to download is an error of its own, and the next try downloads it again', async () => {
  script = 'fails';
  await assert.rejects(openPdf(file(), { assets, password: '12345' }), PdfLoadError);
  script = 'arrives';
  const pdf = await openPdf(file(), { assets, password: '12345' });
  assert.equal(pdf.pages, 1);
  assert.equal(made.length, 2);
  await pdf.close();
  assert.deepEqual(made.map((w) => w.stopped), [true, true]);
});

test('the worker stops when the PDF asks for a password', async () => {
  script = 'arrives';
  await assert.rejects(openPdf(file(), { assets }), PdfPasswordError);
  assert.deepEqual(made.map((w) => w.stopped), [true]);
});

test('the worker stops when the vault locks while its script is still downloading', async () => {
  script = 'is slow';
  const lock = new AbortController();
  const opening = openPdf(file(), { assets, signal: lock.signal });
  setTimeout(() => lock.abort('closed'), 200);
  await assert.rejects(opening, (e) => e === 'closed');
  assert.deepEqual(made.map((w) => w.stopped), [true]);
});

test('the worker stops even if it no longer answers, e.g. waiting for a font on a stalled connection', async () => {
  script = 'arrives';
  const pdf = await openPdf(file(), { assets, password: '12345' });
  await pdf.sizes;
  made[0]!.stuck = true;
  const closed = await Promise.race([pdf.close().then(() => true), new Promise((r) => { setTimeout(r, 3000, false); })]);
  assert.deepEqual([closed, made[0]!.stopped], [true, true]);
});
