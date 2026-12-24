import { useEffect, useMemo, useState } from 'react';
import { toFile, toStored, type StoredFile } from './postOutbox';
import { carouselStoryData, voiceStoryData, type NewCarouselStory, type NewReel, type NewStory, type NewVoiceStory, type Reel, type Story } from './reels/reelsStore';
import { cloudinaryVideoPoster } from './upload';
import { deleteNow, isDeleted, useDeletedVersion } from './deleteQueue';

/**
 * Reels and Stories (Echat main app) in the background, like Home posts: after Post / Share the studio
 * closes at once and the reel / story shows straight away on this phone (from the video / photos on the
 * phone) while it uploads. Nothing to watch: no percentage, no "Uploading…".
 *
 * - Each reel / story has its own id from the moment Post was tapped; it is saved in Firestore under that
 *   id, so a retry, a refresh or a reconnect can only ever confirm the same one (reelsStore createOnce).
 * - Until it is saved it is kept on this phone (IndexedDB) with its files; files already uploaded are not
 *   uploaded again. Network trouble: it waits (longer each time, up to 5 minutes) and tries again, at once
 *   when the internet comes back. Never sent twice at the same time (also not from a second tab).
 * - The phone-only preview (blob: links) is never saved: only the uploaded https links are.
 * - Only a reel / story that can never be saved (for example the account is not verified) is dropped, with
 *   one short note saying why.
 */
type Audience = { surface: 'chat' | 'eworld'; closeFriends: boolean };

export type MediaJob =
  | { kind: 'reel'; reel: Omit<NewReel, 'mediaUrl' | 'coverUrl'>; alsoStory?: { id: string; story: Omit<NewStory, 'mediaUrl' | 'coverUrl' | 'fromReelId'> }; tagged: boolean }
  | { kind: 'story'; story: Omit<NewStory, 'mediaUrl' | 'coverUrl'>; audience: Audience }
  | { kind: 'carousel'; story: Omit<NewCarouselStory, 'mediaUrls' | 'soundUrl' | 'coverUrl'>; soundUrl: string; isVideo: boolean; audience: Audience }
  | { kind: 'voice'; voice: Omit<NewVoiceStory, 'audioUrl' | 'allowedViewers' | 'status'>; audience: Audience };

export interface MediaRecord {
  id: string;
  userId: string;
  job: MediaJob;
  /** Photos / video (reel, story: one; carousel: up to 10; voice: the recording). */
  files: StoredFile[];
  urls: (string | null)[];
  cover?: StoredFile;
  coverUrl?: string | null;
  music?: StoredFile;
  musicUrl?: string | null;
  createdAt: number;
  attempts: number;
}

const DB = 'echat-media-outbox';
const STORE = 'items';
function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB, 1);
    request.onupgradeneeded = () => { if (!request.result.objectStoreNames.contains(STORE)) request.result.createObjectStore(STORE, { keyPath: 'id' }); };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
async function idb<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const request = work(tx.objectStore(STORE));
    tx.oncomplete = () => { db.close(); resolve(request.result); };
    tx.onerror = () => { db.close(); reject(tx.error); };
    tx.onabort = () => { db.close(); reject(tx.error); };
  });
}
const put = (record: MediaRecord) => idb('readwrite', store => store.put(record)).then(() => undefined).catch(() => undefined);
const remove = (id: string) => idb('readwrite', store => store.delete(id)).then(() => undefined).catch(() => undefined);

interface Job { record: MediaRecord; previews: string[]; coverPreview: string; running: boolean; timer?: number }
const jobs = new Map<string, Job>();
const listeners = new Set<() => void>();
const emit = () => listeners.forEach(fn => fn());
/** One short note when a reel / story can never be saved (shown by the Reels page / stories bar). */
export const MEDIA_REFUSED_EVENT = 'echat:media-refused';

const backoff = (attempts: number) => Math.min(5 * 60_000, 2000 * 2 ** Math.min(attempts, 8)) * (0.8 + Math.random() * 0.4);
function isTemporary(error: unknown): boolean {
  const code = String((error as { code?: string } | null)?.code || '');
  const status = (error as { status?: number } | null)?.status;
  const message = String((error as Error | null)?.message || '');
  if (code === 'permission-denied' || code === 'invalid-argument') return false;
  if (/30MB|too (large|long)|not supported/i.test(message)) return false;
  if (typeof status === 'number' && status >= 400 && status < 500 && ![401, 408, 425, 429].includes(status)) return false;
  return true;
}

async function audienceFields(audience: Audience) {
  const { loadNewStatusAudience, statusFields } = await import('./statusPrivacy');
  return statusFields(await loadNewStatusAudience(audience.surface, audience.closeFriends));
}

async function send(job: Job) {
  const store = await import('./reels/reelsStore');
  const record = job.record;
  const uid = record.userId;
  const folder = record.job.kind === 'reel' ? 'reels' : 'stories';
  // 1) Upload what is not uploaded yet (each link kept as soon as it is there).
  for (let index = 0; index < record.files.length; index += 1) {
    if (record.urls[index]) continue;
    const file = toFile(record.files[index]);
    record.urls[index] = record.job.kind === 'voice'
      ? await (await import('./api')).api.uploadFile(file, undefined, 'echat/stories/audio')
      : await store.uploadMedia(folder, uid, file, () => {}).promise;
    await put(record);
  }
  const urls = record.urls.filter((url): url is string => Boolean(url));
  if (record.music && !record.musicUrl) { record.musicUrl = await store.uploadMedia('stories', uid, toFile(record.music), () => {}).promise; await put(record); }
  const mediaUrl = urls[0];
  const isImage = record.files[0]?.type.startsWith('image/');
  let coverUrl = isImage ? mediaUrl : cloudinaryVideoPoster(mediaUrl);
  if (record.cover) {
    if (!record.coverUrl) {
      record.coverUrl = await store.uploadMedia('covers', uid, toFile(record.cover), () => {}).promise.catch(error => { console.warn('[Echat upload] cover upload failed (it still posts)', error); return null; });
      if (record.coverUrl) await put(record);
    }
    if (record.coverUrl) coverUrl = record.coverUrl;
  }
  // 2) Save it under its own id (a repeat finds it saved and stops: never a second copy).
  const { api } = await import('./api');
  const job2 = record.job;
  // Deleted while it was uploading: never saved (and deleted again if it was saved at the same moment).
  const deleteKind = job2.kind === 'reel' ? 'reel' : 'story';
  if (isDeleted(deleteKind, record.id)) return;
  try {
  if (job2.kind === 'reel') {
    await store.createReel({ ...job2.reel, mediaUrl, coverUrl } as NewReel, record.id);
    if (job2.alsoStory) {
      const alsoStory = job2.alsoStory;
      await audienceFields({ surface: 'eworld', closeFriends: false })
        .then(status => store.createStory({ ...alsoStory.story, mediaUrl, coverUrl, fromReelId: record.id, ...status } as NewStory, alsoStory.id))
        .catch(error => console.error('[Echat upload] could not also share to Story', error));
    }
    void api.notifyMentions('reel', record.id, job2.reel.caption, job2.tagged);
  } else if (job2.kind === 'story') {
    await store.createStory({ ...job2.story, mediaUrl, coverUrl, ...(await audienceFields(job2.audience)) } as NewStory, record.id);
  } else if (job2.kind === 'carousel') {
    await store.createCarouselStory({ ...job2.story, soundUrl: record.musicUrl || job2.soundUrl, mediaUrls: urls, coverUrl: job2.isVideo ? cloudinaryVideoPoster(mediaUrl) : mediaUrl, ...(await audienceFields(job2.audience)) } as NewCarouselStory, record.id);
    void api.notifyMentions('story', record.id, job2.story.caption || '');
  } else {
    const { allowedViewers, ...status } = await audienceFields(job2.audience);
    await store.createVoiceStory({ ...job2.voice, audioUrl: mediaUrl, allowedViewers, status }, record.id);
  }
  } finally {
    if (isDeleted(deleteKind, record.id)) deleteNow(deleteKind === 'reel' ? { kind: 'reel', id: record.id } : { kind: 'story', id: record.id, ownerId: uid });
  }
}

function finish(job: Job) {
  jobs.delete(job.record.id);
  if (job.timer) window.clearTimeout(job.timer);
  window.setTimeout(() => { job.previews.forEach(url => URL.revokeObjectURL(url)); if (job.coverPreview) URL.revokeObjectURL(job.coverPreview); }, 60_000);
  emit();
}

async function process(job: Job) {
  if (job.running || !jobs.has(job.record.id)) return;
  job.running = true;
  if (job.timer) { window.clearTimeout(job.timer); job.timer = undefined; }
  const attempt = async () => {
    try {
      await send(job);
      await remove(job.record.id);
      finish(job);
      if (!isDeleted(job.record.job.kind === 'reel' ? 'reel' : 'story', job.record.id)) (await import('../utils/sounds')).playSound('post_done');
    } catch (error) {
      if (!isTemporary(error)) {
        console.warn('[Echat upload] could not be saved', error);
        await remove(job.record.id);
        finish(job);
        const what = job.record.job.kind === 'reel' ? 'reel' : 'story';
        const { friendlyError } = await import('./friendlyError');
        const reason = String((error as { code?: string })?.code) === 'permission-denied' ? 'Verify your account, then try again.' : friendlyError(error, 'Please try again.');
        window.dispatchEvent(new CustomEvent(MEDIA_REFUSED_EVENT, { detail: `Your ${what} was not posted. ${reason}` }));
        return;
      }
      job.record.attempts += 1;
      await put(job.record);
      if (navigator.onLine !== false) job.timer = window.setTimeout(() => void process(job), backoff(job.record.attempts));
    }
  };
  try {
    const locks = (navigator as Navigator & { locks?: LockManager }).locks;
    if (locks?.request) await locks.request(`echat-media:${job.record.id}`, { ifAvailable: true }, async lock => { if (lock) await attempt(); else job.timer = window.setTimeout(() => void process(job), backoff(job.record.attempts)); });
    else await attempt();
  } finally {
    job.running = false;
  }
}

function addJob(record: MediaRecord): Job {
  const job: Job = { record, previews: record.files.map(file => URL.createObjectURL(file.blob)), coverPreview: record.cover ? URL.createObjectURL(record.cover.blob) : '', running: false };
  jobs.set(record.id, job);
  emit();
  return job;
}

/** Post a reel / story in the background (the studio closes at once). */
export function startMediaPost(input: { id: string; userId: string; job: MediaJob; files: File[]; cover?: File | null; music?: File | null }) {
  if (jobs.has(input.id)) return; // already on its way (double tap)
  const record: MediaRecord = { id: input.id, userId: input.userId, job: input.job, files: input.files.map(toStored), urls: input.files.map(() => null), ...(input.cover ? { cover: toStored(input.cover), coverUrl: null } : {}), ...(input.music ? { music: toStored(input.music), musicUrl: null } : {}), createdAt: Date.now(), attempts: 0 };
  const job = addJob(record);
  void put(record).finally(() => void process(job));
}

let resumedFor = '';
/** After login / a refresh: carry on with this person's reels / stories that were not saved yet. */
export async function resumeMediaOutbox(userId: string) {
  if (!userId || resumedFor === userId || typeof indexedDB === 'undefined') return;
  resumedFor = userId;
  const all = await idb<MediaRecord[]>('readonly', store => store.getAll()).catch(() => [] as MediaRecord[]);
  for (const record of all.filter(item => item.userId === userId).sort((a, b) => a.createdAt - b.createdAt)) {
    if (!jobs.has(record.id)) void process(addJob(record));
  }
}

if (typeof window !== 'undefined') {
  const wake = () => jobs.forEach(job => { if (!job.running) void process(job); });
  window.addEventListener('online', wake);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && navigator.onLine !== false) wake(); });
}

function useOutboxVersion(): number {
  const [version, setVersion] = useState(0);
  useEffect(() => {
    const update = () => setVersion(value => value + 1);
    listeners.add(update);
    return () => { listeners.delete(update); };
  }, []);
  return version;
}

/** My reels still uploading, shown at the top of my Reels feed (phone preview, never saved). */
export function usePendingReels(userId: string): Reel[] {
  const version = useOutboxVersion() * 100000 + useDeletedVersion();
  return useMemo(() => [...jobs.values()].filter(job => job.record.userId === userId && job.record.job.kind === 'reel' && !isDeleted('reel', job.record.id)).map(job => {
    const reel = (job.record.job as Extract<MediaJob, { kind: 'reel' }>).reel;
    return { ...reel, id: job.record.id, mediaUrl: job.previews[0], coverUrl: job.coverPreview || (reel.mediaType === 'image' ? job.previews[0] : ''), views: 0, likesCount: 0, commentsCount: 0, createdAt: job.record.createdAt, pending: true } as Reel;
  // eslint-disable-next-line react-hooks/exhaustive-deps -- version: the outbox changed, rebuild
  }), [version, userId]);
}

/** My stories still uploading, shown in my stories (phone preview, never saved). */
export function usePendingStories(userId: string): Story[] {
  const version = useOutboxVersion() * 100000 + useDeletedVersion();
  return useMemo(() => [...jobs.values()].filter(job => job.record.userId === userId && job.record.job.kind !== 'reel' && !isDeleted('story', job.record.id)).map(job => {
    const record = job.record;
    const base = { id: record.id, views: 0, createdAt: record.createdAt, expiresAt: record.createdAt + 24 * 60 * 60_000, allowedViewers: [record.userId], pending: true };
    const item = record.job;
    if (item.kind === 'story') return { ...item.story, mediaUrl: job.previews[0], coverUrl: job.coverPreview || job.previews[0], ...base } as Story;
    if (item.kind === 'carousel') return { ...carouselStoryData({ ...item.story, mediaUrls: job.previews, soundUrl: item.soundUrl, coverUrl: item.isVideo ? '' : job.previews[0] } as NewCarouselStory), ...base } as Story;
    if (item.kind !== 'voice') return null;
    return { ...voiceStoryData({ ...item.voice, audioUrl: job.previews[0], allowedViewers: [record.userId] }), ...base } as Story;
  // eslint-disable-next-line react-hooks/exhaustive-deps -- version: the outbox changed, rebuild
  }).filter((story): story is Story => Boolean(story)), [version, userId]);
}
