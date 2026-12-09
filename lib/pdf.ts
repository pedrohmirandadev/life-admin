// PDF pages drawn inside the app with Mozilla's pdf.js, loaded only when a PDF is opened. Everything stays in this
// device's memory: no page text, file name or password is stored, logged or sent anywhere.
import type { PDFDocumentLoadingTask, PDFDocumentProxy, PDFWorker } from 'pdfjs-dist';
import { renderScale } from './file-view.ts';

/** The PDF has its own password (common for insurance policies and bank letters). */
export class PdfPasswordError extends Error {
  wrong: boolean;
  constructor(wrong: boolean) { super('PDF password'); this.wrong = wrong; }
}

/** The reader itself, not the file, could not be downloaded: worth another try. */
export class PdfLoadError extends Error {}

export interface PageSize { w: number; h: number }

export interface PdfDoc {
  pages: number;
  /** Every page's own size, in order. Never rejects: a page that can't be read gets page 1's size. */
  sizes: Promise<PageSize[]>;
  /** Draws a page to fill `cssWidth` pixels of screen. Rejects if cancelled. */
  draw: (page: number, cssWidth: number, dpr: number) => { done: Promise<HTMLCanvasElement>; cancel: () => void };
  /** Stops the reader and drops the decrypted pages. */
  close: () => Promise<void>;
}

/** Options that keep pdf.js inside the app's Content-Security-Policy and quiet. `assets` comes from scripts/copy-pdfjs.ts. */
export const pdfOptions = (assets: string) => ({
  useWasm: false, // the CSP allows no WebAssembly; plain-JavaScript decoders are used instead
  wasmUrl: `${assets}wasm/`,
  standardFontDataUrl: `${assets}standard_fonts/`,
  cMapUrl: `${assets}cmaps/`,
  disableWorkerRendering: true,
  enableXfa: false,
  verbosity: 0,
});

const CLOSE_WAIT_MS = 1000;

/** Frees a canvas's memory now; phones keep it until garbage collection otherwise. */
export function dropCanvas(c: HTMLCanvasElement): void { c.width = 0; c.height = 0; }

/** `work`, or a rejection as soon as `signal` aborts (the work itself may still finish, unheard). */
function unlessAborted<T>(work: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return work;
  return new Promise((yes, no) => {
    const stop = (): void => no(signal.reason);
    if (signal.aborted) stop();
    signal.addEventListener('abort', stop, { once: true });
    work.then(yes, no).finally(() => signal.removeEventListener('abort', stop));
  });
}

/** Resolves once the worker's script has arrived and says hello (its first message). */
const loaded = (thread: Worker): Promise<void> => new Promise((yes, no) => {
  thread.addEventListener('message', () => yes(), { once: true });
  thread.addEventListener('error', () => no(new PdfLoadError()), { once: true });
});

/** Opens a PDF. Aborting `signal` (the vault locked, the document closed) stops at any point, however slow the loading. */
export async function openPdf(bytes: ArrayBuffer, { password, assets = '/pdfjs/', signal }: {
  password?: string; assets?: string; signal?: AbortSignal;
} = {}): Promise<PdfDoc> {
  signal?.throwIfAborted();
  const pdfjs = await unlessAborted(import('pdfjs-dist/legacy/build/pdf.mjs').catch(() => { throw new PdfLoadError(); }), signal);
  const script = `${assets}pdf.worker.min.mjs`;
  pdfjs.GlobalWorkerOptions.workerSrc = script;
  // Started here, not by pdf.js: after one failed download pdf.js opens no PDF until the app restarts. Node (tests) has no Worker.
  const thread = typeof Worker === 'undefined' ? null : new Worker(script, { type: 'module' });
  let worker: PDFWorker | null = null;
  let task: PDFDocumentLoadingTask | null = null;
  // The task first: it also removes the PDF's fonts from the page, which needs the worker's answer. A worker waiting for a
  // font or character map on a stalled connection doesn't answer, and would keep the decrypted file: stop it anyway.
  const close = async (): Promise<void> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([task?.destroy(), new Promise((r) => { timer = setTimeout(r, CLOSE_WAIT_MS); })]);
    } catch { /* it was still opening */ } finally {
      clearTimeout(timer);
      worker?.destroy();
      thread?.terminate();
    }
  };
  let pdf: PDFDocumentProxy;
  const sizeOf = async (n: number): Promise<PageSize> => {
    const { width, height } = (await pdf.getPage(n)).getViewport({ scale: 1 });
    return { w: width, h: height };
  };
  let first: PageSize;
  try {
    if (thread) await unlessAborted(loaded(thread), signal);
    worker = pdfjs.PDFWorker.create({ verbosity: 0, ...(thread ? { port: thread } : {}) });
    await unlessAborted(worker.promise, signal);
    // pdf.js takes over the buffer it gets, so it gets a copy; made only now, so a lock while loading leaves none behind.
    task = pdfjs.getDocument({ ...pdfOptions(assets), worker, data: new Uint8Array(bytes.slice(0)), ...(password ? { password } : {}) });
    pdf = await unlessAborted(task.promise, signal);
    first = await unlessAborted(sizeOf(1), signal);
  } catch (e) {
    await close();
    if (e instanceof pdfjs.PasswordException) throw new PdfPasswordError(e.code === pdfjs.PasswordResponses.INCORRECT_PASSWORD);
    throw e;
  }
  return {
    pages: pdf.numPages,
    sizes: Promise.all(Array.from({ length: pdf.numPages }, (_, i) => sizeOf(i + 1).catch(() => first))),
    draw: (n, cssWidth, dpr) => {
      let cancelled = false;
      let stop = (): void => {};
      const done = (async () => {
        const page = await pdf.getPage(n);
        if (cancelled) throw new Error('cancelled');
        const size = page.getViewport({ scale: 1 });
        const viewport = page.getViewport({ scale: renderScale({ w: size.width, h: size.height }, cssWidth, dpr) });
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.floor(viewport.width));
        canvas.height = Math.max(1, Math.floor(viewport.height));
        const job = page.render({ canvas, viewport });
        stop = () => job.cancel();
        try {
          await job.promise;
          return canvas;
        } catch (e) {
          dropCanvas(canvas);
          throw e;
        } finally {
          page.cleanup(); // the page's decoded pictures: about 35 MB for one scanned page, kept until closing otherwise
        }
      })();
      return { done, cancel: () => { cancelled = true; stop(); } };
    },
    close,
  };
}
