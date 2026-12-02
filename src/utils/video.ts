function withTimeout<T>(promise: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  let timeout: ReturnType<typeof setTimeout>;
  return Promise.race([
    promise,
    new Promise<T>((_, reject) => {
      timeout = setTimeout(() => reject(new Error(message)), timeoutMs);
    })
  ]).finally(() => clearTimeout(timeout));
}

export async function makeVideoThumbnail(file: File): Promise<{ file: File | null; duration: number }> {
  const url = URL.createObjectURL(file);
  const video = document.createElement('video');
  video.preload = 'metadata';
  video.muted = true;
  video.playsInline = true;
  try {
    const duration = await withTimeout(new Promise<number>((resolve, reject) => {
      video.onloadedmetadata = () => resolve(Number.isFinite(video.duration) ? video.duration : 0);
      video.onerror = () => reject(new Error('Could not read video metadata'));
      video.src = url;
      video.load();
    }), 15_000, 'Reading video metadata timed out');
    await withTimeout(new Promise<void>((resolve, reject) => {
      video.onloadeddata = () => resolve();
      video.onerror = () => reject(new Error('Could not decode the first video frame'));
      if (video.readyState >= 2) resolve();
    }), 15_000, 'Loading video preview timed out');
    const scale = Math.min(1, 640 / Math.max(video.videoWidth, video.videoHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
    canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
    const context = canvas.getContext('2d');
    if (!context) return { file: null, duration };
    context.drawImage(video, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.82));
    return { file: blob ? new File([blob], 'reel-thumbnail.jpg', { type: 'image/jpeg' }) : null, duration };
  } finally {
    video.onloadedmetadata = null;
    video.onloadeddata = null;
    video.onerror = null;
    video.removeAttribute('src');
    URL.revokeObjectURL(url);
  }
}

import { isLowDataMode } from '../services/lowData';

/** Videos already shrunk in the browser (the uploader won't shrink them a second time). */
export const browserCompressedVideos = new WeakSet<Blob>();

/** Low Data Mode → 480p (854×480) at ~0.9 Mbps; otherwise up to 720p at 3.5 Mbps. */
export async function compressVideoInBrowser(file: File, onProgress: (percent: number) => void, options: { lowData?: boolean } = {}): Promise<File> {
  const lowData = options.lowData ?? isLowDataMode();
  const video = document.createElement('video');
  const url = URL.createObjectURL(file);
  video.preload = 'auto';
  video.playsInline = true;
  video.muted = false;
  video.volume = 0;
  const captureElement = video as HTMLVideoElement & { captureStream?: () => MediaStream; mozCaptureStream?: () => MediaStream };
  const canvas = document.createElement('canvas');
  const canvasCapture = canvas as HTMLCanvasElement & { captureStream?: (rate?: number) => MediaStream };
  if (typeof MediaRecorder === 'undefined' || !canvasCapture.captureStream || !(captureElement.captureStream || captureElement.mozCaptureStream)) {
    URL.revokeObjectURL(url);
    throw new Error('Video compression is not supported in this browser. Choose Upload Original.');
  }

  try {
    await new Promise<void>((resolve, reject) => {
      video.onloadedmetadata = () => resolve();
      video.onerror = () => reject(new Error('Could not decode this video for compression.'));
      video.src = url;
      video.load();
    });
    const longSide = Math.max(video.videoWidth, video.videoHeight);
    const shortSide = Math.min(video.videoWidth, video.videoHeight);
    const scale = lowData
      ? Math.min(1, 854 / longSide, 480 / shortSide)
      : Math.min(1, 1280 / longSide, 720 / shortSide); // 720p, also for tall phone videos
    canvas.width = Math.max(2, Math.floor(video.videoWidth * scale / 2) * 2);
    canvas.height = Math.max(2, Math.floor(video.videoHeight * scale / 2) * 2);
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Video compression is not supported in this browser. Choose Upload Original.');
    const canvasStream = canvasCapture.captureStream(30);
    const sourceStream = (captureElement.captureStream || captureElement.mozCaptureStream)!.call(video);
    const output = new MediaStream([...canvasStream.getVideoTracks(), ...sourceStream.getAudioTracks()]);
    const mimeType = ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/mp4;codecs=h264,aac', 'video/mp4']
      .find(type => MediaRecorder.isTypeSupported(type));
    const recorder = new MediaRecorder(output, { ...(mimeType ? { mimeType } : {}), videoBitsPerSecond: lowData ? 900_000 : 3_500_000, audioBitsPerSecond: lowData ? 64_000 : 128_000 });
    const chunks: BlobPart[] = [];
    const result = new Promise<File>((resolve, reject) => {
      recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
      recorder.onerror = () => reject(new Error('Video compression failed. Choose Upload Original.'));
      recorder.onstop = () => {
        const type = recorder.mimeType || mimeType || 'video/webm';
        const extension = type.includes('mp4') ? 'mp4' : 'webm';
        const compressed = new File(chunks, `compressed-reel.${extension}`, { type });
        const output = compressed.size < file.size ? compressed : file;
        browserCompressedVideos.add(output);
        resolve(output);
      };
    });
    let frame = 0;
    const draw = () => {
      if (video.readyState >= 2) context.drawImage(video, 0, 0, canvas.width, canvas.height);
      onProgress(Math.min(99, Math.round(video.duration ? video.currentTime / video.duration * 100 : 0)));
      if (!video.ended && recorder.state === 'recording') frame = requestAnimationFrame(draw);
    };
    recorder.start(1000);
    frame = requestAnimationFrame(draw);
    await video.play();
    await new Promise<void>((resolve, reject) => {
      video.onended = () => { if (recorder.state === 'recording') recorder.stop(); resolve(); };
      video.onerror = () => { if (recorder.state === 'recording') recorder.stop(); reject(new Error('Video playback failed during compression. Choose Upload Original.')); };
    });
    const compressed = await result;
    onProgress(100);
    return compressed;
  } finally {
    video.pause();
    video.removeAttribute('src');
    URL.revokeObjectURL(url);
  }
}

/**
 * Before a video post uploads: big or high-resolution videos are made 720p (480p on a slow network)
 * so they send fast. Long videos (over 3 minutes) and phones that can't do it send the original.
 */
export async function prepareVideoForUpload(file: File, onProgress: (percent: number) => void, small: boolean): Promise<File> {
  try {
    const info = await new Promise<{ width: number; height: number; duration: number }>((resolve, reject) => {
      const probe = document.createElement('video');
      const url = URL.createObjectURL(file);
      probe.preload = 'metadata';
      probe.onloadedmetadata = () => { resolve({ width: probe.videoWidth, height: probe.videoHeight, duration: probe.duration }); URL.revokeObjectURL(url); };
      probe.onerror = () => { reject(new Error('unreadable')); URL.revokeObjectURL(url); };
      probe.src = url;
    });
    const shortSide = Math.min(info.width, info.height);
    const needs = small ? file.size > 3 * 1024 * 1024 || shortSide > 480 : file.size > 20 * 1024 * 1024 || shortSide > 720;
    if (!needs || !Number.isFinite(info.duration) || info.duration > 180) return file;
    const smaller = await compressVideoInBrowser(file, onProgress, { lowData: small });
    return smaller.size > 0 && smaller.size < file.size ? smaller : file;
  } catch (error) {
    console.warn('[EChat video] could not make the video smaller, sending the original', error);
    return file;
  }
}
