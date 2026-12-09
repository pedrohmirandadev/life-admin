'use client';

import { useCallback, useEffect, useRef, type MouseEvent, type ReactNode } from 'react';
import { TAP_ZOOM, anchorScroll, clampZoom } from '../../lib/file-view';
import { useT } from '../../components/app-context';
import { Icon, type IconName } from '../../components/ui';

/** How a file leaves the app: the share sheet on a phone, a download on a computer. */
export interface Leave { label: string; icon: IconName; leave: () => void; failed: boolean }

/**
 * Put on a dialog's title (with tabIndex -1): the dialog then starts there, so Safari draws no ring around the first
 * button and VoiceOver reads the title first. React's autoFocus prop doesn't set the attribute that dialogs look for.
 */
export const startHere = (el: HTMLElement | null): void => { el?.setAttribute('autofocus', ''); };

interface Point { x: number; y: number }
interface Pinch { zoom: number; dist: number; mid: Point; w: number; h: number; left: number; top: number }
/** Safari's own pinch events (trackpad on a Mac); not in TypeScript's DOM types. */
type GestureEvent = UIEvent & { scale: number; clientX: number; clientY: number };

const DOUBLE_TAP_MS = 320;
const DOUBLE_TAP_PX = 30;
const SETTLE_MS = 160;

/**
 * Full-screen frame for a picture or PDF pages. Zooming makes the content wider inside a scrolling box, so dragging,
 * momentum and edges are the browser's own; only pinch, trackpad pinch and double tap are handled here.
 * The content's height must grow in step with its width (`--zoom` is there for gaps).
 */
export function ZoomViewer({ name, note, out, fit, onWidth, onScroll, onClose, children }: {
  name: string;
  /** Small text beside the name, e.g. the page counter. */
  note?: string;
  out: Leave;
  /** Content width at zoom 1 for this screen size; must not change between renders (useCallback). */
  fit: (view: { w: number; h: number }) => number;
  /** The content's width once zooming pauses, to redraw sharper. */
  onWidth?: (px: number) => void;
  onScroll?: (box: HTMLElement) => void;
  onClose: () => void;
  children: ReactNode;
}) {
  const t = useT();
  const dialog = useRef<HTMLDialogElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const pic = useRef<HTMLDivElement>(null);
  const zoom = useRef(1);
  const lastTap = useRef({ at: 0, x: 0, y: 0 });
  const placed = useRef(false);
  const settle = useRef<ReturnType<typeof setTimeout> | null>(null);
  const widthRef = useRef(onWidth);
  widthRef.current = onWidth;

  useEffect(() => {
    const el = dialog.current;
    if (el && !el.open) el.showModal();
  }, []);

  const snapshot = useCallback((mid: Point, dist = 1): Pinch => {
    const b = box.current!, p = pic.current!;
    return { zoom: zoom.current, dist, mid, w: p.offsetWidth, h: p.offsetHeight, left: b.scrollLeft, top: b.scrollTop };
  }, []);

  /** Zoom to `next`, keeping what was at `from.mid` under `now`. */
  const zoomTo = useCallback((next: number, from: Pinch, now: Point = from.mid): void => {
    const b = box.current, p = pic.current;
    if (!b || !p) return;
    zoom.current = clampZoom(next);
    const width = fit({ w: b.offsetWidth, h: b.offsetHeight }) * zoom.current;
    p.style.width = `${width}px`;
    p.style.setProperty('--zoom', String(zoom.current));
    b.scrollLeft = anchorScroll({ view: b.clientWidth, from: from.w, to: p.offsetWidth, scroll: from.left, at: from.mid.x, atNow: now.x });
    b.scrollTop = anchorScroll({ view: b.clientHeight, from: from.h, to: p.offsetHeight, scroll: from.top, at: from.mid.y, atNow: now.y });
    if (settle.current) clearTimeout(settle.current);
    settle.current = setTimeout(() => widthRef.current?.(width), SETTLE_MS);
  }, [fit]);
  useEffect(() => () => { if (settle.current) clearTimeout(settle.current); }, []);

  const centre = useCallback((): Point => ({ x: box.current!.clientWidth / 2, y: box.current!.clientHeight / 2 }), []);
  const step = useCallback((factor: number): void => zoomTo(zoom.current * factor, snapshot(centre())), [zoomTo, snapshot, centre]);

  useEffect(() => {
    const b = box.current;
    if (!b) return;
    let pinch: Pinch | null = null; // two fingers on the screen
    let gesture: Pinch | null = null; // Safari trackpad
    const local = (x: number, y: number): Point => { const r = b.getBoundingClientRect(); return { x: x - r.left, y: y - r.top }; };
    const fingers = (e: TouchEvent): { mid: Point; dist: number } => {
      const [a, c] = [e.touches[0]!, e.touches[1]!];
      return { mid: local((a.clientX + c.clientX) / 2, (a.clientY + c.clientY) / 2), dist: Math.max(1, Math.hypot(a.clientX - c.clientX, a.clientY - c.clientY)) };
    };
    const touch = (e: TouchEvent): void => {
      if (e.touches.length !== 2) { pinch = null; return; }
      if (e.cancelable) e.preventDefault(); // no page zoom, no two-finger scroll
      const { mid, dist } = fingers(e);
      if (!pinch || e.type === 'touchstart') pinch = snapshot(mid, dist);
      else zoomTo((pinch.zoom * dist) / pinch.dist, pinch, mid);
    };
    const onGesture = (ev: Event): void => {
      const e = ev as GestureEvent;
      e.preventDefault();
      if (pinch) return; // an iPhone sends these as well as touches
      if (e.type === 'gesturestart' || !gesture) gesture = snapshot(local(e.clientX, e.clientY));
      else zoomTo(gesture.zoom * e.scale, gesture);
    };
    const wheel = (e: WheelEvent): void => {
      if (!e.ctrlKey) return; // plain wheel scrolls; a trackpad pinch arrives as ctrl + wheel
      e.preventDefault();
      zoomTo(zoom.current * Math.exp(-e.deltaY / 100), snapshot(local(e.clientX, e.clientY)));
    };
    const active = { passive: false };
    for (const type of ['touchstart', 'touchmove', 'touchend', 'touchcancel'] as const) b.addEventListener(type, touch, active);
    for (const type of ['gesturestart', 'gesturechange']) b.addEventListener(type, onGesture, active);
    b.addEventListener('wheel', wheel, active);
    // First layout, rotation, window size. Closing also reports a resize, when the refs are already gone.
    const resized = new ResizeObserver(() => {
      if (!box.current || !pic.current || !b.offsetWidth) return;
      zoomTo(zoom.current, snapshot(centre()));
      if (!placed.current) { b.scrollTo(0, 0); placed.current = true; } // start at the top, not at the middle page
    });
    resized.observe(b);
    return () => {
      for (const type of ['touchstart', 'touchmove', 'touchend', 'touchcancel'] as const) b.removeEventListener(type, touch);
      for (const type of ['gesturestart', 'gesturechange']) b.removeEventListener(type, onGesture);
      b.removeEventListener('wheel', wheel);
      resized.disconnect();
    };
  }, [snapshot, zoomTo, centre]);

  const tap = (e: MouseEvent<HTMLDivElement>): void => {
    const last = lastTap.current;
    const double = e.timeStamp - last.at < DOUBLE_TAP_MS && Math.hypot(e.clientX - last.x, e.clientY - last.y) < DOUBLE_TAP_PX;
    lastTap.current = { at: double ? 0 : e.timeStamp, x: e.clientX, y: e.clientY };
    if (!double) return;
    const r = e.currentTarget.getBoundingClientRect();
    zoomTo(zoom.current > 1.05 ? 1 : TAP_ZOOM, snapshot({ x: e.clientX - r.left, y: e.clientY - r.top }));
  };

  // This dialog sits inside the document's own sheet: its close event must not close the sheet too.
  return (
    <dialog
      ref={dialog} className="viewer" aria-label={name}
      onCancel={(e) => e.stopPropagation()}
      onClose={(e) => { e.stopPropagation(); onClose(); }}
      onKeyDown={(e) => {
        if (e.metaKey || e.ctrlKey || e.altKey) return; // the browser's own zoom shortcuts
        if (e.key === '+' || e.key === '=') step(1.5);
        else if (e.key === '-') step(1 / 1.5);
        else if (e.key === '0') step(0);
      }}
    >
      <div className="viewer-bar">
        <button type="button" className="ghost" onClick={() => dialog.current?.close()}>{t('vault.close')}</button>
        <span ref={startHere} tabIndex={-1} className="viewer-title">{name}{note && <small>{note}</small>}</span>
        <button type="button" className="ghost zoom-btn" onClick={() => step(1 / 1.5)} aria-label={t('vault.file.zoom_out')}><Icon name="minus" /></button>
        <button type="button" className="ghost zoom-btn" onClick={() => step(1.5)} aria-label={t('vault.file.zoom_in')}><Icon name="plus" /></button>
        <button type="button" className="ghost" onClick={out.leave} aria-label={out.label}><Icon name={out.icon} /></button>
      </div>
      {out.failed && <p className="error viewer-error">{t('vault.file.leave_failed')}</p>}
      <div ref={box} className="viewer-box" onClick={tap} onScroll={(e) => onScroll?.(e.currentTarget)}>
        <div ref={pic} className="viewer-content">{children}</div>
      </div>
    </dialog>
  );
}
