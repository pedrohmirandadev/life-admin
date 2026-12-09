'use client';

// A PDF from the vault, drawn page by page inside the app (lib/pdf.ts). Only pages near the screen are kept drawn.

import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode, type RefObject } from 'react';
import { pageAt } from '../../lib/file-view';
import { PdfLoadError, PdfPasswordError, dropCanvas, openPdf, type PageSize, type PdfDoc } from '../../lib/pdf';
import { useT } from '../../components/app-context';
import { Icon } from '../../components/ui';
import { ZoomViewer, type Leave } from './ZoomViewer';

const MAX_PAGE_WIDTH = 900; // on a wide screen a page doesn't need the full width to be readable
const THUMB_WIDTH = 420;

type PdfState = { step: 'loading' } | { step: 'no-reader' } | { step: 'password'; wrong: boolean } | { step: 'failed' } | { step: 'ready'; pdf: PdfDoc };

function usePdf(bytes: ArrayBuffer): { state: PdfState; tryPassword: (p: string) => void; retry: () => void } {
  const [state, setState] = useState<PdfState>({ step: 'loading' });
  const [attempt, setAttempt] = useState<{ password?: string }>({});
  useEffect(() => {
    const gone = new AbortController();
    let open: PdfDoc | null = null;
    setState({ step: 'loading' });
    openPdf(bytes, { ...attempt, signal: gone.signal }).then((pdf) => {
      if (gone.signal.aborted) { void pdf.close(); return; }
      open = pdf;
      setState({ step: 'ready', pdf });
    }, (e: unknown) => {
      if (gone.signal.aborted) return;
      setState(e instanceof PdfPasswordError ? { step: 'password', wrong: e.wrong } : { step: e instanceof PdfLoadError ? 'no-reader' : 'failed' });
    });
    return () => {
      gone.abort('closed'); // a word, not the default error: its stack trace would hold `bytes` until the reader has loaded
      void open?.close();
    };
  }, [bytes, attempt]);
  return { state, tryPassword: (password) => setAttempt({ password }), retry: () => setAttempt((a) => ({ ...a })) };
}

/**
 * Keeps page `page` drawn inside `host` while it is wanted; a sharper drawing replaces the old one only once ready.
 * True when there is nothing to show because the drawing failed.
 */
function usePage(host: RefObject<HTMLElement | null>, { pdf, page, width, wanted }: { pdf: PdfDoc; page: number; width: number; wanted: boolean }): boolean {
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const el = host.current;
    return () => clear(el);
  }, [host]);
  useEffect(() => {
    if (!wanted) { clear(host.current); return; }
    let live = true;
    const job = pdf.draw(page, width, window.devicePixelRatio || 1);
    job.done.then((canvas) => {
      if (!live || !host.current) { dropCanvas(canvas); return; }
      clear(host.current);
      host.current.prepend(canvas);
      setFailed(false);
    }, () => { if (live) setFailed(!host.current?.querySelector('canvas')); });
    return () => { live = false; job.cancel(); };
  }, [host, pdf, page, width, wanted]);
  return failed;
}

const clear = (el: HTMLElement | null): void => el?.querySelectorAll('canvas').forEach((c) => { dropCanvas(c); c.remove(); });

/** The PDF in the document's sheet: its first page, or a question for the PDF's own password. */
export function PdfFile({ bytes, name, out, fallback }: { bytes: ArrayBuffer; name: string; out: Leave; fallback: ReactNode }) {
  const t = useT();
  const { state, tryPassword, retry } = usePdf(bytes);
  const [text, setText] = useState('');
  if (state.step === 'loading') return <div className="file-box" role="status" aria-label={t('vault.file.loading')}><span className="spinner" /></div>;
  if (state.step === 'failed') return fallback;
  if (state.step === 'no-reader') {
    return (
      <div className="file-box">
        <p className="error">{t('vault.file.no_reader')}</p>
        <button type="button" className="secondary" onClick={retry}>{t('common.try_again')}</button>
      </div>
    );
  }
  if (state.step === 'password') {
    const submit = (e: FormEvent): void => { e.preventDefault(); tryPassword(text); setText(''); };
    return (
      <div className="file-box">
        <p>{t('vault.file.pdf_locked')}</p>
        <form onSubmit={submit}>
          <input type="password" autoComplete="off" required aria-label={t('vault.file.pdf_password')} placeholder={t('vault.file.pdf_password')} value={text} onChange={(e) => setText(e.target.value)} />
          <button type="submit" className="secondary">{t('vault.file.pdf_open')}</button>
        </form>
        {state.wrong && <p className="error">{t('vault.file.pdf_wrong')}</p>}
      </div>
    );
  }
  return <PdfPreview pdf={state.pdf} name={name} out={out} fallback={fallback} />;
}

function PdfPreview({ pdf, name, out, fallback }: { pdf: PdfDoc; name: string; out: Leave; fallback: ReactNode }) {
  const t = useT();
  const [full, setFull] = useState(false);
  const thumb = useRef<HTMLButtonElement>(null);
  const broken = usePage(thumb, { pdf, page: 1, width: THUMB_WIDTH, wanted: true });
  if (broken) return fallback;
  return (
    <>
      <button ref={thumb} type="button" className="file-box pic" onClick={() => setFull(true)} aria-label={t('vault.file.full')}>
        {pdf.pages > 1 && <span className="pages">{t('vault.file.pages', { count: pdf.pages })}</span>}
        <span className="expand"><Icon name="expand" /></span>
      </button>
      {full && <PdfPages pdf={pdf} name={name} out={out} onClose={() => setFull(false)} />}
    </>
  );
}

const pdfFit = (view: { w: number }): number => Math.min(view.w, MAX_PAGE_WIDTH);

function PdfPages({ pdf, name, out, onClose }: { pdf: PdfDoc; name: string; out: Leave; onClose: () => void }) {
  const t = useT();
  const [width, setWidth] = useState(0); // 0 until the viewer has measured the screen
  const [page, setPage] = useState(1);
  const [sizes, setSizes] = useState<PageSize[] | null>(null); // all known before any page shows, so none jumps later
  useEffect(() => {
    let live = true;
    void pdf.sizes.then((s) => { if (live) setSizes(s); });
    return () => { live = false; };
  }, [pdf]);
  const scrolled = useCallback((box: HTMLElement): void => {
    const top = box.getBoundingClientRect().top;
    const tops = [...box.querySelectorAll('.pdf-page')].map((el) => el.getBoundingClientRect().top - top);
    setPage(pageAt(tops, box.clientHeight / 2));
  }, []);
  return (
    <ZoomViewer name={name} note={pdf.pages > 1 ? t('vault.file.page_of', { page, count: pdf.pages }) : undefined}
      out={out} fit={pdfFit} onWidth={setWidth} onScroll={scrolled} onClose={onClose}>
      {sizes?.map((size, i) => <PdfPage key={i} pdf={pdf} page={i + 1} size={size} width={width} />)}
    </ZoomViewer>
  );
}

function PdfPage({ pdf, page, size, width }: { pdf: PdfDoc; page: number; size: PageSize; width: number }) {
  const t = useT();
  const el = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  const failed = usePage(el, { pdf, page, width, wanted: near && width > 0 });
  const label = t('vault.file.page_of', { page, count: pdf.pages });
  useEffect(() => {
    if (!el.current) return;
    const seen = new IntersectionObserver((entries) => setNear(entries.at(-1)!.isIntersecting), { root: el.current.closest('.viewer-box'), rootMargin: '60% 0px' });
    seen.observe(el.current);
    return () => seen.disconnect();
  }, []);
  return (
    <div ref={el} className="pdf-page" role={failed ? 'group' : 'img'} aria-label={label} style={{ aspectRatio: `${size.w} / ${size.h}` }}>
      {failed && <p>{t('vault.file.page_failed')}</p>}
    </div>
  );
}
