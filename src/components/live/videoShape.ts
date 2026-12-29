import { useEffect, useState, type CSSProperties, type RefObject } from 'react';

/**
 * Echat Live (main platform) camera framing: the camera is asked for the shape the phone is held in (upright:
 * 9:16, sideways: 16:9), and every live video box takes the real shape of its video. So the picture is never
 * cropped to fit a box of another shape (the host's face cut off) and never shrunk inside one (small video with
 * empty borders), and nothing is ever stretched.
 */

/**
 * A phone or tablet held upright (computers keep the usual 16:9 camera). From the phone's real orientation, NOT the
 * page's shape: the on-screen keyboard (typing a title or a comment) makes the page wider than tall, and that must
 * never turn the camera sideways (it cropped the host's face for viewers).
 */
export const isUprightDevice = (): boolean => {
  if (typeof window === 'undefined' || !window.matchMedia?.('(pointer: coarse)').matches) return false;
  const type = typeof screen !== 'undefined' ? screen.orientation?.type : undefined;
  if (type) return type.startsWith('portrait');
  const angle = (window as Window & { orientation?: number }).orientation; // older iPhones
  if (typeof angle === 'number') return angle === 0 || angle === 180;
  return typeof screen !== 'undefined' ? screen.height >= screen.width : true;
};

/** The camera size to ask for: the quality's long side along the phone's long side. */
export function cameraSize(dims: { width: number; height: number }, upright = isUprightDevice()): { width: number; height: number } {
  const long = Math.max(dims.width, dims.height);
  const short = Math.min(dims.width, dims.height);
  return upright ? { width: short, height: long } : { width: long, height: short };
}

/** width / height of a camera size (9:16 = 0.5625 upright, 16:9 sideways), asked of the camera with the size. */
export const shapeOf = (size: { width: number; height: number }): number => Number((size.width / size.height).toFixed(4));

/** Between a tall phone video (9:16) and a wide one (16:9). */
export const clampAspect = (aspect: number): number => Math.min(16 / 9, Math.max(9 / 16, Number.isFinite(aspect) && aspect > 0 ? aspect : 16 / 9));

/** A box with the video's own shape, as wide as it can be without being taller than `maxHeight`. */
export const videoBoxStyle = (aspect: number, maxHeight: string): CSSProperties => {
  const shape = clampAspect(aspect);
  return { aspectRatio: String(shape), width: `min(100%, calc(${maxHeight} * ${shape.toFixed(4)}))`, marginInline: 'auto' };
};

/** The shape (width / height) of what a <video> is showing; follows it when it changes (camera turned, flipped). */
export function useVideoAspect(ref: RefObject<HTMLVideoElement | null>, fallback = 16 / 9): number {
  const [aspect, setAspect] = useState(fallback);
  useEffect(() => {
    let watched: HTMLVideoElement | null = null;
    const read = () => { const video = ref.current; if (video?.videoWidth && video.videoHeight) setAspect(video.videoWidth / video.videoHeight); };
    const attach = () => {
      if (ref.current === watched) return;
      watched?.removeEventListener('resize', read);
      watched?.removeEventListener('loadedmetadata', read);
      watched = ref.current;
      watched?.addEventListener('resize', read);
      watched?.addEventListener('loadedmetadata', read);
      read();
    };
    attach();
    // The <video> can appear later (another screen of the live): look again now and then.
    const timer = window.setInterval(() => { attach(); read(); }, 1000);
    return () => {
      window.clearInterval(timer);
      watched?.removeEventListener('resize', read);
      watched?.removeEventListener('loadedmetadata', read);
    };
  }, [ref]);
  return aspect;
}

/** Whether the phone is held upright now (follows turning it). */
export function useUpright(): boolean {
  const [upright, setUpright] = useState(isUprightDevice);
  useEffect(() => {
    const change = () => setUpright(isUprightDevice());
    const orientation = typeof screen !== 'undefined' ? screen.orientation : undefined;
    orientation?.addEventListener?.('change', change);
    window.addEventListener('orientationchange', change);
    window.addEventListener('resize', change); // cheap: the value only changes when the phone turns
    return () => { orientation?.removeEventListener?.('change', change); window.removeEventListener('orientationchange', change); window.removeEventListener('resize', change); };
  }, []);
  return upright;
}

/* ------------------------------------------------------------------ camera shape, measured on the device */

/** What the camera really gives, as last checked on this phone (shown in Live settings / Studio as "Camera check"). */
export interface CameraReport {
  /** The phone held upright (from its real orientation). */
  upright: boolean;
  orientation: string;
  /** The size of the frames really coming out of the camera (what viewers get), e.g. "1080x1920". */
  frames: string;
  /** What the browser says it is capturing (some phones report the sensor's size, not the frames'). */
  settings: string;
  /** Each request tried, in order, and the frames it gave. */
  steps: string[];
  /** The frames match how the phone is held. */
  ok: boolean;
  at: number;
}
export const CAMERA_REPORT_EVENT = 'echat:live-camera';
let lastReport: CameraReport | null = null;
export const lastCameraReport = () => lastReport;
const publish = (report: CameraReport) => { lastReport = report; if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(CAMERA_REPORT_EVENT, { detail: report })); };

/** The real size of the frames a camera track produces: played in a hidden <video> (it includes the phone's rotation). */
export async function measureFrames(track: MediaStreamTrack, timeoutMs = 3000): Promise<{ width: number; height: number } | null> {
  if (typeof document === 'undefined' || track.readyState !== 'live') return null;
  const video = document.createElement('video');
  video.muted = true; video.playsInline = true; video.setAttribute('playsinline', '');
  video.srcObject = new MediaStream([track]);
  try {
    void video.play().catch(() => {});
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
      if (video.videoWidth && video.videoHeight) return { width: video.videoWidth, height: video.videoHeight };
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    return null;
  } finally { video.pause(); video.srcObject = null; }
}

const fits = (size: { width: number; height: number } | null, upright: boolean) => Boolean(size && (upright ? size.height > size.width : size.width >= size.height));
const sizeText = (size: { width?: number; height?: number } | null | undefined) => size?.width && size.height ? `${size.width}x${size.height}` : '?';

/**
 * Make the camera's real frames match how the phone is held (upright: tall, sideways: wide), on the SAME track
 * (the live is never interrupted). Phones differ: Chrome on Android follows a portrait request, iPhone Safari
 * turns the sensor picture itself and may want the landscape numbers, others only follow an aspect ratio. So we
 * measure the frames after each request and stop at the first that fits. The report is shown on the phone.
 */
export async function fitCameraShape(track: MediaStreamTrack | undefined, dims: { width: number; height: number; fps: number }, upright = isUprightDevice()): Promise<CameraReport | null> {
  if (!track || track.readyState !== 'live') return null;
  const long = Math.max(dims.width, dims.height);
  const short = Math.min(dims.width, dims.height);
  const wanted = upright ? { width: short, height: long } : { width: long, height: short };
  const attempts: Array<[string, MediaTrackConstraints]> = [
    ['as held', { width: { ideal: wanted.width }, height: { ideal: wanted.height }, aspectRatio: { ideal: wanted.width / wanted.height }, frameRate: { ideal: dims.fps } }],
    ['sensor numbers', { width: { ideal: long }, height: { ideal: short }, frameRate: { ideal: dims.fps } }],
    ['shape only', { aspectRatio: { ideal: wanted.width / wanted.height }, frameRate: { ideal: dims.fps } }],
    ['camera default', { frameRate: { ideal: dims.fps } }]
  ];
  const steps: string[] = [];
  let frames = await measureFrames(track);
  steps.push(`opened → ${sizeText(frames)}`);
  for (const [label, constraints] of attempts) {
    if (fits(frames, upright) || track.readyState !== 'live') break;
    try { await track.applyConstraints(constraints); }
    catch (error) { steps.push(`${label} → refused (${error instanceof Error ? error.name : 'error'})`); continue; }
    await new Promise(resolve => setTimeout(resolve, 700));
    frames = await measureFrames(track);
    steps.push(`${label} → ${sizeText(frames)}`);
  }
  const settings = track.getSettings?.() || {};
  const report: CameraReport = {
    upright,
    orientation: typeof screen !== 'undefined' ? screen.orientation?.type || String((window as Window & { orientation?: number }).orientation ?? '?') : '?',
    frames: sizeText(frames),
    settings: `${sizeText(settings)}${settings.aspectRatio ? ` (${Number(settings.aspectRatio).toFixed(2)})` : ''}${settings.facingMode ? ` ${settings.facingMode}` : ''}`,
    steps,
    ok: fits(frames, upright),
    at: Date.now()
  };
  publish(report);
  return report;
}

/** The last camera check, kept current (Live settings, Studio). */
export function useCameraReport(): CameraReport | null {
  const [report, setReport] = useState<CameraReport | null>(lastReport);
  useEffect(() => {
    const update = (event: Event) => setReport((event as CustomEvent<CameraReport>).detail);
    window.addEventListener(CAMERA_REPORT_EVENT, update);
    return () => window.removeEventListener(CAMERA_REPORT_EVENT, update);
  }, []);
  return report;
}

/* ------------------------------------------------------------------ framing on a full screen */

/** Most of the picture's width a full-screen live may trim (only the sides, never the top or bottom). */
export const MAX_SIDE_CROP = 0.25;
/**
 * How a video fills a full-screen box. Same shape family (an upright video on an upright phone): fill the
 * screen, trimming only the sides, at most 25%, so the head and feet are never cut and there are no black bars
 * above and below. Different shapes (a sideways video on an upright phone, or the other way): the whole
 * picture (contain), never a fake portrait made from a landscape video.
 */
export function fitFor(videoAspect: number, boxWidth: number, boxHeight: number): 'cover' | 'contain' {
  if (!videoAspect || !boxWidth || !boxHeight) return 'contain';
  const boxAspect = boxWidth / boxHeight;
  if (videoAspect <= boxAspect) return 'contain'; // covering would cut the top or bottom (the head)
  return 1 - boxAspect / videoAspect <= MAX_SIDE_CROP ? 'cover' : 'contain';
}

/** The window's size, kept current (full-screen live boxes are the window). */
export function useWindowSize(): { width: number; height: number } {
  const read = () => ({ width: typeof window === 'undefined' ? 0 : window.innerWidth, height: typeof window === 'undefined' ? 0 : window.innerHeight });
  const [size, setSize] = useState(read);
  useEffect(() => {
    const update = () => setSize(read());
    window.addEventListener('resize', update);
    window.addEventListener('orientationchange', update);
    return () => { window.removeEventListener('resize', update); window.removeEventListener('orientationchange', update); };
  }, []);
  return size;
}

/** An element's size, kept current (for fitFor). */
export function useBoxSize(ref: RefObject<HTMLElement | null>): { width: number; height: number } {
  const [size, setSize] = useState({ width: 0, height: 0 });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const read = () => setSize(current => (current.width === el.clientWidth && current.height === el.clientHeight ? current : { width: el.clientWidth, height: el.clientHeight }));
    read();
    if (typeof ResizeObserver === 'undefined') { window.addEventListener('resize', read); return () => window.removeEventListener('resize', read); }
    const observer = new ResizeObserver(read);
    observer.observe(el);
    return () => observer.disconnect();
  });
  return size;
}
