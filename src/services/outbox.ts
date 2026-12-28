import { useSyncExternalStore } from 'react';
import { api, invalidateApiReadCache, type DirectMessage } from './api';
import { outboxAll, outboxDelete, outboxGet, outboxPut } from './offlineDb';
import { readyToSend } from './voiceSend';
import type { ContactDraft, EventDraft, LocationDraft, PollDraft } from './chatCards';
import { friendlyError } from './friendlyError';
import { categoryOf, noteIssue } from './diag';
import { forgetBackgroundSend, reportBackgroundSend, requestBackgroundSend } from './backgroundSend';

/**
 * Offline message queue (WhatsApp style). A message written with no internet, or whose send was cut off,
 * waits here (saved on the phone, per account) and is sent as soon as Echat is open and online again:
 *   pending  waiting for internet
 *   sending  on its way now
 *   failed   the server refused it (blocked, not accepting messages…): the reason, Retry / Delete
 * Network trouble or a busy server never makes a message "failed": it keeps waiting and tries again by
 * itself (sooner at first, then every 5 minutes at most, and at once when the internet comes back).
 * A long voice note is uploaded just before it is sent ("[VOICE]<link>"); the link is kept, so a retry
 * never uploads it again.
 * Every message has its own clientId, so a send that is repeated (lost answer, two tabs, a retry) is saved
 * once by the server (POST /api/dm/:userId). Messages to the same person go in the order they were written.
 * Sending happens while Echat is open (foreground); phones don't reliably let websites send in the background.
 */
export type OutboxState = 'pending' | 'sending' | 'failed';
/** Echat Chat cards wait in the same queue (a shared location, a poll, a contact or an event). */
export type QueuedCard = { location: LocationDraft } | { poll: PollDraft } | { contact: ContactDraft } | { event: EventDraft };
export interface OutboxItem {
  id: string;
  uid: string;
  partnerId: string;
  partnerName: string;
  text: string;
  /** A card instead of text (text is then ''). Sent with this item's id, so it is saved once. */
  card?: QueuedCard;
  /** What the waiting bubble says for a card (e.g. the shared contact's name, which the card itself only has as an id). */
  preview?: string;
  /** An event's photo picked with no connection: kept here and uploaded just before the event is sent. */
  cardPhoto?: Blob;
  /** The photo was already shrunk when it was queued (the background worker can't shrink photos). */
  cardPhotoPrepared?: boolean;
  /** A change to an event already sent (instead of a new message): saved when the connection is back. */
  edit?: { messageId: string; event: EventDraft };
  replyToId?: string;
  replyTo?: DirectMessage['replyTo'];
  createdAt: number;
  state: OutboxState;
  tries: number;
  /** Why it failed (shown in the queue). */
  error?: string;
  /** Refused by the server: only a person's Retry tries again. */
  refused?: boolean;
  /** Not before this time (after a network failure). */
  nextTryAt?: number;
  /** The phone couldn't save it (private mode / storage full): lost if the app closes. */
  notSaved?: boolean;
}

/** Quick tries first (2 s, 4 s, 8 s…), then one try every 5 minutes at most while Echat is open. */
const MAX_WAIT_MS = 5 * 60_000;
let items: OutboxItem[] = [];
let snapshot: OutboxItem[] = [];
let loaded: Promise<void> | null = null;
let currentUid = '';
const listeners = new Set<() => void>();
const sentListeners = new Set<(item: OutboxItem, message: DirectMessage) => void>();

const changed = () => { snapshot = [...items].sort((a, b) => a.createdAt - b.createdAt); listeners.forEach(listener => listener()); };
const isValid = (row: unknown): row is OutboxItem => {
  const item = row as OutboxItem;
  return Boolean(item && typeof item.id === 'string' && typeof item.uid === 'string' && typeof item.partnerId === 'string' && typeof item.text === 'string' && (item.text || (item.card && typeof item.card === 'object') || (item.edit && typeof item.edit.messageId === 'string')));
};

function load(): Promise<void> {
  if (!loaded) loaded = outboxAll().then(rows => {
    const known = new Set(items.map(item => item.id));
    // A message that was "sending" when the app closed goes back to waiting (the server ignores a repeat).
    for (const row of rows) if (isValid(row) && !known.has(row.id)) items.push({ ...row, state: row.state === 'sending' ? 'pending' : row.state });
    changed();
  });
  return loaded;
}

/** New id for a message (also sent to the server as its clientId). */
export const newClientId = () => (crypto.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`).replace(/[^A-Za-z0-9_-]/g, '');

/** Put a message in the queue and try to send it at once if online. */
export async function enqueueMessage(input: Omit<OutboxItem, 'state' | 'tries' | 'createdAt'> & { createdAt?: number }): Promise<OutboxItem> {
  await load();
  // An event photo waits shrunk, like every Echat photo (less data, and the background worker can upload it as is).
  if (input.cardPhoto && !input.cardPhotoPrepared) {
    try {
      const { preparePhoto } = await import('./photoUpload');
      const source = input.cardPhoto instanceof File ? input.cardPhoto : new File([input.cardPhoto], 'event-photo.jpg', { type: input.cardPhoto.type || 'image/jpeg' });
      input = { ...input, cardPhoto: await preparePhoto(source), cardPhotoPrepared: true };
    } catch { /* kept as picked: shrunk later by the app */ }
  }
  const item: OutboxItem = { ...input, createdAt: input.createdAt || Date.now(), state: 'pending', tries: 0 };
  items.push(item);
  changed();
  if (!(await outboxPut(item))) { item.notSaved = true; changed(); }
  // No internet: on Android the phone can send it when the internet is back, even with Echat closed.
  if (!online()) void requestBackgroundSend(item.uid);
  void flushOutbox();
  return item;
}

const save = (item: OutboxItem) => { changed(); void outboxPut(item); };

/** Retry one failed message now. */
export function retryMessage(id: string) {
  const item = items.find(row => row.id === id);
  if (!item || item.state === 'sending') return;
  Object.assign(item, { state: 'pending', refused: false, error: undefined, nextTryAt: undefined, tries: 0 });
  save(item);
  void flushOutbox();
}
export function retryAll(uid: string) { items.filter(item => item.uid === uid && item.state === 'failed').forEach(item => retryMessage(item.id)); }

/** Remove a message from the queue without sending it. */
export function deleteQueued(id: string) {
  const item = items.find(row => row.id === id);
  if (!item || item.state === 'sending') return;
  items = items.filter(row => row.id !== id);
  changed();
  void outboxDelete(id);
}

/** Logout: forget this account's queue in memory (offlineDb.clearAccount wipes the saved copy). */
export function forgetOutbox(uid: string) {
  void forgetBackgroundSend();
  items = items.filter(item => item.uid !== uid);
  if (currentUid === uid) currentUid = '';
  changed();
}

/** A queued message reached the server (the open chat swaps its queued bubble for the real one). */
export function onQueuedMessageSent(listener: (item: OutboxItem, message: DirectMessage) => void) {
  sentListeners.add(listener);
  return () => { sentListeners.delete(listener); };
}

const online = () => typeof navigator === 'undefined' || navigator.onLine !== false;
/** Network trouble or a busy server: try again later. Anything else the server said no to: stop. */
const isTemporary = (error: unknown) => {
  if ((error as { code?: string })?.code === 'event-cancelled') return false; // a change to a cancelled event: never
  const status = (error as { status?: number })?.status;
  return !status || status >= 500 || status === 401 || status === 408 || status === 409 || status === 429;
};

/** The same lock the background worker takes for this item (public/bg-send.js): never both at once. */
function holdItemLock(id: string): Promise<(() => void) | null> {
  const locks = typeof navigator !== 'undefined' ? (navigator as Navigator & { locks?: LockManager }).locks : undefined;
  if (!locks?.request) return Promise.resolve(() => {});
  return new Promise(resolve => {
    void locks.request(`echat-outbox:${id}`, { ifAvailable: true }, lock => {
      if (!lock) { resolve(null); return undefined; }
      return new Promise<void>(done => resolve(() => done()));
    }).catch(() => resolve(() => {}));
  });
}

let flushing = false;
let again = false;
/** Send every waiting message of the signed-in account, oldest first. Safe to call any time. */
export async function flushOutbox(): Promise<void> {
  if (flushing) { again = true; return; }
  flushing = true;
  try {
    await load();
    do {
      again = false;
      if (!currentUid || !online()) return;
      const blockedPartners = new Set<string>();
      for (const item of snapshot) {
        if (item.uid !== currentUid || !items.includes(item)) continue;
        // Keep each chat in order: a message waiting behind a failed one waits too.
        if (blockedPartners.has(item.partnerId)) continue;
        if (item.state === 'failed' || (item.nextTryAt && item.nextTryAt > Date.now())) { blockedPartners.add(item.partnerId); continue; }
        if (!online()) return;
        // The background worker (Android) may be on this one right now: same lock, try again in a few seconds.
        const release = await holdItemLock(item.id);
        if (!release) { item.nextTryAt = Date.now() + 5_000; blockedPartners.add(item.partnerId); continue; }
        // What the worker may have done meanwhile: sent it already (gone), or uploaded its file (link kept).
        const saved = await outboxGet(item.id) as OutboxItem | null | undefined;
        if (saved === null && !item.notSaved) { release(); items = items.filter(row => row.id !== item.id); changed(); continue; }
        if (saved && saved.id === item.id) { item.text = saved.text; if (saved.card) item.card = saved.card; if (saved.edit) item.edit = saved.edit; if (!saved.cardPhoto) { delete item.cardPhoto; delete item.cardPhotoPrepared; } }
        item.state = 'sending'; item.tries += 1; save(item);
        try {
          const group = item.partnerId.startsWith('grp_');
          let message: DirectMessage | null = null;
          if (item.edit) {
            // A change to an event: its photo first (if any, link kept), then the change (a repeat changes nothing).
            if (item.cardPhoto && !item.edit.event.imageUrl) {
              item.edit = { ...item.edit, event: { ...item.edit.event, imageUrl: await uploadEventPhoto(item.cardPhoto, item.cardPhotoPrepared) } };
              delete item.cardPhoto; delete item.cardPhotoPrepared;
              save(item);
            }
            const { editEvent } = await import('./chatCards');
            await editEvent(item.edit.messageId, item.edit.event);
          } else if (item.card) {
            // An event whose photo waits on this phone: the photo is uploaded first and its link kept
            // (a retry never uploads it again), then the event is sent with it.
            if (item.cardPhoto && 'event' in item.card && !item.card.event.imageUrl) {
              const imageUrl = await uploadEventPhoto(item.cardPhoto, item.cardPhotoPrepared);
              item.card = { event: { ...item.card.event, imageUrl } };
              delete item.cardPhoto; delete item.cardPhotoPrepared;
              save(item);
            }
            // A card: sent with this item's id as its clientId (a repeat finds the one already saved).
            const { sendChatCard } = await import('./chatCards');
            message = await sendChatCard<DirectMessage>({ kind: group ? 'group' : 'dm', id: item.partnerId }, item.card, { replyToId: item.replyToId, clientId: item.id });
          } else {
            // A long voice note: uploaded first, and the link kept (a retry never uploads it again).
            const text = await readyToSend(item.text);
            if (text !== item.text) { item.text = text; save(item); }
            // Group chats (grp_…) go to the group; everything else is a private chat.
            message = group
              ? await api.sendGroupMessage(item.partnerId, item.text, undefined, item.replyToId, item.id)
              : await api.sendDm(item.partnerId, item.text, undefined, item.uid, item.replyToId, item.id);
          }
          if (item.tries > 1) noteIssue({ feature: 'chat-queue', op: item.edit ? 'edit-event' : item.partnerId.startsWith('grp_') ? 'send-group' : 'send-dm', opId: item.id, attempts: item.tries, outcome: 'recovered' });
          items = items.filter(row => row.id !== item.id);
          changed();
          void outboxDelete(item.id);
          invalidateApiReadCache('dm:conversations', item.uid);
          invalidateApiReadCache(`dm:conversation:${item.partnerId}`, item.uid);
          if (message) { const sent = message; sentListeners.forEach(listener => listener(item, sent)); }
        } catch (error) {
          blockedPartners.add(item.partnerId);
          const message = error instanceof Error ? error.message : '';
          const status = (error as { status?: number })?.status;
          const op = item.partnerId.startsWith('grp_') ? 'send-group' : 'send-dm';
          if (isTemporary(error)) {
            // Waits quietly and tries again (never "failed" because of the connection or a busy server).
            Object.assign(item, { state: 'pending', error: undefined, nextTryAt: Date.now() + Math.min(MAX_WAIT_MS, 2_000 * 2 ** Math.min(item.tries, 10)) * (0.85 + Math.random() * 0.3) });
            if (item.tries === 1 || item.tries % 5 === 0) noteIssue({ feature: 'chat-queue', op, category: categoryOf(error), status, opId: item.id, attempts: item.tries, outcome: 'retrying', detail: message });
            if (item.tries === 1) void requestBackgroundSend(item.uid);
          } else {
            Object.assign(item, { state: 'failed', refused: true, error: friendlyError(error, 'Not sent.') });
            noteIssue({ feature: 'chat-queue', op, category: categoryOf(error), status, opId: item.id, attempts: item.tries, outcome: 'refused', detail: message });
          }
          save(item);
        } finally {
          release();
        }
      }
    } while (again);
  } finally {
    flushing = false;
    scheduleNext();
  }
}

let timer = 0;
function scheduleNext() {
  window.clearTimeout(timer);
  const waiting = items.filter(item => item.uid === currentUid && item.state === 'pending');
  if (!waiting.length || !currentUid) return;
  const soonest = Math.min(...waiting.map(item => item.nextTryAt || Date.now()));
  timer = window.setTimeout(() => void flushOutbox(), Math.max(1_000, Math.min(MAX_WAIT_MS, soonest - Date.now())));
}

let started = false;
/** The signed-in account changed (or the app started): send its waiting messages; never another account's. */
export function startOutbox(uid: string) {
  currentUid = uid;
  if (!started && typeof window !== 'undefined') {
    started = true;
    window.addEventListener('online', () => {
      // Back online: messages that failed only because of the connection try again by themselves
      // (messages the server refused wait for the person's Retry).
      for (const item of items) if (item.state === 'failed' && !item.refused) Object.assign(item, { state: 'pending', tries: 0, error: undefined, nextTryAt: undefined });
      changed();
      void flushOutbox();
    });
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) { void flushOutbox(); return; }
      // Leaving Echat with messages still waiting: the phone may send them later, even with Echat closed.
      if (currentUid && items.some(item => item.uid === currentUid && item.state === 'pending')) void requestBackgroundSend(currentUid);
    });
  }
  void flushOutbox();
  // With messages still waiting from before: tell developers what happened in the background meanwhile.
  void load().then(() => { if (items.some(item => item.uid === uid)) void reportBackgroundSend(); });
}

const subscribe = (listener: () => void) => { listeners.add(listener); void load(); return () => { listeners.delete(listener); }; };
const getSnapshot = () => snapshot;
/** This account's queued messages (all chats, or one chat), oldest first, live. */
export function useOutbox(uid: string | undefined, partnerId?: string): OutboxItem[] {
  const all = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  return all.filter(item => item.uid === uid && (!partnerId || item.partnerId === partnerId));
}

/** Upload a waiting event photo. A photo that can never be used (wrong type, too big) is a refusal (shown with
 * the reason, Retry / Delete), not a network problem to try again forever. */
async function uploadEventPhoto(photo: Blob, prepared = false): Promise<string> {
  const { uploadPhoto } = await import('./photoUpload');
  const file = photo instanceof File ? photo : new File([photo], 'event-photo.jpg', { type: photo.type || 'image/jpeg' });
  try { return await uploadPhoto(file, 'echat/chat', { prepared }); }
  catch (error) {
    const message = error instanceof Error ? error.message : '';
    if (/not supported|too large|could not be (read|opened)|not a photo/i.test(message)) throw Object.assign(new Error(`The event photo could not be used: ${message}`), { status: 415 });
    throw error;
  }
}

/** What a waiting card says in the queue and in its bubble (never the raw data). */
export function cardPreview(card: QueuedCard): string {
  if ('location' in card) return `Location${card.location.name ? `: ${card.location.name}` : ''}`;
  if ('poll' in card) return `Poll: ${card.poll.question}`;
  if ('contact' in card) return `Contact: ${card.contact.name || 'Contact'}`;
  return `Event: ${card.event.title}`;
}

/**
 * A change to an event already sent, with no connection (or cut off on the way): waits in the queue (with its
 * new photo, if any) and is saved when the connection returns. A repeat of the same change changes nothing.
 * `line` keeps it in its own place in the queue (one event's changes go in order).
 */
export function queueEventEdit(input: { uid: string; messageId: string; title: string; event: EventDraft; photo?: Blob }) {
  return enqueueMessage({
    id: newClientId(), uid: input.uid, partnerId: `evt_${input.messageId}`, partnerName: input.title, text: '',
    edit: { messageId: input.messageId, event: input.event }, preview: `Event change: ${input.title}`,
    ...(input.photo ? { cardPhoto: input.photo } : {})
  });
}
