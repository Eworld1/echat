/**
 * Posts waiting to be published, kept on this phone (IndexedDB) until the server has saved them, so a
 * refresh, a closed app or a dropped network never loses a post and never makes a second copy.
 * Each record keeps the post's own id (made once when Post was tapped), the words, the photos / video /
 * voice note as Blobs, and the links of the files already uploaded (a retry only uploads what is missing).
 */
export type OutboxRoute = { kind: 'home'; media: 'none' | 'image' | 'video' | 'audio'; duration?: number; small?: boolean; fields: { feeling?: string; privacy?: 'public' | 'friends' | 'only_me'; taggedUserIds?: string[] } }
  | { kind: 'group' | 'page'; targetId: string };

export interface StoredFile { name: string; type: string; blob: Blob }

export interface OutboxPost {
  /** The post's own id (a UUID). The server saves the post under it, so every retry is the same post. */
  id: string;
  userId: string;
  scope: string;
  /** Posted as this Page ('' = as myself), fixed when Post was tapped. */
  asPage: string;
  text: string;
  route: OutboxRoute;
  files: StoredFile[];
  /** Link of each file once uploaded (null = not uploaded yet). */
  urls: (string | null)[];
  /** The video after it was made smaller (kept so a retry does not do it again). */
  preparedVideo?: StoredFile;
  createdAt: number;
  attempts: number;
}

const DB = 'echat-outbox';
const STORE = 'posts';

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB, 1);
    request.onupgradeneeded = () => { if (!request.result.objectStoreNames.contains(STORE)) request.result.createObjectStore(STORE, { keyPath: 'id' }); };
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
    tx.onabort = () => { db.close(); reject(tx.error); };
  });
}

export const putOutbox = (record: OutboxPost) => run('readwrite', store => store.put(record)).then(() => undefined);
export const removeOutbox = (id: string) => run('readwrite', store => store.delete(id)).then(() => undefined);
export const getOutbox = (id: string) => run<OutboxPost | undefined>('readonly', store => store.get(id));
export async function listOutbox(userId: string): Promise<OutboxPost[]> {
  const all = await run<OutboxPost[]>('readonly', store => store.getAll());
  return (all || []).filter(item => item.userId === userId).sort((a, b) => a.createdAt - b.createdAt);
}

export const toStored = (file: File): StoredFile => ({ name: file.name, type: file.type, blob: file });
export const toFile = (stored: StoredFile) => new File([stored.blob], stored.name, { type: stored.type });

/** The id the server gives the saved post: the same UUID with the place's prefix. */
export function serverPostId(record: Pick<OutboxPost, 'id' | 'route'>): string {
  const prefix = record.route.kind === 'group' ? 'gpost_' : record.route.kind === 'page' ? 'ppost_' : 'post_';
  return `${prefix}${record.id.toLowerCase().replace(/-/g, '')}`;
}

export function newPostId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  bytes[6] = (bytes[6] & 0x0f) | 0x40; bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map(b => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
