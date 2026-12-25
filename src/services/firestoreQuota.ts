import { useEffect, useState } from 'react';
import type { Unsubscribe } from 'firebase/firestore';

/**
 * Firestore free tier: a daily read limit, reset around midnight US Pacific time. When it runs out,
 * every read fails with "resource-exhausted" until the reset. Firestore closes a failed listener for
 * good, so the parts of Home that come from Firestore (stories, reels, profile-picture posts) would
 * stay empty. This module:
 *  - remembers on the phone that the limit was reached (until the reset), so Home can say so plainly
 *    instead of looking empty, and skip optional reads meanwhile;
 *  - restarts a listener later, never in a loop: after the reset (+ a few random minutes so phones
 *    don't all come back at once), then 15 min, 30 min, 1 h … with jitter, only while the app is open.
 * Posts in the main feed come from the Echat server, not from here, so they keep loading.
 */
const KEY = 'echat_firestore_quota_until';
export const FIRESTORE_QUOTA_EVENT = 'echat:firestore-quota';
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

export function isQuotaError(error: unknown): boolean {
  const code = String((error as { code?: unknown })?.code || '');
  if (code === 'resource-exhausted' || code === '8') return true;
  return /resource-exhausted|RESOURCE_EXHAUSTED|Quota limit exceeded|quota exceeded/i.test(error instanceof Error ? error.message : String(error || ''));
}

function pacificOffsetMinutes(at: number): number {
  try {
    const name = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', timeZoneName: 'shortOffset' })
      .formatToParts(new Date(at)).find(part => part.type === 'timeZoneName')?.value || '';
    const match = name.match(/GMT([+-])(\d{1,2})(?::(\d{2}))?/);
    if (match) return (match[1] === '-' ? -1 : 1) * (Number(match[2]) * 60 + Number(match[3] || 0));
  } catch { /* no time-zone data */ }
  return -480;
}

/** Next midnight US Pacific time (daily quota reset) as a timestamp. */
export function nextQuotaReset(now = Date.now()): number {
  const offset = pacificOffsetMinutes(now) * MINUTE;
  const localMidnight = Math.floor((now + offset) / DAY) * DAY + DAY;
  return localMidnight - pacificOffsetMinutes(localMidnight - offset) * MINUTE;
}

function readUntil(): number {
  try { return Number(localStorage.getItem(KEY)) || 0; } catch { return 0; }
}

/** True while this phone knows the daily limit is used up. */
export function firestoreQuotaPaused(now = Date.now()): boolean {
  return readUntil() > now;
}

/** Firestore refused with resource-exhausted: remember it until the reset. */
export function reportFirestoreQuota(now = Date.now()): number {
  const until = Math.max(readUntil(), nextQuotaReset(now) + 2 * MINUTE + Math.round(Math.random() * 13 * MINUTE));
  try { localStorage.setItem(KEY, String(until)); } catch { /* private mode */ }
  window.dispatchEvent(new CustomEvent(FIRESTORE_QUOTA_EVENT));
  return until;
}

/** A Firestore read worked again: clear the notice. */
export function reportFirestoreOk(): void {
  if (!readUntil()) return;
  try { localStorage.removeItem(KEY); } catch { /* private mode */ }
  window.dispatchEvent(new CustomEvent(FIRESTORE_QUOTA_EVENT));
}

/** React: is the daily limit used up right now (updates when it changes). */
export function useFirestoreQuotaPaused(): boolean {
  const [paused, setPaused] = useState(() => firestoreQuotaPaused());
  useEffect(() => {
    const update = () => setPaused(firestoreQuotaPaused());
    window.addEventListener(FIRESTORE_QUOTA_EVENT, update);
    // Past the reset time: the notice goes by itself.
    const timer = window.setInterval(update, 5 * MINUTE);
    return () => { window.removeEventListener(FIRESTORE_QUOTA_EVENT, update); window.clearInterval(timer); };
  }, []);
  return paused;
}

/**
 * Keeps a Firestore listener going through quota errors without retry storms.
 * `start(onFail, onLive)` subscribes and returns its unsubscribe; it calls onFail(error) when the listener
 * dies and onLive() when a snapshot came from the server (not the phone's cache).
 * Quota error: wait for the reset (then back off exponentially); other errors: the caller handles them.
 * While this phone already knows the limit is used up, the listener isn't even started until the reset
 * (the phone's cached copy, if any, is shown by the caller meanwhile).
 * Returns an unsubscribe that also cancels any pending restart.
 */
export function keepListening(start: (onFail: (error: unknown) => void, onLive: () => void) => Unsubscribe): Unsubscribe {
  let stop: Unsubscribe = () => {};
  let timer: number | null = null;
  let failures = 0;
  let closed = false;
  const later = (ms: number) => { timer = window.setTimeout(run, Math.max(ms, MINUTE)); };
  function run() {
    timer = null;
    if (closed) return;
    // Phone in the background: start again when the app is looked at, not before.
    if (typeof document !== 'undefined' && document.hidden) { document.addEventListener('visibilitychange', run, { once: true }); return; }
    if (failures === 0 && firestoreQuotaPaused()) { failures = 1; later(readUntil() - Date.now()); return; }
    stop = start(error => {
      if (closed || !isQuotaError(error)) return;
      stop();
      const until = reportFirestoreQuota();
      later(failures === 0 ? until - Date.now() : Math.min(15 * MINUTE * 2 ** (failures - 1), 6 * 60 * MINUTE) + Math.round(Math.random() * 5 * MINUTE));
      failures += 1;
    }, () => {
      if (failures) { failures = 0; }
      reportFirestoreOk();
    });
  }
  run();
  return () => {
    closed = true;
    stop();
    if (timer !== null) window.clearTimeout(timer);
    document.removeEventListener('visibilitychange', run);
  };
}
