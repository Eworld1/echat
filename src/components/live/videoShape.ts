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
