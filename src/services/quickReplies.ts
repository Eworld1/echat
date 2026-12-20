/**
 * Echat Chat Quick Replies (server/quickReplies.ts): saved on the account, so they come to every phone
 * and computer the person logs in on.
 *
 * - A copy is kept on this phone (per account), so replies can be used offline.
 * - Changes made offline wait in a small queue and are sent when the connection is back. Each reply has
 *   its own id from this phone, so sending a change twice never makes a second copy.
 * - Changes from the person's other devices arrive live ("quick_replies_changed") and the list reloads.
 * - Logging out removes this account's copy from the phone.
 */
import { useEffect, useState } from 'react';
import { apiUrl } from './apiBase';
import { privateHeaders, readResponse } from './api';

export interface QuickReply { id: string; shortcut: string; message: string; updatedAt: number }
type Op = { kind: 'put'; id: string; shortcut: string; message: string } | { kind: 'delete'; id: string };
interface Saved { items: QuickReply[]; ops: Op[]; loaded: boolean }

export const QUICK_MAX_MESSAGE = 1000;
export const QUICK_REPLIES_EVENT = 'echat:quick-replies-changed';
const keyFor = (uid: string) => `echat_quick_replies_${uid}`;
const memory = new Map<string, Saved>();
const listeners = new Set<() => void>();
let lastError = '';

function read(uid: string): Saved {
  const cached = memory.get(uid);
  if (cached) return cached;
  let saved: Saved = { items: [], ops: [], loaded: false };
  try { const raw = localStorage.getItem(keyFor(uid)); if (raw) saved = { ...saved, ...JSON.parse(raw) }; } catch { /* storage blocked */ }
  memory.set(uid, saved);
  return saved;
}
function write(uid: string, saved: Saved) {
  memory.set(uid, saved);
  try { localStorage.setItem(keyFor(uid), JSON.stringify(saved)); } catch { /* storage full or blocked: memory copy still works */ }
  listeners.forEach(listener => listener());
}
const sorted = (items: QuickReply[]) => [...items].sort((a, b) => a.shortcut.localeCompare(b.shortcut));

/** "/Price" -> "/price" (adds the slash). '' when it can't be a shortcut. */
export function cleanShortcut(raw: string): string {
  const trimmed = raw.trim().toLowerCase();
  const value = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
  return /^\/[a-z0-9_-]{1,30}$/.test(value) ? value : '';
}
export const newQuickReplyId = () => `qr_${crypto.randomUUID().replace(/-/g, '').slice(0, 24)}`;

/** {{name}} -> the other person's first name ("there" when there is no one person, e.g. a group). */
export function fillPlaceholders(message: string, recipientName?: string | null): string {
  const first = (recipientName || '').trim().split(/\s+/)[0] || 'there';
  return message.replace(/\{\{\s*name\s*\}\}/gi, first);
}

/** Typed "/pri" at the start of an empty box (no spaces, not a link): the matching shortcuts. null = not a shortcut search. */
export function slashQuery(text: string): string | null {
  if (!/^\/[a-z0-9_-]{0,30}$/i.test(text)) return null;
  return text.toLowerCase();
}
export const matchShortcuts = (items: QuickReply[], query: string) => items.filter(item => item.shortcut.startsWith(query)).slice(0, 8);

async function call<T>(path: string, method: 'GET' | 'PUT' | 'DELETE', body?: Record<string, unknown>): Promise<T> {
  const res = await fetch(apiUrl(path), { method, headers: await privateHeaders(), cache: 'no-store', ...(body ? { body: JSON.stringify(body) } : {}) });
  return readResponse<T>(res, 'Quick replies are not available right now.');
}
const isNetworkError = (error: unknown) => !navigator.onLine || error instanceof TypeError || /failed to fetch|network/i.test(String((error as Error)?.message || ''));

const syncing = new Map<string, Promise<void>>();
/** Asked to sync again while a sync was running (a change made meanwhile): run once more after it. */
const again = new Set<string>();
/** Send waiting changes, then load the list from the account. Safe to call any time. */
export function syncQuickReplies(uid: string): Promise<void> {
  if (!uid) return Promise.resolve();
  const running = syncing.get(uid);
  if (running) { again.add(uid); return running; }
  let offline = false;
  const run = (async () => {
    if (!navigator.onLine) { offline = true; return; }
    let saved = read(uid);
    while (saved.ops.length) {
      const op = saved.ops[0];
      try {
        if (op.kind === 'put') await call(`/api/me/quick-replies/${encodeURIComponent(op.id)}`, 'PUT', { shortcut: op.shortcut, message: op.message });
        else await call(`/api/me/quick-replies/${encodeURIComponent(op.id)}`, 'DELETE');
      } catch (error) {
        if (isNetworkError(error)) { offline = true; return; } // still offline: try again later
        // The account refused it (e.g. that shortcut is now used on another phone): drop it and say so.
        lastError = (error as Error).message || 'A quick reply could not be saved.';
      }
      saved = read(uid);
      write(uid, { ...saved, ops: saved.ops.slice(1) });
      saved = read(uid);
    }
    try {
      const data = await call<{ items: QuickReply[] }>('/api/me/quick-replies', 'GET');
      const now = read(uid);
      if (!now.ops.length) write(uid, { items: sorted(data.items), ops: [], loaded: true });
    } catch { /* offline or server busy: keep the saved copy */ }
  })().finally(() => {
    syncing.delete(uid);
    const more = again.delete(uid);
    if (!offline && (more || read(uid).ops.length)) void syncQuickReplies(uid);
  });
  syncing.set(uid, run);
  return run;
}

/** Save (add or change) one reply: shown at once, sent now or when back online. */
export function saveQuickReply(uid: string, reply: { id?: string; shortcut: string; message: string }): { error?: string; item?: QuickReply } {
  const shortcut = cleanShortcut(reply.shortcut);
  const message = reply.message.trim();
  if (!shortcut) return { error: 'Shortcut: a / then up to 30 letters, numbers, - or _ (for example /price).' };
  if (!message) return { error: 'Write the message.' };
  if (message.length > QUICK_MAX_MESSAGE) return { error: `The message can be up to ${QUICK_MAX_MESSAGE} characters.` };
  const saved = read(uid);
  const id = reply.id || newQuickReplyId();
  if (saved.items.some(item => item.shortcut === shortcut && item.id !== id)) return { error: `You already have ${shortcut}. Choose another shortcut.` };
  const item: QuickReply = { id, shortcut, message, updatedAt: Date.now() };
  const items = saved.items.some(existing => existing.id === id) ? saved.items.map(existing => (existing.id === id ? item : existing)) : [...saved.items, item];
  // Only the newest change to the same reply needs sending.
  write(uid, { ...saved, items: sorted(items), ops: [...saved.ops.filter(op => op.id !== id), { kind: 'put', id, shortcut, message }] });
  void syncQuickReplies(uid);
  return { item };
}
export function deleteQuickReply(uid: string, id: string) {
  const saved = read(uid);
  write(uid, { ...saved, items: saved.items.filter(item => item.id !== id), ops: [...saved.ops.filter(op => op.id !== id), { kind: 'delete', id }] });
  void syncQuickReplies(uid);
}
/** A change sent from another phone was refused by the account (shown once in Settings). */
export function takeQuickReplyError(): string { const error = lastError; lastError = ''; return error; }
/** Logging out: this account's replies leave the phone. */
export function forgetQuickReplies(uid: string) {
  memory.delete(uid);
  try { localStorage.removeItem(keyFor(uid)); } catch { /* blocked */ }
}

/** The list for this account (saved copy at once, then the account's). pending = changes waiting to be sent. */
export function useQuickReplies(uid?: string | null): { items: QuickReply[]; loaded: boolean; pending: number } {
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!uid) return;
    const listener = () => setTick(value => value + 1);
    listeners.add(listener);
    void syncQuickReplies(uid);
    const again = () => void syncQuickReplies(uid);
    window.addEventListener('online', again);
    window.addEventListener(QUICK_REPLIES_EVENT, again);
    return () => { listeners.delete(listener); window.removeEventListener('online', again); window.removeEventListener(QUICK_REPLIES_EVENT, again); };
  }, [uid]);
  if (!uid) return { items: [], loaded: false, pending: 0 };
  const saved = read(uid);
  return { items: saved.items, loaded: saved.loaded, pending: saved.ops.length };
}
