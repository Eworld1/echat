/**
 * Echat Chat: sending photos, videos and documents with real progress.
 *
 * Each "Send" becomes one job for one chat. The files upload one after another (photos through the shared
 * photo uploader, which shrinks them and falls back to the Echat server; videos and documents to the media
 * store), then go out as one message (10 files per message at most). Nothing here is ever sent twice:
 * - a file that finished uploading keeps its link, so Retry only uploads what is missing,
 * - every message part has its own clientId, so the server saves a retried part only once,
 * - a job only starts once, and Retry only works on a failed job.
 * Network trouble or a busy server never asks the person to do anything: the job shows "Waiting for
 * connection" and tries again by itself (2 s, 4 s, 8 s… then every 5 minutes at most, at once when the
 * internet comes back). Only a real refusal (file too large, type not allowed, can't message this person)
 * stops it, with the reason and Retry / Cancel.
 * Each job is also kept on this phone (IndexedDB, with its files) until it is sent or cancelled, so closing
 * the app, a refresh or a crash loses nothing: it carries on when Echat Chat opens again (files already
 * uploaded are not uploaded again, parts already saved are not sent again). One tab works on a job at a time.
 */
import { useEffect, useState } from 'react';
import { api, type DirectMessage, type GroupMessage } from './api';
import { newClientId } from './outbox';
import { friendlyError } from './friendlyError';
import { categoryOf, noteIssue } from './diag';
import type { MessageAttachment } from '../types';
import type { CardChat } from './chatCards';

export type MediaKind = 'image' | 'video' | 'file';
export interface OutgoingMedia {
  id: string;
  file: File;
  kind: MediaKind;
  caption?: string;
  duration?: number;
  width?: number;
  height?: number;
}
export interface MediaJobItem extends OutgoingMedia { url?: string; progress: number; previewUrl?: string; sentName?: string; sentType?: string; sentSize?: number }
export type MediaJobStatus = 'waiting' | 'uploading' | 'sending' | 'failed' | 'sent' | 'cancelled';
export interface MediaJob {
  id: string;
  chat: CardChat;
  items: MediaJobItem[];
  /** One message text (a document's caption, or the caption of a single photo / video). */
  text: string;
  replyToId?: string;
  status: MediaJobStatus;
  error?: string;
  /** Tries so far (automatic ones included). */
  tries?: number;
  /** The account that sent it (kept jobs only resume for that account). */
  uid?: string;
  /** 0-100 over all files. */
  progress: number;
  /** One clientId per message part (10 files each); parts already saved are remembered. */
  parts: { clientId: string; sent: boolean }[];
  createdAt: number;
}

export const MAX_MEDIA_PICK = 30;
export const MAX_VIDEO_BYTES = 30 * 1024 * 1024;
export const MAX_PHOTO_BYTES = 40 * 1024 * 1024;
export const MAX_DOC_BYTES = 10 * 1024 * 1024;
const PART = 10;

const DOC_TYPES: Record<string, string> = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', heic: 'image/heic', heif: 'image/heif',
  mp4: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', m4v: 'video/mp4', '3gp': 'video/3gpp',
  pdf: 'application/pdf', doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  txt: 'text/plain', csv: 'text/csv', rtf: 'application/rtf', zip: 'application/zip', mp3: 'audio/mpeg', m4a: 'audio/mp4', wav: 'audio/wav', ogg: 'audio/ogg'
};
/** The file's real type (phones often send "" or octet-stream; the name tells it). */
export function mimeOf(file: File): string {
  const ext = file.name.toLowerCase().split('.').pop() || '';
  return !file.type || file.type === 'application/octet-stream' ? DOC_TYPES[ext] || file.type || 'application/octet-stream' : file.type;
}
export const kindOfFile = (file: File): MediaKind => { const type = mimeOf(file); return type.startsWith('image/') ? 'image' : type.startsWith('video/') ? 'video' : 'file'; };
/** Files a chat never takes (they run code when opened). The server refuses them too. */
export const isBlockedFile = (file: File) => /\.(html?|xhtml|svgz?)$/i.test(file.name) || /^(text\/html|image\/svg\+xml|application\/xhtml\+xml)$/i.test(file.type);
/** '' or why this file can't be sent. */
export function fileProblem(file: File): string {
  if (isBlockedFile(file)) return `${file.name}: this file type can't be sent in a chat.`;
  const kind = kindOfFile(file);
  if (kind === 'video' && file.size > MAX_VIDEO_BYTES) return `${file.name}: videos can be up to 30 MB. Trim it or choose a shorter one.`;
  if (kind === 'image' && file.size > MAX_PHOTO_BYTES) return `${file.name}: photos can be up to 40 MB.`;
  if (kind === 'file' && file.size > MAX_DOC_BYTES) return `${file.name}: documents can be up to 10 MB.`;
  if (!file.size) return `${file.name}: this file is empty.`;
  return '';
}

// ---------- Kept on this phone (IndexedDB) ----------
const DB = 'echat-chat-media-jobs';
const STORE = 'jobs';
type StoredItem = Omit<MediaJobItem, 'previewUrl' | 'progress'>;
interface StoredJob { id: string; uid: string; chat: CardChat; text: string; replyToId?: string; parts: MediaJob['parts']; createdAt: number; tries: number; refused?: string; items: StoredItem[] }
function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') { reject(new Error('no IndexedDB')); return; }
    const request = indexedDB.open(DB, 1);
    request.onupgradeneeded = () => { if (!request.result.objectStoreNames.contains(STORE)) request.result.createObjectStore(STORE, { keyPath: 'id' }); };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
async function idb<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDb();
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const request = work(tx.objectStore(STORE));
    tx.oncomplete = () => { db.close(); resolve(request.result); };
    tx.onerror = () => { db.close(); reject(tx.error); };
    tx.onabort = () => { db.close(); reject(tx.error); };
  });
}
/** Save the job's current state (fire and forget: a phone that can't save still sends while the app is open). */
function keep(id: string) {
  const job = jobs.find(entry => entry.id === id);
  if (!job?.uid) return;
  const record: StoredJob = {
    id: job.id, uid: job.uid, chat: job.chat, text: job.text, replyToId: job.replyToId, parts: job.parts, createdAt: job.createdAt, tries: job.tries || 0,
    ...(job.status === 'failed' && job.error ? { refused: job.error } : {}),
    items: job.items.map(({ previewUrl: _preview, progress: _progress, ...item }) => item)
  };
  void idb('readwrite', store => store.put(record)).catch(() => { /* not kept: still sends while open */ });
}
const unkeep = (id: string) => { void idb('readwrite', store => store.delete(id)).catch(() => {}); };
let currentUid = '';

// ---------- The queue ----------
let jobs: MediaJob[] = [];
const listeners = new Set<() => void>();
const sentListeners = new Set<(chat: CardChat, message: DirectMessage | GroupMessage) => void>();
const controllers = new Map<string, AbortController>();
const emit = () => { jobs = [...jobs]; listeners.forEach(listener => listener()); };
const patch = (id: string, change: Partial<MediaJob>) => { jobs = jobs.map(job => (job.id === id ? { ...job, ...change } : job)); emit(); };
const patchItem = (id: string, itemId: string, change: Partial<MediaJobItem>) => {
  jobs = jobs.map(job => {
    if (job.id !== id) return job;
    const items = job.items.map(item => (item.id === itemId ? { ...item, ...change } : item));
    return { ...job, items, progress: Math.round(items.reduce((sum, item) => sum + (item.url ? 100 : item.progress), 0) / Math.max(1, items.length)) };
  });
  emit();
};
const isOffline = () => typeof navigator !== 'undefined' && navigator.onLine === false;
/** Worth trying again by itself: the network, a busy server, or an upload that did not finish. A clear "no" is not. */
function isTemporary(error: unknown): boolean {
  if (isOffline()) return true;
  const status = (error as { status?: number } | null)?.status;
  const message = error instanceof Error ? error.message : String(error || '');
  if (/too large|too long|not supported|must be \d+ ?mb|can't be sent|can.t message|empty|not accepting|only accepts|admins/i.test(message)) return false;
  if (typeof status === 'number' && status >= 400 && status < 500 && ![401, 408, 409, 425, 429].includes(status)) return false;
  return true;
}
const MAX_WAIT_MS = 5 * 60_000;
const retryTimers = new Map<string, number>();
const WAITING_TEXT = () => (isOffline() ? 'Waiting for connection' : 'Waiting to send…');

/** Upload one file. Photos are shrunk first (the name and type sent are those of the shrunk copy). */
async function uploadOne(item: MediaJobItem, signal: AbortSignal, onProgress: (percent: number) => void): Promise<{ url: string; name: string; type: string; size: number }> {
  const type = mimeOf(item.file);
  const file = item.file.type === type ? item.file : new File([item.file], item.file.name, { type });
  if (item.kind === 'image') {
    const { preparePhoto, uploadPhoto } = await import('./photoUpload');
    const photo = await preparePhoto(file);
    return { url: await uploadPhoto(photo, 'echat/chat', { onProgress, signal, prepared: true }), name: photo.name, type: photo.type || type, size: photo.size };
  }
  if (item.kind === 'video') return { url: (await api.uploadReelFile(file, percent => onProgress(percent), { signal })).url, name: file.name, type, size: file.size };
  return { url: await api.uploadFile(file, signal, undefined, onProgress), name: file.name, type, size: file.size };
}

/** One tab at a time works on a job (two open tabs never upload the same files twice). */
async function run(id: string) {
  const locks = typeof navigator !== 'undefined' ? (navigator as Navigator & { locks?: LockManager }).locks : undefined;
  if (!locks?.request) { await runNow(id); return; }
  await locks.request(`echat-chat-media:${id}`, { ifAvailable: true }, async lock => {
    if (lock) await runNow(id);
    else if (!retryTimers.has(id)) retryTimers.set(id, window.setTimeout(() => { retryTimers.delete(id); void run(id); }, 15_000));
  });
}

async function runNow(id: string) {
  const job = jobs.find(item => item.id === id);
  if (!job || !['waiting', 'failed'].includes(job.status) || controllers.has(id)) return;
  window.clearTimeout(retryTimers.get(id)); retryTimers.delete(id);
  // Offline: it waits (nothing to do for the person) and starts when the internet is back.
  if (isOffline()) { patch(id, { status: 'waiting', error: WAITING_TEXT() }); return; }
  const controller = new AbortController();
  controllers.set(id, controller);
  const tries = (job.tries || 0) + 1;
  patch(id, { status: 'uploading', error: undefined, tries });
  keep(id);
  try {
    for (const item of job.items) {
      const current = jobs.find(entry => entry.id === id)?.items.find(entry => entry.id === item.id);
      if (current?.url) continue;
      const uploaded = await uploadOne(item, controller.signal, percent => patchItem(id, item.id, { progress: Math.min(99, Math.max(0, Math.round(percent))) }));
      if (controller.signal.aborted) throw new DOMException('cancelled', 'AbortError');
      patchItem(id, item.id, { url: uploaded.url, sentName: uploaded.name, sentType: uploaded.type, sentSize: uploaded.size, progress: 100 });
      keep(id); // this file's link is kept: never uploaded again
    }
    patch(id, { status: 'sending' });
    const fresh = jobs.find(entry => entry.id === id)!;
    const single = fresh.items.length === 1;
    for (let index = 0; index < fresh.parts.length; index += 1) {
      if (jobs.find(entry => entry.id === id)?.parts[index].sent) continue;
      const files = fresh.items.slice(index * PART, index * PART + PART);
      const attachments: MessageAttachment[] = files.map(item => ({
        url: item.url!, name: item.sentName || item.file.name, mimeType: item.sentType || mimeOf(item.file), size: item.sentSize ?? item.file.size,
        // One photo: its caption is the message text (older app versions show it too). Several: each keeps its own.
        ...(!single && item.caption ? { caption: item.caption } : {}),
        ...(item.duration ? { duration: item.duration } : {}), ...(item.width ? { width: item.width } : {}), ...(item.height ? { height: item.height } : {})
      }));
      const text = index === 0 ? (single && fresh.items[0].caption ? fresh.items[0].caption : fresh.text) : '';
      const clientId = fresh.parts[index].clientId;
      const reply = index === 0 ? fresh.replyToId : undefined;
      const message = fresh.chat.kind === 'group'
        ? await api.sendGroupMessage(fresh.chat.id, text, attachments, reply, clientId)
        : await api.sendDm(fresh.chat.id, text, attachments, undefined, reply, clientId);
      jobs = jobs.map(entry => (entry.id === id ? { ...entry, parts: entry.parts.map((part, at) => (at === index ? { ...part, sent: true } : part)) } : entry));
      emit();
      keep(id); // this part is saved: never sent again
      sentListeners.forEach(listener => listener(fresh.chat, message));
    }
    patch(id, { status: 'sent', progress: 100 });
    unkeep(id);
    if (tries > 1) noteIssue({ feature: 'chat-media', op: 'upload-send', opId: id, attempts: tries, outcome: 'recovered' });
    // Done: the message is in the chat now. The row goes away and its previews are freed.
    window.setTimeout(() => forget(id), 1200);
  } catch (error) {
    const cancelled = controller.signal.aborted || (error as { name?: string })?.name === 'AbortError' || (error as { kind?: string })?.kind === 'cancelled';
    if (cancelled && jobs.find(entry => entry.id === id)?.status === 'cancelled') return;
    const status = (error as { status?: number } | null)?.status;
    const detail = error instanceof Error ? error.message : String(error || '');
    if (isTemporary(error)) {
      // Waits quietly and tries again by itself; the files already uploaded are kept.
      patch(id, { status: 'waiting', error: WAITING_TEXT() });
      if (!isOffline()) retryTimers.set(id, window.setTimeout(() => void run(id), Math.min(MAX_WAIT_MS, 2_000 * 2 ** Math.min(tries, 10)) * (0.85 + Math.random() * 0.3)));
      if (tries === 1 || tries % 5 === 0) noteIssue({ feature: 'chat-media', op: 'upload-send', category: categoryOf(error), status, opId: id, attempts: tries, outcome: 'retrying', detail });
    } else {
      patch(id, { status: 'failed', error: friendlyError(error, 'Could not send. Tap Retry.') });
      keep(id);
      noteIssue({ feature: 'chat-media', op: 'upload-send', category: categoryOf(error), status, opId: id, attempts: tries, outcome: 'refused', detail });
    }
  } finally {
    controllers.delete(id);
  }
}

function forget(id: string) {
  window.clearTimeout(retryTimers.get(id)); retryTimers.delete(id);
  const job = jobs.find(entry => entry.id === id);
  job?.items.forEach(item => { if (item.previewUrl) URL.revokeObjectURL(item.previewUrl); });
  if (job?.status !== 'sent') unkeep(id); // cancelled (a sent job was removed already)
  jobs = jobs.filter(entry => entry.id !== id);
  emit();
}

/** Send these files to this chat. Returns the job id (the tray shows its progress). */
export function queueMedia(chat: CardChat, items: OutgoingMedia[], options: { text?: string; replyToId?: string } = {}): string {
  const id = `job_${newClientId()}`;
  const parts = Array.from({ length: Math.ceil(items.length / PART) }, () => ({ clientId: newClientId(), sent: false }));
  const job: MediaJob = {
    id, chat, text: (options.text || '').trim(), replyToId: options.replyToId, status: 'waiting', progress: 0, parts, createdAt: Date.now(), ...(currentUid ? { uid: currentUid } : {}),
    items: items.map(item => ({ ...item, progress: 0, previewUrl: item.kind === 'image' ? URL.createObjectURL(item.file) : undefined }))
  };
  jobs = [...jobs, job];
  emit();
  keep(id);
  void run(id);
  return id;
}

/**
 * Signed in (or the app opened again): carry on with this account's sends that were not finished.
 * Files already uploaded keep their links; parts already saved are skipped. Refused ones wait for Retry.
 */
export async function resumeMediaJobs(uid: string): Promise<void> {
  if (!uid || currentUid === uid) return;
  currentUid = uid;
  const stored = await idb<StoredJob[]>('readonly', store => store.getAll()).catch(() => [] as StoredJob[]);
  for (const record of stored.filter(item => item.uid === uid).sort((a, b) => a.createdAt - b.createdAt)) {
    if (jobs.some(job => job.id === record.id)) continue;
    const items = record.items.map(item => ({ ...item, progress: item.url ? 100 : 0, previewUrl: item.kind === 'image' && item.file ? URL.createObjectURL(item.file) : undefined }));
    const job: MediaJob = {
      id: record.id, uid, chat: record.chat, text: record.text, replyToId: record.replyToId, parts: record.parts, createdAt: record.createdAt, tries: record.tries,
      items, progress: Math.round(items.reduce((sum, item) => sum + item.progress, 0) / Math.max(1, items.length)),
      status: record.refused ? 'failed' : 'waiting', ...(record.refused ? { error: record.refused } : {})
    };
    jobs = [...jobs, job];
    emit();
    if (!record.refused) void run(job.id);
  }
}
export function retryMediaJob(id: string) { const job = jobs.find(entry => entry.id === id); if (job?.status === 'failed') patch(id, { tries: 0 }); void run(id); }
export function cancelMediaJob(id: string) {
  const job = jobs.find(entry => entry.id === id);
  if (!job || job.status === 'sent' || job.status === 'sending') return;
  window.clearTimeout(retryTimers.get(id)); retryTimers.delete(id);
  patch(id, { status: 'cancelled' });
  controllers.get(id)?.abort();
  forget(id);
}
/** Logout: stop and forget everything. */
export function forgetMediaJobs() {
  [...controllers.values()].forEach(controller => controller.abort());
  [...retryTimers.values()].forEach(timer => window.clearTimeout(timer)); retryTimers.clear();
  jobs.forEach(job => { job.items.forEach(item => { if (item.previewUrl) URL.revokeObjectURL(item.previewUrl); }); unkeep(job.id); });
  // Also what this account kept on the phone from an earlier visit.
  const uid = currentUid;
  if (uid) void idb<StoredJob[]>('readonly', store => store.getAll()).then(all => all.filter(item => item.uid === uid).forEach(item => unkeep(item.id))).catch(() => {});
  currentUid = '';
  jobs = []; emit();
}
export function onMediaSent(listener: (chat: CardChat, message: DirectMessage | GroupMessage) => void) { sentListeners.add(listener); return () => { sentListeners.delete(listener); }; }
export const mediaJobsFor = (chat: CardChat) => jobs.filter(job => job.chat.kind === chat.kind && job.chat.id === chat.id);

export function useMediaJobs(chat: CardChat | null): MediaJob[] {
  const [, setTick] = useState(0);
  useEffect(() => { const listener = () => setTick(n => n + 1); listeners.add(listener); return () => { listeners.delete(listener); }; }, []);
  return chat ? mediaJobsFor(chat) : [];
}

// Back online: failed jobs start again by themselves (each only once; parts already saved are skipped).
if (typeof window !== 'undefined') {
  // Waiting jobs go at once; refused ones ("failed") wait for the person's Retry.
  window.addEventListener('online', () => jobs.filter(job => job.status === 'waiting' && !controllers.has(job.id)).forEach(job => void run(job.id)));
  window.addEventListener('offline', () => jobs.filter(job => job.status === 'waiting').forEach(job => patch(job.id, { error: WAITING_TEXT() })));
}

// ---------- Small helpers for the media screens ----------
/** Width / height of a photo, length of a video (for the bubble and the library). Never throws. */
export function probeMedia(file: File): Promise<{ width?: number; height?: number; duration?: number }> {
  const kind = kindOfFile(file);
  const url = URL.createObjectURL(file);
  return new Promise<{ width?: number; height?: number; duration?: number }>(resolve => {
    const done = (value: { width?: number; height?: number; duration?: number }) => { URL.revokeObjectURL(url); resolve(value); };
    const timer = window.setTimeout(() => done({}), 8000);
    if (kind === 'image') {
      const img = new Image();
      img.onload = () => { window.clearTimeout(timer); done({ width: img.naturalWidth || undefined, height: img.naturalHeight || undefined }); };
      img.onerror = () => { window.clearTimeout(timer); done({}); };
      img.src = url;
    } else if (kind === 'video') {
      const video = document.createElement('video');
      video.preload = 'metadata';
      video.muted = true;
      video.onloadedmetadata = () => { window.clearTimeout(timer); done({ duration: Number.isFinite(video.duration) && video.duration > 0 ? video.duration : undefined, width: video.videoWidth || undefined, height: video.videoHeight || undefined }); };
      video.onerror = () => { window.clearTimeout(timer); done({}); };
      video.src = url;
    } else { window.clearTimeout(timer); done({}); }
  });
}

/** A photo as a small inline picture (for the offline queue: it goes out when the phone is online again). */
export async function photoAsInlineData(file: File, maxSide = 1280): Promise<string> {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    await new Promise<void>((resolve, reject) => { img.onload = () => resolve(); img.onerror = () => reject(new Error('This photo could not be read.')); img.src = url; });
    const scale = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
    canvas.getContext('2d')?.drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', 0.82);
  } finally { URL.revokeObjectURL(url); }
}

export const durationLabel = (seconds?: number) => {
  if (!seconds || !Number.isFinite(seconds)) return '';
  const total = Math.round(seconds);
  const h = Math.floor(total / 3600), m = Math.floor((total % 3600) / 60), s = total % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
};
export const sizeLabel = (size?: number) => (!size ? '' : size < 1024 ? `${size} B` : size < 1024 * 1024 ? `${(size / 1024).toFixed(1)} KB` : `${(size / (1024 * 1024)).toFixed(1)} MB`);
