import { useEffect, useState } from 'react';
import { api } from './api';
import { newPostId } from './postOutbox';

/**
 * One tap = one comment (Home posts and Group / Page posts). The comment shows at once ("Just now") and is
 * saved in the background. It gets its own id when Send is tapped; the server saves it under that id, so
 * a retry after a slow or dropped network can only confirm the same comment, never add a second one.
 * Waiting comments are kept on this phone (localStorage) and carry on after a refresh or when the internet
 * is back. Only a comment the server refused for good (muted, not a member…) comes back to the box.
 */
export type CommentTarget = { kind: 'post'; postId: string } | { kind: 'place'; place: 'pages' | 'groups'; placeId: string; postId: string };

export interface QueuedComment {
  id: string;
  userId: string;
  /** Written as this Page ('' = as myself), fixed when Send was tapped. */
  asPage: string;
  target: CommentTarget;
  text: string;
  /** The comment it answers (sent to the server). */
  parentId?: string;
  /** The thread it shows under. */
  rootId?: string;
  author: { id: string; name: string; avatar: string };
  createdAt: number;
  attempts: number;
}

const STORE = 'echat_comment_outbox';
export const targetKey = (target: CommentTarget) => target.kind === 'post' ? `post:${target.postId}` : `place:${target.place}:${target.placeId}:${target.postId}`;
/** The id the saved comment has on the server. */
export const serverCommentId = (item: Pick<QueuedComment, 'id' | 'target'>) => `${item.target.kind === 'post' ? 'comment_' : 'pc_'}${item.id.toLowerCase().replace(/-/g, '')}`;

function load(): QueuedComment[] {
  try { const raw = localStorage.getItem(STORE); const list = raw ? JSON.parse(raw) : []; return Array.isArray(list) ? list : []; } catch { return []; }
}
let queue: QueuedComment[] = load();
const save = () => { try { localStorage.setItem(STORE, JSON.stringify(queue)); } catch { /* private mode: kept for this visit */ } };

type Saved = (item: QueuedComment, result: unknown) => void;
type Refused = (item: QueuedComment, error: unknown) => void;
const listeners = new Set<() => void>();
const savedListeners = new Set<Saved>();
const refusedListeners = new Set<Refused>();
const changed = () => { save(); listeners.forEach(fn => fn()); };

const running = new Set<string>();
const timers = new Map<string, number>();
const backoff = (attempts: number) => Math.min(5 * 60_000, 2000 * 2 ** Math.min(attempts, 8)) * (0.8 + Math.random() * 0.4);
const isTemporary = (error: unknown) => {
  const status = (error as { status?: number } | null)?.status;
  return typeof status !== 'number' || status >= 500 || status === 401 || status === 408 || status === 425 || status === 429;
};

async function send(item: QueuedComment): Promise<unknown> {
  const target = item.target;
  if (target.kind === 'post') return api.commentPost(target.postId, item.text, undefined, item.parentId, item.id, item.asPage);
  return api.addPlaceComment(target.place, target.placeId, target.postId, item.text, item.parentId, item.id, item.asPage);
}

async function run(item: QueuedComment) {
  if (running.has(item.id)) return;
  running.add(item.id);
  window.clearTimeout(timers.get(item.id));
  try {
    const locks = (navigator as Navigator & { locks?: LockManager }).locks;
    const work = async () => {
      if (!queue.some(entry => entry.id === item.id)) return; // finished (here or in another tab)
      try {
        const result = await send(item);
        queue = queue.filter(entry => entry.id !== item.id);
        changed();
        savedListeners.forEach(fn => fn(item, result));
      } catch (error) {
        if ((error as { code?: string } | null)?.code === 'deleted') { queue = queue.filter(entry => entry.id !== item.id); changed(); return; }
        if (!isTemporary(error)) {
          console.warn('[Echat comment] not accepted', error);
          queue = queue.filter(entry => entry.id !== item.id);
          changed();
          refusedListeners.forEach(fn => fn(item, error));
          return;
        }
        item.attempts += 1;
        changed();
        if (navigator.onLine !== false) timers.set(item.id, window.setTimeout(() => void run(item), backoff(item.attempts)));
      }
    };
    if (locks?.request) await locks.request(`echat-comment:${item.id}`, { ifAvailable: true }, async lock => { if (lock) await work(); else timers.set(item.id, window.setTimeout(() => void run(item), backoff(item.attempts))); });
    else await work();
  } finally {
    running.delete(item.id);
  }
}

/** Send a comment: it shows at once and is saved in the background, once. Returns its id. */
export function queueComment(input: Omit<QueuedComment, 'id' | 'createdAt' | 'attempts' | 'asPage'>): QueuedComment {
  let asPage = '';
  try { asPage = localStorage.getItem('echat_active_page') || ''; } catch { /* storage blocked */ }
  const item: QueuedComment = { ...input, id: newPostId(), asPage, createdAt: Date.now(), attempts: 0 };
  if (!currentUser) currentUser = input.userId;
  queue = [...queue, item];
  changed();
  void run(item);
  return item;
}

/** Comments waiting to be saved under this post (mine, on this phone). */
export function usePendingComments(target: CommentTarget, userId: string): QueuedComment[] {
  const key = targetKey(target);
  const pick = () => queue.filter(item => item.userId === userId && targetKey(item.target) === key);
  const [list, setList] = useState(pick);
  useEffect(() => {
    const update = () => setList(pick());
    update();
    listeners.add(update);
    return () => { listeners.delete(update); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, userId]);
  return list;
}

/** Saved / refused callbacks (the post card shows the saved comment, or gives the words back). */
export function onCommentSaved(fn: Saved): () => void { savedListeners.add(fn); return () => { savedListeners.delete(fn); }; }
export function onCommentRefused(fn: Refused): () => void { refusedListeners.add(fn); return () => { refusedListeners.delete(fn); }; }

/** After login / a refresh: carry on with this person's comments that were not saved yet. */
let currentUser = '';
export function resumeComments(userId: string) {
  if (!userId) return;
  currentUser = userId;
  queue.filter(item => item.userId === userId).forEach(item => void run(item));
}

if (typeof window !== 'undefined') {
  // Only the logged-in person's comments (a comment is always sent as the person who wrote it).
  const wake = () => queue.filter(item => item.userId === currentUser).forEach(item => void run(item));
  window.addEventListener('online', wake);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && navigator.onLine !== false) wake(); });
  window.addEventListener('storage', event => { if (event.key === STORE) { queue = load(); listeners.forEach(fn => fn()); } });
}
