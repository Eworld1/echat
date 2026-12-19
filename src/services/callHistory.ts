/**
 * Call history: after each change to a call (started, answered, declined, ended, failed) the phone tells
 * the server "call X changed". The server reads the call itself and saves it (server/callHistory.ts).
 *
 * The ids wait in this phone's storage until the server has them, so a call is not lost when the network
 * drops: they are sent again when the connection is back, when the app opens, and when Calls is opened.
 * Saving the same call twice is harmless (one row per call id).
 */
import { api } from './api';

const QUEUE_KEY = 'echat_call_sync_queue';
const MAX_QUEUE = 50;
/** Server says "call history changed" (a call of mine was saved, from any of my phones or the other person's). */
export const CALL_HISTORY_EVENT = 'echat:call-history-changed';

const readQueue = (): string[] => {
  try {
    const value = JSON.parse(localStorage.getItem(QUEUE_KEY) || '[]');
    return Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string').slice(-MAX_QUEUE) : [];
  } catch { return []; }
};
const writeQueue = (ids: string[]) => {
  try { if (ids.length) localStorage.setItem(QUEUE_KEY, JSON.stringify(ids.slice(-MAX_QUEUE))); else localStorage.removeItem(QUEUE_KEY); } catch { /* storage blocked */ }
};

let timer: number | undefined;
let flushing: Promise<void> | null = null;

/** Send every waiting call id now. Ids the server could not take stay for the next try. */
export function flushCallHistory(): Promise<void> {
  if (flushing) return flushing;
  const ids = readQueue();
  if (!ids.length || (typeof navigator !== 'undefined' && navigator.onLine === false)) return Promise.resolve();
  flushing = (async () => {
    try {
      const batch = ids.slice(0, 20);
      const results = await api.syncCalls(batch);
      // Done: saved / unchanged, or nothing to save (not found, not a call of mine). Server trouble: try again.
      const finished = new Set(batch.filter(id => results[id] && results[id] !== 'error' && results[id] !== 'unavailable'));
      writeQueue(readQueue().filter(id => !finished.has(id)));
      if (finished.size && finished.size === batch.length && readQueue().length) schedule(500);
    } catch (error) {
      console.warn('Call history: will try again', error instanceof Error ? error.message : error);
    } finally {
      flushing = null;
    }
  })();
  return flushing;
}

function schedule(delay: number) {
  if (typeof window === 'undefined') return;
  window.clearTimeout(timer);
  timer = window.setTimeout(() => { void flushCallHistory(); }, delay);
}

/** A call changed: save it in call history (soon, after the phone's own write has reached Firestore). */
export function recordCall(callId: string | null | undefined): void {
  if (!callId) return;
  writeQueue([...readQueue().filter(id => id !== callId), callId]);
  schedule(1200);
}

let started = false;
/** Call once when the signed-in app starts: retries anything left from earlier. */
export function startCallHistorySync(): void {
  if (started || typeof window === 'undefined') return;
  started = true;
  window.addEventListener('online', () => schedule(1000));
  document.addEventListener('visibilitychange', () => { if (!document.hidden) schedule(1000); });
  schedule(3000);
}
