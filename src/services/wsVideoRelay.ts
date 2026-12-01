/**
 * Video over the eChat server relay (the WebSocket to Render), for calls where WebRTC can't connect
 * and voice already goes through the server. Small JPEG pictures, ~6 a second:
 *
 *  camera track → <video> → canvas (longest side 360px) → JPEG → [0x03][0x00][jpeg bytes] → partner
 *  partner frames → ImageBitmap → canvas → canvas.captureStream() → a normal video track
 *
 * The received track goes into the call's remote stream, so the call screen shows it like any video.
 * Lower quality than a direct WebRTC call, but it works on networks that block every TURN server.
 */

export const TYPE_VIDEO = 0x03;
const LONG_SIDE = 360;
const FPS = 6;
const QUALITY = 0.5;
const MAX_FRAME = 58_000;

/** Start sending my camera. `send` returns false when the socket is busy (that picture is skipped). */
export function startVideoSender(track: MediaStreamTrack, send: (frame: ArrayBuffer) => boolean): () => void {
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.srcObject = new MediaStream([track]);
  void video.play().catch(() => {});
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d');
  let busy = false;
  let stopped = false;
  const timer = window.setInterval(() => {
    if (stopped || busy || !context || track.readyState !== 'live' || !track.enabled || video.videoWidth === 0) return;
    busy = true;
    const scale = Math.min(1, LONG_SIDE / Math.max(video.videoWidth, video.videoHeight));
    canvas.width = Math.round(video.videoWidth * scale);
    canvas.height = Math.round(video.videoHeight * scale);
    context.drawImage(video, 0, 0, canvas.width, canvas.height);
    canvas.toBlob(blob => {
      if (!blob || stopped) { busy = false; return; }
      void blob.arrayBuffer().then(buffer => {
        if (!stopped && buffer.byteLength + 2 <= MAX_FRAME) {
          const frame = new Uint8Array(buffer.byteLength + 2);
          frame[0] = TYPE_VIDEO;
          frame.set(new Uint8Array(buffer), 2);
          send(frame.buffer);
        }
      }).finally(() => { busy = false; });
    }, 'image/jpeg', QUALITY);
  }, 1000 / FPS);
  return () => {
    stopped = true;
    window.clearInterval(timer);
    video.pause();
    video.srcObject = null;
  };
}

export interface VideoReceiver {
  track: MediaStreamTrack;
  receive: (data: ArrayBuffer) => void;
  stop: () => void;
}

/** Shows the partner's pictures as a video track. Null when this browser can't make one. */
export function createVideoReceiver(): VideoReceiver | null {
  const canvas = document.createElement('canvas') as HTMLCanvasElement & { captureStream?: (fps?: number) => MediaStream };
  canvas.width = 240;
  canvas.height = 320;
  const context = canvas.getContext('2d');
  if (!context || typeof canvas.captureStream !== 'function') return null;
  context.fillStyle = '#000';
  context.fillRect(0, 0, canvas.width, canvas.height);
  const track = canvas.captureStream(15).getVideoTracks()[0];
  if (!track) return null;
  let decoding = false;
  return {
    track,
    receive: data => {
      if (decoding || data.byteLength < 3) return; // still drawing the last one: skip (keeps it live)
      decoding = true;
      void createImageBitmap(new Blob([new Uint8Array(data, 2)], { type: 'image/jpeg' })).then(bitmap => {
        if (canvas.width !== bitmap.width || canvas.height !== bitmap.height) {
          canvas.width = bitmap.width;
          canvas.height = bitmap.height;
        }
        context.drawImage(bitmap, 0, 0);
        bitmap.close();
      }).catch(() => {}).finally(() => { decoding = false; });
    },
    stop: () => track.stop()
  };
}
