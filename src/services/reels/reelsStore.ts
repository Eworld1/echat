import { shareableAvatar, statusOnlyMe } from '../myPrivacy';
import { uploadPhoto } from '../photoUpload';
import {
  collection,
  doc,
  getDoc,
  getDocs,
  increment,
  limit,
  onSnapshot,
  orderBy,
  query,
  setDoc,
  updateDoc,
  where,
  writeBatch,
  deleteDoc,
  type DocumentData,
  type Query,
  type Unsubscribe
} from 'firebase/firestore';
import { uploadToCloudinary } from '../upload';
import { auth, db } from '../firebase';
import { isDeleted, onDeletedChange } from '../deleteQueue';
import { ALL_CATALOG_SOUNDS, type SoundInfo } from './soundCatalog';

/**
 * Reels / Stories / Sounds on Firebase (Firestore + Storage).
 * Security is enforced by firestore.rules (media files live on Cloudinary): counters only move together with the
 * matching like / comment document, and media uploads are limited to 30 MB per file.
 */

export const MAX_MEDIA_BYTES = 30 * 1024 * 1024;
/** Photos (reels + stories) are capped lower than videos. */
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
export const MAX_REEL_SECONDS = 60;
export const MAX_STORY_SECONDS = 60;
export const IMAGE_SECONDS = 7;
export const VIDEO_TOO_LONG = 'Video is too long. Please upload a video of 60 seconds or less.';
export const STORY_TTL_MS = 24 * 60 * 60 * 1000;
export const VIDEO_TYPES = ['video/mp4', 'video/quicktime', 'video/webm'];
export const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/heic', 'image/heif'];

export type MediaType = 'video' | 'image';
export type Audience = 'public' | 'friends' | 'only_me';
export type FilterName = 'normal' | 'vivid' | 'warm' | 'cool' | 'bw';
export type PlaybackSpeed = 0.5 | 1 | 1.5 | 2;

export const FILTERS: { id: FilterName; label: string; css: string }[] = [
  { id: 'normal', label: 'Normal', css: 'none' },
  { id: 'vivid', label: 'Vivid', css: 'saturate(1.6) contrast(1.1)' },
  { id: 'warm', label: 'Warm', css: 'sepia(0.3) saturate(1.35) hue-rotate(-12deg)' },
  { id: 'cool', label: 'Cool', css: 'saturate(1.1) hue-rotate(18deg) brightness(1.05)' },
  { id: 'bw', label: 'B&W', css: 'grayscale(1) contrast(1.1)' }
];
export const filterCss = (name?: string) => FILTERS.find(item => item.id === name)?.css || 'none';

export interface Overlay { id: string; kind: 'text' | 'emoji'; text: string; x: number; y: number; color: string; size: number }
export interface TimedEffect { id: string; soundId: string; name: string; url: string; at: number }
export interface StorySticker {
  kind: 'poll' | 'question' | 'slider' | 'music';
  prompt: string;
  options?: string[];
  emoji?: string;
  x: number;
  y: number;
}

/** Non-destructive edits, applied by the player at playback time. */
export interface MediaEdit {
  trimStart: number;
  trimEnd: number;
  speed: PlaybackSpeed;
  filter: FilterName;
  overlays: Overlay[];
  musicVolume: number;
  originalVolume: number;
  soundId: string;
  soundName: string;
  soundArtist: string;
  soundUrl: string;
  effects: TimedEffect[];
}

export interface DuetSource { reelId: string; mediaUrl: string; mediaType: MediaType; creatorName: string; trimStart: number; trimEnd: number }

export interface Reel extends MediaEdit {
  id: string;
  mediaType: MediaType;
  mediaUrl: string;
  coverUrl: string;
  caption: string;
  hashtags: string[];
  location: string;
  taggedUserIds: string[];
  taggedNames: string[];
  audience: Audience;
  allowedViewers: string[];
  duration: number;
  views: number;
  likesCount: number;
  commentsCount: number;
  creatorId: string;
  creatorName: string;
  creatorAvatar: string;
  createdAt: number;
  isStoryAlso: boolean;
  duetOf: DuetSource | null;
  remixOf: string;
  /** Only on this phone, while it is still uploading (services/mediaOutbox). Never saved. */
  pending?: boolean;
}

export interface Story extends MediaEdit {
  id: string;
  /** Only on this phone, while it is still uploading (services/mediaOutbox). Never saved. */
  pending?: boolean;
  userId: string;
  userName: string;
  userAvatar: string;
  mediaUrl: string;
  mediaType: MediaType;
  coverUrl: string;
  stickers: StorySticker[];
  allowedViewers: string[];
  expiresAt: number;
  views: number;
  createdAt: number;
  fromReelId: string;
  /** Multi-photo stories (TikTok-style carousel): up to 10 photos, or 1 video. mediaUrl = mediaUrls[0]. */
  mediaUrls?: string[];
  mediaTypes?: MediaType[];
  caption?: string;
  hashtags?: string[];
  /** Background music (mirrors soundUrl / soundName / soundArtist). */
  musicUrl?: string;
  musicTitle?: string;
  musicArtist?: string;
  likesCount?: number;
  commentsCount?: number;
  savesCount?: number;
  sharesCount?: number;
  isActive?: boolean;
  /** Echat Chat status: where it shows (none = everywhere, like before), close friends only, who may reshare,
   *  and where it came from (a reshared status / a shared feed post). Saved once, when it is shared. */
  placements?: ('chat' | 'eworld')[];
  closeFriends?: boolean;
  allowSharing?: boolean;
  statusAudience?: string;
  resharedFrom?: { storyId: string; userId: string; userName: string };
  sharedPost?: { postId: string; authorId: string; authorName: string };
  /** Voice story (WhatsApp-style voice status): audioUrl + duration (s) on a coloured background. */
  type?: 'voice' | 'media';
  audioUrl?: string;
  duration?: number;
  backgroundColor?: string;
  waveform?: number[];
}

export interface StoryComment { id: string; storyId: string; authorId: string; authorName: string; authorAvatar: string; text: string; createdAt: number; edited?: boolean }

export interface ReelComment {
  id: string;
  reelId: string;
  parentId: string;
  authorId: string;
  authorName: string;
  authorAvatar: string;
  text: string;
  likesCount: number;
  createdAt: number;
}

export interface SavedSound { soundId: string; name: string; artist: string; audioUrl: string; savedAt: number }

export const DEFAULT_EDIT: MediaEdit = {
  trimStart: 0, trimEnd: 0, speed: 1, filter: 'normal', overlays: [], musicVolume: 0.8, originalVolume: 1,
  soundId: '', soundName: '', soundArtist: '', soundUrl: '', effects: []
};

// ---------------- helpers ----------------

const num = (value: unknown, fallback = 0) => (typeof value === 'number' && Number.isFinite(value) ? value : fallback);
const str = (value: unknown) => (typeof value === 'string' ? value : '');
const arr = <T,>(value: unknown): T[] => (Array.isArray(value) ? value as T[] : []);

function toEdit(data: DocumentData): MediaEdit {
  const speed = num(data.speed, 1);
  return {
    trimStart: Math.max(0, num(data.trimStart)),
    trimEnd: Math.max(0, num(data.trimEnd)),
    speed: ([0.5, 1, 1.5, 2].includes(speed) ? speed : 1) as PlaybackSpeed,
    filter: (FILTERS.some(item => item.id === data.filter) ? data.filter : 'normal') as FilterName,
    overlays: arr<Overlay>(data.overlays),
    musicVolume: Math.min(1, Math.max(0, num(data.musicVolume, 0.8))),
    originalVolume: Math.min(1, Math.max(0, num(data.originalVolume, 1))),
    soundId: str(data.soundId),
    soundName: str(data.soundName),
    soundArtist: str(data.soundArtist),
    soundUrl: str(data.soundUrl),
    effects: arr<TimedEffect>(data.effects)
  };
}

export function toReel(id: string, data: DocumentData): Reel {
  return {
    ...toEdit(data),
    id,
    mediaType: data.mediaType === 'image' ? 'image' : 'video',
    mediaUrl: str(data.mediaUrl),
    coverUrl: str(data.coverUrl),
    caption: str(data.caption),
    hashtags: arr<string>(data.hashtags),
    location: str(data.location),
    taggedUserIds: arr<string>(data.taggedUserIds),
    taggedNames: arr<string>(data.taggedNames),
    audience: (['public', 'friends', 'only_me'].includes(data.audience) ? data.audience : 'public') as Audience,
    allowedViewers: arr<string>(data.allowedViewers),
    duration: num(data.duration),
    views: num(data.views),
    likesCount: Math.max(0, num(data.likesCount)),
    commentsCount: Math.max(0, num(data.commentsCount)),
    creatorId: str(data.creatorId),
    creatorName: str(data.creatorName) || 'Echat user',
    creatorAvatar: str(data.creatorAvatar),
    createdAt: num(data.createdAt),
    isStoryAlso: data.isStoryAlso === true,
    duetOf: data.duetOf && typeof data.duetOf === 'object' ? data.duetOf as DuetSource : null,
    remixOf: str(data.remixOf)
  };
}

export function toStory(id: string, data: DocumentData): Story {
  return {
    ...toEdit(data),
    id,
    userId: str(data.userId),
    userName: str(data.userName) || 'Echat user',
    userAvatar: str(data.userAvatar),
    mediaUrl: str(data.mediaUrl),
    mediaType: data.mediaType === 'video' ? 'video' : 'image',
    coverUrl: str(data.coverUrl),
    stickers: arr<StorySticker>(data.stickers),
    allowedViewers: arr<string>(data.allowedViewers),
    mediaUrls: arr<string>(data.mediaUrls).filter(url => typeof url === 'string' && url).slice(0, 10),
    mediaTypes: arr<string>(data.mediaTypes).map(type => (type === 'video' ? 'video' : 'image') as MediaType),
    caption: str(data.caption),
    hashtags: arr<string>(data.hashtags).filter(tag => typeof tag === 'string'),
    musicUrl: str(data.musicUrl) || str(data.soundUrl),
    musicTitle: str(data.musicTitle) || str(data.soundName),
    musicArtist: str(data.musicArtist) || str(data.soundArtist),
    likesCount: Math.max(0, num(data.likesCount)),
    commentsCount: Math.max(0, num(data.commentsCount)),
    savesCount: Math.max(0, num(data.savesCount)),
    sharesCount: Math.max(0, num(data.sharesCount)),
    isActive: data.isActive !== false,
    expiresAt: num(data.expiresAt),
    views: num(data.views),
    createdAt: num(data.createdAt),
    fromReelId: str(data.fromReelId),
    ...(Array.isArray(data.placements) ? { placements: arr<string>(data.placements).filter((item): item is 'chat' | 'eworld' => item === 'chat' || item === 'eworld') } : {}),
    ...(data.closeFriends === true ? { closeFriends: true } : {}),
    ...(data.allowSharing === false ? { allowSharing: false } : {}),
    ...(str(data.statusAudience) ? { statusAudience: str(data.statusAudience) } : {}),
    ...(data.resharedFrom && typeof data.resharedFrom === 'object' ? { resharedFrom: { storyId: str(data.resharedFrom.storyId), userId: str(data.resharedFrom.userId), userName: str(data.resharedFrom.userName) || 'Echat user' } } : {}),
    ...(data.sharedPost && typeof data.sharedPost === 'object' ? { sharedPost: { postId: str(data.sharedPost.postId), authorId: str(data.sharedPost.authorId), authorName: str(data.sharedPost.authorName) || 'Echat user' } } : {}),
    ...(data.type === 'voice' && str(data.audioUrl) ? {
      type: 'voice' as const,
      audioUrl: str(data.audioUrl),
      duration: Math.min(60, Math.max(0, num(data.duration))),
      backgroundColor: /^#[0-9a-f]{6}$/i.test(str(data.backgroundColor)) ? str(data.backgroundColor) : '#0B5C3F',
      waveform: arr<number>(data.waveform).filter(value => typeof value === 'number').slice(0, 64)
    } : {})
  };
}

/** Firestore rejects `undefined`; strip it recursively. */
function clean<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export const extractHashtags = (text: string) => Array.from(new Set((text.match(/#[\p{L}\p{N}_]{1,40}/gu) || []).map(tag => tag.toLowerCase()))).slice(0, 20);

/** Runs an indexed query; if the composite index isn't deployed yet, falls back to an unordered query. */
function listenWithFallback(primary: Query, fallback: Query, onDocs: (docs: { id: string; data: DocumentData }[]) => void, onError: (error: Error) => void, onLive?: () => void): Unsubscribe {
  let stop: Unsubscribe = () => {};
  let usingFallback = false;
  const handle = (snapshot: { docs: { id: string; data: () => DocumentData }[]; metadata: { fromCache: boolean } }) => {
    onDocs(snapshot.docs.map(item => ({ id: item.id, data: item.data() })));
    if (!snapshot.metadata.fromCache) onLive?.(); // came from the server (not only the phone's copy)
  };
  stop = onSnapshot(primary, handle, error => {
    if (!usingFallback && /index|failed-precondition/i.test(`${(error as { code?: string }).code} ${error.message}`)) {
      usingFallback = true;
      console.warn('[Reels] Composite index missing, using fallback query. Deploy firestore.indexes.json for best results.');
      stop = onSnapshot(fallback, handle, onError);
    } else onError(error);
  });
  return () => stop();
}

// ---------------- uploads (Firebase Storage) ----------------

export function validateMediaFile(file: File, kind: 'reel' | 'story'): { mediaType: MediaType } {
  const type = (file.type || '').toLowerCase();
  const isVideo = VIDEO_TYPES.includes(type) || (!type && /\.(mp4|mov|webm)$/i.test(file.name));
  const isImage = IMAGE_TYPES.includes(type) || (!type && /\.(jpe?g|png|webp|gif|heic|heif)$/i.test(file.name));
  if (!isVideo && !isImage) throw new Error('This photo type is not supported');
  if (isVideo && file.size > MAX_MEDIA_BYTES) throw new Error('Video must be 30MB or less');
  // Big photos are fine: they are shrunk on the phone before upload (40 MB originals at most).
  if (isImage && file.size > 40 * 1024 * 1024) throw new Error('Photo is too large. Try a smaller photo.');
  void kind;
  return { mediaType: isVideo ? 'video' : 'image' };
}

/**
 * How long a picked video is, read on the phone before anything uploads (0 when the phone can't tell,
 * e.g. a format it can't preview: then the server-side checks still apply).
 */
export function readVideoSeconds(file: Blob): Promise<number> {
  return new Promise(resolve => {
    const url = URL.createObjectURL(file);
    const video = document.createElement('video');
    let settled = false;
    const done = (seconds: number) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      video.removeAttribute('src');
      video.load();
      URL.revokeObjectURL(url);
      resolve(Number.isFinite(seconds) && seconds > 0 ? seconds : 0);
    };
    const timer = window.setTimeout(() => done(0), 8000);
    video.preload = 'metadata';
    video.muted = true;
    video.onloadedmetadata = () => {
      if (Number.isFinite(video.duration) && video.duration > 0) { done(video.duration); return; }
      // Recorded WebM files often report no length until the end is reached.
      video.ontimeupdate = () => { if (Number.isFinite(video.duration) && video.duration > 0) done(video.duration); };
      video.currentTime = 1e7;
    };
    video.ondurationchange = () => { if (Number.isFinite(video.duration) && video.duration > 0 && video.readyState >= 1) done(video.duration); };
    video.onerror = () => done(0);
    video.src = url;
  });
}

export interface UploadHandle { promise: Promise<string>; cancel: () => void }

/**
 * Uploads reel / story / cover media to Cloudinary with real progress (0 → 100).
 * Only the returned https URL is saved in Firestore. Size limits are checked before sending.
 */
export function uploadMedia(folder: 'reels' | 'stories' | 'covers', uid: string, file: Blob & { name?: string }, onProgress: (percent: number) => void): UploadHandle {
  const isImage = (file.type || '').startsWith('image/') || /\.(jpe?g|png|webp|gif|heic|heif)$/i.test(file.name || '');
  if (!isImage && file.size > MAX_MEDIA_BYTES) return { promise: Promise.reject(new Error('Video must be 30MB or less')), cancel: () => {} };
  if (!uid) return { promise: Promise.reject(new Error('Please sign in again, then retry.')), cancel: () => {} };
  if (isImage) {
    // Photos (story images, covers): the shared uploader — shrunk, Echat-server fallback, quiet retries.
    const controller = new AbortController();
    const named = file instanceof File ? file : new File([file], file.name || 'photo.jpg', { type: file.type || 'image/jpeg' });
    return { promise: uploadPhoto(named, `echat/${folder}`, { onProgress, signal: controller.signal }), cancel: () => controller.abort() };
  }
  return uploadToCloudinary(file, { folder: `echat/${folder}`, onProgress });
}

// ---------------- reels ----------------

export type NewReel = Omit<Reel, 'id' | 'views' | 'likesCount' | 'commentsCount' | 'createdAt'>;

/**
 * One tap = one reel / story: it is saved under the id made when Publish was tapped (id). Tapping again
 * after a slow or failed try finds it already saved and stops there: never a second copy, and the saved
 * one is never overwritten (its views and likes stay).
 */
async function createOnce(path: 'reels' | 'stories', id: string | undefined, data: () => Record<string, unknown>): Promise<{ id: string; created: boolean }> {
  const ref = id ? doc(db, path, id) : doc(collection(db, path));
  if (id) {
    const existing = await getDoc(ref).catch(() => null);
    if (existing?.exists()) return { id: ref.id, created: false };
  }
  try {
    await setDoc(ref, data());
  } catch (error) {
    if (id && (error as { code?: string })?.code === 'permission-denied' && (await getDoc(ref).catch(() => null))?.exists()) return { id: ref.id, created: false };
    throw error;
  }
  return { id: ref.id, created: true };
}

export async function createReel(input: NewReel, id?: string): Promise<string> {
  const saved = await createOnce('reels', id, () => clean({ ...input, views: 0, likesCount: 0, commentsCount: 0, createdAt: Date.now() }));
  if (saved.created && input.soundId) void bumpSoundUse(input.soundId);
  return saved.id;
}

/** Public reels + reels shared with me (friends / only me), merged and de-duplicated by the caller. */
export function listenReels(uid: string, onReels: (reels: Reel[]) => void, onError: (error: Error) => void, onLive?: () => void): Unsubscribe {
  const reels = collection(db, 'reels');
  const buckets: { publicReels: Reel[]; mine: Reel[] } = { publicReels: [], mine: [] };
  const emit = () => onReels([...new Map([...buckets.publicReels, ...buckets.mine].map(reel => [reel.id, reel])).values()].filter(reel => !isDeleted('reel', reel.id)).sort((a, b) => b.createdAt - a.createdAt));
  let ready = false;
  const stopDeleted = onDeletedChange(() => { if (ready) emit(); }); // deleted on this phone: gone at once, even before Firestore has it
  const stopPublic = listenWithFallback(
    query(reels, where('audience', '==', 'public'), orderBy('createdAt', 'desc'), limit(30)),
    query(reels, where('audience', '==', 'public'), limit(60)),
    docs => { buckets.publicReels = docs.map(item => toReel(item.id, item.data)); ready = true; emit(); },
    onError,
    onLive
  );
  const stopShared = uid ? listenWithFallback(
    query(reels, where('allowedViewers', 'array-contains', uid), orderBy('createdAt', 'desc'), limit(30)),
    query(reels, where('allowedViewers', 'array-contains', uid), limit(60)),
    docs => { buckets.mine = docs.map(item => toReel(item.id, item.data)); ready = true; emit(); },
    () => { /* private reels are optional */ }
  ) : () => {};
  return () => { stopPublic(); stopShared(); stopDeleted(); };
}

/** Public reels with this #hashtag (newest first), for the hashtag page. */
export async function getReelsByHashtag(tag: string): Promise<Reel[]> {
  const clean = `#${tag.replace(/^#/, '').toLowerCase()}`;
  const reels = collection(db, 'reels');
  const run = async (q: Query) => (await getDocs(q)).docs.map(item => toReel(item.id, item.data()));
  let list: Reel[];
  try {
    list = await run(query(reels, where('audience', '==', 'public'), where('hashtags', 'array-contains', clean), limit(60)));
  } catch {
    // No index for this pair yet: read recent public reels and pick the ones with the tag.
    list = (await run(query(reels, where('audience', '==', 'public'), limit(300)))).filter(reel => reel.hashtags.includes(clean));
  }
  return list.sort((a, b) => b.createdAt - a.createdAt);
}

export async function getReel(id: string): Promise<Reel | null> {
  try {
    const snapshot = await getDoc(doc(db, 'reels', id));
    return snapshot.exists() ? toReel(snapshot.id, snapshot.data()) : null;
  } catch {
    return null;
  }
}

/** Owner only (enforced by firestore.rules). The listener drops it from every feed right away. */
export async function deleteReel(id: string): Promise<void> {
  await deleteDoc(doc(db, 'reels', id));
}

/** Owner only: change the caption (hashtags are re-read from it). */
export async function updateReelCaption(id: string, caption: string): Promise<void> {
  const text = caption.trim().slice(0, 2200);
  await updateDoc(doc(db, 'reels', id), { caption: text, hashtags: extractHashtags(text), editedAt: Date.now() });
}

export const REEL_REPORT_REASONS = ['Spam', 'Nudity or sexual content', 'Violence', 'Harassment or bullying', 'False information', 'Hate speech', 'Other'] as const;

/** One report per user per reel (reelReports/{reelId}_{uid}); only admins can read them all. */
export async function reportReel(reel: Pick<Reel, 'id' | 'creatorId'>, uid: string, reason: string): Promise<void> {
  await setDoc(doc(db, 'reelReports', `${reel.id}_${uid}`), { reelId: reel.id, creatorId: reel.creatorId, reporterId: uid, reason, status: 'pending', createdAt: Date.now() });
}

// "Not interested": hidden on this device.
const HIDDEN_KEY = 'echat_reels_hidden';
export function getHiddenReels(): Set<string> {
  try { return new Set(JSON.parse(window.localStorage.getItem(HIDDEN_KEY) || '[]') as string[]); } catch { return new Set(); }
}
export function hideReel(id: string): void {
  const hidden = [...getHiddenReels(), id].slice(-500);
  try { window.localStorage.setItem(HIDDEN_KEY, JSON.stringify(hidden)); } catch { /* storage blocked */ }
}

const viewedThisSession = new Set<string>();
export function recordReelView(id: string): void {
  if (viewedThisSession.has(id)) return;
  viewedThisSession.add(id);
  void updateDoc(doc(db, 'reels', id), { views: increment(1) }).catch(() => viewedThisSession.delete(id));
}

// likes
/** My liked reels, live. With onFail, an error keeps the hearts as they are (the caller restarts later); without it they clear. */
export function listenMyReelLikes(uid: string, onIds: (ids: Set<string>) => void, onFail?: (error: unknown) => void, onLive?: () => void): Unsubscribe {
  if (!uid) { onIds(new Set()); return () => {}; }
  return onSnapshot(query(collection(db, 'reelLikes'), where('userId', '==', uid)), snapshot => { onIds(new Set(snapshot.docs.map(item => str(item.data().reelId)))); if (!snapshot.metadata.fromCache) onLive?.(); }, error => (onFail ? onFail(error) : onIds(new Set())));
}
export async function setReelLike(reelId: string, uid: string, liked: boolean): Promise<void> {
  const batch = writeBatch(db);
  const likeRef = doc(db, 'reelLikes', `${reelId}_${uid}`);
  if (liked) batch.set(likeRef, { reelId, userId: uid, createdAt: Date.now() }); else batch.delete(likeRef);
  batch.update(doc(db, 'reels', reelId), { likesCount: increment(liked ? 1 : -1) });
  await batch.commit();
}

// saves
/** My saved reels, live (same error rule as listenMyReelLikes). */
export function listenMyReelSaves(uid: string, onIds: (ids: Set<string>) => void, onFail?: (error: unknown) => void, onLive?: () => void): Unsubscribe {
  if (!uid) { onIds(new Set()); return () => {}; }
  return onSnapshot(query(collection(db, 'reelSaves'), where('userId', '==', uid)), snapshot => { onIds(new Set(snapshot.docs.map(item => str(item.data().reelId)))); if (!snapshot.metadata.fromCache) onLive?.(); }, error => (onFail ? onFail(error) : onIds(new Set())));
}
export async function setReelSave(reelId: string, uid: string, saved: boolean): Promise<void> {
  const ref = doc(db, 'reelSaves', `${reelId}_${uid}`);
  if (saved) await setDoc(ref, { reelId, userId: uid, savedAt: Date.now() }); else await deleteDoc(ref);
}

// comments (+ replies + comment likes)
export function listenReelComments(reelId: string, onComments: (comments: ReelComment[]) => void, onError: (error: Error) => void): Unsubscribe {
  return onSnapshot(query(collection(db, 'reelComments'), where('reelId', '==', reelId)), snapshot => {
    onComments(snapshot.docs.map(item => {
      const data = item.data();
      return { id: item.id, reelId: str(data.reelId), parentId: str(data.parentId), authorId: str(data.authorId), authorName: str(data.authorName) || 'Echat user', authorAvatar: str(data.authorAvatar), text: str(data.text), likesCount: Math.max(0, num(data.likesCount)), createdAt: num(data.createdAt) };
    }).sort((a, b) => a.createdAt - b.createdAt));
  }, onError);
}
export async function addReelComment(reelId: string, author: { id: string; name: string; avatar: string }, text: string, parentId = ''): Promise<string> {
  const body = text.trim().slice(0, 500);
  if (!body) throw new Error('Write a comment first.');
  const commentRef = doc(collection(db, 'reelComments'));
  const batch = writeBatch(db);
  batch.set(commentRef, { reelId, parentId, authorId: author.id, authorName: author.name.slice(0, 120), authorAvatar: shareableAvatar(author.avatar).slice(0, 1000), text: body, likesCount: 0, createdAt: Date.now() });
  batch.update(doc(db, 'reels', reelId), { commentsCount: increment(1), lastCommentId: commentRef.id });
  await batch.commit();
  return commentRef.id;
}
export function listenMyCommentLikes(uid: string, onIds: (ids: Set<string>) => void): Unsubscribe {
  if (!uid) { onIds(new Set()); return () => {}; }
  return onSnapshot(query(collection(db, 'reelCommentLikes'), where('userId', '==', uid)), snapshot => onIds(new Set(snapshot.docs.map(item => str(item.data().commentId)))), () => onIds(new Set()));
}
export async function setCommentLike(commentId: string, uid: string, liked: boolean): Promise<void> {
  const batch = writeBatch(db);
  const likeRef = doc(db, 'reelCommentLikes', `${commentId}_${uid}`);
  if (liked) batch.set(likeRef, { commentId, userId: uid, createdAt: Date.now() }); else batch.delete(likeRef);
  batch.update(doc(db, 'reelComments', commentId), { likesCount: increment(liked ? 1 : -1) });
  await batch.commit();
}

// ---------------- sounds ----------------

let seedPromise: Promise<void> | null = null;
/** Creates the built-in sounds in Firestore the first time anyone opens the sound library. */
export function ensureSoundsSeeded(): Promise<void> {
  if (!seedPromise) {
    seedPromise = (async () => {
      const existing = new Set((await getDocs(collection(db, 'sounds'))).docs.map(item => item.id));
      const missing = ALL_CATALOG_SOUNDS.filter(sound => !existing.has(sound.id));
      for (const sound of missing) {
        await setDoc(doc(db, 'sounds', sound.id), { name: sound.name, artist: sound.artist, audioUrl: sound.audioUrl, useCount: 0, trending: sound.trending, category: sound.category }).catch(() => {});
      }
    })().catch(error => { seedPromise = null; console.warn('[Sounds] Could not seed sounds', error); });
  }
  return seedPromise;
}
export function listenSoundUseCounts(onCounts: (counts: Map<string, number>) => void): Unsubscribe {
  return onSnapshot(collection(db, 'sounds'), snapshot => onCounts(new Map(snapshot.docs.map(item => [item.id, Math.max(0, num(item.data().useCount))]))), () => onCounts(new Map()));
}
export async function bumpSoundUse(soundId: string): Promise<void> {
  if (!ALL_CATALOG_SOUNDS.some(sound => sound.id === soundId)) return;
  await updateDoc(doc(db, 'sounds', soundId), { useCount: increment(1) }).catch(() => {});
}

export function listenSavedSounds(uid: string, onSounds: (sounds: SavedSound[]) => void): Unsubscribe {
  if (!uid) { onSounds([]); return () => {}; }
  return onSnapshot(query(collection(db, 'savedSounds'), where('userId', '==', uid)), snapshot => onSounds(snapshot.docs.map(item => {
    const data = item.data();
    return { soundId: str(data.soundId), name: str(data.name), artist: str(data.artist), audioUrl: str(data.audioUrl), savedAt: num(data.savedAt) };
  }).sort((a, b) => b.savedAt - a.savedAt)), () => onSounds([]));
}
const savedSoundDocId = (uid: string, soundId: string) => `${uid}_${soundId.replace(/[^A-Za-z0-9_-]/g, '')}`;
export async function saveSound(uid: string, sound: Pick<SoundInfo, 'id' | 'name' | 'artist' | 'audioUrl'>): Promise<void> {
  await setDoc(doc(db, 'savedSounds', savedSoundDocId(uid, sound.id)), { userId: uid, soundId: sound.id, name: sound.name.slice(0, 120), artist: sound.artist.slice(0, 120), audioUrl: sound.audioUrl.slice(0, 2000), savedAt: Date.now() });
}
export async function unsaveSound(uid: string, soundId: string): Promise<void> {
  await deleteDoc(doc(db, 'savedSounds', savedSoundDocId(uid, soundId)));
}

/** The "sound" a reel uses: picked music, or the reel's own original audio. */
export function reelSound(reel: Pick<Reel, 'id' | 'soundId' | 'soundName' | 'soundArtist' | 'soundUrl' | 'mediaUrl' | 'mediaType' | 'creatorName'>): SoundInfo | null {
  if (reel.soundId && reel.soundUrl) return { id: reel.soundId, name: reel.soundName || 'Sound', artist: reel.soundArtist || '', audioUrl: reel.soundUrl, category: '', trending: false, kind: reel.soundId.startsWith('orig_') ? 'original' : 'music' };
  if (reel.mediaType === 'video' && reel.mediaUrl) return { id: `orig_${reel.id}`, name: `Original Audio - ${reel.creatorName}`, artist: reel.creatorName, audioUrl: reel.mediaUrl, category: 'Original', trending: false, kind: 'original' };
  return null;
}

// ---------------- stories ----------------

export type NewStory = Omit<Story, 'id' | 'views' | 'createdAt' | 'expiresAt'>;

export async function createStory(input: NewStory, id?: string): Promise<string> {
  const now = Date.now();
  const saved = await createOnce('stories', id, () => clean({ ...input, userAvatar: shareableAvatar(input.userAvatar), views: 0, createdAt: now, expiresAt: now + STORY_TTL_MS }));
  if (saved.created && /^(trend|sfx)_\d{2}$/.test(input.soundId)) void bumpSoundUse(input.soundId); // built-in library only
  return saved.id;
}

export function listenStories(uid: string, onStories: (stories: Story[]) => void, onError: (error: Error) => void, onLive?: () => void): Unsubscribe {
  if (!uid) { onStories([]); return () => {}; }
  const stories = collection(db, 'stories');
  const now = Date.now();
  let last: Story[] | null = null;
  const emit = () => { if (last) onStories(last.filter(story => story.expiresAt > Date.now() && !isDeleted('story', story.id))); };
  const stopDeleted = onDeletedChange(emit); // deleted on this phone: gone at once, even offline
  const stop = listenWithFallback(
    query(stories, where('allowedViewers', 'array-contains', uid), where('expiresAt', '>', now)),
    query(stories, where('allowedViewers', 'array-contains', uid), limit(300)),
    docs => { last = docs.map(item => toStory(item.id, item.data)).sort((a, b) => a.createdAt - b.createdAt); emit(); },
    onError,
    onLive
  );
  return () => { stop(); stopDeleted(); };
}

/**
 * One view per person: storyViews/{storyId}_{uid} is created together with views + 1
 * (firestore.rules refuse a second one), so reloading never inflates the count.
 * Viewing again only moves viewedAt (and refreshes the viewer's name / photo); the count stays.
 * Each view carries the story's expiresAt so the server deletes it with the story after 24 hours.
 */
export interface StoryViewer { id: string; name: string; photo: string }
const storyViewedThisSession = new Set<string>();
export function recordStoryView(id: string, viewer: StoryViewer, ownerId = '', storyCreatedAt = Date.now()): void {
  const uid = viewer.id;
  const key = `${id}_${uid}`;
  if (!uid || !id || uid === ownerId || storyViewedThisSession.has(key)) return;
  storyViewedThisSession.add(key);
  const viewRef = doc(db, 'storyViews', key);
  const now = Date.now();
  const who = { viewerName: (viewer.name || 'Echat user').slice(0, 120), viewerPhoto: /^https:\/\//i.test(viewer.photo || '') ? viewer.photo.slice(0, 1500) : '' };
  void getDoc(viewRef).then(snapshot => {
    if (snapshot.exists()) return updateDoc(viewRef, { viewedAt: now, ...who });
    const create = (fields: Record<string, unknown>) => {
      const batch = writeBatch(db);
      batch.set(viewRef, fields);
      batch.update(doc(db, 'stories', id), { views: increment(1) });
      return batch.commit();
    };
    const base = { storyId: id, userId: uid, ownerId, viewedAt: now };
    // Older Firestore rules only accept the 4 base fields: still count the view if they are live.
    return create({ ...base, viewerId: uid, expiresAt: (storyCreatedAt || now) + STORY_TTL_MS, ...who })
      .catch(error => (/permission/i.test(String((error as Error)?.message)) ? create(base) : Promise.reject(error)));
  }).catch(() => { storyViewedThisSession.delete(key); /* offline: try again next time */ });
}

/** Who viewed my story (owner only — firestore.rules let only the owner list views by ownerId). Newest first. */
export interface StoryViewRecord { userId: string; viewedAt: number; name: string; avatar: string }
export function listenStoryViewers(storyId: string, ownerId: string, onViews: (views: StoryViewRecord[]) => void, onError?: (error: Error) => void): Unsubscribe {
  if (!storyId || !ownerId) { onViews([]); return () => {}; }
  return onSnapshot(
    query(collection(db, 'storyViews'), where('ownerId', '==', ownerId), where('storyId', '==', storyId)),
    snapshot => onViews(snapshot.docs.map(item => {
      const data = item.data();
      return { userId: str(data.viewerId) || str(data.userId), viewedAt: num(data.viewedAt), name: str(data.viewerName), avatar: str(data.viewerPhoto) };
    }).filter(view => view.userId && view.userId !== ownerId).sort((a, b) => b.viewedAt - a.viewedAt)),
    error => onError?.(error)
  );
}

/** Deleting my story also deletes who viewed it. */
async function deleteStoryViews(storyId: string, ownerId: string): Promise<void> {
  const snapshot = await getDocs(query(collection(db, 'storyViews'), where('ownerId', '==', ownerId), where('storyId', '==', storyId)));
  for (let i = 0; i < snapshot.docs.length; i += 400) {
    const batch = writeBatch(db);
    snapshot.docs.slice(i, i + 400).forEach(item => batch.delete(item.ref));
    await batch.commit();
  }
}

// ---- story likes / saves / comments / shares (TikTok-style rail) ----
export function listenMyStoryLikes(uid: string, onIds: (ids: Set<string>) => void): Unsubscribe {
  if (!uid) { onIds(new Set()); return () => {}; }
  return onSnapshot(query(collection(db, 'storyLikes'), where('userId', '==', uid)), snapshot => onIds(new Set(snapshot.docs.map(item => str(item.data().storyId)))), () => onIds(new Set()));
}
/**
 * Like / unlike a story. The like stays on the story (it never sends a message or DM).
 * Saved as storyLikes/{storyId}_{uid}: storyId, userId, userName, userPhoto, likedAt, plus ownerId (the story's owner)
 * so firestore.rules can let only the owner list who liked their story.
 */
export async function setStoryLike(storyId: string, uid: string, liked: boolean, liker: { name?: string; photo?: string } = {}, ownerId = ''): Promise<void> {
  const likeRef = doc(db, 'storyLikes', `${storyId}_${uid}`);
  const write = async (data: Record<string, unknown> | null) => {
    const batch = writeBatch(db);
    if (data) batch.set(likeRef, data); else batch.delete(likeRef);
    batch.update(doc(db, 'stories', storyId), { likesCount: increment(liked ? 1 : -1) });
    await batch.commit();
  };
  if (!liked) { await write(null); return; }
  const now = Date.now();
  try {
    await write({ storyId, userId: uid, userName: String(liker.name || '').slice(0, 100), userPhoto: String(liker.photo || '').slice(0, 1000), likedAt: now, ownerId });
  } catch (error) {
    // Until the new firestore.rules are deployed, the server only accepts the older like shape.
    if ((error as { code?: string })?.code !== 'permission-denied') throw error;
    await write({ storyId, userId: uid, createdAt: now });
  }
}
/** Owner only: who liked my story (name, photo, time), newest first. */
export interface StoryLikeRecord { userId: string; name: string; avatar: string; likedAt: number }
export function listenStoryLikers(storyId: string, ownerId: string, onLikes: (likes: StoryLikeRecord[]) => void, onError?: (error: Error) => void): Unsubscribe {
  if (!storyId || !ownerId) { onLikes([]); return () => {}; }
  return onSnapshot(
    query(collection(db, 'storyLikes'), where('ownerId', '==', ownerId), where('storyId', '==', storyId)),
    snapshot => onLikes(snapshot.docs.map(item => {
      const data = item.data();
      return { userId: str(data.userId), name: str(data.userName), avatar: str(data.userPhoto), likedAt: num(data.likedAt) || num(data.createdAt) };
    }).filter(like => like.userId && like.userId !== ownerId).sort((a, b) => b.likedAt - a.likedAt)),
    error => onError?.(error)
  );
}
export function listenMyStorySaves(uid: string, onIds: (ids: Set<string>) => void): Unsubscribe {
  if (!uid) { onIds(new Set()); return () => {}; }
  return onSnapshot(query(collection(db, 'storySaves'), where('userId', '==', uid)), snapshot => onIds(new Set(snapshot.docs.map(item => str(item.data().storyId)))), () => onIds(new Set()));
}
export async function setStorySave(storyId: string, uid: string, saved: boolean): Promise<void> {
  const batch = writeBatch(db);
  const saveRef = doc(db, 'storySaves', `${storyId}_${uid}`);
  if (saved) batch.set(saveRef, { storyId, userId: uid, savedAt: Date.now() }); else batch.delete(saveRef);
  batch.update(doc(db, 'stories', storyId), { savesCount: increment(saved ? 1 : -1) });
  await batch.commit();
}
export function listenStoryComments(storyId: string, onComments: (comments: StoryComment[]) => void, onError: (error: Error) => void): Unsubscribe {
  let last: StoryComment[] | null = null;
  const emit = () => { if (last) onComments(last.filter(comment => !isDeleted('storyComment', comment.id))); };
  const stopDeleted = onDeletedChange(emit);
  const stop = onSnapshot(query(collection(db, 'storyComments'), where('storyId', '==', storyId)), snapshot => {
    last = snapshot.docs.map(item => {
      const data = item.data();
      // New comments use userId / userName / userPhoto; older ones authorId / authorName / authorAvatar.
      return { id: item.id, storyId: str(data.storyId), authorId: str(data.userId) || str(data.authorId), authorName: str(data.userName) || str(data.authorName) || 'Echat member', authorAvatar: str(data.userPhoto) || str(data.authorAvatar), text: str(data.text), createdAt: num(data.createdAt), edited: data.edited === true };
    }).sort((a, b) => a.createdAt - b.createdAt);
    emit();
  }, onError);
  return () => { stop(); stopDeleted(); };
}
/**
 * Comment on a story. The comment stays on the story (storyComments), it never goes to DM / Messages.
 * Saved as: storyId, userId, userName, userPhoto, text, createdAt.
 */
export async function addStoryComment(storyId: string, author: { id: string; name: string; avatar: string }, text: string): Promise<string> {
  const body = text.trim().slice(0, 500);
  if (!body) throw new Error('Write a comment first.');
  const now = Date.now();
  const write = async (data: Record<string, unknown>) => {
    const commentRef = doc(collection(db, 'storyComments'));
    const batch = writeBatch(db);
    batch.set(commentRef, data);
    batch.update(doc(db, 'stories', storyId), { commentsCount: increment(1), lastCommentId: commentRef.id });
    await batch.commit();
    return commentRef.id;
  };
  try {
    return await write({ storyId, userId: author.id, userName: author.name.slice(0, 100), userPhoto: author.avatar.slice(0, 1000), text: body, createdAt: now });
  } catch (error) {
    // Until the new firestore.rules are deployed, the server only accepts the older comment shape.
    if ((error as { code?: string })?.code !== 'permission-denied') throw error;
    return await write({ storyId, authorId: author.id, authorName: author.name.slice(0, 120), authorAvatar: shareableAvatar(author.avatar).slice(0, 1000), text: body, createdAt: now });
  }
}
/** Edit my own story comment (only the writer can edit). Same comment, marked edited. Never goes to DM. */
export async function editStoryComment(commentId: string, text: string): Promise<void> {
  const body = text.trim().slice(0, 500);
  if (!body) throw new Error('Write a comment first.');
  await updateDoc(doc(db, 'storyComments', commentId), { text: body, edited: true, editedAt: Date.now() });
}
/** Delete a story comment (my own, or any comment on my story) and lower the story's comment count. */
export async function deleteStoryComment(commentId: string, storyId?: string): Promise<void> {
  if (storyId) {
    try {
      const batch = writeBatch(db);
      batch.delete(doc(db, 'storyComments', commentId));
      batch.update(doc(db, 'stories', storyId), { commentsCount: increment(-1), lastDeletedCommentId: commentId });
      await batch.commit();
      return;
    } catch (error) {
      // Until the new firestore.rules are deployed the count can't be lowered: just delete the comment.
      if ((error as { code?: string })?.code !== 'permission-denied') throw error;
    }
  }
  await deleteDoc(doc(db, 'storyComments', commentId));
}
/** Deleting my story also deletes its comments and likes. */
async function deleteStoryActivity(storyId: string, ownerId: string): Promise<void> {
  const [comments, likes] = await Promise.all([
    getDocs(query(collection(db, 'storyComments'), where('storyId', '==', storyId))).catch(() => null),
    getDocs(query(collection(db, 'storyLikes'), where('ownerId', '==', ownerId), where('storyId', '==', storyId))).catch(() => null)
  ]);
  const refs = [...(comments?.docs || []), ...(likes?.docs || [])].map(item => item.ref);
  for (let i = 0; i < refs.length; i += 400) {
    const batch = writeBatch(db);
    refs.slice(i, i + 400).forEach(ref => batch.delete(ref));
    await batch.commit();
  }
}
export function countStoryShare(storyId: string): void {
  void updateDoc(doc(db, 'stories', storyId), { sharesCount: increment(1) }).catch(() => {});
}

/** New TikTok-style story: up to 10 photos (or 1 video) + caption + background music. */
export type NewCarouselStory = Omit<NewStory, 'mediaUrl' | 'mediaType' | 'coverUrl'> & { mediaUrls: string[]; mediaTypes: MediaType[]; coverUrl?: string };
/** What a multi-photo story saves (also used to show it at once while it uploads). */
export function carouselStoryData(input: NewCarouselStory): NewStory {
  const mediaUrls = input.mediaUrls.slice(0, 10);
  const mediaTypes = input.mediaTypes.slice(0, mediaUrls.length);
  if (!mediaUrls.length) throw new Error('Add at least one photo or video.');
  return {
    ...input,
    mediaUrl: mediaUrls[0],
    mediaType: mediaTypes[0] || 'image',
    coverUrl: input.coverUrl || mediaUrls[0],
    mediaUrls,
    mediaTypes,
    caption: (input.caption || '').slice(0, 2200),
    hashtags: (input.hashtags || []).slice(0, 20),
    musicUrl: input.soundUrl,
    musicTitle: input.soundName,
    musicArtist: input.soundArtist,
    likesCount: 0,
    commentsCount: 0,
    savesCount: 0,
    sharesCount: 0,
    isActive: true
  };
}
export async function createCarouselStory(input: NewCarouselStory, id?: string): Promise<string> {
  return createStory(carouselStoryData(input), id);
}
/**
 * Voice story: the recording is uploaded to Cloudinary (echat/stories/audio) and saved like any story
 * (type "voice"), so it expires after 24 hours and its views use the same Story Viewers list.
 * mediaType stays "video" (Cloudinary keeps audio as video) so the existing story rules accept it.
 */
export interface NewVoiceStory { userId: string; userName: string; userAvatar: string; audioUrl: string; duration: number; backgroundColor: string; waveform: number[]; allowedViewers: string[]; status?: StatusExtras }
/** Saved with a new Echat Chat status (services/statusPrivacy statusFields). */
export type StatusExtras = Pick<Story, 'placements' | 'closeFriends' | 'allowSharing' | 'statusAudience'>;
/** What a voice story saves (also used to show it at once while it uploads). */
export function voiceStoryData(input: NewVoiceStory): NewStory {
  const duration = Math.round(Math.min(60, Math.max(1, input.duration)) * 10) / 10;
  return {
    ...DEFAULT_EDIT,
    trimStart: 0,
    trimEnd: duration,
    userId: input.userId,
    userName: input.userName,
    userAvatar: shareableAvatar(input.userAvatar),
    mediaUrl: input.audioUrl,
    mediaType: 'video',
    coverUrl: '',
    stickers: [],
    allowedViewers: input.allowedViewers,
    fromReelId: '',
    caption: '',
    hashtags: [],
    likesCount: 0,
    commentsCount: 0,
    savesCount: 0,
    sharesCount: 0,
    isActive: true,
    type: 'voice',
    audioUrl: input.audioUrl,
    duration,
    backgroundColor: input.backgroundColor,
    waveform: input.waveform.slice(0, 64),
    ...(input.status || {})
  };
}
export async function createVoiceStory(input: NewVoiceStory, id?: string): Promise<string> {
  return createStory(voiceStoryData(input), id);
}

export async function deleteStory(id: string, ownerId = auth.currentUser?.uid || ''): Promise<void> {
  if (ownerId) {
    await deleteStoryViews(id, ownerId).catch(error => console.warn('[Stories] Could not delete story views:', error));
    // Comments and likes go before the story itself (the rules check the story's owner).
    await deleteStoryActivity(id, ownerId).catch(error => console.warn('[Stories] Could not delete story comments/likes:', error));
  }
  await deleteDoc(doc(db, 'stories', id));
}

/** Poll / emoji-slider responses on a story (one per viewer per story). */
export async function voteOnStory(story: Pick<Story, 'id' | 'userId'>, uid: string, kind: 'poll' | 'slider', value: number): Promise<void> {
  await setDoc(doc(db, 'storyVotes', `${story.id}_${uid}`), { storyId: story.id, ownerId: story.userId, userId: uid, kind, value, createdAt: Date.now() });
}
export function listenStoryVotes(storyId: string, onVotes: (votes: { userId: string; kind: string; value: number }[]) => void): Unsubscribe {
  return onSnapshot(query(collection(db, 'storyVotes'), where('storyId', '==', storyId)), snapshot => onVotes(snapshot.docs.map(item => ({ userId: str(item.data().userId), kind: str(item.data().kind), value: num(item.data().value) }))), () => onVotes([]));
}

/** Story doc for sharing an existing reel to "My Story". */
export function storyFromReel(reel: Reel, owner: { id: string; name: string; avatar: string; friends: string[] }): NewStory {
  return {
    ...toEdit(reel),
    userId: owner.id,
    userName: owner.name,
    userAvatar: shareableAvatar(owner.avatar),
    mediaUrl: reel.duetOf ? reel.mediaUrl : reel.mediaUrl,
    mediaType: reel.mediaType,
    coverUrl: reel.coverUrl,
    stickers: [],
    allowedViewers: storyViewers(owner),
    fromReelId: reel.id
  };
}
/** Who sees a new story: my friends, or only me (Privacy > Status: Only Me). */
export const storyViewers = (owner: { id: string; friends: string[] }) => statusOnlyMe() ? [owner.id] : Array.from(new Set([owner.id, ...owner.friends])).slice(0, 2000);
