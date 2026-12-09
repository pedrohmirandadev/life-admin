'use client';

// A vault document's file: decrypted in memory as soon as the document opens, shown in the sheet, full screen on tap.
// The decrypted copy lives only in this component's state: closing the document or locking the vault drops it.

import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { getBytes } from '../../lib/api';
import { exitMode, fileKind, fitWidth, shareName, shareType, viewType, type FileKind } from '../../lib/file-view';
import * as vc from '../../lib/vault-crypto';
import type { VaultDoc, VaultMeta } from '../../shared/types';
import { useApp, useT } from '../../components/app-context';
import { Icon } from '../../components/ui';
import { PdfFile } from './PdfView';
import { ZoomViewer, type Leave } from './ZoomViewer';

interface OpenFile { kind: FileKind; bytes: ArrayBuffer; url: string | null }
type FileState = { step: 'loading' } | { step: 'error'; message: string } | { step: 'ready'; file: OpenFile };

function useVaultFile(doc: VaultDoc, mime: string | null | undefined): { state: FileState; retry: () => void } {
  const { vaultKey } = useApp();
  const t = useT();
  const [state, setState] = useState<FileState>({ step: 'loading' });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!vaultKey) return;
    let live = true;
    let url: string | null = null;
    setState({ step: 'loading' });
    (async () => {
      const cipher = await getBytes(`/api/vault/docs/${doc.id}/file`);
      if (!live) return; // locked or closed while downloading: don't decrypt at all
      const bytes = await vc.decryptFile(vaultKey, doc, cipher);
      if (!live) return;
      const kind = fileKind(mime, new Uint8Array(bytes));
      if (kind === 'image') url = URL.createObjectURL(new Blob([bytes], { type: viewType(mime) }));
      setState({ step: 'ready', file: { kind, bytes, url } });
    })().catch((e: unknown) => {
      if (live) setState({ step: 'error', message: e instanceof Error && e.message ? e.message : t('vault.doc.open_failed') });
    });
    return () => {
      live = false;
      if (url) URL.revokeObjectURL(url);
      setState({ step: 'loading' });
    };
  }, [vaultKey, doc, mime, attempt, t]);
  return { state, retry: () => setAttempt((n) => n + 1) };
}

/** Hands the file to the phone's share sheet (which can also save it), or downloads it on a computer. */
function useLeave(file: OpenFile | null, meta: VaultMeta): Leave {
  const t = useT();
  const [failed, setFailed] = useState(false);
  const toFile = (bytes: BlobPart): File =>
    new File([bytes], shareName(meta, file?.kind ?? 'other', meta.mime), { type: shareType(file?.kind ?? 'other', meta.mime) });
  const mode = file
    ? exitMode({ canShareFiles: !!navigator.canShare?.({ files: [toFile('')] }), touch: window.matchMedia('(pointer: coarse)').matches })
    : 'share';
  const leave = (): void => {
    if (!file) return;
    setFailed(false);
    const out = toFile(file.bytes);
    if (mode === 'share') {
      // Closing the share sheet without choosing anything is not a failure.
      navigator.share({ files: [out] }).catch((e: unknown) => { if (!(e instanceof DOMException && e.name === 'AbortError')) setFailed(true); });
      return;
    }
    const url = URL.createObjectURL(out);
    const a = document.createElement('a');
    a.href = url;
    a.download = out.name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  };
  return { label: t(mode === 'share' ? 'vault.file.share' : 'vault.file.download'), icon: mode === 'share' ? 'share' : 'import', leave, failed };
}

/** The file part of a document's sheet. */
export function FileView({ doc, meta }: { doc: VaultDoc; meta: VaultMeta }) {
  const t = useT();
  const { state, retry } = useVaultFile(doc, meta.mime);
  const file = state.step === 'ready' ? state.file : null;
  const out = useLeave(file, meta);
  const name = meta.title || t('vault.doc.fallback_alt');

  if (state.step === 'loading') {
    return <div className="file-box" role="status" aria-label={t('vault.file.loading')}><span className="spinner" /></div>;
  }
  if (state.step === 'error') {
    return (
      <div className="file-box">
        <p className="error">{state.message}</p>
        <button className="secondary" onClick={retry}>{t('common.try_again')}</button>
      </div>
    );
  }
  const { kind, bytes, url } = state.file;
  const card = (
    <div className="file-box">
      <Icon name="doc" />
      <p>{shareName(meta, kind, meta.mime)}</p>
      <p className="muted small">{t('vault.file.outside')}</p>
    </div>
  );
  return (
    <>
      {url ? <Picture src={url} name={name} out={out} fallback={card} />
        : kind === 'pdf' ? <PdfFile bytes={bytes} name={name} out={out} fallback={card} /> : card}
      <button type="button" className="full" onClick={out.leave}><Icon name={out.icon} />{out.label}</button>
      {out.failed && <p className="error">{t('vault.file.leave_failed')}</p>}
    </>
  );
}

function Picture({ src, name, out, fallback }: { src: string; name: string; out: Leave; fallback: ReactNode }) {
  const t = useT();
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [full, setFull] = useState(false);
  const [broken, setBroken] = useState(false); // a picture this browser can't draw, e.g. HEIC outside Safari
  const fit = useCallback((view: { w: number; h: number }) => fitWidth(size, view), [size]);
  if (broken) return fallback;
  return (
    <>
      <button type="button" className="file-box pic" onClick={() => setFull(true)} aria-label={t('vault.file.full')}>
        <img src={src} alt={name} onError={() => setBroken(true)} onLoad={(e) => setSize({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })} />
        <span className="expand"><Icon name="expand" /></span>
      </button>
      {full && (
        <ZoomViewer name={name} out={out} fit={fit} onClose={() => setFull(false)}>
          <img src={src} alt={name} draggable={false} style={{ aspectRatio: size.w && size.h ? `${size.w} / ${size.h}` : undefined }} />
        </ZoomViewer>
      )}
    </>
  );
}
