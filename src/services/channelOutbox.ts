/**
 * Echat Chat channels: updates and channel statuses that wait for the internet, like chat messages.
 *
 * An update (text + photos / videos / documents) or a channel status written with no connection, or whose
 * sending was cut off, is kept on this phone (IndexedDB, with its files) and posted by itself when the
 * connection returns, also after closing the app. "Waiting for connection" while offline.
 * - Every item has the clientId the composer gave it: the server saves one update / status per clientId,
 *   so a repeat (a lost answer, a retry, a second tab) is never a second copy.
 * - Files already uploaded keep their link (never uploaded again).
 * - Network trouble or a busy server never makes it "failed": it waits and tries again (2 s, 4 s, 8 s…,
 *   then every 5 minutes at most, at once when the internet is back). Only a real refusal (not an admin any
 *   more, channel suspended, file not allowed) shows Failed with the reason, Retry / Delete.
 * - Per channel they go one at a time, in the order they were written (a refused one holds the ones behind
 *   it until Retry or Delete, like chat messages). One tab works on an item at a time (Web Locks).
 *   Logout removes this account's items.
 */
import { useEffect, useState } from 'react';
import { api } from './api';
import { channelsApi, type ChannelMedia, type ChannelPost } from './channels';
import { friendlyError } from './friendlyError';
import { categoryOf, noteIssue } from './diag';

export type ChannelOutboxState = 'pending' | 'sending' | 'failed';
export interface ChannelOutboxFile { file: File; media?: ChannelMedia }
export interface ChannelOutboxItem {
  /** The composer's clientId (also the item's key). */
  id: string;
  uid: string;
  channelId: string;
  channelName?: string;
  what: 'post' | 'status';
  text: string;
  /** Update: its files. Status: one photo / video (or none for a text status). */
  files: ChannelOutboxFile[];
  /** Text status: its background colour. */
  background?: string;
  createdAt: number;
  tries: number;
  state: ChannelOutboxState;
  error?: string;
  nextTryAt?: number;
}

const DB = 'echat-channel-outbox';
const STORE = 'items';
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
const keep = (item: ChannelOutboxItem) => { void idb('readwrite', store => store.put({ ...item, state: item.state === 'sending' ? 'pending' : item.state })).catch(() => {}); };
const unkeep = (id: string) => { void idb('readwrite', store => store.delete(id)).catch(() => {}); };

let items: ChannelOutboxItem[] = [];
let currentUid = '';
const listeners = new Set<() => void>();
const postedListeners = new Set<(item: ChannelOutboxItem, post: ChannelPost | null) => void>();
const running = new Set<string>();
const timers = new Map<string, number>();
const emit = () => { items = [...items]; listeners.forEach(listener => listener()); };
const offline = () => typeof navigator !== 'undefined' && navigator.onLine === false;
const MAX_WAIT_MS = 5 * 60_000;

function isTemporary(error: unknown): boolean {
  if (offline()) return true;
  const status = (error as { status?: number } | null)?.status;
  const message = error instanceof Error ? error.message : String(error || '');
  if (/too large|too long|not supported|must be \d+ ?mb|empty/i.test(message)) return false;
  if (typeof status === 'number' && status >= 400 && status < 500 && ![401, 408, 409, 425, 429].includes(status)) return false;
  return true;
}

const mimeOf = (file: File) => file.type || 'application/octet-stream';
/** Upload one file (photos: the shared photo uploader; videos: the media store; documents: the file store). */
async function uploadOne(file: File): Promise<ChannelMedia> {
  const mimeType = mimeOf(file);
  const kind: ChannelMedia['kind'] = mimeType.startsWith('image/') ? 'image' : mimeType.startsWith('video/') ? 'video' : 'document';
  let url: string;
  if (kind === 'image') { const { uploadPhoto } = await import('./photoUpload'); url = await uploadPhoto(file, 'echat/channels'); }
  else if (kind === 'video') url = (await api.uploadReelFile(file, () => {})).url;
  else url = await api.uploadFile(file);
  return { url, kind, ...(kind === 'document' ? { name: file.name.slice(0, 180) } : {}), mimeType, size: file.size };
}

/** Same channel and kind, written earlier: it goes first. */
const lineOf = (item: ChannelOutboxItem) => items.filter(entry => entry.uid === item.uid && entry.channelId === item.channelId && entry.what === item.what).sort((a, b) => a.createdAt - b.createdAt);
/** The next one in this channel's line, if it may go now. */
function nextInLine(item: ChannelOutboxItem) {
  const first = lineOf(item)[0];
  if (first && first.state !== 'failed') void run(first.id);
}

async function runNow(id: string) {
  const item = items.find(entry => entry.id === id);
  if (!item || item.state === 'failed' || running.has(id) || item.uid !== currentUid) return;
  // Keep the order: only the oldest in its channel's line goes (the others follow when it is done).
  if (lineOf(item)[0]?.id !== id) return;
  window.clearTimeout(timers.get(id)); timers.delete(id);
  if (offline()) return; // waits; the 'online' event starts it
  running.add(id);
  item.state = 'sending'; item.tries += 1; emit();
  try {
    // Files not uploaded yet (each link is kept as soon as it is there).
    for (const entry of item.files) {
      if (entry.media) continue;
      entry.media = await uploadOne(entry.file);
      keep(item);
    }
    let post: ChannelPost | null = null;
    if (item.what === 'post') {
      post = await channelsApi.post(item.channelId, { text: item.text, media: item.files.map(entry => entry.media!), clientId: item.id });
    } else {
      const media = item.files[0]?.media;
      if (media && (media.kind === 'image' || media.kind === 'video')) await channelsApi.addStatus(item.channelId, { kind: media.kind, text: item.text, media: { url: media.url, kind: media.kind }, clientId: item.id });
      else await channelsApi.addStatus(item.channelId, { kind: 'text', text: item.text, background: item.background || '#0B5C3F', clientId: item.id });
    }
    if (item.tries > 1) noteIssue({ feature: 'chat-channel-queue', op: item.what, opId: item.id, attempts: item.tries, outcome: 'recovered' });
    items = items.filter(entry => entry.id !== id);
    unkeep(id);
    emit();
    postedListeners.forEach(listener => listener(item, post));
    nextInLine(item);
  } catch (error) {
    const status = (error as { status?: number } | null)?.status;
    const detail = error instanceof Error ? error.message : String(error || '');
    if (isTemporary(error)) {
      item.state = 'pending';
      item.nextTryAt = Date.now() + Math.min(MAX_WAIT_MS, 2_000 * 2 ** Math.min(item.tries, 10)) * (0.85 + Math.random() * 0.3);
      if (!offline()) timers.set(id, window.setTimeout(() => void run(id), item.nextTryAt - Date.now()));
      if (item.tries === 1 || item.tries % 5 === 0) noteIssue({ feature: 'chat-channel-queue', op: item.what, category: categoryOf(error), status, opId: item.id, attempts: item.tries, outcome: 'retrying', detail });
    } else {
      item.state = 'failed';
      item.error = friendlyError(error, item.what === 'post' ? 'The update could not be posted.' : 'The status could not be shared.');
      noteIssue({ feature: 'chat-channel-queue', op: item.what, category: categoryOf(error), status, opId: item.id, attempts: item.tries, outcome: 'refused', detail });
    }
    keep(item);
    emit();
  } finally {
    running.delete(id);
  }
}

async function run(id: string) {
  const locks = typeof navigator !== 'undefined' ? (navigator as Navigator & { locks?: LockManager }).locks : undefined;
  if (!locks?.request) { await runNow(id); return; }
  await locks.request(`echat-channel-outbox:${id}`, { ifAvailable: true }, async lock => {
    if (lock) await runNow(id);
    else if (!timers.has(id)) timers.set(id, window.setTimeout(() => { timers.delete(id); void run(id); }, 15_000));
  });
}

/** Keep an update / status to post when the connection is back (or at once if it is). Same id = same item. */
export function queueChannelItem(input: Omit<ChannelOutboxItem, 'uid' | 'createdAt' | 'tries' | 'state'>): void {
  if (!currentUid || items.some(entry => entry.id === input.id)) return;
  const item: ChannelOutboxItem = { ...input, uid: currentUid, createdAt: Date.now(), tries: 0, state: 'pending' };
  items = [...items, item];
  keep(item);
  emit();
  void run(item.id);
}

export function retryChannelItem(id: string) {
  const item = items.find(entry => entry.id === id);
  if (!item || item.state !== 'failed') return;
  Object.assign(item, { state: 'pending', error: undefined, tries: 0 });
  keep(item); emit();
  void run(id);
}

export function deleteChannelItem(id: string) {
  const item = items.find(entry => entry.id === id);
  if (!item || item.state === 'sending') return;
  window.clearTimeout(timers.get(id)); timers.delete(id);
  items = items.filter(entry => entry.id !== id);
  unkeep(id);
  emit();
  nextInLine(item); // the ones it held back can go now
}

/** Signed in (or the app opened again): carry on with this account's waiting updates and statuses. */
export async function resumeChannelOutbox(uid: string): Promise<void> {
  if (!uid || currentUid === uid) return;
  currentUid = uid;
  const stored = await idb<ChannelOutboxItem[]>('readonly', store => store.getAll()).catch(() => [] as ChannelOutboxItem[]);
  for (const record of stored.filter(entry => entry.uid === uid).sort((a, b) => a.createdAt - b.createdAt)) {
    if (items.some(entry => entry.id === record.id)) continue;
    items = [...items, { ...record, state: record.state === 'failed' ? 'failed' : 'pending' }];
  }
  emit();
  items.filter(entry => entry.uid === uid && entry.state === 'pending').forEach(entry => void run(entry.id));
}

/** Logout: forget this account's waiting items (on the phone too). */
export function forgetChannelOutbox(leavingUid?: string) {
  const uid = leavingUid || currentUid;
  [...timers.values()].forEach(timer => window.clearTimeout(timer)); timers.clear();
  items.forEach(entry => unkeep(entry.id));
  if (uid) void idb<ChannelOutboxItem[]>('readonly', store => store.getAll()).then(all => all.filter(entry => entry.uid === uid).forEach(entry => unkeep(entry.id))).catch(() => {});
  items = []; currentUid = '';
  emit();
}

/** An item reached the server (the channel screen shows the real update; the Updates page reloads). */
export function onChannelItemPosted(listener: (item: ChannelOutboxItem, post: ChannelPost | null) => void) {
  postedListeners.add(listener);
  return () => { postedListeners.delete(listener); };
}

/** This account's waiting items (one channel, or all), oldest first, live. */
export function useChannelOutbox(channelId?: string, what?: 'post' | 'status'): ChannelOutboxItem[] {
  const [, setTick] = useState(0);
  useEffect(() => { const listener = () => setTick(n => n + 1); listeners.add(listener); return () => { listeners.delete(listener); }; }, []);
  return items.filter(entry => entry.uid === currentUid && (!channelId || entry.channelId === channelId) && (!what || entry.what === what)).sort((a, b) => a.createdAt - b.createdAt);
}

if (typeof window !== 'undefined') {
  const wake = () => items.filter(entry => entry.uid === currentUid && entry.state === 'pending').forEach(entry => void run(entry.id));
  window.addEventListener('online', wake);
  window.addEventListener('offline', emit);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && !offline()) wake(); });
}
