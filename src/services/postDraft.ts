/**
 * Unsaved post (text + photos) kept on this phone, so nothing is lost if the upload fails, the
 * network drops or the app closes. Photos are Blobs, so they live in IndexedDB (localStorage is too
 * small for photos); a tiny localStorage flag makes "is there a draft?" instant.
 */
export interface PostDraft { scope: string; text: string; files: File[]; savedAt: number }

const DB = 'echat-post-drafts';
const STORE = 'drafts';
const flag = (scope: string) => `echat_post_draft:${scope}`;

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
async function run<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const request = work(tx.objectStore(STORE));
    tx.oncomplete = () => { db.close(); resolve(request.result); };
    tx.onerror = () => { db.close(); reject(tx.error); };
  });
}

export async function saveDraft(scope: string, text: string, files: File[]): Promise<void> {
  if (!text.trim() && !files.length) return clearDraft(scope);
  try { localStorage.setItem(flag(scope), String(Date.now())); } catch { /* private mode */ }
  const record = { text, savedAt: Date.now(), files: files.map(file => ({ name: file.name, type: file.type, blob: file as Blob })) };
  await run('readwrite', store => store.put(record, scope)).catch(error => console.warn('[EChat draft] could not save', error));
}

export async function loadDraft(scope: string): Promise<PostDraft | null> {
  try { if (!localStorage.getItem(flag(scope))) return null; } catch { /* storage blocked: check IndexedDB anyway */ }
  try {
    const record = await run<{ text: string; savedAt: number; files: Array<{ name: string; type: string; blob: Blob }> } | undefined>('readonly', store => store.get(scope));
    if (!record) return null;
    return { scope, text: record.text || '', savedAt: record.savedAt, files: (record.files || []).map(item => new File([item.blob], item.name, { type: item.type })) };
  } catch { return null; }
}

export async function clearDraft(scope: string): Promise<void> {
  try { localStorage.removeItem(flag(scope)); } catch { /* ignore */ }
  await run('readwrite', store => store.delete(scope)).catch(() => {});
}
