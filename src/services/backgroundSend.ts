/**
 * Background sending (Stage A): on Android Chrome (and the Echat Android app), waiting chat messages are sent
 * by the service worker when the internet comes back, even with Echat closed (public/bg-send.js, tag
 * "echat-outbox"). Here the app asks for that, and leaves the worker what it needs to send as this person:
 * the server address, the account id, this phone's device id, and the current sign-in token, which Firebase
 * makes expire within an hour. No password and no long-lived key is ever copied: when the token has expired
 * the worker sends nothing and the app sends when it opens. Only for people who chose "remember me" (whose
 * sign-in stays on the phone anyway). Logout removes it.
 * Browsers without Background Sync (iPhone Safari, Firefox): nothing happens; the app sends when it opens.
 */
import { auth } from './firebase';
import { LEGACY_API_URL } from './apiBase';
import { deviceId } from './api';
import { CLOUDINARY_CLOUD_NAME, CLOUDINARY_UPLOAD_PRESET } from './upload';
import { noteIssue } from './diag';

const TAG = 'echat-outbox';
const DB = 'echat-bg';
const STORE = 'meta';

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB, 1);
    request.onupgradeneeded = () => { if (!request.result.objectStoreNames.contains(STORE)) request.result.createObjectStore(STORE, { keyPath: 'id' }); };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
async function putRow(id: string, value: Record<string, unknown> | null): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    if (value) tx.objectStore(STORE).put({ id, ...value }); else tx.objectStore(STORE).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  db.close();
}
const put = (value: Record<string, unknown> | null) => putRow('send', value);
async function getRow(id: string): Promise<Record<string, unknown> | null> {
  const db = await openDb();
  try {
    return await new Promise((resolve, reject) => {
      const request = db.transaction(STORE, 'readonly').objectStore(STORE).get(id);
      request.onsuccess = () => resolve((request.result as Record<string, unknown>) || null);
      request.onerror = () => reject(request.error);
    });
  } finally { db.close(); }
}
/** What happened when the app asked for a background send (no personal data: times and a reason word). */
const noteAsk = (result: string) => putRow('ask', { at: Date.now(), online: navigator.onLine !== false, result }).catch(() => {});

const supported = () => typeof window !== 'undefined' && 'serviceWorker' in navigator && 'SyncManager' in window && typeof indexedDB !== 'undefined';

/** Ask the phone to send this account's waiting messages when the internet is back, even with Echat closed. */
export async function requestBackgroundSend(uid: string): Promise<void> {
  if (!uid) return;
  if (!supported()) { if (typeof indexedDB !== 'undefined') void noteAsk('not-supported'); return; }
  try {
    const registration = await navigator.serviceWorker.getRegistration();
    const sync = (registration as (ServiceWorkerRegistration & { sync?: { register: (tag: string) => Promise<void> } }) | undefined)?.sync;
    if (!sync) { void noteAsk(registration ? 'no-sync' : 'no-worker'); return; }
    // Signed in without "remember me": the sign-in ends with the browser session, so nothing is left behind.
    const remembered = Object.keys(localStorage).some(key => key.startsWith('firebase:authUser:'));
    const user = auth.currentUser;
    if (!remembered || !user || user.uid !== uid) { void noteAsk(!remembered ? 'not-remembered' : 'signed-out'); return; }
    let result = await user.getIdTokenResult();
    // Less than half an hour left and still online: a fresh one, so the phone has up to an hour to send.
    if (navigator.onLine !== false && (Date.parse(result.expirationTime) || 0) - Date.now() < 30 * 60_000) result = await user.getIdTokenResult(true).catch(() => result);
    await put({
      uid,
      apiUrl: LEGACY_API_URL || window.location.origin,
      deviceId: deviceId(),
      token: result.token,
      // Stage B: where background uploads go (public settings, the same the app uses). Upload folder per kind.
      uploadUrl: `https://api.cloudinary.com/v1_1/${encodeURIComponent(CLOUDINARY_CLOUD_NAME)}/auto/upload`,
      uploadPreset: CLOUDINARY_UPLOAD_PRESET,
      tokenExpires: Date.parse(result.expirationTime) || Date.now() + 30 * 60_000,
      app: /^\/(chat|messenger)(\/|$)/.test(window.location.pathname) ? 'chat' : 'main',
      at: Date.now()
    });
    await sync.register(TAG);
    void noteAsk('asked');
  } catch (error) {
    // Not available here (e.g. background sync turned off for this site): the app sends when it opens.
    void noteAsk(`error-${(error as { name?: string })?.name || 'unknown'}`);
  }
}

let reported = false;
/**
 * Once per app start, with waiting messages: one developer-log line saying what happened in the background since
 * Echat was asked to send them (asked or why not, and each time the phone woke the sender and how far it got).
 * Counts and times only. This tells "the phone never woke it" apart from "it woke but could not reach the server".
 */
export async function reportBackgroundSend(): Promise<void> {
  if (reported || typeof indexedDB === 'undefined') return;
  reported = true;
  try {
    const ask = await getRow('ask');
    const last = await getRow('reported');
    if (!ask || typeof ask.at !== 'number' || (typeof last?.at === 'number' && last.at >= ask.at)) return;
    const runs = ((await getRow('runs'))?.list as Array<Record<string, unknown>> | undefined || []).filter(run => typeof run.at === 'number' && (run.at as number) >= (ask.at as number) - 60_000);
    const ago = (at: number) => `${Math.max(0, Math.round((Date.now() - at) / 60_000))}m ago`;
    const woke = runs.length
      ? runs.slice(-3).map(run => `${ago(run.at as number)} ${String(run.step || '?')}${run.tries ? ` t${run.tries}` : ''}${typeof run.sent === 'number' ? ` sent${run.sent}` : ''}`).join('; ')
      : 'never';
    noteIssue({
      feature: 'bg-send', op: 'report', outcome: runs.some(run => typeof run.sent === 'number' && (run.sent as number) > 0) ? 'recovered' : 'queued', attempts: runs.length,
      detail: `asked ${ago(ask.at)} ${ask.online ? 'online' : 'offline'}: ${String(ask.result || '?')}; woke ${runs.length}x: ${woke}`
    });
    await putRow('reported', { at: Date.now() });
  } catch { /* never matters */ }
}

/** Logout: the worker must never send for this account any more. */
export async function forgetBackgroundSend(): Promise<void> {
  if (typeof indexedDB === 'undefined') return;
  try { await put(null); } catch { /* nothing kept */ }
}
