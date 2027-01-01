/**
 * Camera effects in video calls (Privacy > Allow camera effects). Everything runs on this phone: the camera
 * picture is changed here before it is sent; nothing extra is uploaded.
 * - Filters (Warm, Cool, Black & white, Vivid), Touch-up (slightly softer, brighter picture) and Low light
 *   (brighter, more contrast): the picture is redrawn through a canvas filter.
 * - Background blur: the person is found in each frame (MediaPipe selfie segmentation, the same library Echat
 *   Live uses) and everything behind them is blurred. Its model is downloaded once from Google's servers.
 * Only effects this device can really do are offered (see supportedEffects).
 */
export type CameraEffect = 'none' | 'blur' | 'touchup' | 'lowlight' | 'warm' | 'cool' | 'mono' | 'vivid';

export const EFFECTS: { id: CameraEffect; label: string; group: 'effects' | 'filters' }[] = [
  { id: 'none', label: 'None', group: 'effects' },
  { id: 'blur', label: 'Background blur', group: 'effects' },
  { id: 'touchup', label: 'Touch-up', group: 'effects' },
  { id: 'lowlight', label: 'Low light', group: 'effects' },
  { id: 'warm', label: 'Warm', group: 'filters' },
  { id: 'cool', label: 'Cool', group: 'filters' },
  { id: 'mono', label: 'Black & white', group: 'filters' },
  { id: 'vivid', label: 'Vivid', group: 'filters' },
];

/** Canvas filters (CSS filter syntax) for every effect except background blur. */
export const CANVAS_FILTERS: Record<Exclude<CameraEffect, 'none' | 'blur'>, string> = {
  touchup: 'blur(0.7px) brightness(1.05) contrast(0.95) saturate(1.06)',
  lowlight: 'brightness(1.45) contrast(1.12) saturate(1.1)',
  warm: 'sepia(0.28) saturate(1.2) hue-rotate(-8deg)',
  cool: 'saturate(0.95) hue-rotate(12deg) brightness(1.03)',
  mono: 'grayscale(1) contrast(1.08)',
  vivid: 'saturate(1.55) contrast(1.08)',
};

const EFFECT_KEY = 'echat_camera_effect';
/** The last effect I picked (this phone), offered again in the next call. */
export const lastEffect = (): CameraEffect => { try { const value = localStorage.getItem(EFFECT_KEY) as CameraEffect | null; return value && EFFECTS.some(item => item.id === value) ? value : 'none'; } catch { return 'none'; } };
export const rememberEffect = (effect: CameraEffect) => { try { localStorage.setItem(EFFECT_KEY, effect); } catch { /* ignore */ } };

/** Does this browser really apply canvas filters? (A grey pixel after grayscale = yes.) */
function canvasFiltersWork(): boolean {
  try {
    const canvas = document.createElement('canvas');
    canvas.width = 2; canvas.height = 2;
    const ctx = canvas.getContext('2d');
    if (!ctx || !('filter' in ctx) || typeof canvas.captureStream !== 'function') return false;
    ctx.filter = 'grayscale(1)';
    ctx.fillStyle = 'rgb(255,0,0)';
    ctx.fillRect(0, 0, 2, 2);
    const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
    return Math.abs(r - g) < 8 && Math.abs(g - b) < 8;
  } catch { return false; }
}

let supportCache: Promise<CameraEffect[]> | null = null;
/** The effects this device can do (always includes None). */
export function supportedEffects(): Promise<CameraEffect[]> {
  if (!supportCache) supportCache = (async () => {
    const list: CameraEffect[] = ['none'];
    let blur = false;
    try { blur = (await import('@livekit/track-processors')).supportsBackgroundProcessors(); } catch { blur = false; }
    if (blur) list.push('blur');
    if (canvasFiltersWork()) list.push('touchup', 'lowlight', 'warm', 'cool', 'mono', 'vivid');
    return list;
  })();
  return supportCache;
}

export interface EffectEngine {
  effect: CameraEffect;
  /** The changed picture, to send and to show. */
  track: MediaStreamTrack;
  /** The camera itself (kept, not stopped). */
  raw: MediaStreamTrack;
  /** Stops the effect (the changed picture), never the camera. */
  stop: () => void;
}

/** Redraw the camera through a canvas filter. */
function canvasEngine(raw: MediaStreamTrack, effect: Exclude<CameraEffect, 'none' | 'blur'>): EffectEngine {
  const video = document.createElement('video');
  video.muted = true; video.playsInline = true; video.autoplay = true;
  video.srcObject = new MediaStream([raw]);
  void video.play().catch(() => {});
  const settings = raw.getSettings();
  const canvas = document.createElement('canvas');
  canvas.width = settings.width || 640; canvas.height = settings.height || 480;
  const ctx = canvas.getContext('2d', { alpha: false })!;
  const fps = Math.min(30, Math.max(12, Math.round(settings.frameRate || 24)));
  const output = canvas.captureStream(fps).getVideoTracks()[0];
  let running = true;
  const draw = () => {
    if (!running) return;
    if (video.readyState >= 2 && video.videoWidth) {
      if (canvas.width !== video.videoWidth || canvas.height !== video.videoHeight) { canvas.width = video.videoWidth; canvas.height = video.videoHeight; }
      ctx.filter = CANVAS_FILTERS[effect];
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    }
  };
  // A timer (not requestAnimationFrame) keeps frames coming when the call screen is covered.
  const timer = window.setInterval(draw, Math.round(1000 / fps));
  raw.addEventListener('ended', () => output.stop(), { once: true });
  return {
    effect, track: output, raw,
    stop: () => { running = false; window.clearInterval(timer); video.pause(); video.srcObject = null; output.stop(); },
  };
}

/** Background blur with the person kept sharp (MediaPipe segmentation through @livekit/track-processors). */
async function blurEngine(raw: MediaStreamTrack): Promise<EffectEngine> {
  const processors = await import('@livekit/track-processors');
  const { Track } = await import('livekit-client');
  const processor = processors.BackgroundBlur(14);
  await processor.init({ kind: Track.Kind.Video, track: raw });
  const output = processor.processedTrack;
  if (!output) { await processor.destroy().catch(() => {}); throw new Error('Background blur is not available on this device.'); }
  return { effect: 'blur', track: output, raw, stop: () => { void processor.destroy().catch(() => {}); } };
}

/** Start an effect on the camera track. 'none' is never started (use the camera itself). */
export async function startEffect(raw: MediaStreamTrack, effect: Exclude<CameraEffect, 'none'>): Promise<EffectEngine> {
  if (!(await supportedEffects()).includes(effect)) throw new Error('This effect is not available on this device.');
  return effect === 'blur' ? blurEngine(raw) : canvasEngine(raw, effect);
}

/**
 * The same effect as a LiveKit processor, for group calls (Echat Conference): localVideoTrack.setProcessor().
 * LiveKit gives the camera track; we hand back the changed one.
 */
export function effectProcessor(effect: Exclude<CameraEffect, 'none'>) {
  let engine: EffectEngine | null = null;
  const processor = {
    name: `echat-effect-${effect}`,
    processedTrack: undefined as MediaStreamTrack | undefined,
    async init(opts: { track: MediaStreamTrack }) {
      engine = await startEffect(opts.track, effect);
      processor.processedTrack = engine.track;
    },
    async restart(opts: { track: MediaStreamTrack }) {
      engine?.stop();
      engine = await startEffect(opts.track, effect);
      processor.processedTrack = engine.track;
    },
    async destroy() { engine?.stop(); engine = null; processor.processedTrack = undefined; },
  };
  return processor;
}

/** Privacy > Allow camera effects (saved on the account; on unless turned off). */
export const cameraEffectsAllowed = (privacySettings: unknown) => (privacySettings as { cameraEffects?: boolean } | undefined)?.cameraEffects !== false;
