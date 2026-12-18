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

export type InlineKind = 'voice' | 'photo';
const kindOf = (text: string): InlineKind => (/^\[(VOICE|AUDIO)\]/.test(text) ? 'voice' : 'photo');

/** Settings > Storage: how many voice notes / photos this phone keeps, and their size in bytes. */
export async function inlineMediaSummary(): Promise<Record<InlineKind, { count: number; bytes: number }>> {
  const out: Record<InlineKind, { count: number; bytes: number }> = { voice: { count: 0, bytes: 0 }, photo: { count: 0, bytes: 0 } };
  try {
    const db = await openDb();
    await new Promise<void>(resolve => {
      const request = db.transaction(STORE, 'readonly').objectStore(STORE).openCursor();
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) { resolve(); return; }
        const text = String((cursor.value as { text?: string })?.text || '');
        const kind = kindOf(text);
        out[kind].count += 1;
        out[kind].bytes += text.length; // base64 text: about the bytes it takes here
        cursor.continue();
      };
      request.onerror = () => resolve();
    });
  } catch { /* nothing saved */ }
  return out;
}

/** Settings > Storage > Clear: remove the saved voice notes and/or photos (they load again from the server when opened). */
export async function clearInlineMediaKinds(kinds: InlineKind[]): Promise<void> {
  if (!kinds.length) return;
  for (const [id, text] of [...memory]) if (kinds.includes(kindOf(text))) { memory.delete(id); saved.delete(id); }
  try {
    const db = await openDb();
    await new Promise<void>(resolve => {
      const tx = db.transaction(STORE, 'readwrite');
      const request = tx.objectStore(STORE).openCursor();
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) return;
        const value = cursor.value as { id: string; text?: string };
        if (kinds.includes(kindOf(String(value?.text || '')))) { saved.delete(value.id); cursor.delete(); }
        cursor.continue();
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    });
  } catch { /* ignore */ }
}
