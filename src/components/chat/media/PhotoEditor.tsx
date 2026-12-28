/**
 * Edit a photo before sending: crop (free or a fixed shape), rotate left / right, zoom in, brightness,
 * contrast, and Reset. Everything happens on the phone; only the finished photo is sent.
 */
import { friendlyError } from '../../../services/friendlyError';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Check, RotateCcw, RotateCw, Undo2, X } from 'lucide-react';
import { useBackButton } from '../../../hooks/useBackButton';

type Rect = { x: number; y: number; w: number; h: number };
const FULL: Rect = { x: 0, y: 0, w: 1, h: 1 };
const RATIOS: { label: string; value: number | null }[] = [{ label: 'Free', value: null }, { label: 'Square', value: 1 }, { label: '4:3', value: 4 / 3 }, { label: '16:9', value: 16 / 9 }];
const MAX_OUTPUT = 2560;
const MIN_SIDE = 0.06;
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/** Draw the photo turned by `rotation` degrees (0 / 90 / 180 / 270) onto a canvas. */
function rotatedSize(img: HTMLImageElement, rotation: number) {
  const turned = rotation % 180 !== 0;
  return { width: turned ? img.naturalHeight : img.naturalWidth, height: turned ? img.naturalWidth : img.naturalHeight };
}
function drawRotated(ctx: CanvasRenderingContext2D, img: HTMLImageElement, rotation: number, scale: number) {
  const { width, height } = rotatedSize(img, rotation);
  ctx.save();
  ctx.translate((width * scale) / 2, (height * scale) / 2);
  ctx.rotate((rotation * Math.PI) / 180);
  ctx.drawImage(img, (-img.naturalWidth * scale) / 2, (-img.naturalHeight * scale) / 2, img.naturalWidth * scale, img.naturalHeight * scale);
  ctx.restore();
}
/** Brightness / contrast by hand where the canvas has no filter support (older Safari). */
function adjustPixels(ctx: CanvasRenderingContext2D, width: number, height: number, brightness: number, contrast: number) {
  const data = ctx.getImageData(0, 0, width, height);
  const b = brightness / 100, c = contrast / 100;
  const px = data.data;
  for (let i = 0; i < px.length; i += 4) {
    for (let k = 0; k < 3; k += 1) px[i + k] = clamp(((px[i + k] * b) - 128) * c + 128, 0, 255);
  }
  ctx.putImageData(data, 0, 0);
}

/** The edited photo as a new file. */
export async function renderEdit(img: HTMLImageElement, name: string, type: string, rotation: number, crop: Rect, brightness: number, contrast: number): Promise<File> {
  const full = rotatedSize(img, rotation);
  const sx = crop.x * full.width, sy = crop.y * full.height, sw = crop.w * full.width, sh = crop.h * full.height;
  const scale = Math.min(1, MAX_OUTPUT / Math.max(sw, sh));
  const turned = document.createElement('canvas');
  turned.width = Math.round(full.width);
  turned.height = Math.round(full.height);
  const tctx = turned.getContext('2d');
  if (!tctx) throw new Error('This photo could not be edited.');
  drawRotated(tctx, img, rotation, 1);
  const out = document.createElement('canvas');
  out.width = Math.max(1, Math.round(sw * scale));
  out.height = Math.max(1, Math.round(sh * scale));
  const ctx = out.getContext('2d');
  if (!ctx) throw new Error('This photo could not be edited.');
  const changed = brightness !== 100 || contrast !== 100;
  const canFilter = 'filter' in ctx && typeof ctx.filter === 'string';
  if (changed && canFilter) ctx.filter = `brightness(${brightness}%) contrast(${contrast}%)`;
  ctx.drawImage(turned, sx, sy, sw, sh, 0, 0, out.width, out.height);
  if (changed && !canFilter) adjustPixels(ctx, out.width, out.height, brightness, contrast);
  const png = /png/i.test(type);
  const blob = await new Promise<Blob | null>(resolve => out.toBlob(resolve, png ? 'image/png' : 'image/jpeg', 0.92));
  if (!blob) throw new Error('This photo could not be edited.');
  const base = name.replace(/\.[^.]+$/, '') || 'photo';
  return new File([blob], `${base}-edited.${png ? 'png' : 'jpg'}`, { type: png ? 'image/png' : 'image/jpeg' });
}

export const PhotoEditor: React.FC<{ file: File; onDone: (file: File) => void; onCancel: () => void }> = ({ file, onDone, onCancel }) => {
  useBackButton(true, onCancel);
  const url = useMemo(() => URL.createObjectURL(file), [file]);
  useEffect(() => () => URL.revokeObjectURL(url), [url]);
  const [img, setImg] = useState<HTMLImageElement | null>(null);
  const [error, setError] = useState('');
  const [rotation, setRotation] = useState(0);
  const [crop, setCrop] = useState<Rect>(FULL);
  const [ratio, setRatio] = useState<number | null>(null);
  const [zoom, setZoom] = useState(1);
  const [brightness, setBrightness] = useState(100);
  const [contrast, setContrast] = useState(100);
  const [busy, setBusy] = useState(false);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const drag = useRef<{ mode: 'move' | 'nw' | 'ne' | 'sw' | 'se'; x: number; y: number; start: Rect } | null>(null);

  useEffect(() => {
    const image = new Image();
    image.onload = () => setImg(image);
    image.onerror = () => setError('This photo could not be opened for editing.');
    image.src = url;
  }, [url]);

  // The preview: the turned photo, fitted in the box.
  const shown = img ? rotatedSize(img, rotation) : { width: 1, height: 1 };
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!img || !canvas) return;
    const scale = Math.min(1, 1200 / Math.max(shown.width, shown.height));
    canvas.width = Math.round(shown.width * scale);
    canvas.height = Math.round(shown.height * scale);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    drawRotated(ctx, img, rotation, scale);
  }, [img, rotation, shown.width, shown.height]);

  /** A crop box of this shape, as big as fits, centred (the photo's own shape for "Free"). */
  const fitted = (value: number | null, scale = 1): Rect => {
    const photoRatio = shown.width / shown.height;
    let w = 1, h = 1;
    if (value) { if (value > photoRatio) h = photoRatio / value; else w = value / photoRatio; }
    w /= scale; h /= scale;
    return { x: (1 - w) / 2, y: (1 - h) / 2, w, h };
  };
  const chooseRatio = (value: number | null) => { setRatio(value); setZoom(1); setCrop(fitted(value)); };
  const turn = (by: number) => { setRotation(r => (r + by + 360) % 360); setZoom(1); setRatio(null); setCrop(FULL); };
  const zoomTo = (value: number) => {
    setZoom(value);
    setCrop(current => {
      const base = fitted(ratio);
      const w = base.w / value, h = base.h / value;
      const cx = current.x + current.w / 2, cy = current.y + current.h / 2;
      return { w, h, x: clamp(cx - w / 2, 0, 1 - w), y: clamp(cy - h / 2, 0, 1 - h) };
    });
  };
  const reset = () => { setRotation(0); setCrop(FULL); setRatio(null); setZoom(1); setBrightness(100); setContrast(100); };

  const onPointerDown = (mode: 'move' | 'nw' | 'ne' | 'sw' | 'se') => (event: React.PointerEvent) => {
    event.preventDefault(); event.stopPropagation();
    (event.currentTarget as HTMLElement).setPointerCapture?.(event.pointerId);
    drag.current = { mode, x: event.clientX, y: event.clientY, start: crop };
  };
  const onPointerMove = (event: React.PointerEvent) => {
    const current = drag.current;
    const box = canvasRef.current?.getBoundingClientRect();
    if (!current || !box) return;
    const dx = (event.clientX - current.x) / box.width, dy = (event.clientY - current.y) / box.height;
    const s = current.start;
    if (current.mode === 'move') { setCrop({ ...s, x: clamp(s.x + dx, 0, 1 - s.w), y: clamp(s.y + dy, 0, 1 - s.h) }); return; }
    let { x, y, w, h } = s;
    const right = s.x + s.w, bottom = s.y + s.h;
    if (current.mode.includes('w')) { x = clamp(s.x + dx, 0, right - MIN_SIDE); w = right - x; }
    if (current.mode.includes('e')) { w = clamp(s.w + dx, MIN_SIDE, 1 - s.x); }
    if (current.mode.includes('n')) { y = clamp(s.y + dy, 0, bottom - MIN_SIDE); h = bottom - y; }
    if (current.mode.includes('s')) { h = clamp(s.h + dy, MIN_SIDE, 1 - s.y); }
    if (ratio) {
      // Keep the chosen shape: the height follows the width.
      const photoRatio = shown.width / shown.height;
      h = (w * photoRatio) / ratio;
      if (current.mode.includes('n')) y = bottom - h;
      if (y < 0 || y + h > 1) return;
    }
    setCrop({ x, y, w, h });
  };
  const done = async () => {
    if (!img) return;
    setBusy(true);
    try { onDone(await renderEdit(img, file.name, file.type, rotation, crop, brightness, contrast)); }
    catch (err) { setError(friendlyError(err, 'This photo could not be edited.')); setBusy(false); }
  };
  const untouched = rotation === 0 && crop === FULL && brightness === 100 && contrast === 100;

  return <div role="dialog" aria-modal="true" aria-label="Edit photo" data-testid="photo-editor" className="fixed inset-0 z-[130] flex flex-col bg-[#111] text-white">
    <div className="flex items-center justify-between px-2 pt-[calc(env(safe-area-inset-top)+0.25rem)] pb-1">
      <button type="button" onClick={onCancel} aria-label="Cancel editing" className="grid h-11 w-11 place-items-center rounded-full hover:bg-white/10"><X size={24} /></button>
      <span className="text-[15px] font-semibold">Edit photo</span>
      <button type="button" onClick={() => void done()} disabled={!img || busy} aria-label="Done editing" data-testid="editor-done" className="grid h-11 w-11 place-items-center rounded-full bg-[#0B5C3F] hover:bg-[#094A33] disabled:opacity-50"><Check size={22} /></button>
    </div>
    <div ref={frameRef} className="relative flex min-h-0 flex-1 items-center justify-center p-4" onPointerMove={onPointerMove} onPointerUp={() => { drag.current = null; }} onPointerCancel={() => { drag.current = null; }}>
      {error ? <p className="text-center text-sm text-white/80">{error}</p> : !img ? <p className="text-sm text-white/70">Opening photo…</p> :
        <div className="relative max-h-full max-w-full touch-none select-none overflow-hidden" style={{ aspectRatio: `${shown.width} / ${shown.height}` }}>
          <canvas ref={canvasRef} data-testid="editor-canvas" className="block max-h-[calc(100dvh-260px)] max-w-full" style={{ filter: `brightness(${brightness}%) contrast(${contrast}%)` }} />
          <div className="pointer-events-none absolute inset-0">
            <div className="absolute border-2 border-white shadow-[0_0_0_9999px_rgba(0,0,0,0.55)]" style={{ left: `${crop.x * 100}%`, top: `${crop.y * 100}%`, width: `${crop.w * 100}%`, height: `${crop.h * 100}%` }}>
              <div className="pointer-events-auto absolute inset-0 cursor-move" data-testid="crop-box" onPointerDown={onPointerDown('move')} />
              {(['nw', 'ne', 'sw', 'se'] as const).map(corner => <span key={corner} data-testid={`crop-${corner}`} onPointerDown={onPointerDown(corner)}
                className={`pointer-events-auto absolute h-6 w-6 border-white ${corner.includes('n') ? 'top-0 border-t-4' : 'bottom-0 border-b-4'} ${corner.includes('w') ? 'left-0 border-l-4' : 'right-0 border-r-4'} ${corner === 'nw' || corner === 'se' ? 'cursor-nwse-resize' : 'cursor-nesw-resize'}`} />)}
            </div>
          </div>
        </div>}
    </div>
    <div className="space-y-3 px-4 pb-[calc(env(safe-area-inset-bottom)+0.75rem)] pt-1 text-[13px]">
      <div className="flex flex-wrap items-center justify-center gap-1.5">
        <button type="button" onClick={() => turn(-90)} aria-label="Rotate left" data-testid="rotate-left" className="grid h-10 w-10 place-items-center rounded-full bg-white/10 hover:bg-white/20"><RotateCcw size={19} /></button>
        <button type="button" onClick={() => turn(90)} aria-label="Rotate right" data-testid="rotate-right" className="grid h-10 w-10 place-items-center rounded-full bg-white/10 hover:bg-white/20"><RotateCw size={19} /></button>
        {RATIOS.map(option => <button key={option.label} type="button" onClick={() => chooseRatio(option.value)} aria-pressed={ratio === option.value} className={`rounded-full px-3 py-1.5 font-semibold ${ratio === option.value ? 'bg-[#0B5C3F]' : 'bg-white/10 hover:bg-white/20'}`}>{option.label}</button>)}
        <button type="button" onClick={reset} disabled={untouched} data-testid="editor-reset" className="flex items-center gap-1 rounded-full bg-white/10 px-3 py-1.5 font-semibold hover:bg-white/20 disabled:opacity-40"><Undo2 size={15} />Reset</button>
      </div>
      {([
        ['Zoom', zoom, 1, 4, 0.05, (v: number) => zoomTo(v), `${zoom.toFixed(1)}×`, 'editor-zoom'],
        ['Brightness', brightness, 50, 150, 1, setBrightness, `${brightness - 100 > 0 ? '+' : ''}${brightness - 100}`, 'editor-brightness'],
        ['Contrast', contrast, 50, 150, 1, setContrast, `${contrast - 100 > 0 ? '+' : ''}${contrast - 100}`, 'editor-contrast']
      ] as const).map(([label, value, min, max, step, set, text, testId]) => <label key={label} className="flex items-center gap-3">
        <span className="w-20 shrink-0 text-white/80">{label}</span>
        <input type="range" min={min} max={max} step={step} value={value} onChange={event => set(Number(event.target.value))} data-testid={testId} aria-label={label} className="h-6 min-w-0 flex-1 accent-[#25A36F]" />
        <span className="w-10 shrink-0 text-right tabular-nums text-white/80">{text}</span>
      </label>)}
    </div>
  </div>;
};
