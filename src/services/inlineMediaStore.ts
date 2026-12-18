/**
 * Voice notes and camera photos sent inside chat messages ("[VOICE]data:…", "[IMAGE]data:…") are too big
 * for the quick chat cache (localStorage), which keeps only a placeholder. Their real data is kept here
 * (IndexedDB, room for many megabytes), by message id, so after a refresh they play / show instantly
 * instead of waiting for the server.
 */
const DB_NAME = 'echat-chat-media';
const STORE = 'inline';
const MAX_ITEMS = 300;

let dbPromise: Promise<IDBDatabase> | null = null;
function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') { reject(new Error('no IndexedDB')); return; }
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      const store = request.result.createObjectStore(STORE, { keyPath: 'id' });
      store.createIndex('at', 'at');
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  dbPromise.catch(() => { dbPromise = null; });
  return dbPromise;
}

const memory = new Map<string, string>();
const saved = new Set<string>();

/** Keep a message's inline voice / photo (fire and forget; never throws). */
export function keepInlineMedia(id: string, text: string): void {
  if (!id || !text || saved.has(id)) return;
  saved.add(id);
  memory.set(id, text);
  void openDb().then(db => {
    const tx = db.transaction(STORE, 'readwrite');
    const store = tx.objectStore(STORE);
    store.put({ id, text, at: Date.now() });
    // Keep the newest MAX_ITEMS only.
    const count = store.count();
    count.onsuccess = () => {
      let extra = count.result - MAX_ITEMS;
      if (extra <= 0) return;
      store.index('at').openCursor().onsuccess = event => {
        const cursor = (event.target as IDBRequest<IDBCursorWithValue | null>).result;
        if (!cursor || extra <= 0) return;
        cursor.delete();
        extra -= 1;
        cursor.continue();
      };
    };
  }).catch(() => { saved.delete(id); });
}

/** The full "[VOICE]data:…" / "[IMAGE]data:…" text of a message, or null if this phone doesn't have it. */
export async function readInlineMedia(id: string): Promise<string | null> {
  const hit = memory.get(id);
  if (hit) return hit;
  try {
    const db = await openDb();
    return await new Promise<string | null>(resolve => {
      const request = db.transaction(STORE, 'readonly').objectStore(STORE).get(id);
      request.onsuccess = () => {
        const text = (request.result as { text?: string } | undefined)?.text || null;
        if (text) { memory.set(id, text); saved.add(id); }
        resolve(text);
      };
      request.onerror = () => resolve(null);
    });
  } catch { return null; }
}

/** Logout: saved voice notes / camera photos leave this phone. */
export async function clearInlineMedia(): Promise<void> {
  memory.clear();
  saved.clear();
  try {
    const db = await openDb();
    await new Promise<void>(resolve => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    });
  } catch { /* ignore */ }
}
