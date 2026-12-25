import { shareableAvatar } from './myPrivacy';
/**
 * "[Name] updated their profile picture" feed posts, Facebook style.
 *
 * Firestore: posts/pp_{uid}_{photoHash}
 *   type: 'profile_picture_update', userId, userName, newPhotoURL, oldPhotoURL, createdAt (ms),
 *   likes: string[] (uids), comments: number   + subcollection posts/{id}/comments
 *
 * The id contains a hash of the picture itself, so uploading the same picture again never creates a
 * second post (the rules also refuse it).
 */
import {
  collection, doc, getDoc, getDocs, setDoc, updateDoc, deleteDoc, onSnapshot, query, where, orderBy, limit,
  arrayUnion, arrayRemove, increment, writeBatch, type Unsubscribe
} from 'firebase/firestore';
import { firestore } from './firebase';
import { assetUrl } from './apiBase';
import { api } from './api';

export const PROFILE_PICTURE_UPDATE = 'profile_picture_update';

export interface ProfilePhotoPost {
  id: string;
  type: typeof PROFILE_PICTURE_UPDATE;
  userId: string;
  userName: string;
  newPhotoURL: string;
  oldPhotoURL: string;
  createdAt: number;
  likes: string[];
  comments: number;
}

export interface ProfilePhotoComment {
  id: string;
  userId: string;
  userName: string;
  userAvatar: string;
  text: string;
  createdAt: number;
}

const posts = () => collection(firestore, 'posts');

function toPost(id: string, data: Record<string, unknown>): ProfilePhotoPost {
  return {
    id,
    type: PROFILE_PICTURE_UPDATE,
    userId: String(data.userId || ''),
    userName: String(data.userName || 'Echat user'),
    newPhotoURL: String(data.newPhotoURL || ''),
    oldPhotoURL: String(data.oldPhotoURL || ''),
    createdAt: Number(data.createdAt) || 0,
    likes: Array.isArray(data.likes) ? data.likes.map(String) : [],
    comments: Math.max(0, Number(data.comments) || 0)
  };
}

async function sha256Hex(data: BufferSource): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

/**
 * Fingerprint of a picture: a hash of the image bytes (so re-uploading the same photo matches even
 * though the upload URL is new), or of the URL when the image can't be downloaded.
 */
export async function photoFingerprint(url: string): Promise<string> {
  try {
    const response = await fetch(assetUrl(url), { mode: 'cors', cache: 'force-cache' });
    if (response.ok) return (await sha256Hex(await response.arrayBuffer())).slice(0, 32);
  } catch { /* fall back to the URL */ }
  // Cloudinary adds a version segment (/v1712345/) that changes on every upload of the same file.
  const normalised = url.trim().replace(/\/v\d+\//, '/').split('?')[0];
  return (await sha256Hex(new TextEncoder().encode(normalised))).slice(0, 32);
}

export const profilePhotoPostId = (uid: string, fingerprint: string) => `pp_${uid}_${fingerprint}`;

/**
 * Call when a user's profile picture changes. Creates the public feed post, unless this exact
 * picture was already posted. Returns the post, or null when nothing was created.
 */
export async function onProfilePictureChanged(user: { id: string; name: string }, newPhotoURL: string, oldPhotoURL = ''): Promise<ProfilePhotoPost | null> {
  const fresh = String(newPhotoURL || '').trim();
  if (!user?.id || !/^https:\/\//i.test(fresh) || fresh === String(oldPhotoURL || '').trim()) return null;
  const id = profilePhotoPostId(user.id, await photoFingerprint(fresh));
  const ref = doc(posts(), id);
  const existing = await getDoc(ref).catch(() => null);
  if (existing?.exists()) {
    // Same picture as an older post: bring that post back to the top, drop the others.
    await updateDoc(ref, { createdAt: Date.now(), oldPhotoURL: '' }).catch(() => {});
    await removeOldProfilePhotoPosts(user.id, id);
    return null;
  }
  const data = {
    type: PROFILE_PICTURE_UPDATE,
    userId: user.id,
    userName: String(user.name || 'Echat user').slice(0, 100),
    newPhotoURL: fresh.slice(0, 2000),
    oldPhotoURL: /^https?:\/\//i.test(oldPhotoURL || '') ? String(oldPhotoURL).slice(0, 2000) : '',
    createdAt: Date.now(),
    likes: [] as string[],
    comments: 0
  };
  await setDoc(ref, data);
  // Only the current picture stays in the feed: delete this person's older picture posts.
  await removeOldProfilePhotoPosts(user.id, id);
  return toPost(id, data);
}

/** Deletes every profile-picture post of this user except `keepId` (or except the newest). */
export async function removeOldProfilePhotoPosts(userId: string, keepId?: string): Promise<number> {
  if (!userId) return 0;
  const snapshot = await getDocs(query(posts(), where('type', '==', PROFILE_PICTURE_UPDATE), where('userId', '==', userId))).catch(() => null);
  if (!snapshot) return 0;
  const mine = snapshot.docs.map(item => toPost(item.id, item.data())).sort((a, b) => b.createdAt - a.createdAt);
  const keep = keepId || mine[0]?.id;
  const extra = mine.filter(item => item.id !== keep);
  await Promise.all(extra.map(item => deleteDoc(doc(posts(), item.id)).catch(() => {})));
  return extra.length;
}

/** One post per person: their newest picture only (older ones are hidden even before they are deleted). */
const newestPerUser = (items: ProfilePhotoPost[]) => {
  const seen = new Set<string>();
  return items.filter(item => (seen.has(item.userId) ? false : (seen.add(item.userId), true)));
};

/** Last list shown on this phone: on screen at once, and kept while Firestore can't be read. */
const CACHE_KEY = 'echat_pp_posts_v1';
export function cachedProfilePhotoPosts(): ProfilePhotoPost[] {
  try { const list = JSON.parse(localStorage.getItem(CACHE_KEY) || '[]'); return Array.isArray(list) ? list.map(item => toPost(String(item.id), item)).filter(item => item.newPhotoURL) : []; }
  catch { return []; }
}

/**
 * Newest profile-picture posts, live. `onFail` gets errors other than a missing index (e.g. the daily
 * read limit); `onLive` is told when a list came from the server rather than the phone's cache.
 * A failed listener is not restarted here (see services/firestoreQuota keepListening).
 */
export function listenProfilePhotoPosts(onChange: (items: ProfilePhotoPost[]) => void, max = 20, onFail?: (error: unknown) => void, onLive?: () => void): Unsubscribe {
  const map = (docs: { id: string; data: () => Record<string, unknown> }[]) =>
    newestPerUser(docs.map(item => toPost(item.id, item.data())).filter(item => item.newPhotoURL).sort((a, b) => b.createdAt - a.createdAt));
  const deliver = (items: ProfilePhotoPost[], fromCache: boolean) => {
    onChange(items);
    if (fromCache) return;
    onLive?.();
    try { localStorage.setItem(CACHE_KEY, JSON.stringify(items)); } catch { /* storage full */ }
  };
  let fallback: Unsubscribe | null = null;
  const primary = onSnapshot(
    query(posts(), where('type', '==', PROFILE_PICTURE_UPDATE), orderBy('createdAt', 'desc'), limit(max)),
    snapshot => deliver(map(snapshot.docs), snapshot.metadata.fromCache),
    error => {
      // Only a missing composite index gets the unordered copy of the query. Anything else (daily read
      // limit, offline) would fail the same way: no second query, the caller decides when to try again.
      if (!/index|failed-precondition/i.test(`${(error as { code?: string }).code} ${error.message}`)) { onFail?.(error); return; }
      console.warn('Profile photo posts: falling back to unordered query.', error);
      fallback = onSnapshot(query(posts(), where('type', '==', PROFILE_PICTURE_UPDATE), limit(60)), snapshot => deliver(map(snapshot.docs).slice(0, max), snapshot.metadata.fromCache), fallbackError => onFail?.(fallbackError));
    }
  );
  return () => { primary(); fallback?.(); };
}

export function listenProfilePhotoPost(id: string, onChange: (item: ProfilePhotoPost | null) => void): Unsubscribe {
  return onSnapshot(doc(posts(), id), snapshot => onChange(snapshot.exists() ? toPost(snapshot.id, snapshot.data()) : null), () => onChange(null));
}

/** The post for the picture a user has now (used by the full-screen viewer for Like / Comment). */
export async function findProfilePhotoPostId(userId: string, photoURL: string): Promise<string | null> {
  if (!userId || !/^https:\/\//i.test(photoURL || '')) return null;
  const id = profilePhotoPostId(userId, await photoFingerprint(photoURL));
  const snapshot = await getDoc(doc(posts(), id)).catch(() => null);
  return snapshot?.exists() ? id : null;
}

export async function setProfilePhotoLike(postId: string, uid: string, liked: boolean): Promise<void> {
  await updateDoc(doc(posts(), postId), { likes: liked ? arrayUnion(uid) : arrayRemove(uid) });
  if (liked) void api.notifyActivity('photo_like', postId);
}

export function listenProfilePhotoComments(postId: string, onChange: (items: ProfilePhotoComment[]) => void): Unsubscribe {
  return onSnapshot(
    query(collection(firestore, 'posts', postId, 'comments'), orderBy('createdAt', 'asc'), limit(200)),
    snapshot => onChange(snapshot.docs.map(item => ({ id: item.id, ...(item.data() as Omit<ProfilePhotoComment, 'id'>) }))),
    () => onChange([])
  );
}

export async function addProfilePhotoComment(postId: string, user: { id: string; name: string; avatar?: string }, text: string): Promise<void> {
  const clean = text.trim().slice(0, 1000);
  if (!clean) return;
  const batch = writeBatch(firestore);
  batch.set(doc(collection(firestore, 'posts', postId, 'comments')), {
    userId: user.id,
    userName: String(user.name || 'Echat user').slice(0, 100),
    userAvatar: /^https?:\/\//i.test(shareableAvatar(user.avatar)) ? String(user.avatar).slice(0, 2000) : '',
    text: clean,
    createdAt: Date.now()
  });
  batch.update(doc(posts(), postId), { comments: increment(1) });
  await batch.commit();
  void api.notifyActivity('photo_comment', postId);
}

export async function deleteProfilePhotoComment(postId: string, commentId: string): Promise<void> {
  const batch = writeBatch(firestore);
  batch.delete(doc(firestore, 'posts', postId, 'comments', commentId));
  batch.update(doc(posts(), postId), { comments: increment(-1) });
  await batch.commit();
}

export async function deleteProfilePhotoPost(postId: string): Promise<void> {
  await deleteDoc(doc(posts(), postId));
}

export function profilePhotoPostLink(postId: string): string {
  return `${window.location.origin}/post/${encodeURIComponent(postId)}`;
}
