import { uploadToCloudinary } from './upload';
import { friendlyError } from './friendlyError';

/**
 * Live replay recorded on the host's own device (no paid cloud recording yet).
 *
 * - Records the host's camera + microphone with MediaRecorder while the live is on.
 * - Every 3 minutes the recorder restarts, so each piece is a complete video file well under the
 *   30 MB Cloudinary limit (~0.8 Mbps → about 18 MB per piece).
 * - Pieces are kept in IndexedDB (not in memory), so a long live does not fill the phone's RAM.
 * - After End Live, the pieces are uploaded one by one; the replay plays them back as one video.
 */

export const REPLAY_CHUNK_MS = 3 * 60_000;
const VIDEO_BPS = 750_000;
const AUDIO_BPS = 64_000;
const DB_NAME = 'echat-live-replays';
const STORE = 'chunks';

export interface ReplayPiece { url: string; durationMs: number }

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
async function idb<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDb();
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const request = run(tx.objectStore(STORE));
    tx.oncomplete = () => { db.close(); resolve(request.result); };
    tx.onerror = () => { db.close(); reject(tx.error); };
  });
}

export function pickRecorderMime(): string {
  if (typeof MediaRecorder === 'undefined') return '';
  const options = ['video/webm;codecs=vp8,opus', 'video/webm;codecs=vp9,opus', 'video/webm', 'video/mp4;codecs=avc1,mp4a', 'video/mp4'];
  return options.find(type => MediaRecorder.isTypeSupported?.(type)) || '';
}
export const canRecordReplay = () => typeof MediaRecorder !== 'undefined' && typeof indexedDB !== 'undefined' && Boolean(pickRecorderMime());

export class LiveReplayRecorder {
  private recorder: MediaRecorder | null = null;
  private parts: Blob[] = [];
  private pieceStartedAt = 0;
  private timer = 0;
  private stopped = false;
  private saving: Promise<void> = Promise.resolve();
  readonly pieces: Array<{ key: string; durationMs: number; size: number }> = [];
  /** Pieces already on Cloudinary (a retry continues from here). */
  private readonly uploaded = new Map<string, string>();
  readonly mime = pickRecorderMime();
  error = '';

  constructor(private readonly streamId: string, private readonly stream: MediaStream, private readonly chunkMs = REPLAY_CHUNK_MS) {}

  start(): boolean {
    if (!this.mime || !this.stream.getVideoTracks().length) return false;
    this.startPiece();
    return true;
  }

  private startPiece() {
    if (this.stopped) return;
    // A fresh stream object each piece: some browsers refuse to restart on a stream whose recorder stopped.
    const tracks = this.stream.getTracks().filter(track => track.readyState === 'live');
    if (!tracks.some(track => track.kind === 'video')) { this.error = 'Camera stopped, replay recording paused.'; return; }
    let recorder: MediaRecorder;
    try { recorder = new MediaRecorder(new MediaStream(tracks), { mimeType: this.mime, videoBitsPerSecond: VIDEO_BPS, audioBitsPerSecond: AUDIO_BPS }); }
    catch (error) { this.error = friendlyError(error, 'Recording is not supported here.'); return; }
    this.parts = [];
    this.pieceStartedAt = Date.now();
    recorder.ondataavailable = event => { if (event.data?.size) this.parts.push(event.data); };
    recorder.onstop = () => {
      const blob = new Blob(this.parts, { type: this.mime.split(';')[0] });
      const durationMs = Date.now() - this.pieceStartedAt;
      const index = this.pieces.length;
      const key = `${this.streamId}:${String(index).padStart(4, '0')}`;
      this.parts = [];
      if (blob.size > 1000) {
        this.pieces.push({ key, durationMs, size: blob.size });
        this.saving = this.saving.then(() => idb('readwrite', store => store.put(blob, key)).then(() => undefined)).catch(() => { this.error = 'Could not keep part of the replay on this phone (storage full?).'; });
      }
      if (!this.stopped) this.startPiece();
    };
    recorder.start(Math.min(10_000, this.chunkMs)); // data every 10 s, so a crash loses at most a few seconds
    this.recorder = recorder;
    this.timer = window.setTimeout(() => { if (recorder.state === 'recording') recorder.stop(); }, this.chunkMs);
  }

  /** Camera flipped / mic re-opened: finish this piece and start the next one on the new tracks. */
  refresh() {
    if (this.stopped || this.recorder?.state !== 'recording') return;
    window.clearTimeout(this.timer);
    this.recorder.stop();
  }

  /** Stop recording (End Live). Resolves when every piece is stored. */
  async stop(): Promise<void> {
    this.stopped = true;
    window.clearTimeout(this.timer);
    const recorder = this.recorder;
    if (recorder && recorder.state !== 'inactive') {
      await new Promise<void>(resolve => {
        const previous = recorder.onstop;
        recorder.onstop = event => { previous?.call(recorder, event); resolve(); };
        recorder.stop();
      });
    }
    await this.saving;
  }

  get totalDurationMs() { return this.pieces.reduce((sum, piece) => sum + piece.durationMs, 0); }

  /** Upload every piece in order. onProgress gets 0-100 for the whole replay. */
  async upload(onProgress: (percent: number) => void, signal?: AbortSignal): Promise<ReplayPiece[]> {
    const total = this.pieces.reduce((sum, piece) => sum + piece.size, 0) || 1;
    let done = 0;
    const uploaded: ReplayPiece[] = [];
    for (const piece of this.pieces) {
      if (signal?.aborted) throw new Error('Upload stopped.');
      const already = this.uploaded.get(piece.key);
      if (already) { uploaded.push({ url: already, durationMs: piece.durationMs }); done += piece.size; onProgress(Math.min(99, Math.round((done / total) * 100))); continue; }
      const blob = await idb<Blob | undefined>('readonly', store => store.get(piece.key) as IDBRequest<Blob | undefined>);
      if (!blob) continue;
      const extension = this.mime.includes('mp4') ? 'mp4' : 'webm';
      const file = new File([blob], `live-${piece.key.replace(':', '-')}.${extension}`, { type: blob.type || `video/${extension}` });
      const url = await uploadToCloudinary(file, { folder: 'echat/live-replays', signal, onProgress: percent => onProgress(Math.min(99, Math.round(((done + (piece.size * percent) / 100) / total) * 100))) }).promise;
      uploaded.push({ url, durationMs: piece.durationMs });
      this.uploaded.set(piece.key, url);
      done += piece.size;
      onProgress(Math.min(99, Math.round((done / total) * 100)));
      await idb('readwrite', store => store.delete(piece.key)).catch(() => {});
    }
    onProgress(100);
    return uploaded;
  }

  /** Forget the pieces (replay deleted before upload). */
  async discard(): Promise<void> {
    for (const piece of this.pieces) await idb('readwrite', store => store.delete(piece.key)).catch(() => {});
  }
}
