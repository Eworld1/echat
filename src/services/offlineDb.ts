/**
 * Echat's offline storage on this phone (IndexedDB "echat-offline"):
 *   cache   saved chats (chat list + recent messages), one record per key, keys start with the account id
 *   outbox  messages written offline, waiting to be sent (one record per message, with the account id)
 * Everything is per account and wiped at logout (clearAccount). If IndexedDB is missing or broken (private
 * mode, storage full, a damaged record) every call quietly does nothing: offline saving is a bonus, never a
 * reason for the app to fail.
 */
const DB_NAME = 'echat-offline';
const VERSION = 1;
export const CACHE = 'cache';
export const OUTBOX = 'outbox';

let dbPromise: Promise<IDBDatabase> | null = null;
function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    if (typeof indexedDB === 'undefined') { reject(new Error('no IndexedDB')); return; }
    const request = indexedDB.open(DB_NAME, VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(CACHE)) db.createObjectStore(CACHE);
      if (!db.objectStoreNames.contains(OUTBOX)) db.createObjectStore(OUTBOX, { keyPath: 'id' }).createIndex('uid', 'uid');
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => { db.close(); dbPromise = null; };
      resolve(db);
    };
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('IndexedDB blocked'));
  });
  dbPromise.catch(() => { dbPromise = null; });
  return dbPromise;
}

const done = (tx: IDBTransaction) => new Promise<void>((resolve, reject) => {
  tx.oncomplete = () => resolve();
  tx.onerror = () => reject(tx.error);
  tx.onabort = () => reject(tx.error);
});

/** Every [key, value] in the cache store. */
export async function cacheEntries(): Promise<[string, unknown][]> {
  try {
    const db = await openDb();
    return await new Promise(resolve => {
      const out: [string, unknown][] = [];
      const request = db.transaction(CACHE, 'readonly').objectStore(CACHE).openCursor();
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) { resolve(out); return; }
        out.push([String(cursor.key), cursor.value]);
        cursor.continue();
      };
      request.onerror = () => resolve(out);
    });
  } catch { return []; }
}

export async function cachePut(key: string, value: unknown): Promise<void> {
  try { const db = await openDb(); const tx = db.transaction(CACHE, 'readwrite'); tx.objectStore(CACHE).put(value, key); await done(tx); } catch { /* full or blocked: the cache is optional */ }
}

export async function cacheDelete(keys: string[]): Promise<void> {
  if (!keys.length) return;
  try { const db = await openDb(); const tx = db.transaction(CACHE, 'readwrite'); for (const key of keys) tx.objectStore(CACHE).delete(key); await done(tx); } catch { /* ignore */ }
}

export async function outboxAll(): Promise<unknown[]> {
  try {
    const db = await openDb();
    return await new Promise(resolve => {
      const request = db.transaction(OUTBOX, 'readonly').objectStore(OUTBOX).getAll();
      request.onsuccess = () => resolve(Array.isArray(request.result) ? request.result : []);
      request.onerror = () => resolve([]);
    });
  } catch { return []; }
}

/** One queued message as saved on the phone now (the background worker may have changed it), null if gone, undefined if unknown. */
export async function outboxGet(id: string): Promise<unknown | null | undefined> {
  try {
    const db = await openDb();
    return await new Promise(resolve => {
      const request = db.transaction(OUTBOX, 'readonly').objectStore(OUTBOX).get(id);
      request.onsuccess = () => resolve(request.result ?? null);
      request.onerror = () => resolve(undefined);
    });
  } catch { return undefined; }
}

/** Saves a queued message. Returns false if this phone can't keep it (it then lives only until the app closes). */
export async function outboxPut(item: { id: string; uid: string }): Promise<boolean> {
  try { const db = await openDb(); const tx = db.transaction(OUTBOX, 'readwrite'); tx.objectStore(OUTBOX).put(item); await done(tx); return true; } catch { return false; }
}

export async function outboxDelete(id: string): Promise<void> {
  try { const db = await openDb(); const tx = db.transaction(OUTBOX, 'readwrite'); tx.objectStore(OUTBOX).delete(id); await done(tx); } catch { /* ignore */ }
}

/** Logout: this account's saved chats and unsent messages leave the phone. */
export async function clearAccount(uid: string): Promise<void> {
  if (!uid) return;
  try {
    const db = await openDb();
    const tx = db.transaction([CACHE, OUTBOX], 'readwrite');
    const cache = tx.objectStore(CACHE).openCursor();
    cache.onsuccess = () => {
      const cursor = cache.result;
      if (!cursor) return;
      if (String(cursor.key).startsWith(`${uid}:`)) cursor.delete();
      cursor.continue();
    };
    const outbox = tx.objectStore(OUTBOX).index('uid').openCursor(IDBKeyRange.only(uid));
    outbox.onsuccess = () => {
      const cursor = outbox.result;
      if (!cursor) return;
      cursor.delete();
      cursor.continue();
    };
    await done(tx);
  } catch { /* ignore */ }
}
