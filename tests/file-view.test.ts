// Vault file viewer logic: what kind of file it is, its name when shared, how it leaves the app, and zoom geometry.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MAX_CANVAS_PIXELS, MAX_ZOOM, anchorScroll, clampZoom, exitMode, fileKind, fitWidth, pageAt, renderScale, shareName, shareType, viewType } from '../lib/file-view.ts';

const bytes = (...b: (number | string)[]): Uint8Array =>
  new Uint8Array(b.flatMap((x) => (typeof x === 'string' ? [...x].map((c) => c.charCodeAt(0)) : [x])));
const JPEG = bytes(0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0);
const PDF = bytes('%PDF-1.7\n....');

test('the bytes decide the kind, not the stored type', () => {
  assert.equal(fileKind('image/jpeg', JPEG), 'image');
  assert.equal(fileKind('', JPEG), 'image');
  assert.equal(fileKind('application/pdf', JPEG), 'image');
  assert.equal(fileKind(null, PDF), 'pdf');
  assert.equal(fileKind('', bytes(0x89, 'PNG\r\n', 0x1a, '\n....')), 'image');
  assert.equal(fileKind('', bytes('RIFF', 1, 2, 3, 4, 'WEBP')), 'image');
  assert.equal(fileKind('', bytes('GIF89a......')), 'image');
  assert.equal(fileKind('', bytes(0, 0, 0, 24, 'ftypheic')), 'image');
});

test('a PDF with a few bytes before its header is still a PDF', () => {
  assert.equal(fileKind('application/pdf', bytes(0xef, 0xbb, 0xbf, '\r\n%PDF-1.4')), 'pdf');
});

test('unknown bytes fall back to the stored type, but only for images; the rest is "other"', () => {
  assert.equal(fileKind('image/tiff', bytes('II*.........')), 'image');
  assert.equal(fileKind('application/pdf', bytes('not a pdf at all')), 'other');
  assert.equal(fileKind('text/html', bytes('<script>1</script>')), 'other');
  assert.equal(fileKind(null, new Uint8Array(0)), 'other');
});

test('an SVG is never shown: opened on its own it could run script with the app\'s session', () => {
  assert.equal(fileKind('image/svg+xml', bytes('<svg xmlns="http://www.w3.org/2000/svg"/>')), 'other');
  assert.equal(viewType('image/svg+xml'), '');
  assert.equal(viewType('text/html'), '');
  assert.equal(viewType(null), '');
  assert.equal(viewType('image/jpeg'), 'image/jpeg');
});

test('shared files get a safe type: never html or svg', () => {
  assert.equal(shareType('pdf', null), 'application/pdf');
  assert.equal(shareType('image', 'image/png'), 'image/png');
  assert.equal(shareType('image', ''), 'application/octet-stream');
  assert.equal(shareType('image', 'image/svg+xml'), 'application/octet-stream');
  assert.equal(shareType('other', 'text/html'), 'application/octet-stream');
});

test('shared files keep their own name, else the title with a fitting extension', () => {
  assert.equal(shareName({ fileName: 'RG frente.jpg', title: 'My ID' }, 'image', 'image/jpeg'), 'RG frente.jpg');
  assert.equal(shareName({ fileName: null, title: 'Lease' }, 'pdf', null), 'Lease.pdf');
  assert.equal(shareName({ title: 'Nota 12/2026: TV' }, 'image', 'image/jpeg'), 'Nota 12-2026- TV.jpg');
  assert.equal(shareName({}, 'image', 'image/png'), 'document.png');
  assert.equal(shareName({ title: '  ' }, 'other', null), 'document');
});

test('phones and tablets share; a computer, or a browser that cannot share files, downloads', () => {
  assert.equal(exitMode({ canShareFiles: true, touch: true }), 'share');
  assert.equal(exitMode({ canShareFiles: true, touch: false }), 'download');
  assert.equal(exitMode({ canShareFiles: false, touch: true }), 'download');
});

test('zoom stays between "fits the screen" and the maximum', () => {
  assert.equal(clampZoom(0.3), 1);
  assert.equal(clampZoom(2.5), 2.5);
  assert.equal(clampZoom(99), MAX_ZOOM);
  assert.equal(clampZoom(Number.NaN), 1);
});

test('a picture first fits whole on the screen, whichever side is the tight one', () => {
  assert.equal(fitWidth({ w: 3000, h: 2000 }, { w: 375, h: 700 }), 375);
  assert.equal(fitWidth({ w: 1000, h: 4000 }, { w: 375, h: 700 }), 175);
  assert.equal(fitWidth({ w: 100, h: 50 }, { w: 375, h: 700 }), 375);
  assert.equal(fitWidth({ w: 0, h: 0 }, { w: 375, h: 700 }), 375);
});

test('zooming keeps the point under the fingers where it is', () => {
  // Screen 400, content 400 → 800, fingers at 100: content point 100 moves to 200, so scroll 100.
  assert.equal(anchorScroll({ view: 400, from: 400, to: 800, scroll: 0, at: 100 }), 100);
  // Fingers moved from 100 to 150 while pinching: the picture follows them.
  assert.equal(anchorScroll({ view: 400, from: 400, to: 800, scroll: 0, at: 100, atNow: 150 }), 50);
  // Content smaller than the screen is centred: 200 high in 700 starts at 250. Its middle stays in the middle.
  assert.equal(anchorScroll({ view: 700, from: 200, to: 1000, scroll: 0, at: 350 }), 150);
});

test('zooming never scrolls past the edges', () => {
  assert.equal(anchorScroll({ view: 400, from: 400, to: 800, scroll: 0, at: 400 }), 400);
  assert.equal(anchorScroll({ view: 400, from: 800, to: 400, scroll: 400, at: 10 }), 0);
  assert.equal(anchorScroll({ view: 700, from: 200, to: 400, scroll: 0, at: 0 }), 0);
});

test('a PDF page is drawn as sharp as the screen', () => {
  assert.equal(renderScale({ w: 500, h: 700 }, 250, 2), 1);
  assert.equal(renderScale({ w: 500, h: 700 }, 375, 3), 2.25);
});

test('a zoomed or poster-size PDF page never asks for more pixels than a phone can hold', () => {
  for (const [page, width] of [[{ w: 595, h: 842 }, 2250], [{ w: 5000, h: 7000 }, 375 * MAX_ZOOM], [{ w: 100, h: 14400 }, 375]] as const) {
    const s = renderScale(page, width, 3);
    assert.ok(page.w * s * page.h * s <= MAX_CANVAS_PIXELS * 1.0001, `${page.w}x${page.h}`);
    assert.ok(s > 0);
  }
});

test('the page counter follows the page in the middle of the screen', () => {
  const tops = [0, 500, 1000];
  assert.equal(pageAt(tops, 250), 1);
  assert.equal(pageAt(tops, 500), 2);
  assert.equal(pageAt(tops, 1400), 3);
  assert.equal(pageAt(tops, -5), 1);
  assert.equal(pageAt([], 100), 1);
});
