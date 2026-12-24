import { useEffect, useState } from 'react';
import { doc, getDoc } from 'firebase/firestore';
import { db } from './firebase';
import { api } from './api';

/**
 * Instant delete, like Facebook: Delete hides the post / comment / reel / story at once (no "are you
 * sure?", no "Deleting…"), and the real delete runs in the background.
 *
 * - The delete is kept on this phone (localStorage) until the server confirmed it, so going offline,
 *   refreshing or closing the app never brings the item back: it is tried again when the internet returns.
 * - Deleting twice is fine (already gone counts as done). Only the item asked for is deleted, through the
 *   same server routes / Firestore rules as before, so who may delete what is unchanged.
 * - If the server says no for good (not yours any more), the item simply shows again.
 * - Deleted items stay hidden for 3 days on this phone, so an old copy kept for offline use never shows.
 */
export type DeleteOp =
  | { kind: 'post'; id: string }
  | { kind: 'placePost'; place: 'pages' | 'groups'; placeId: string; id: string }
  | { kind: 'placeComment'; place: 'pages' | 'groups'; placeId: string; postId: string; id: string }
  | { kind: 'profilePhotoPost'; id: string }
  | { kind: 'reel'; id: string }
  | { kind: 'story'; id: string; ownerId: string }
  | { kind: 'storyComment'; id: string; storyId?: string };

export type DeleteKind = DeleteOp['kind'];
interface Queued { key: string; op: DeleteOp; userId: string; createdAt: number; attempts: number }

const QUEUE_KEY = 'echat_delete_queue';
const HIDDEN_KEY = 'echat_deleted_items';
const KEEP_HIDDEN = 3 * 24 * 60 * 60_000;
const keyOf = (kind: DeleteKind, id: string) => `${kind}:${id}`;

function read<T>(name: string, fallback: T): T {
  try { const raw = localStorage.getItem(name); return raw ? JSON.parse(raw) as T : fallback; } catch { return fallback; }
}
function write(name: string, value: unknown) {
  try { localStorage.setItem(name, JSON.stringify(value)); } catch { /* private mode: kept in memory for this visit */ }
}

let queue: Queued[] = read<Queued[]>(QUEUE_KEY, []).filter(item => item && item.op && item.key);
let hidden: Record<string, number> = (() => {
  const saved = read<Record<string, number>>(HIDDEN_KEY, {});
  const now = Date.now();
  return Object.fromEntries(Object.entries(saved).filter(([, at]) => now - at < KEEP_HIDDEN));
})();
// Anything still waiting stays hidden whatever its age.
queue.forEach(item => { hidden[item.key] = hidden[item.key] || item.createdAt; });

let version = 0;
const listeners = new Set<() => void>();
const changed = () => { version += 1; write(QUEUE_KEY, queue); write(HIDDEN_KEY, hidden); listeners.forEach(fn => fn()); };

/** Is this item deleted (or being deleted) on this phone? */
export const isDeleted = (kind: DeleteKind, id: string) => Boolean(id && hidden[keyOf(kind, id)]);

/** Outside React (live lists): run fn whenever something is deleted or comes back. Returns stop. */
export function onDeletedChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

/** Re-render when something is deleted (or comes back because the server said no). */
export function useDeletedVersion(): number {
  const [value, setValue] = useState(version);
  useEffect(() => {
    const update = () => setValue(version);
    listeners.add(update);
    return () => { listeners.delete(update); };
  }, []);
  return value;
}

const statusOf = (error: unknown) => (error as { status?: number } | null)?.status;
const codeOf = (error: unknown) => String((error as { code?: string } | null)?.code || '');

/** Firestore says "not allowed" both for "not yours" and (with our rules) for "already gone": check which. */
async function goneFromFirestore(path: string, id: string): Promise<boolean> {
  try { return !(await getDoc(doc(db, path, id))).exists(); } catch { return false; }
}

async function perform(op: DeleteOp): Promise<void> {
  switch (op.kind) {
    case 'post': await api.deletePost(op.id); return;
    case 'placePost': await api.deletePlacePost(op.place, op.placeId, op.id); return;
    case 'placeComment': await api.deletePlaceComment(op.place, op.placeId, op.postId, op.id); return;
    case 'profilePhotoPost': { const { deleteProfilePhotoPost } = await import('./profilePhotoPosts'); await deleteProfilePhotoPost(op.id); return; }
    case 'reel': { const { deleteReel } = await import('./reels/reelsStore'); await deleteReel(op.id); return; }
    case 'story': { const { deleteStory } = await import('./reels/reelsStore'); await deleteStory(op.id, op.ownerId); return; }
    case 'storyComment': { const { deleteStoryComment } = await import('./reels/reelsStore'); await deleteStoryComment(op.id, op.storyId); return; }
  }
}
const firestorePath: Partial<Record<DeleteKind, string>> = { profilePhotoPost: 'posts', reel: 'reels', story: 'stories', storyComment: 'storyComments' };

type Outcome = 'done' | 'refused' | 'later';
async function attempt(item: Queued): Promise<Outcome> {
  try {
    await perform(item.op);
    return 'done';
  } catch (error) {
    const status = statusOf(error);
    const code = codeOf(error);
    if (status === 404 || code === 'not-found') return 'done'; // already gone
    const path = firestorePath[item.op.kind];
    if (path && code === 'permission-denied') return (await goneFromFirestore(path, item.op.id)) ? 'done' : 'refused';
    if (status === 400 || status === 403) return 'refused';
    return 'later'; // no internet, server busy or updating, logged out for a moment
  }
}

const running = new Set<string>();
const timers = new Map<string, number>();
const backoff = (attempts: number) => Math.min(5 * 60_000, 2000 * 2 ** Math.min(attempts, 8));

async function run(item: Queued) {
  if (running.has(item.key)) return;
  running.add(item.key);
  window.clearTimeout(timers.get(item.key));
  timers.delete(item.key);
  try {
    const locks = (navigator as Navigator & { locks?: LockManager }).locks;
    const work = async () => {
      if (!queue.some(entry => entry.key === item.key)) return; // another tab finished it
      const outcome = await attempt(item);
      if (outcome === 'done') { queue = queue.filter(entry => entry.key !== item.key); changed(); return; }
      if (outcome === 'refused') {
        console.warn('[Echat delete] not allowed, showing it again', item.op);
        queue = queue.filter(entry => entry.key !== item.key);
        delete hidden[item.key];
        changed();
        return;
      }
      item.attempts += 1;
      changed();
      if (navigator.onLine !== false) timers.set(item.key, window.setTimeout(() => void run(item), backoff(item.attempts)));
    };
    if (locks?.request) await locks.request(`echat-delete:${item.key}`, { ifAvailable: true }, async lock => { if (lock) await work(); });
    else await work();
  } finally {
    running.delete(item.key);
  }
}

let currentUser = '';
/** Delete at once: hidden straight away, deleted on the server in the background (kept until confirmed). */
export function deleteNow(op: DeleteOp) {
  const key = keyOf(op.kind, op.id);
  hidden[key] = Date.now();
  let item = queue.find(entry => entry.key === key);
  if (!item) {
    item = { key, op, userId: currentUser, createdAt: Date.now(), attempts: 0 };
    queue = [...queue, item];
  }
  changed();
  void run(item);
}

/** After login / a refresh: finish this person's deletes that were not confirmed yet. */
export function resumeDeletes(userId: string) {
  if (!userId) return;
  currentUser = userId;
  queue.filter(item => !item.userId || item.userId === userId).forEach(item => { item.userId = userId; void run(item); });
}

if (typeof window !== 'undefined') {
  const wake = () => queue.filter(item => !currentUser || item.userId === currentUser).forEach(item => void run(item));
  window.addEventListener('online', wake);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && navigator.onLine !== false) wake(); });
  // Another tab deleted something: hide it here too.
  window.addEventListener('storage', event => {
    if (event.key !== QUEUE_KEY && event.key !== HIDDEN_KEY) return;
    queue = read<Queued[]>(QUEUE_KEY, []);
    hidden = read<Record<string, number>>(HIDDEN_KEY, {});
    version += 1;
    listeners.forEach(fn => fn());
  });
}
