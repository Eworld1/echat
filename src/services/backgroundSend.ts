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
async function put(value: Record<string, unknown> | null): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    if (value) tx.objectStore(STORE).put({ id: 'send', ...value }); else tx.objectStore(STORE).delete('send');
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  db.close();
}

const supported = () => typeof window !== 'undefined' && 'serviceWorker' in navigator && 'SyncManager' in window && typeof indexedDB !== 'undefined';

/** Ask the phone to send this account's waiting messages when the internet is back, even with Echat closed. */
export async function requestBackgroundSend(uid: string): Promise<void> {
  if (!uid || !supported()) return;
  try {
    const registration = await navigator.serviceWorker.getRegistration();
    const sync = (registration as (ServiceWorkerRegistration & { sync?: { register: (tag: string) => Promise<void> } }) | undefined)?.sync;
    if (!sync) return;
    // Signed in without "remember me": the sign-in ends with the browser session, so nothing is left behind.
    const remembered = Object.keys(localStorage).some(key => key.startsWith('firebase:authUser:'));
    const user = auth.currentUser;
    if (!remembered || !user || user.uid !== uid) return;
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
  } catch { /* not available here: the app sends when it opens */ }
}

/** Logout: the worker must never send for this account any more. */
export async function forgetBackgroundSend(): Promise<void> {
  if (typeof indexedDB === 'undefined') return;
  try { await put(null); } catch { /* nothing kept */ }
}
