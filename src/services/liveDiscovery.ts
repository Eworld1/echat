import { RECONNECTED_EVENT } from './connection';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getCountFromServer,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  query,
  runTransaction,
  setDoc,
  updateDoc,
  where,
  writeBatch,
  type Unsubscribe
} from 'firebase/firestore';
import { useEffect, useState } from 'react';
import { db, liveDb } from './firebase';
import { apiUrl } from './apiBase';
import { api } from './api';
import type { LiveComment, LiveStream } from '../types';

/** Go Live categories (YouTube-style). Older lives may still carry 'Just Chatting', 'Church' or 'Market / Selling'. */
export const LIVE_CATEGORIES = ['Music', 'Gaming', 'News', 'Sports', 'Education', 'Comedy', 'Religion', 'Business', 'Talk Show', 'Other'] as const;
export const LIVE_LOCATIONS = ['Freetown', 'Bo', 'Kenema', 'Makeni', 'Other'] as const;
export type LiveReportReason = 'Spam' | 'Harassment' | 'Inappropriate / Sexual Content' | 'Violence' | 'False Information';
export const LIVE_REPORT_REASONS: LiveReportReason[] = ['Spam', 'Harassment', 'Inappropriate / Sexual Content', 'Violence', 'False Information'];

const livesRef = collection(liveDb, 'liveStreams');
const pairId = (first: string, second: string) => `${first}_${second}`;
const LIVE_DISCOVERY_CACHE_TTL_MS = 30_000;
type LiveDiscoveryUserData = { followingIds: string[]; blockedIds: string[]; blockedByIds: string[]; notificationCount: number };
const liveDiscoveryUserDataCache = new Map<string, { expiresAt: number; value?: LiveDiscoveryUserData; promise?: Promise<LiveDiscoveryUserData> }>();

export function invalidateLiveDiscoveryUserData(userId: string): void {
  liveDiscoveryUserDataCache.delete(userId);
}

/**
 * Facebook-style live discovery. ONE document per host: lives/{hostUserId} with status 'live' | 'ended',
 * the CURRENT streamId and a heartbeat (updatedAt: the host's app says "on air" every 10 s; the server saves it
 * at most every 15 s, because every open app reads this document again after each write).
 * - Only status == 'live' is listened to, so an ended live disappears for everyone instantly.
 * - A camera live whose heartbeat is older than 90 s counts as away (host's app closed / offline); LiveKit tells
 *   the server sooner when the host's phone leaves the room.
 * - One shared realtime listener for the whole app (feed banner, Live tab, sidebar…).
 * Until the lives/{hostId} read rule is published, it falls back to liveStreams with the same checks.
 */
export const LIVE_STALE_MS = 90_000;
const hostLivesRef = collection(liveDb, 'lives');

type RawLive = LiveStream & { updatedAt: number };

function hostLiveToStream(hostId: string, data: Record<string, any>): RawLive {
  return {
    id: String(data.streamId || ''),
    hostId,
    hostName: String(data.hostName || ''),
    hostAvatar: String(data.hostAvatar || ''),
    hostEmail: '',
    isHostVerified: data.isHostVerified === true,
    title: String(data.title || ''),
    category: data.category,
    location: data.location,
    visibility: data.visibility === 'unlisted' || data.visibility === 'private' ? data.visibility : 'public',
    thumbnailUrl: typeof data.thumbnailUrl === 'string' ? data.thumbnailUrl : '',
    viewersCount: Number(data.viewerCount || 0),
    reactionsCount: 0,
    startedAt: Number(data.startedAt || 0),
    updatedAt: Number(data.updatedAt || 0),
    isActive: data.status === 'live',
    status: data.status === 'live' ? 'live' : 'ended',
    source: data.source,
    comments: [],
    liveKitRoom: String(data.liveKitRoom || '')
  };
}

function legacyToStream(id: string, data: Record<string, any>): RawLive {
  return { ...(data as LiveStream), id, updatedAt: Number(data.heartbeatAt || data.startedAt || 0), status: data.isActive === true ? 'live' : 'ended' };
}

/**
 * Heartbeat freshness measured on THIS device: a heartbeat counts from the moment we saw it change,
 * so a phone with a wrong clock can't hide (or keep showing) lives for long.
 */
const heartbeatSeen = new Map<string, { updatedAt: number; seenAt: number }>();
export function isLiveFresh(stream: Pick<LiveStream, 'id' | 'hostId' | 'source'> & { updatedAt?: number }, now = Date.now()): boolean {
  if (stream.source === 'rtmp') return true; // streaming software: ended by LiveKit's webhook instead
  const updatedAt = Number(stream.updatedAt || 0);
  const key = `${stream.hostId}:${stream.id}`;
  const seen = heartbeatSeen.get(key);
  if (!seen || seen.updatedAt !== updatedAt) heartbeatSeen.set(key, { updatedAt, seenAt: seen ? now : Math.min(now, updatedAt) });
  return now - heartbeatSeen.get(key)!.seenAt <= LIVE_STALE_MS;
}

type LivesListener = { onStreams: (streams: LiveStream[]) => void; onError: (error: Error) => void };
const livesListeners = new Set<LivesListener>();
let rawLives: RawLive[] = [];
/** Lives the server confirmed on air (its Admin read never depends on this device's Firestore rules). */
let serverLives: RawLive[] = [];
/** Stream ids seen ending here: a slightly older server list can never bring them back. */
const endedStreamIds = new Set<string>();
let visibleLives: LiveStream[] | null = null;
let livesError: Error | null = null;
let stopLivesSource: (() => void) | null = null;
let livesTicker: number | null = null;
let serverPoll: number | null = null;

function publishLives() {
  const now = Date.now();
  const perHost = new Map<string, RawLive>();
  // Realtime documents first; the server list fills in anything this device could not read.
  for (const stream of [...rawLives, ...serverLives]) {
    if (!stream.id || stream.status !== 'live' || endedStreamIds.has(stream.id) || !isLiveFresh(stream, now)) continue;
    // Unlisted (link only) and private lives are never shown in Live lists.
    if (stream.visibility === 'unlisted' || stream.visibility === 'private') continue;
    const existing = perHost.get(stream.hostId);
    if (!existing || (existing.startedAt || 0) < (stream.startedAt || 0)) perHost.set(stream.hostId, existing && existing.id === stream.id ? { ...stream, ...existing } : stream);
  }
  const next = [...perHost.values()].sort((a, b) => (b.startedAt || 0) - (a.startedAt || 0));
  const changed = !visibleLives || next.length !== visibleLives.length || next.some((item, index) => {
    const before = visibleLives![index];
    return item.id !== before.id || item.viewersCount !== before.viewersCount || item.title !== before.title || item.hostName !== before.hostName || item.hostAvatar !== before.hostAvatar;
  });
  if (!changed) return;
  visibleLives = next;
  livesError = null;
  livesListeners.forEach(listener => listener.onStreams(next));
}

function rememberEnded(previous: RawLive[], current: RawLive[]) {
  const stillLive = new Set(current.filter(item => item.status === 'live').map(item => item.id));
  for (const item of previous) if (!stillLive.has(item.id)) endedStreamIds.add(item.id);
  for (const item of current) if (item.status !== 'live') endedStreamIds.add(item.id);
}

async function pollServerLives() {
  if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
  try {
    const res = await fetch(apiUrl('/api/live/current?all=1'), { cache: 'no-store' });
    if (!res.ok) return;
    const body = await res.json() as { lives?: Array<LiveStream & { updatedAt?: number }> };
    if (!Array.isArray(body.lives)) return;
    serverLives = body.lives.map(item => ({ ...item, updatedAt: Number(item.updatedAt || 0), status: 'live' as const }));
    publishLives();
  } catch { /* offline: realtime listener still works */ }
}

function startLivesSource() {
  const fail = (error: Error) => {
    // The server list keeps lives visible; only report an error when there is nothing to show.
    if (visibleLives?.length) return;
    livesError = error;
    livesListeners.forEach(listener => listener.onError(error));
  };
  const useLegacy = () => {
    stopLivesSource = onSnapshot(query(collection(liveDb, 'liveStreams'), where('isActive', '==', true)), snapshot => {
      const newestPerHost = new Map<string, RawLive>();
      for (const item of snapshot.docs) {
        const stream = legacyToStream(item.id, item.data());
        const existing = newestPerHost.get(stream.hostId);
        if (!existing || (stream.startedAt || 0) > (existing.startedAt || 0)) newestPerHost.set(stream.hostId, stream);
      }
      const next = [...newestPerHost.values()];
      rememberEnded(rawLives, next);
      rawLives = next;
      publishLives();
    }, fail);
  };
  stopLivesSource = onSnapshot(query(hostLivesRef, where('status', '==', 'live')), snapshot => {
    const next = snapshot.docs.map(item => hostLiveToStream(item.id, item.data()));
    rememberEnded(rawLives, next);
    rawLives = next;
    publishLives();
  }, error => {
    // lives/{hostId} rule not published yet: same behaviour from the per-stream documents.
    if ((error as { code?: string }).code === 'permission-denied') { stopLivesSource?.(); useLegacy(); }
    else fail(error);
  });
  // Re-check heartbeats so a host who went silent drops off without any new snapshot.
  livesTicker = window.setInterval(publishLives, 5000);
  // Server-confirmed list every 10 s (and when the app comes back to the foreground).
  void pollServerLives();
  serverPoll = window.setInterval(() => { void pollServerLives(); }, 10_000);
  document.addEventListener('visibilitychange', onLivesVisible);
}

function onLivesVisible() { if (document.visibilityState === 'visible') void pollServerLives(); }

/** Realtime list of lives that are on air now (newest first). Shared by every caller. */
export function listenLiveStreams(onStreams: (streams: LiveStream[]) => void, onError: (error: Error) => void): Unsubscribe {
  const listener: LivesListener = { onStreams, onError };
  livesListeners.add(listener);
  if (!stopLivesSource) startLivesSource();
  else if (visibleLives) onStreams(visibleLives);
  else if (livesError) onError(livesError);
  return () => {
    livesListeners.delete(listener);
    if (livesListeners.size) return;
    stopLivesSource?.();
    stopLivesSource = null;
    if (livesTicker) window.clearInterval(livesTicker);
    livesTicker = null;
    if (serverPoll) window.clearInterval(serverPoll);
    serverPoll = null;
    document.removeEventListener('visibilitychange', onLivesVisible);
    visibleLives = null;
    rawLives = [];
    serverLives = [];
  };
}

/** React hook: lives on air now (null while loading). */
export function useActiveLives(enabled = true): LiveStream[] | null {
  const [streams, setStreams] = useState<LiveStream[] | null>(null);
  useEffect(() => {
    if (!enabled) { setStreams(null); return; }
    return listenLiveStreams(setStreams, () => setStreams([]));
  }, [enabled]);
  return streams;
}

export type HostLiveState = {
  loaded: boolean;
  /** The host's CURRENT live (id = current streamId, liveKitRoom = current room). */
  stream: LiveStream | null;
  /** Only true when the live document says status 'ended' (or the live never existed). */
  ended: boolean;
  /** Host's heartbeat is late (phone app in background / network) — show "Reconnecting", not "Ended". */
  stale: boolean;
  source: 'firestore' | 'server';
};

/**
 * Follow ONE host's live for the player: lives/{hostId} in realtime; when this device can't read it
 * (rules not published, offline cache…) the server is asked every 4 s instead (Admin read).
 * "Ended" comes only from status 'ended' — never from a slow video, an empty room or a token error.
 */
export function listenHostLive(hostId: string, fallbackStreamId: string, onState: (state: HostLiveState) => void): Unsubscribe {
  let closed = false;
  let stopFirestore: (() => void) | null = null;
  let poll: number | null = null;
  let latest: RawLive | null = null;
  let ended = false;
  let source: HostLiveState['source'] = 'firestore';
  const emit = () => {
    if (closed) return;
    onState({ loaded: true, stream: latest, ended, stale: Boolean(latest && !ended && !isLiveFresh(latest)), source });
  };
  const pollServer = () => {
    if (poll !== null || closed) return;
    source = 'server';
    stopFirestore?.();
    stopFirestore = null;
    const check = async () => {
      try {
        const res = await fetch(apiUrl(`/api/live/current?id=${encodeURIComponent(hostId || fallbackStreamId)}`), { cache: 'no-store' });
        if (!res.ok) return; // network / server hiccup: keep the last known state
        const body = await res.json() as { live: (LiveStream & { updatedAt?: number }) | null; state?: { status: string; stale?: boolean } };
        const status = body.state?.status;
        if (status === 'live' && body.live) {
          latest = { ...body.live, updatedAt: Number(body.live.updatedAt || Date.now()), status: 'live' };
          // The server already judged the heartbeat; don't re-judge it with this device's clock.
          if (!body.state?.stale) latest = { ...latest, updatedAt: Date.now() };
          ended = false;
        } else if (status === 'ended' || status === 'missing') {
          ended = true;
        }
        emit();
      } catch { /* offline: keep showing the last known state */ }
    };
    void check();
    poll = window.setInterval(() => { void check(); }, 4000);
  };
  if (!hostId) pollServer();
  else {
    stopFirestore = onSnapshot(doc(liveDb, 'lives', hostId), snapshot => {
      if (closed) return;
      if (!snapshot.exists()) { pollServer(); return; }
      const data = snapshot.data();
      latest = hostLiveToStream(hostId, data);
      ended = data.status === 'ended';
      emit();
    }, () => pollServer());
  }
  const ticker = window.setInterval(() => { if (latest) emit(); }, 5000);
  return () => { closed = true; stopFirestore?.(); if (poll !== null) window.clearInterval(poll); window.clearInterval(ticker); };
}

export function getLiveDiscoveryUserData(userId: string): Promise<LiveDiscoveryUserData> {
  const cached = liveDiscoveryUserDataCache.get(userId);
  if (cached?.promise) return cached.promise;
  if (cached && cached.expiresAt > Date.now() && cached.value) return Promise.resolve(cached.value);

  const promise = Promise.all([
    getDocs(query(collection(db, 'followers'), where('followerId', '==', userId))),
    getDocs(query(collection(db, 'blocks'), where('blockerId', '==', userId))),
    getDocs(query(collection(db, 'blocks'), where('blockedId', '==', userId))),
    getDocs(query(collection(db, 'notifications'), where('userId', '==', userId), where('type', '==', 'live_stream'), where('read', '==', false), limit(99)))
  ]).then(([following, blocks, blockedBy, notifications]) => {
    const value = {
      followingIds: following.docs.map(item => String(item.data().followingId || '')).filter(Boolean),
      blockedIds: blocks.docs.map(item => String(item.data().blockedId || '')).filter(Boolean),
      blockedByIds: blockedBy.docs.map(item => String(item.data().blockerId || '')).filter(Boolean),
      notificationCount: notifications.size
    };
    liveDiscoveryUserDataCache.set(userId, { expiresAt: Date.now() + LIVE_DISCOVERY_CACHE_TTL_MS, value });
    return value;
  }, error => {
    liveDiscoveryUserDataCache.delete(userId);
    throw error;
  });
  liveDiscoveryUserDataCache.set(userId, { expiresAt: 0, promise });
  return promise;
}

export function listenFollowingIds(userId: string, onIds: (ids: string[]) => void, onError?: (error: Error) => void): Unsubscribe {
  if (!userId) { onIds([]); return () => {}; }
  return onSnapshot(query(collection(db, 'followers'), where('followerId', '==', userId)), snapshot => {
    onIds(snapshot.docs.map(item => String(item.data().followingId || '')).filter(Boolean));
  }, error => onError?.(error));
}

export function listenBlockIds(userId: string, onIds: (ids: string[]) => void, onError?: (error: Error) => void): Unsubscribe {
  if (!userId) { onIds([]); return () => {}; }
  return onSnapshot(query(collection(db, 'blocks'), where('blockerId', '==', userId)), snapshot => {
    onIds(snapshot.docs.map(item => String(item.data().blockedId || '')).filter(Boolean));
  }, error => onError?.(error));
}

export function listenBlockedByIds(userId: string, onIds: (ids: string[]) => void, onError?: (error: Error) => void): Unsubscribe {
  if (!userId) { onIds([]); return () => {}; }
  return onSnapshot(query(collection(db, 'blocks'), where('blockedId', '==', userId)), snapshot => {
    onIds(snapshot.docs.map(item => String(item.data().blockerId || '')).filter(Boolean));
  }, error => onError?.(error));
}

export function listenFollowingState(followerId: string, followingId: string, onFollowing: (following: boolean) => void): Unsubscribe {
  return onSnapshot(doc(db, 'followers', pairId(followerId, followingId)), snapshot => onFollowing(snapshot.exists()));
}

/** IDs of everyone who follows `userId` (live). */
export function listenFollowerIds(userId: string, onIds: (ids: string[]) => void, onError?: (error: Error) => void): Unsubscribe {
  return onSnapshot(query(collection(db, 'followers'), where('followingId', '==', userId)), snapshot => {
    onIds(snapshot.docs.map(item => String(item.data().followerId || '')).filter(Boolean));
  }, error => onError?.(error));
}

/**
 * Follower count with an aggregation query (1 read per 1,000 followers) instead of a listener that
 * downloads every follower document. Cached for 5 minutes; follow / unfollow in this app refreshes it.
 */
const FOLLOWER_COUNT_TTL_MS = 5 * 60 * 1000;
const followerCounts = new Map<string, { at: number; count: number; pending?: Promise<number> }>();
const followerCountListeners = new Map<string, Set<(count: number) => void>>();

function loadFollowerCount(userId: string, force = false): Promise<number> {
  const cached = followerCounts.get(userId);
  if (cached?.pending) return cached.pending;
  if (!force && cached && Date.now() - cached.at < FOLLOWER_COUNT_TTL_MS) return Promise.resolve(cached.count);
  const pending = getCountFromServer(query(collection(db, 'followers'), where('followingId', '==', userId)))
    .then(result => result.data().count)
    .catch(() => cached?.count ?? 0)
    .then(count => {
      followerCounts.set(userId, { at: Date.now(), count });
      followerCountListeners.get(userId)?.forEach(listener => listener(count));
      return count;
    });
  followerCounts.set(userId, { at: cached?.at ?? 0, count: cached?.count ?? 0, pending });
  return pending;
}

export function listenFollowerCount(userId: string, onCount: (count: number) => void): Unsubscribe {
  if (!userId) { onCount(0); return () => {}; }
  const listeners = followerCountListeners.get(userId) ?? new Set();
  listeners.add(onCount);
  followerCountListeners.set(userId, listeners);
  const cached = followerCounts.get(userId);
  if (cached && !cached.pending && Date.now() - cached.at < FOLLOWER_COUNT_TTL_MS) onCount(cached.count);
  else void loadFollowerCount(userId);
  return () => { listeners.delete(onCount); };
}

export async function followCreator(followerId: string, followingId: string): Promise<void> {
  if (followerId === followingId) throw new Error('You cannot follow your own account.');
  const [blockedByMe, blockedMe] = await Promise.all([
    getDoc(doc(db, 'blocks', pairId(followerId, followingId))),
    getDoc(doc(db, 'blocks', pairId(followingId, followerId)))
  ]);
  if (blockedByMe.exists() || blockedMe.exists()) throw new Error('Following is unavailable for this account.');
  await setDoc(doc(db, 'followers', pairId(followerId, followingId)), { followerId, followingId, createdAt: Date.now() });
  void loadFollowerCount(followingId, true);
}

export async function unfollowCreator(followerId: string, followingId: string): Promise<void> {
  await deleteDoc(doc(db, 'followers', pairId(followerId, followingId)));
  void loadFollowerCount(followingId, true);
}

export async function blockLiveUser(blockerId: string, blockedId: string): Promise<void> {
  if (!blockerId || blockerId === blockedId) throw new Error('You cannot block this account.');
  const blockRef = doc(db, 'blocks', pairId(blockerId, blockedId));
  if (!(await getDoc(blockRef)).exists()) await setDoc(blockRef, { blockerId, blockedId, createdAt: Date.now(), source: 'live' });
  await deleteDoc(doc(db, 'followers', pairId(blockerId, blockedId))).catch(() => {});
  await deleteDoc(doc(db, 'followers', pairId(blockedId, blockerId))).catch(() => {});
}

export async function unblockLiveUser(blockerId: string, blockedId: string): Promise<void> {
  await deleteDoc(doc(db, 'blocks', pairId(blockerId, blockedId)));
}

export async function reportLiveTarget(input: { reporterId: string; targetUserId: string; streamId?: string; reason: LiveReportReason }): Promise<void> {
  const { reporterId, targetUserId, streamId, reason } = input;
  if (!reporterId || !targetUserId || reporterId === targetUserId) throw new Error('This report could not be submitted.');
  if (!streamId) {
    await setDoc(doc(db, 'reports', `profile_${targetUserId}_${reporterId}`), {
      reporterId, targetUserId, streamId: null, reason, status: 'pending', createdAt: Date.now()
    });
    return;
  }
  const reportRef = doc(db, 'reports', pairId(streamId, reporterId));
  const streamRef = doc(db, 'liveStreams', streamId);
  await runTransaction(db, async transaction => {
    const [report, stream] = await Promise.all([transaction.get(reportRef), transaction.get(streamRef)]);
    if (report.exists()) throw new Error('You have already reported this live.');
    if (!stream.exists()) throw new Error('This live stream is no longer available.');
    const data = stream.data();
    const reportCount = Number(data.reportCount || 0) + 1;
    transaction.set(reportRef, { reporterId, targetUserId, streamId, reason, status: 'pending', createdAt: Date.now() });
    transaction.update(streamRef, { reportCount, underReview: reportCount >= 3 });
  });
}

/* ------------------------------------------------------------------ live chat
 * Saved and read through the Echat server (it checks the login and writes with full rights), so
 * every signed-in person can comment on every live. One shared list per live:
 *  - your own comment shows at once (then swaps for the saved copy),
 *  - other people's comments arrive instantly over the socket (window event "echat:live-chat"),
 *  - the list is re-read from the server every 2 s as a backup (and is what a refresh shows).
 */
interface ChatRoom { items: Map<string, LiveComment>; deleted: Set<string>; listeners: Set<(comments: LiveComment[]) => void>; timer?: number; failed?: boolean }
const chatRooms = new Map<string, ChatRoom>();
const chatRoom = (streamId: string) => {
  let room = chatRooms.get(streamId);
  if (!room) { room = { items: new Map(), deleted: new Set(), listeners: new Set() }; chatRooms.set(streamId, room); }
  return room;
};
const emitChat = (streamId: string) => {
  const room = chatRooms.get(streamId);
  if (!room) return;
  const list = [...room.items.values()].filter(item => !room.deleted.has(item.id)).sort((a, b) => a.createdAt - b.createdAt).slice(-200);
  room.listeners.forEach(fn => fn(list));
};
export function addLiveCommentLocally(streamId: string, comment: LiveComment): void {
  if (!streamId || !comment?.id) return;
  const room = chatRoom(streamId);
  if (room.deleted.has(comment.id)) return;
  // The saved copy replaces my "sending" copy of the same text.
  if (!comment.pending) for (const [id, item] of room.items) if (item.pending && item.userId === comment.userId && item.text === comment.text) room.items.delete(id);
  room.items.set(comment.id, comment);
  emitChat(streamId);
}
export function removeLiveCommentLocally(streamId: string, commentId: string): void {
  const room = chatRoom(streamId);
  room.deleted.add(commentId);
  room.items.delete(commentId);
  emitChat(streamId);
}
async function pollChat(streamId: string, onError?: (error: Error) => void): Promise<void> {
  const room = chatRooms.get(streamId);
  if (!room) return;
  try {
    const list = await api.getLiveComments(streamId);
    const fresh = new Map(list.filter(item => !room.deleted.has(item.id)).map(item => [item.id, item]));
    // Keep what arrived in the last few seconds (socket / my own sending copy) until the server list has it.
    const recent = Date.now() - 8000;
    for (const [id, item] of room.items) if (!fresh.has(id) && (item.pending || item.createdAt > recent)) fresh.set(id, item);
    for (const item of list) for (const [id, mine] of fresh) if (mine.pending && mine.userId === item.userId && mine.text === item.text) fresh.delete(id);
    room.items = fresh;
    room.failed = false;
    emitChat(streamId);
  } catch (error) {
    if (!room.failed) onError?.(error instanceof Error ? error : new Error('Could not load comments'));
    room.failed = true;
  }
}
if (typeof window !== 'undefined') {
  window.addEventListener('echat:live-chat', event => {
    const data = (event as CustomEvent<{ type?: string; streamId?: string; comment?: LiveComment; commentId?: string }>).detail || {};
    if (!data.streamId) return;
    if (data.type === 'live_comment' && data.comment) addLiveCommentLocally(data.streamId, data.comment);
    if (data.type === 'live_comment_deleted' && data.commentId) removeLiveCommentLocally(data.streamId, data.commentId);
  });
}

/** Hearts from other people on this live (from the Echat server over the socket), and "you were timed out". */
export function onLiveStreamNews(streamId: string, handlers: { reactions?: (items: Array<{ userId: string; emoji: string; count: number }>) => void; timedOut?: (expiresAt: number) => void }): () => void {
  const listener = (event: Event) => {
    const data = (event as CustomEvent<{ type?: string; streamId?: string; items?: Array<{ userId: string; emoji: string; count: number }>; expiresAt?: number }>).detail || {};
    if (!streamId || data.streamId !== streamId) return;
    if (data.type === 'live_stream_reaction' && Array.isArray(data.items)) handlers.reactions?.(data.items);
    if (data.type === 'live_timeout' && data.expiresAt) handlers.timedOut?.(Number(data.expiresAt));
  };
  window.addEventListener('echat:live-chat', listener);
  return () => window.removeEventListener('echat:live-chat', listener);
}

export function listenLiveComments(streamId: string, onComments: (comments: LiveComment[]) => void, onError?: (error: Error) => void): Unsubscribe {
  if (!streamId) { onComments([]); return () => {}; }
  const room = chatRoom(streamId);
  room.listeners.add(onComments);
  if (room.items.size) emitChat(streamId); else onComments([]);
  if (!room.timer) {
    void pollChat(streamId, onError);
    // New comments arrive over the socket; this re-read is the backup (answered from the server's memory).
    room.timer = window.setInterval(() => { if (document.visibilityState !== 'hidden') void pollChat(streamId, onError); }, 3000);
  }
  return () => {
    room.listeners.delete(onComments);
    if (!room.listeners.size) { window.clearInterval(room.timer); room.timer = undefined; }
  };
}

/** Sends still in progress, and ids of sends that failed (pressing Send again re-uses the id: no duplicates). */
const sendingComments = new Map<string, Promise<LiveComment>>();
const failedComments = new Map<string, { clientId: string; at: number }>();
const newClientId = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`);

/** Send a comment: shows at once for me, saved by the server, then everyone sees it. Throws if not saved. */
export function addLiveComment(streamId: string, comment: Omit<LiveComment, 'id'>): Promise<LiveComment> {
  const key = [streamId, comment.userId, comment.kind || '', comment.replyTo?.id || '', comment.text].join('\u0001');
  const running = sendingComments.get(key);
  if (running) return running; // double tap / Enter twice: one comment
  const earlier = failedComments.get(key);
  const clientId = earlier && Date.now() - earlier.at < 2 * 60_000 ? earlier.clientId : newClientId();
  const tempId = `tmp_${clientId}`;
  const work = (async () => {
    addLiveCommentLocally(streamId, { ...comment, id: tempId, pending: true });
    const body = { text: comment.text, clientId, ...(comment.kind === 'question' ? { kind: 'question' as const } : {}), ...(comment.replyTo ? { replyTo: comment.replyTo } : {}) };
    try {
      let saved: LiveComment;
      try { saved = await api.postLiveComment(streamId, body); }
      catch (error) {
        if (!(error as { retry?: boolean }).retry) throw error;
        await new Promise(resolve => window.setTimeout(resolve, 1500));
        saved = await api.postLiveComment(streamId, body);
      }
      failedComments.delete(key);
      chatRoom(streamId).items.delete(tempId);
      addLiveCommentLocally(streamId, saved);
      return saved;
    } catch (error) {
      failedComments.set(key, { clientId, at: Date.now() });
      chatRoom(streamId).items.delete(tempId);
      emitChat(streamId);
      throw error;
    }
  })().finally(() => sendingComments.delete(key));
  sendingComments.set(key, work);
  return work;
}

// Back online / back in the app / socket reconnected: read the chat again at once, so nothing is missed.
if (typeof window !== 'undefined') {
  const catchUp = () => { if (document.visibilityState !== 'hidden') for (const [streamId, room] of chatRooms) if (room.listeners.size) void pollChat(streamId); };
  window.addEventListener('online', catchUp);
  window.addEventListener(RECONNECTED_EVENT, catchUp);
  document.addEventListener('visibilitychange', catchUp);
}

export async function deleteLiveComment(streamId: string, commentId: string): Promise<void> {
  await api.deleteLiveComment(streamId, commentId);
  removeLiveCommentLocally(streamId, commentId);
}

/** Host / co-host: block a viewer from this host's lives and remove their comments here. */
export async function blockLiveViewer(streamId: string, userId: string): Promise<void> {
  await api.blockLiveViewer(streamId, userId);
  const room = chatRoom(streamId);
  for (const [id, item] of room.items) if (item.userId === userId) room.deleted.add(id);
  emitChat(streamId);
}

/** Host / moderator with the timeout permission: through the server (it checks who may, and refuses their comments at once). */
export async function timeoutLiveUser(streamId: string, _hostId: string, userId: string, minutes = 10): Promise<void> {
  await api.timeoutLiveUser(streamId, userId, minutes);
}

export function listenLiveNotifications(userId: string, onCount: (count: number) => void): Unsubscribe {
  if (!userId) { onCount(0); return () => {}; }
  return onSnapshot(query(collection(db, 'notifications'), where('userId', '==', userId), where('type', '==', 'live_stream'), where('read', '==', false), limit(99)), snapshot => {
    onCount(snapshot.size);
  });
}

export async function markLiveNotificationsRead(userId: string): Promise<void> {
  const snapshot = await getDocs(query(collection(db, 'notifications'), where('userId', '==', userId), where('type', '==', 'live_stream'), where('read', '==', false), limit(450)));
  const unread = snapshot.docs;
  if (!unread.length) return;
  const batch = writeBatch(db);
  unread.slice(0, 450).forEach(item => batch.update(item.ref, { read: true }));
  await batch.commit();
}

export function listenAdminLiveReports(onReports: (reports: Array<{ id: string; reporterId: string; targetUserId: string; streamId?: string; reason: string; createdAt: number; status: string }>) => void, onError: (error: Error) => void): Unsubscribe {
  return onSnapshot(query(collection(db, 'reports'), orderBy('createdAt', 'desc'), limit(100)), snapshot => {
    onReports(snapshot.docs.map(item => ({ id: item.id, ...item.data() } as { id: string; reporterId: string; targetUserId: string; streamId?: string; reason: string; createdAt: number; status: string })).filter(item => item.status === 'pending'));
  }, onError);
}

export async function resolveLiveReport(reportId: string, status: 'reviewed' | 'dismissed'): Promise<void> {
  const reportRef = doc(db, 'reports', reportId);
  const report = await getDoc(reportRef);
  const streamId = report.data()?.streamId;
  await updateDoc(reportRef, { status, reviewedAt: Date.now() });
  if (status === 'dismissed' && typeof streamId === 'string' && streamId) {
    const pending = await getDocs(query(collection(db, 'reports'), where('streamId', '==', streamId)));
    if (!pending.docs.some(item => item.id !== reportId && item.data().status === 'pending')) {
      await updateDoc(doc(db, 'liveStreams', streamId), { underReview: false, reviewedAt: Date.now() });
    }
  }
}

export async function banLiveUser(userId: string): Promise<void> {
  await updateDoc(doc(db, 'users', userId), { isBlocked: true, liveAccess: 'blocked' });
}
