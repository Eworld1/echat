import { UploadCancelledError, UploadNetworkError, uploadToCloudinary } from './upload';
import { apiUrl } from './apiBase';
import { relayUploadHeaders } from './api';
import { shouldSendSmall } from './lowData';

/**
 * One photo uploader for every place that posts photos (personal posts, Page / Group posts, Stories,
 * Marketplace…), also when posting AS a Page:
 *
 * 1. Accept JPG / JPEG / PNG / WEBP / GIF / HEIC. WEBP and HEIC become JPG on the phone.
 * 2. Shrink to 1080p (max 1920 × 1080), aiming under 500 KB; on a slow network 720p, under 250 KB
 *    (big originals are shrunk, never refused).
 * 3. Upload with real % progress. If the phone can't reach Cloudinary (Orange SL blocks it), send the
 *    photo through the eChat server instead. Network drops are retried 3 times quietly.
 * 4. Fail only with a real reason (offline, too large, type, permission, server) — never a vague one.
 */

export const PHOTO_ACCEPT = 'image/jpeg,image/png,image/webp,image/gif,image/heic,image/heif,.jpg,.jpeg,.png,.webp,.gif,.heic,.heif';
export const MAX_PHOTO_PICK_BYTES = 40 * 1024 * 1024; // originals up to 40 MB are shrunk on the phone
const MAX_SEND_BYTES = 10 * 1024 * 1024; // eChat server / Cloudinary image limit (after shrinking)
const TARGET_BYTES = 500 * 1024;
const SLOW_TARGET_BYTES = 250 * 1024;
/** 1080p: long side 1920, short side 1080. Slow network: 720p. */
const MAX_SIDE = 1920, MAX_SHORT = 1080;
const SLOW_SIDE = 1280, SLOW_SHORT = 720;
const RETRIES = 3;

export const PHOTO_ERRORS = {
  type: 'This photo type is not supported',
  offline: 'No internet connection. Your post is saved as draft.',
  tooLarge: 'Photo is too large. Try a smaller photo.',
  auth: 'Permission denied. Please log in again.',
  server: 'Something went wrong. Please try again in 1 minute.'
} as const;

export type PhotoErrorKind = keyof typeof PHOTO_ERRORS | 'cancelled';
export class PhotoUploadError extends Error {
  constructor(readonly kind: PhotoErrorKind, readonly cause?: unknown) {
    super(kind === 'cancelled' ? 'Upload cancelled.' : PHOTO_ERRORS[kind]);
    this.name = 'PhotoUploadError';
  }
}

const TYPE_OK = /^image\/(jpe?g|png|webp|gif|heic|heif)$/i;
const EXT_OK = /\.(jpe?g|png|webp|gif|heic|heif)$/i;
const isHeic = (file: File) => /heic|heif/i.test(file.type) || /\.(heic|heif)$/i.test(file.name);

/** JPG / PNG / WEBP / GIF / HEIC (by type, or by name when the phone gives no type). */
export function isSupportedPhoto(file: File): boolean {
  return TYPE_OK.test(file.type) || ((!file.type || file.type === 'application/octet-stream') && EXT_OK.test(file.name));
}

/** The message to show when a photo is picked, or '' when it is fine. */
export function photoPickProblem(file: File): string {
  if (!isSupportedPhoto(file)) return PHOTO_ERRORS.type;
  if (file.size > MAX_PHOTO_PICK_BYTES) return PHOTO_ERRORS.tooLarge;
  return '';
}

async function drawToJpeg(file: File, quality: number, maxSide: number, maxShort = maxSide): Promise<Blob | null> {
  const bitmap = await createImageBitmap(file);
  try {
    const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height), maxShort / Math.min(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.fillStyle = '#FFFFFF'; // transparent PNG / WEBP → white, not black, in JPG
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/jpeg', quality));
  } finally { bitmap.close(); }
}

/** Shrink + convert to JPG (1080p and ~500 KB; 720p and ~250 KB on a slow network). GIFs stay GIFs (animation). */
export async function preparePhoto(file: File): Promise<File> {
  if (!isSupportedPhoto(file)) throw new PhotoUploadError('type');
  if (/gif/i.test(file.type) || /\.gif$/i.test(file.name)) {
    if (file.size > MAX_SEND_BYTES) throw new PhotoUploadError('tooLarge');
    return file;
  }
  const base = file.name.replace(/\.[^.]+$/, '') || 'photo';
  try {
    const slow = shouldSendSmall();
    const target = slow ? SLOW_TARGET_BYTES : TARGET_BYTES;
    let side = slow ? SLOW_SIDE : MAX_SIDE;
    let short = slow ? SLOW_SHORT : MAX_SHORT;
    let quality = slow ? 0.72 : 0.82;
    let blob = await drawToJpeg(file, quality, side, short);
    // Still big (very detailed photo)? Step quality, then size, down until it fits.
    for (let step = 0; blob && blob.size > target && step < 6; step += 1) {
      if (quality > 0.62) quality -= 0.08; else { side = Math.round(side * 0.85); short = Math.round(short * 0.85); }
      blob = await drawToJpeg(file, quality, side, short);
    }
    if (blob && blob.size > 0) return new File([blob], `${base}.jpg`, { type: 'image/jpeg' });
  } catch (error) {
    console.warn('[EChat photo] could not shrink on this phone, sending the original', error);
  }
  // The phone can't read it (e.g. HEIC on Android): Cloudinary converts it, if it is not too big.
  if (file.size > MAX_SEND_BYTES) throw new PhotoUploadError('tooLarge');
  const type = file.type || (isHeic(file) ? 'image/heic' : 'image/jpeg');
  return file.type ? file : new File([file], file.name, { type });
}

/** HEIC stored on Cloudinary is shown as JPG (every phone and browser can show it). */
const displayable = (url: string) => /res\.cloudinary\.com/.test(url) ? url.replace(/\.(heic|heif)(\?.*)?$/i, '.jpg$2') : url;

/** Plan B: through the eChat server (it reaches Cloudinary when the phone can't), with progress. */
async function uploadViaServer(file: File, folder: string, onProgress?: (percent: number) => void, signal?: AbortSignal): Promise<string> {
  const headers = await relayUploadHeaders();
  return new Promise<string>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const onAbort = () => xhr.abort();
    signal?.addEventListener('abort', onAbort, { once: true });
    xhr.open('POST', apiUrl(`/api/upload-relay?folder=${encodeURIComponent(folder)}`));
    for (const [key, value] of Object.entries(headers)) xhr.setRequestHeader(key, value);
    xhr.setRequestHeader('Content-Type', (file.type || 'image/jpeg').split(';')[0]);
    xhr.timeout = 60_000;
    xhr.upload.onprogress = event => { if (event.lengthComputable && event.total) onProgress?.(Math.min(99, Math.round((event.loaded / event.total) * 100))); };
    const done = (error: Error | null, url = '') => { signal?.removeEventListener('abort', onAbort); if (error) reject(error); else resolve(url); };
    xhr.onload = () => {
      let data: { url?: string; error?: string } = {};
      try { data = JSON.parse(xhr.responseText || '{}'); } catch { /* not JSON */ }
      if (xhr.status >= 200 && xhr.status < 300 && data.url) { onProgress?.(100); done(null, data.url); return; }
      console.error('Upload error:', { via: 'eChat server', status: xhr.status, message: data.error || xhr.statusText });
      done(new PhotoUploadError(xhr.status === 401 || xhr.status === 403 ? 'auth' : xhr.status === 413 ? 'tooLarge' : xhr.status === 415 ? 'type' : 'server'));
    };
    xhr.onerror = () => done(new UploadNetworkError('Could not connect. Please check your internet and try again.'));
    xhr.ontimeout = () => done(new UploadNetworkError('Upload took too long. Please check your internet and try again.'));
    xhr.onabort = () => done(new PhotoUploadError('cancelled'));
    xhr.send(file);
  });
}

/** Cloudinary's answer → one of the real reasons. */
function classify(error: unknown): PhotoUploadError {
  if (error instanceof PhotoUploadError) return error;
  if (error instanceof UploadCancelledError || (error as { name?: string })?.name === 'AbortError') return new PhotoUploadError('cancelled', error);
  const text = error instanceof Error ? error.message.toLowerCase() : '';
  if (/too large|must be 10mb|file size/.test(text)) return new PhotoUploadError('tooLarge', error);
  if (/file type|not allowed|invalid image|unsupported/.test(text)) return new PhotoUploadError('type', error);
  if (/preset|cloud name|permission|unauthori|forbidden|401|403/.test(text)) return new PhotoUploadError('auth', error);
  return new PhotoUploadError('server', error);
}

const wait = (ms: number, signal?: AbortSignal) => new Promise<void>((resolve, reject) => {
  const timer = window.setTimeout(resolve, ms);
  signal?.addEventListener('abort', () => { window.clearTimeout(timer); reject(new PhotoUploadError('cancelled')); }, { once: true });
});

/**
 * Prepare + upload one photo. onProgress gets 0-100. Throws PhotoUploadError with a real reason.
 * Network trouble (Cloudinary blocked, eChat server unreachable, signal drop) is retried 3 times.
 */
export async function uploadPhoto(file: File, folder: string, options: { onProgress?: (percent: number) => void; signal?: AbortSignal; prepared?: boolean } = {}): Promise<string> {
  const { onProgress, signal } = options;
  try {
    const photo = options.prepared ? file : await preparePhoto(file);
    let viaServer = false;
    let lastError: unknown = null;
    for (let attempt = 0; attempt < RETRIES; attempt += 1) {
      if (signal?.aborted) throw new PhotoUploadError('cancelled');
      try {
        if (!viaServer) {
          try {
            return displayable(await uploadToCloudinary(photo, { folder, onProgress, signal }).promise);
          } catch (error) {
            if (!(error instanceof UploadNetworkError)) throw error;
            console.warn('[EChat photo] Cloudinary unreachable from this network, sending through the eChat server');
            viaServer = true;
          }
        }
        return displayable(await uploadViaServer(photo, folder, onProgress, signal));
      } catch (error) {
        lastError = error;
        if (!(error instanceof UploadNetworkError)) throw error;
        // Signal dropped: wait a little (longer each time) and try again quietly.
        if (attempt < RETRIES - 1) await wait(2000 * (attempt + 1), signal);
      }
    }
    console.error('Upload error:', lastError);
    // Neither Cloudinary nor the eChat server could be reached after 3 tries: the phone has no working internet.
    throw new PhotoUploadError('offline', lastError);
  } catch (error) {
    const reason = classify(error);
    if (reason.kind !== 'cancelled') console.error('Upload error:', error);
    throw reason;
  }
}

/** Several photos, 3 at a time, with ONE overall percentage. Returns links in the same order. */
export async function uploadPhotos(files: File[], folder: string, options: { onProgress?: (percent: number) => void; signal?: AbortSignal } = {}): Promise<string[]> {
  const percents = files.map(() => 0);
  const report = () => options.onProgress?.(Math.round(percents.reduce((sum, value) => sum + value, 0) / Math.max(1, files.length)));
  const urls: string[] = new Array(files.length);
  let cursor = 0;
  const worker = async () => {
    while (cursor < files.length) {
      const index = cursor++;
      urls[index] = await uploadPhoto(files[index], folder, { signal: options.signal, onProgress: percent => { percents[index] = percent; report(); } });
      percents[index] = 100;
      report();
    }
  };
  await Promise.all(Array.from({ length: Math.min(3, files.length) }, worker));
  return urls;
}
