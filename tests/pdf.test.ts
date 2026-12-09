// The vault's PDF reader (lib/pdf.ts over pdfjs-dist) and the library files the app serves itself (scripts/copy-pdfjs.ts).
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCanvas, type Canvas } from '@napi-rs/canvas'; // installed with pdfjs-dist
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { copyPdfjs } from '../scripts/copy-pdfjs.ts';
import { PdfPasswordError, openPdf, pdfOptions } from '../lib/pdf.ts';

const dir = mkdtempSync(join(tmpdir(), 'pdfjs-'));
after(() => rmSync(dir, { recursive: true, force: true }));
copyPdfjs(dir);
const assets = `${dir}/`;

/** A valid PDF from its objects; object 1 must be the catalog. */
function build(objs: string[]): ArrayBuffer {
  let out = '%PDF-1.4\n';
  const at = objs.map((o, i) => { const pos = out.length; out += `${i + 1} 0 obj\n${o}\nendobj\n`; return pos; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${at.map((n) => `${String(n).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer << /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Uint8Array.from(out, (c) => c.charCodeAt(0)).buffer;
}
const stream = (dict: string, body: string): string => `<< ${dict} /Length ${body.length} >>\nstream\n${body}\nendstream`;

/** Pages of the given sizes; each is covered by its own 64 x 64 picture in pure red, like a scan. */
function scan(sizes: [number, number][]): ArrayBuffer {
  const objs = ['<< /Type /Catalog /Pages 2 0 R >>', `<< /Type /Pages /Count ${sizes.length} /Kids [${sizes.map((_, i) => `${3 + i * 3} 0 R`).join(' ')}] >>`];
  sizes.forEach(([w, h], i) => {
    const n = 3 + i * 3;
    objs.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${w} ${h}] /Resources << /XObject << /I ${n + 1} 0 R >> >> /Contents ${n + 2} 0 R >>`,
      stream('/Type /XObject /Subtype /Image /Width 64 /Height 64 /ColorSpace /DeviceRGB /BitsPerComponent 8', '\xff\x00\x00'.repeat(64 * 64)),
      stream('', `q ${w} 0 0 ${h} 0 0 cm /I Do Q`),
    );
  });
  return build(objs);
}
const locked = (): ArrayBuffer => new Uint8Array(readFileSync(new URL('./fixtures/locked.pdf', import.meta.url))).buffer;

/** lib/pdf.ts makes its canvases with document.createElement; give it real ones while `fn` runs. */
async function withCanvas<T>(fn: () => Promise<T>): Promise<T> {
  const g = globalThis as { document?: unknown };
  g.document = { createElement: () => createCanvas(1, 1) };
  try { return await fn(); } finally { delete g.document; }
}

test('opens a PDF, counts its pages and leaves the caller\'s bytes usable for sharing', async () => {
  const bytes = scan([[595, 842], [595, 842], [595, 842]]);
  const size = bytes.byteLength;
  const pdf = await openPdf(bytes, { assets });
  assert.equal(pdf.pages, 3);
  assert.equal(bytes.byteLength, size);
  await pdf.close();
});

test('knows every page\'s own size before drawing, so the pages don\'t jump while scrolling', async () => {
  const pdf = await openPdf(scan([[595, 842], [842, 595], [300, 300]]), { assets });
  assert.deepEqual(await pdf.sizes, [{ w: 595, h: 842 }, { w: 842, h: 595 }, { w: 300, h: 300 }]);
  await pdf.close();
});

test('draws a page at the asked width', async () => {
  const pdf = await openPdf(scan([[200, 100]]), { assets });
  const canvas = await withCanvas(() => pdf.draw(1, 100, 2).done) as unknown as Canvas;
  assert.deepEqual([canvas.width, canvas.height], [200, 100]);
  assert.deepEqual([...canvas.getContext('2d').getImageData(100, 50, 1, 1).data], [255, 0, 0, 255]);
  await pdf.close();
});

test('lets go of a scan\'s decoded pictures once the page is drawn (a long scan would fill a phone\'s memory)', async () => {
  // Reach the page objects pdf.js keeps inside, through their shared prototype.
  pdfjs.GlobalWorkerOptions.workerSrc = `${assets}pdf.worker.min.mjs`;
  const task = pdfjs.getDocument({ ...pdfOptions(assets), data: new Uint8Array(scan([[100, 100]])) });
  const proto = Object.getPrototypeOf(await (await task.promise).getPage(1)) as pdfjs.PDFPageProxy;
  await task.destroy();
  const drawn: pdfjs.PDFPageProxy[] = [];
  const render = proto.render;
  proto.render = function (this: pdfjs.PDFPageProxy, p) { drawn.push(this); return render.call(this, p); };
  try {
    const pdf = await openPdf(scan([[100, 100], [100, 100]]), { assets });
    await withCanvas(async () => { for (const n of [1, 2]) await pdf.draw(n, 100, 1).done; });
    assert.equal(drawn.length, 2);
    for (const page of drawn) assert.deepEqual([...(page as unknown as { objs: Iterable<unknown> }).objs], []);
    // and it can be drawn again afterwards
    const again = await withCanvas(() => pdf.draw(1, 100, 1).done) as unknown as Canvas;
    assert.deepEqual([...again.getContext('2d').getImageData(50, 50, 1, 1).data], [255, 0, 0, 255]);
    await pdf.close();
  } finally { proto.render = render; }
});

test('a cancelled drawing gives no canvas', async () => {
  const pdf = await openPdf(scan([[100, 100]]), { assets });
  await withCanvas(async () => {
    const job = pdf.draw(1, 100, 1);
    job.cancel();
    await assert.rejects(job.done);
  });
  await pdf.close();
});

test('a PDF with its own password asks for it, says when it is wrong, and opens with the right one', async () => {
  await assert.rejects(openPdf(locked(), { assets }), (e) => e instanceof PdfPasswordError && !e.wrong);
  await assert.rejects(openPdf(locked(), { assets, password: 'nope' }), (e) => e instanceof PdfPasswordError && e.wrong);
  const pdf = await openPdf(locked(), { assets, password: '12345' });
  assert.equal(pdf.pages, 1);
  await pdf.close();
});

test('a damaged file is an error, not a hang', async () => {
  await assert.rejects(openPdf(new TextEncoder().encode('%PDF-1.4\nrubbish').buffer, { assets }), (e) => !(e instanceof PdfPasswordError));
});

test('reads Japanese text that relies on a built-in character map (it showed as a blank page)', async () => {
  const task = pdfjs.getDocument({
    ...pdfOptions(assets),
    data: new Uint8Array(build([
      '<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Count 1 /Kids [3 0 R] >>',
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << /Font << /F 5 0 R >> >> /Contents 4 0 R >>',
      stream('', 'BT /F 40 Tf 20 100 Td <82A082A2> Tj ET'),
      '<< /Type /Font /Subtype /Type0 /BaseFont /MS-Gothic /Encoding /90ms-RKSJ-H /DescendantFonts [6 0 R] >>',
      '<< /Type /Font /Subtype /CIDFontType2 /BaseFont /MS-Gothic /CIDSystemInfo << /Registry (Adobe) /Ordering (Japan1) /Supplement 2 >> /DW 1000 /FontDescriptor 7 0 R >>',
      '<< /Type /FontDescriptor /FontName /MS-Gothic /Flags 4 /FontBBox [0 -137 1000 859] /ItalicAngle 0 /Ascent 859 /Descent -137 /CapHeight 700 /StemV 80 >>',
    ])),
  });
  const { items } = await (await (await task.promise).getPage(1)).getTextContent();
  assert.equal(items.map((i) => ('str' in i ? i.str : '')).join(''), 'あい');
  await task.destroy();
});

test('the reader stays inside the app\'s security rules: no WebAssembly, no log messages, only our own files', () => {
  const o = pdfOptions('/pdfjs/');
  assert.equal(o.useWasm, false);
  assert.equal(o.verbosity, 0);
  for (const url of [o.wasmUrl, o.standardFontDataUrl, o.cMapUrl]) assert.match(url, /^\/pdfjs\//);
});

test('the files the reader asks for are copied, and nothing that runs scripts inside PDFs', () => {
  for (const f of ['pdf.worker.min.mjs', 'wasm/openjpeg_nowasm_fallback.js', 'wasm/jbig2_nowasm_fallback.js', 'standard_fonts/LiberationSans-Regular.ttf']) {
    assert.ok(existsSync(join(dir, f)), f);
  }
  const all = readdirSync(dir, { recursive: true }).map(String);
  assert.deepEqual(all.filter((f) => /quickjs|sandbox|\.wasm$|\.map$/.test(f)), []);
});
