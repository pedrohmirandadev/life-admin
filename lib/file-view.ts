// Pure logic behind the vault's file viewer (app/vault/FileView.tsx): no DOM, no network, nothing logged.

export type FileKind = 'image' | 'pdf' | 'other';

export const MAX_ZOOM = 6;
/** Double tap jumps to this zoom, and back. */
export const TAP_ZOOM = 2.5;

const PDF_SEARCH_BYTES = 1024; // readers accept a header that starts a little late
const HEIF_BRANDS = ['heic', 'heix', 'hevc', 'mif1', 'msf1', 'avif'];

/** What the file really is. The bytes win over the stored type, which phones sometimes leave empty or wrong. */
export function fileKind(mime: string | null | undefined, bytes: Uint8Array): FileKind {
  const text = (from: number, to: number): string => String.fromCharCode(...bytes.subarray(from, to));
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image'; // JPEG
  if (bytes[0] === 0x89 && text(1, 4) === 'PNG') return 'image';
  if (text(0, 4) === 'GIF8') return 'image';
  if (text(0, 4) === 'RIFF' && text(8, 12) === 'WEBP') return 'image';
  if (text(4, 8) === 'ftyp' && HEIF_BRANDS.includes(text(8, 12))) return 'image';
  if (text(0, PDF_SEARCH_BYTES).includes('%PDF-')) return 'pdf';
  return bytes.length > 0 && viewType(mime) ? 'image' : 'other';
}

/** Type given to a picture shown in the app; '' lets the browser look at the bytes. Never SVG: opened on its own it can run script. */
export const viewType = (mime: string | null | undefined): string =>
  (mime?.startsWith('image/') && !mime.includes('svg') ? mime : '');

/** Type given to a file that leaves the app: nothing a browser could run as a page. */
export function shareType(kind: FileKind, mime: string | null | undefined): string {
  if (kind === 'pdf') return 'application/pdf';
  return (kind === 'image' && viewType(mime)) || 'application/octet-stream';
}

const EXTENSION: Record<string, string> = {
  'image/jpeg': '.jpg', 'image/png': '.png', 'image/gif': '.gif', 'image/webp': '.webp', 'image/heic': '.heic',
};

export function shareName(meta: { fileName?: string | null; title?: string | null }, kind: FileKind, mime: string | null | undefined): string {
  if (meta.fileName?.trim()) return meta.fileName.trim();
  const base = (meta.title ?? '').trim().replace(/[/\\:*?"<>|]/g, '-') || 'document';
  return base + (kind === 'pdf' ? '.pdf' : EXTENSION[mime ?? ''] ?? '');
}

/** A phone's share sheet can also save to Files or Photos; a computer's usually can't save, so download there. */
export const exitMode = ({ canShareFiles, touch }: { canShareFiles: boolean; touch: boolean }): 'share' | 'download' =>
  (canShareFiles && touch ? 'share' : 'download');

/** 1 = the whole file fits the screen. */
export const clampZoom = (z: number): number => (Number.isFinite(z) ? Math.min(MAX_ZOOM, Math.max(1, z)) : 1);

interface Size { w: number; h: number }

/** Width at which a picture fits whole inside the screen. */
export const fitWidth = (pic: Size, view: Size): number =>
  (pic.w > 0 && pic.h > 0 ? Math.min(view.w, (view.h * pic.w) / pic.h) : view.w);

/**
 * New scroll position, on one axis, after the content grows or shrinks from `from` to `to` pixels, so that what was
 * under the fingers (`at`, measured from the screen's edge) is now at `atNow`. Content smaller than the screen is centred.
 */
export function anchorScroll({ view, from, to, scroll, at, atNow = at }: {
  view: number; from: number; to: number; scroll: number; at: number; atNow?: number;
}): number {
  const margin = (size: number): number => Math.max(0, (view - size) / 2);
  const point = from > 0 ? (scroll + at - margin(from)) / from : 0.5;
  return Math.min(Math.max(0, to - view), Math.max(0, point * to + margin(to) - atNow));
}

/** iPhones refuse a canvas above 16.7 million pixels and have little memory for several; stay well below. */
export const MAX_CANVAS_PIXELS = 10_000_000;

/** Scale at which to draw a PDF page that is `cssWidth` wide on a screen with `dpr` pixels per point. */
export const renderScale = (page: Size, cssWidth: number, dpr: number): number =>
  Math.min((cssWidth * dpr) / page.w, Math.sqrt(MAX_CANVAS_PIXELS / (page.w * page.h)));

/** 1-based page at `middle`, given where each page starts. */
export const pageAt = (tops: number[], middle: number): number => Math.max(1, tops.filter((top) => top <= middle).length);
