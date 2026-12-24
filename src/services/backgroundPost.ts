import { useEffect, useState } from 'react';
import { PhotoUploadError, uploadPhoto } from './photoUpload';
import { clearDraft, saveDraft } from './postDraft';
import { api } from './api';
import { prepareVideoForUpload } from '../utils/video';
import { shouldSendSmall } from './lowData';
import { getOutbox, listOutbox, newPostId, putOutbox, removeOutbox, serverPostId, toFile, toStored, type OutboxPost, type OutboxRoute } from './postOutbox';
export { shouldSendSmall };

/**
 * Facebook-style posting, one tap = one post. After Post the composer closes at once and the post shows
 * at the top of the feed straight away (with its photos / video from the phone) while it uploads and is
 * saved in the background. Nothing to watch: no percentage, no "Posting…", no "Tap to Retry".
 *
 * - The post gets its own id (a UUID) when Post is tapped. The server saves it under that id, so a
 *   retry, a refresh or a reconnect can only ever confirm the same post, never make a second one.
 * - Until the server has saved it, the post lives in the outbox on this phone (IndexedDB) with its
 *   files; after a refresh or reopening the app it carries on by itself.
 * - Network trouble: it waits (longer each time, up to 5 minutes) and tries again, at once when the
 *   internet comes back. Files already uploaded are not uploaded again.
 * - Only a post the server really refused (for example muted in the group) leaves the outbox; its words
 *   and photos go back to the composer as "You have an unsaved post", never lost.
 */
export interface PendingPost {
  id: string;
  /** The id the post will have once saved (to hide this card the moment the real post is in the list). */
  serverId: string;
  scope: string;
  text: string;
  previews: string[];
  previewKinds: ('image' | 'video' | 'audio')[];
  createdAt: number;
  privacy: 'public' | 'friends' | 'only_me';
}

interface Job {
  record: OutboxPost;
  previews: string[];
  previewKinds: ('image' | 'video' | 'audio')[];
  onPosted?: (post: never) => void;
  running: boolean;
  deleted: boolean;
  /** Kept on the phone (IndexedDB); false in private mode, where it is sent from memory only. */
  stored: boolean;
  timer?: number;
  controller?: AbortController;
}

/** A post saved from the outbox (also after a restart): pages listening add it to their list. */
export const POST_PUBLISHED_EVENT = 'echat:post-published';

const jobs = new Map<string, Job>();
const listeners = new Set<() => void>();
const emit = () => listeners.forEach(fn => fn());
const kindOf = (type: string): 'image' | 'video' | 'audio' => type.startsWith('video/') ? 'video' : type.startsWith('audio/') ? 'audio' : 'image';
const snapshot = (scope: string | null): PendingPost[] => [...jobs.values()]
  .filter(job => !job.deleted && (scope === null || job.record.scope === scope))
  .sort((a, b) => b.record.createdAt - a.record.createdAt)
  .map(job => ({ id: job.record.id, serverId: serverPostId(job.record), scope: job.record.scope, text: job.record.text, previews: job.previews, previewKinds: job.previewKinds, createdAt: job.record.createdAt, privacy: (job.record.route.kind === 'home' && job.record.route.fields.privacy) || 'public' }));

const MAX_WAIT = 5 * 60_000;
const backoff = (attempts: number) => Math.min(MAX_WAIT, 2000 * 2 ** Math.min(attempts, 8)) * (0.8 + Math.random() * 0.4);

/** Problems that a later try can fix (no signal, server busy or updating, logged out for a moment). */
function isTemporary(error: unknown): boolean {
  if (error instanceof PhotoUploadError) return error.kind !== 'type' && error.kind !== 'tooLarge';
  const status = (error as { status?: number } | null)?.status;
  if (typeof status !== 'number') return true; // no answer at all: network
  return status >= 500 || status === 401 || status === 408 || status === 425 || status === 429;
}

function folderFor(route: OutboxRoute) {
  return route.kind === 'group' ? 'echat/groups' : route.kind === 'page' ? 'echat/pages' : 'echat/posts';
}

/** Upload whatever is not uploaded yet, saving each link as soon as it is there. */
async function uploadMissing(job: Job, signal: AbortSignal): Promise<string[]> {
  const record = job.record;
  const route = record.route;
  for (let index = 0; index < record.files.length; index += 1) {
    if (record.urls[index]) continue;
    if (signal.aborted || job.deleted) throw new DOMException('Cancelled', 'AbortError');
    const file = toFile(record.files[index]);
    let url: string;
    if (route.kind === 'home' && route.media === 'video') {
      // Big / HD videos are made smaller first (720p, 480p on a slow network), once.
      if (!record.preparedVideo) {
        const ready = await prepareVideoForUpload(file, () => {}, Boolean(route.small));
        record.preparedVideo = toStored(ready);
        await putOutbox(record).catch(() => {});
      }
      url = await api.uploadFile(toFile(record.preparedVideo), signal, undefined);
    } else if (route.kind === 'home' && route.media === 'audio') {
      url = await api.uploadFile(file, signal, undefined);
    } else {
      url = await uploadPhoto(file, folderFor(route), { signal });
    }
    record.urls[index] = url;
    await putOutbox(record).catch(() => {});
  }
  return record.urls.filter((url): url is string => Boolean(url));
}

async function publish(record: OutboxPost, urls: string[]): Promise<{ id?: unknown }> {
  const route = record.route;
  const content = record.text;
  const clientPostId = record.id;
  if (route.kind !== 'home') {
    const body = { content, ...(urls.length ? { images: urls } : {}), clientPostId };
    return route.kind === 'group' ? api.createGroupPost(route.targetId, body, record.asPage) : api.createPagePost(route.targetId, body, record.asPage);
  }
  const size = record.files[0]?.blob.size;
  const media = route.media === 'image' ? { mediaUrl: urls[0], mediaUrls: urls, images: urls, imagesCount: urls.length, mediaType: 'image' as const, type: 'post' as const }
    : route.media === 'video' ? { mediaUrl: urls[0], mediaUrls: urls, mediaType: 'video' as const, type: 'post' as const, mediaDuration: route.duration, mediaSize: size }
    : route.media === 'audio' ? { mediaUrl: urls[0], mediaType: 'audio' as const, mediaDuration: route.duration, mediaSize: size }
    : {};
  return api.createPost({ content, ...media, ...route.fields, clientPostId }, undefined, record.asPage);
}

function finish(job: Job) {
  jobs.delete(job.record.id);
  if (job.timer) window.clearTimeout(job.timer);
  job.previews.forEach(url => URL.revokeObjectURL(url));
  emit();
}

/** Delete a post the server saved after it was deleted here (the request was already on its way). */
function deleteSaved(record: OutboxPost, id: string) {
  const route = record.route;
  const remove = () => route.kind === 'home' ? api.deletePost(id) : api.deletePlacePost(route.kind === 'group' ? 'groups' : 'pages', route.targetId, id);
  void remove().catch(() => window.setTimeout(() => void remove().catch(() => {}), 15_000));
}

function schedule(job: Job) {
  if (job.timer) window.clearTimeout(job.timer);
  job.timer = window.setTimeout(() => void process(job), backoff(job.record.attempts));
}

async function attempt(job: Job) {
  const record = job.record;
  job.controller = new AbortController();
  try {
    const urls = await uploadMissing(job, job.controller.signal);
    if (job.deleted) { await removeOutbox(record.id).catch(() => {}); finish(job); return; }
    const post = await publish(record, urls);
    const expected = serverPostId(record);
    if (!post || post.id !== expected) throw Object.assign(new Error('Your post was not saved.'), { status: 503 });
    await removeOutbox(record.id).catch(() => {});
    if (job.deleted) { deleteSaved(record, expected); finish(job); return; }
    void clearDraft(record.scope);
    finish(job);
    job.onPosted?.(post as never);
    window.dispatchEvent(new CustomEvent(POST_PUBLISHED_EVENT, { detail: { scope: record.scope, post } }));
  } catch (error) {
    if (job.deleted) { await removeOutbox(record.id).catch(() => {}); finish(job); return; }
    const code = (error as { code?: string } | null)?.code;
    if (code === 'deleted') { await removeOutbox(record.id).catch(() => {}); finish(job); return; }
    if (!isTemporary(error)) {
      // The server said no for good (muted, not a member, photo type…): keep the words and photos as a
      // draft on this phone ("You have an unsaved post") so nothing is lost, and stop trying.
      console.warn('[Echat post] not accepted', error);
      await saveDraft(record.scope, record.text, record.files.map(toFile)).catch(() => {});
      await removeOutbox(record.id).catch(() => {});
      finish(job);
      return;
    }
    record.attempts += 1;
    await putOutbox(record).catch(() => {});
    if (navigator.onLine !== false) schedule(job); // offline: the 'online' event starts it again
  }
}

/** Run one post, never twice at once (also not in a second tab: Web Locks). */
async function process(job: Job) {
  if (job.running || job.deleted || !jobs.has(job.record.id)) return;
  job.running = true;
  if (job.timer) { window.clearTimeout(job.timer); job.timer = undefined; }
  try {
    const locks = (navigator as Navigator & { locks?: LockManager }).locks;
    if (locks?.request) {
      await locks.request(`echat-outbox:${job.record.id}`, { ifAvailable: true }, async lock => {
        if (!lock) { schedule(job); return; } // another tab is sending it
        if (job.stored) {
          const fresh = await getOutbox(job.record.id).catch(() => null);
          if (fresh === undefined) { finish(job); return; } // another tab finished it
          if (fresh) job.record = fresh;
        }
        await attempt(job);
      });
    } else {
      await attempt(job);
    }
  } finally {
    job.running = false;
  }
}

function addJob(record: OutboxPost, onPosted?: (post: never) => void): Job {
  const job: Job = { record, previews: record.files.map(file => URL.createObjectURL(file.blob)), previewKinds: record.files.map(file => kindOf(file.type)), onPosted, running: false, deleted: false, stored: true };
  jobs.set(record.id, job);
  emit();
  return job;
}

/** Same post tapped twice in a row (double tap before the screen updated): only the first counts. */
const recentTaps = new Map<string, number>();
const tapKey = (scope: string, text: string, files: File[]) => `${scope}\u0000${text}\u0000${files.map(file => `${file.name}:${file.size}:${file.lastModified}`).join('|')}`;

/** Start posting in the background. Returns the post's id (the same one used on every retry). */
export function startBackgroundPost<T>(input: { userId: string; scope: string; text: string; files: File[]; route: OutboxRoute; onPosted?: (post: T) => void }): string {
  const key = tapKey(input.scope, input.text, input.files);
  const now = Date.now();
  for (const [stamp, at] of recentTaps) if (now - at > 4000) recentTaps.delete(stamp);
  const earlier = [...jobs.values()].find(job => recentTaps.has(key) && tapKey(job.record.scope, job.record.text, job.record.files.map(toFile)) === key);
  if (earlier) return earlier.record.id;
  recentTaps.set(key, now);
  let asPage = '';
  try { asPage = localStorage.getItem('echat_active_page') || ''; } catch { /* storage blocked */ }
  const record: OutboxPost = { id: newPostId(), userId: input.userId, scope: input.scope, asPage, text: input.text, route: input.route, files: input.files.map(toStored), urls: input.files.map(() => null), createdAt: now, attempts: 0 };
  const job = addJob(record, input.onPosted as ((post: never) => void) | undefined);
  // Saved on the phone first; the post is sent even if saving there fails (private mode).
  void putOutbox(record).catch(error => { job.stored = false; console.warn('[Echat post] could not keep the post on this phone', error); }).finally(() => {
    void clearDraft(input.scope);
    void process(job);
  });
  return record.id;
}

/** Delete a post that is not saved yet: it goes at once; if the server saves it anyway, it is deleted there too. */
export function discardPost(id: string) {
  const job = jobs.get(id);
  if (!job) return;
  job.deleted = true;
  job.controller?.abort();
  emit();
  if (!job.running) { void removeOutbox(id).catch(() => {}); finish(job); }
}

export const hasPendingPost = (scope: string) => [...jobs.values()].some(job => job.record.scope === scope && !job.deleted);

/** After login / a refresh: carry on with this person's posts that were not saved yet. */
let resumedFor = '';
export async function resumeOutbox(userId: string) {
  if (!userId || resumedFor === userId || typeof indexedDB === 'undefined') return;
  resumedFor = userId;
  const records = await listOutbox(userId).catch(() => [] as OutboxPost[]);
  for (const record of records) {
    if (jobs.has(record.id)) continue;
    void process(addJob(record));
  }
}

/** Internet back / app back on screen: try the waiting posts now instead of waiting for the timer. */
function wake() { jobs.forEach(job => { if (!job.running && !job.deleted) void process(job); }); }
if (typeof window !== 'undefined') {
  window.addEventListener('online', wake);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && navigator.onLine !== false) wake(); });
}

export function usePendingPosts(scope: string): PendingPost[] {
  const [list, setList] = useState(() => snapshot(scope));
  useEffect(() => {
    const update = () => setList(snapshot(scope));
    update();
    listeners.add(update);
    return () => { listeners.delete(update); };
  }, [scope]);
  return list;
}
