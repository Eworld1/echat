import { getGoLiveEligibility } from '../src/config/featureFlags.js';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { randomBytes } from 'node:crypto';
import type { App } from 'firebase-admin/app';
import type { CollectionReference, DocumentData, Firestore } from 'firebase-admin/firestore';
import { AccessToken, RoomServiceClient, TwirpError } from 'livekit-server-sdk';
import { importX509, jwtVerify, type JWTPayload } from 'jose';
import { resolveLiveCreatedAt } from './live-age.js';

export type ApiRequest = IncomingMessage & { body?: any; query?: Record<string, string | string[] | undefined> };
export type ApiResponse = ServerResponse;

const configuredOrigins = (process.env.CORS_ORIGIN || 'https://echat-ivory.vercel.app')
  .split(',')
  .map(origin => origin.trim())
  .filter(origin => origin && origin !== '*');
const vercelOrigin = process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : '';

export function applyLiveCors(req: ApiRequest, res: ApiResponse): void {
  const origin = typeof req.headers.origin === 'string' ? req.headers.origin : '';
  if (origin && (configuredOrigins.includes(origin) || origin === vercelOrigin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, x-firebase-id-token, x-live-auth-token, x-user-id, x-developer-key, x-page-id, x-app-pin');
  res.setHeader('Access-Control-Max-Age', '86400');
}

export function handleLiveOptions(req: ApiRequest, res: ApiResponse): boolean {
  if (req.method !== 'OPTIONS') return false;
  applyLiveCors(req, res);
  res.statusCode = 204;
  res.end();
  return true;
}

const projectId = (process.env.FIREBASE_PROJECT_ID || 'echat-studio-6e215').trim();
const databaseId = (process.env.FIREBASE_DATABASE_ID || 'ai-studio-echat-134f096e-b18d-4bb7-870d-d4f7fa96d17d').trim();
/**
 * The app's own database (follows, account blocks, Live-tab notices, reports): the website and the Echat server
 * save them there. Lives stay in FIREBASE_DATABASE_ID. Same instance when both ids are the same.
 */
const appDatabaseId = (process.env.APP_FIREBASE_DATABASE_ID || 'ai-studio-echat-134f096e-b18d-4bb7-870d-d4f7fa96d17d').trim();
const rawCredential = process.env.FIREBASE_SERVICE_ACCOUNT_JSON?.trim() || '';
let adminApp: App | null = null;
let firestoreInstance: Firestore | null = null;
let appFirestoreInstance: Firestore | null = null;
if (rawCredential) {
  try {
    const parsed = JSON.parse(rawCredential.startsWith('{') ? rawCredential : Buffer.from(rawCredential, 'base64').toString('utf8'));
    if (typeof parsed.private_key === 'string') parsed.private_key = parsed.private_key.replace(/\\n/g, '\n');
    const [appSdk, firestoreSdk] = await Promise.all([import('firebase-admin/app'), import('firebase-admin/firestore')]);
    const appName = 'echat-vercel-live-service-account';
    adminApp = appSdk.getApps().find(app => app.name === appName) || appSdk.initializeApp({ projectId, credential: appSdk.cert(parsed) }, appName);
    firestoreInstance = firestoreSdk.getFirestore(adminApp, databaseId);
    appFirestoreInstance = appDatabaseId === databaseId ? firestoreInstance : firestoreSdk.getFirestore(adminApp, appDatabaseId);
  } catch (error) {
    console.warn('[Vercel Live API] FIREBASE_SERVICE_ACCOUNT_JSON is invalid; Firestore live APIs will return a configuration error.', error instanceof Error ? error.message : error);
  }
} else {
  console.warn('[Vercel Live API] FIREBASE_SERVICE_ACCOUNT_JSON is unset; ADC is disabled and Firestore live APIs are unavailable.');
}

/** True when FIREBASE_SERVICE_ACCOUNT_JSON loaded successfully (never exposes the credential). */
export function isFirestoreConfigured(): boolean {
  return Boolean(firestoreInstance);
}

/** Which live-video settings are present. Booleans only; secrets are never returned. */
export function liveConfigStatus() {
  const missing: string[] = [];
  if (!liveKitUrl) missing.push('LIVEKIT_URL');
  if (!liveKitApiKey) missing.push('LIVEKIT_API_KEY');
  if (!liveKitApiSecret) missing.push('LIVEKIT_API_SECRET');
  if (!firestoreInstance) missing.push('FIREBASE_SERVICE_ACCOUNT_JSON');
  return {
    liveKitUrl: Boolean(liveKitUrl),
    liveKitApiKey: Boolean(liveKitApiKey),
    liveKitApiSecret: Boolean(liveKitApiSecret),
    liveKitUrlLooksValid: /^wss?:\/\//i.test(liveKitUrl),
    firebaseAdmin: Boolean(firestoreInstance),
    missing,
    ready: missing.length === 0
  };
}

/** Allowed categories/locations for every live source (phone camera and streaming software). */
export const LIVE_CATEGORY_VALUES = [
  'Music', 'Gaming', 'News', 'Sports', 'Education', 'Comedy', 'Religion', 'Business', 'Talk Show', 'Other',
  // Older categories (lives already created with them stay valid).
  'Just Chatting', 'Church', 'Market / Selling'
];

/**
 * Go Live setup (YouTube-style) saved on the live: details, audience, visibility, stream settings
 * and which engagement features the host turned on. Everything is checked and trimmed here.
 */
export interface LiveSetupFields {
  description: string;
  thumbnailUrl: string;
  visibility: 'public' | 'unlisted' | 'private';
  madeForKids: boolean;
  ageRestricted: boolean;
  streamType: 'camera' | 'screen' | 'software';
  quality: 'auto' | '1080p' | '720p' | '480p' | '360p';
  latency: 'ultra-low' | 'low' | 'normal';
  features: { superChat: boolean; superStickers: boolean; gifts: boolean; membersOnlyChat: boolean; pollsQa: boolean; shopping: boolean };
  productIds: string[];
}
const pick = <T extends string>(value: unknown, allowed: readonly T[], fallback: T): T => (allowed.includes(value as T) ? value as T : fallback);
export function readLiveSetup(body: Record<string, unknown> | undefined): LiveSetupFields {
  const source = body || {};
  const features = (source.features && typeof source.features === 'object' ? source.features : {}) as Record<string, unknown>;
  const thumbnail = typeof source.thumbnailUrl === 'string' && /^https:\/\//i.test(source.thumbnailUrl) ? source.thumbnailUrl.slice(0, 500) : '';
  return {
    description: typeof source.description === 'string' ? source.description.trim().slice(0, 2000) : '',
    thumbnailUrl: thumbnail,
    visibility: pick(source.visibility, ['public', 'unlisted', 'private'] as const, 'public'),
    madeForKids: source.madeForKids === true,
    ageRestricted: source.ageRestricted === true && source.madeForKids !== true,
    streamType: pick(source.streamType, ['camera', 'screen', 'software'] as const, 'camera'),
    quality: pick(source.quality, ['auto', '1080p', '720p', '480p', '360p'] as const, 'auto'),
    latency: pick(source.latency, ['ultra-low', 'low', 'normal'] as const, 'ultra-low'),
    features: {
      superChat: features.superChat !== false,
      superStickers: features.superStickers !== false,
      gifts: features.gifts !== false,
      membersOnlyChat: features.membersOnlyChat === true,
      pollsQa: features.pollsQa !== false,
      shopping: features.shopping === true
    },
    productIds: Array.isArray(source.productIds) ? source.productIds.filter((id: unknown): id is string => typeof id === 'string' && id.length < 200).slice(0, 10) : []
  };
}
export const LIVE_LOCATION_VALUES = ['Freetown', 'Bo', 'Kenema', 'Makeni', 'Other'];

/**
 * Facebook-style single source of truth: ONE document per host, lives/{hostUserId}
 *   { status: 'live' | 'ended', streamId, hostId, hostName, hostAvatar, title, category, location,
 *     startedAt, viewerCount, updatedAt (heartbeat), endedAt, liveKitRoom, source }
 * Viewers discover lives from it (status == 'live') and join the host's CURRENT stream through it.
 * Each broadcast still has its own liveStreams/{streamId} record (comments, viewers, reports), so a
 * new live never mixes with an old one. Only the server (Admin SDK) writes either collection.
 */
/**
 * Viewers treat a camera live whose heartbeat is older than this as "host away". Every open Echat app listens
 * to lives/{hostId}, so each write there is read again by every one of them: the host's phone still says
 * "on air" every 10 s, but lives/{hostId} is written at most every LIVE_POINTER_WRITE_MS and the live's own
 * record every LIVE_STREAM_BEAT_WRITE_MS (phones on the older app judge with 30 s, so the pointer stays < 30 s).
 */
export const LIVE_HEARTBEAT_STALE_MS = 90_000;
/** The server permanently ends a camera live with no heartbeat for this long (grace for a network change). */
export const LIVE_HEARTBEAT_EXPIRE_MS = 180_000;
export const LIVE_POINTER_WRITE_MS = 15_000;
export const LIVE_STREAM_BEAT_WRITE_MS = 60_000;
/** The live's viewer count is saved at most this often (every viewer's screen re-reads the record). */
export const LIVE_VIEWER_COUNT_WRITE_MS = 10_000;

export function hostLiveRef(hostId: string) {
  return requireFirestore().collection('lives').doc(hostId);
}

/** Streaming-software (RTMP) lives have no app heartbeat; LiveKit's ingress webhooks end them. */
export function isHeartbeatStale(data: Record<string, any> | undefined, maxAgeMs = LIVE_HEARTBEAT_STALE_MS): boolean {
  if (!data || data.source === 'rtmp') return false;
  const last = Number(data.updatedAt ?? data.heartbeatAt ?? data.startedAt ?? 0);
  return !last || Date.now() - last > maxAgeMs;
}

/** Write lives/{hostId} for a stream that just went live. */
export async function publishHostLive(live: Record<string, any>): Promise<void> {
  const now = Date.now();
  await hostLiveRef(String(live.hostId)).set({
    status: 'live',
    streamId: live.id,
    hostId: live.hostId,
    hostName: live.hostName || '',
    hostAvatar: live.hostAvatar || '',
    isHostVerified: live.isHostVerified === true,
    title: live.title || '',
    category: live.category || 'Just Chatting',
    location: live.location || '',
    // Unlisted / private lives are not shown in Live lists (only by link / to followers).
    visibility: live.visibility || 'public',
    thumbnailUrl: live.thumbnailUrl || '',
    ageRestricted: live.ageRestricted === true,
    source: live.source || 'camera',
    liveKitRoom: live.liveKitRoom || '',
    roomName: live.liveKitRoom || '',
    ingressId: live.ingressId || null,
    // Viewers play the LiveKit room (WebRTC) through /api/live/watch?hostId=…; this is the server to connect to.
    playbackUrl: liveKitUrl || '',
    isLive: true,
    startedAt: live.startedAt || now,
    updatedAt: now,
    viewerCount: 0,
    endedAt: null,
    endedReason: null,
    holdUntilOffAir: false
  });
}

/** Set lives/{hostId} to ended, but only while it still points at this stream (or any stream when omitted). */
export async function endHostLive(hostId: string, streamId: string | null, reason: string): Promise<void> {
  if (!hostId) return;
  const ref = hostLiveRef(hostId);
  const snapshot = await ref.get();
  const data = snapshot.data();
  if (!snapshot.exists || data?.status !== 'live' || (streamId && data.streamId !== streamId)) return;
  await ref.update({ status: 'ended', isLive: false, endedAt: Date.now(), endedReason: reason });
}

/**
 * Recount unique viewers (presence docs). The live's record is written only when the number changed, and at most
 * every LIVE_VIEWER_COUNT_WRITE_MS: a skipped change is saved by the host's next heartbeat (10 s), which also
 * carries the count to lives/{hostId} in the write it makes anyway — viewers coming and going never write there.
 */
export async function recountLiveViewers(streamId: string, known?: Record<string, unknown>): Promise<number> {
  const ref = requireFirestore().collection('liveStreams').doc(streamId);
  const aggregate = await ref.collection('viewers').count().get();
  const count = aggregate.data().count;
  const data = known || (await ref.get()).data();
  if (!data) return count;
  const update = viewerCountUpdate(data, count);
  if (update && Date.now() - Number(data.viewersCountAt || 0) >= LIVE_VIEWER_COUNT_WRITE_MS) await ref.update(update);
  // The exact peak, kept in a small record no screen listens to (the live's own record may skip a short peak).
  if (count > Number(data.peakViewers || 0)) {
    const peakRef = ref.collection('meta').doc('peak');
    await requireFirestore().runTransaction(async tx => {
      const stored = Number((await tx.get(peakRef)).get('peakViewers') || 0);
      if (count > stored) tx.set(peakRef, { peakViewers: count, at: Date.now() }, { merge: true });
    }).catch(error => console.warn('[Vercel Live API] peak not saved', error instanceof Error ? error.message : error));
  }
  return count;
}

/** The fields to save when the live's viewer count changed (null when nothing changed). */
export function viewerCountUpdate(data: Record<string, unknown>, count: number): Record<string, number> | null {
  if (Number(data.viewersCount || 0) === count) return null;
  return { viewersCount: count, peakViewers: Math.max(Number(data.peakViewers || 0), count), viewersCountAt: Date.now() };
}

/* ------------------------------------------------------------------ scheduled lives + "is live" notices */
/** A restart of the same broadcast (crash, network, Go Live again) within this time notifies nobody again. */
export const LIVE_NOTICE_REPEAT_MS = 30 * 60_000;
/** A live started this long before / after a scheduled time is that scheduled live. */
const SCHEDULE_EARLY_MS = 30 * 60_000;
const SCHEDULE_LATE_MS = 3 * 60 * 60_000;

/**
 * The host goes live: their scheduled live for about now (30 min early to 3 h late) becomes this live
 * (status 'started', streamId), so its countdown disappears. Returns who tapped "Notify me" on it.
 */
export async function linkScheduledLive(hostId: string, streamId: string): Promise<string[]> {
  const database = requireFirestore();
  const now = Date.now();
  const mine = await database.collection('scheduledLives').where('hostId', '==', hostId).limit(40).get();
  const due = mine.docs
    .filter(item => item.get('status') === 'scheduled' && Number(item.get('scheduledFor')) <= now + SCHEDULE_EARLY_MS && Number(item.get('scheduledFor')) >= now - SCHEDULE_LATE_MS)
    .sort((a, b) => Math.abs(Number(a.get('scheduledFor')) - now) - Math.abs(Number(b.get('scheduledFor')) - now))[0];
  if (!due) return [];
  await due.ref.update({ status: 'started', streamId, startedAt: now });
  const reminders = await due.ref.collection('reminders').limit(1000).get();
  return reminders.docs.map(item => item.id);
}

/**
 * "{host} is live" in the Live tab (Firestore notifications), sent ONCE per broadcast: followers are told only
 * if the host was not announced in the last 30 minutes (a transaction, so two start requests can't both send);
 * people who tapped "Notify me" on the scheduled live are always told (they asked about this one). Blocked
 * people (either way) are never told. Each person gets at most one notice.
 */
export async function notifyLiveAudience(host: { uid: string; name: string }, streamId: string, title: string, visibility: string, reminderIds: string[] = []): Promise<number> {
  const database = requireFirestore();
  const noticeRef = database.collection('liveNotices').doc(host.uid);
  const now = Date.now();
  const announceFollowers = visibility !== 'unlisted' && await database.runTransaction(async tx => {
    const last = (await tx.get(noticeRef)).data();
    if (last && now - Number(last.at || 0) < LIVE_NOTICE_REPEAT_MS) return false;
    tx.set(noticeRef, { at: now, streamId });
    return true;
  });
  // Follows and account blocks are saved by the app in its own database; bans made in a live are in the live
  // database. The Live tab reads its notices from the app's database, so they are written there.
  const appDatabase = requireAppFirestore();
  const blockDatabases = liveAndAppFirestores();
  const [followers, ...blockLists] = await Promise.all([
    announceFollowers ? appDatabase.collection('followers').where('followingId', '==', host.uid).limit(1000).get().then(result => result.docs.map(item => String(item.get('followerId') || ''))) : Promise.resolve([] as string[]),
    ...blockDatabases.flatMap(store => [
      store.collection('blocks').where('blockerId', '==', host.uid).get().then(result => result.docs.map(item => String(item.get('blockedId') || ''))),
      store.collection('blocks').where('blockedId', '==', host.uid).get().then(result => result.docs.map(item => String(item.get('blockerId') || '')))
    ])
  ]);
  const blocked = new Set(blockLists.flat());
  const audience = [...new Set([...followers, ...reminderIds])].filter(id => id && id !== host.uid && !blocked.has(id));
  for (let start = 0; start < audience.length; start += 400) {
    const batch = appDatabase.batch();
    for (const userId of audience.slice(start, start + 400)) {
      // One id per person per live: a retried request overwrites instead of adding a second notice.
      batch.set(appDatabase.collection('notifications').doc(`live_${streamId}_${userId}`.slice(0, 1400)), { userId, actorId: host.uid, type: 'live_stream', targetId: streamId, message: `${host.name} is live: ${title}`, read: false, createdAt: now });
    }
    await batch.commit();
  }
  return audience.length;
}

/** Mark a live stream as ended (idempotent), and its host's lives/{hostId} entry too. */
export async function markLiveEnded(streamId: string, reason: string): Promise<void> {
  const ref = requireFirestore().collection('liveStreams').doc(streamId);
  const snapshot = await ref.get();
  if (!snapshot.exists) return;
  const data = snapshot.data() || {};
  if (data.isActive === true) {
    const endedAt = Date.now();
    await ref.update({ isActive: false, endedAt, endedReason: reason });
    // Watch time of people still watching ends with the live; the final numbers are kept on the live.
    await finishLiveStats(streamId, { ...data, isActive: false, endedAt }).catch(error => console.warn('[Vercel Live API] final live numbers failed', error instanceof Error ? error.message : error));
  }
  await endHostLive(String(data.hostId || ''), streamId, reason);
}

/* ------------------------------------------------------------------ live numbers (host analytics) */
/**
 * Watch time: each viewer's presence doc (viewers/{uid}) holds when the current watching started (joinedAt).
 * When they leave (or LiveKit says they left, or the live ends) that time is added to seen/{uid}.watchMs.
 * Only those small docs are written: no viewer listens to them, so this costs no extra reads for anyone.
 * Lives started before this was built have no `watchTracked` and show no watch time (never a guess).
 */
export async function creditWatchTime(streamId: string, uid: string, live: Record<string, unknown>, opts: { remove?: boolean; restart?: boolean } = {}): Promise<number> {
  const ref = requireFirestore().collection('liveStreams').doc(streamId);
  const viewer = ref.collection('viewers').doc(uid);
  const snap = await viewer.get();
  if (!snap.exists) return 0;
  const now = Date.now();
  const until = live.isActive === true ? now : Math.min(now, Number(live.endedAt || now));
  const watched = Math.max(0, until - Number(snap.get('joinedAt') || until));
  if (watched && live.watchTracked === true) {
    const { FieldValue } = await import('firebase-admin/firestore');
    await ref.collection('seen').doc(uid).set({ watchMs: FieldValue.increment(watched) }, { merge: true });
  }
  if (opts.remove) await viewer.delete();
  else if (opts.restart) await viewer.update({ joinedAt: now });
  return watched;
}

export interface LiveStats {
  isActive: boolean;
  viewersNow: number;
  peakViewers: number;
  totalViews: number;
  /** null: this live started before watch time was recorded. */
  watchMs: number | null;
  avgWatchMs: number | null;
  comments: number;
  heldComments: number;
  reactions: number;
  likes: number;
  shares: number;
  /** People who started following during the live and still follow. null: could not be counted. */
  newFollowers: number | null;
  durationSec: number;
  at: number;
}

/** The host's numbers for one live, counted on the server from the real records (aggregation reads only). */
export async function computeLiveStats(streamId: string, live: DocumentData): Promise<LiveStats> {
  const database = requireFirestore();
  const { AggregateField } = await import('firebase-admin/firestore');
  const ref = database.collection('liveStreams').doc(streamId);
  const now = Date.now();
  const startedAt = Number(live.startedAt || now);
  const until = live.isActive === true ? now : Number(live.endedAt || now);
  const tracked = live.watchTracked === true;
  const [present, seen, comments, held, followers, peak] = await Promise.all([
    ref.collection('viewers').aggregate({ count: AggregateField.count(), joined: AggregateField.sum('joinedAt') }).get(),
    tracked ? ref.collection('seen').aggregate({ watch: AggregateField.sum('watchMs') }).get() : Promise.resolve(null),
    ref.collection('comments').count().get(),
    ref.collection('comments').where('held', '==', true).count().get(),
    live.hostId
      // Follows are saved in the app's database (the Follow button).
      ? requireAppFirestore().collection('followers').where('followingId', '==', String(live.hostId)).where('createdAt', '>=', startedAt).where('createdAt', '<=', until).count().get()
        .then(result => result.data().count as number)
        .catch(error => { console.warn('[Vercel Live API] new followers count failed (index missing?)', error instanceof Error ? error.message : error); return null; })
      : Promise.resolve(0),
    ref.collection('meta').doc('peak').get().then(snap => Number(snap.get('peakViewers') || 0)).catch(() => 0)
  ]);
  const viewersNow = live.isActive === true ? Number(present.data().count || 0) : 0;
  // People still watching: their time so far (count × now − sum of their start times).
  const open = live.isActive === true ? Math.max(0, viewersNow * now - Number(present.data().joined || 0)) : 0;
  const totalViews = Number(live.totalViews || 0);
  const watchMs = tracked ? Math.round(Number(seen?.data().watch || 0) + open) : null;
  return {
    isActive: live.isActive === true,
    viewersNow,
    peakViewers: Math.max(Number(live.peakViewers || 0), peak, viewersNow),
    totalViews,
    watchMs,
    avgWatchMs: watchMs === null ? null : totalViews ? Math.round(watchMs / totalViews) : 0,
    comments: Number(comments.data().count || 0),
    heldComments: Number(held.data().count || 0),
    reactions: Number(live.reactionsCount || 0),
    likes: Number(live.likesCount || 0),
    shares: Number(live.sharesCount || 0),
    newFollowers: followers,
    durationSec: Math.max(0, Math.round((until - startedAt) / 1000)),
    at: now
  };
}

/** The live ended: add the watch time of everyone still watching (up to the end) and keep the final numbers. */
export async function finishLiveStats(streamId: string, live: DocumentData): Promise<void> {
  const ref = requireFirestore().collection('liveStreams').doc(streamId);
  const endedAt = Number(live.endedAt || Date.now());
  const watching = await ref.collection('viewers').get();
  if (live.watchTracked === true && watching.size) {
    const { FieldValue } = await import('firebase-admin/firestore');
    for (let start = 0; start < watching.docs.length; start += 200) { // a batch holds at most 500 writes
      const batch = requireFirestore().batch();
      for (const item of watching.docs.slice(start, start + 200)) {
        const watched = Math.max(0, endedAt - Number(item.get('joinedAt') || endedAt));
        if (watched) batch.set(ref.collection('seen').doc(item.id), { watchMs: FieldValue.increment(watched) }, { merge: true });
        batch.update(item.ref, { joinedAt: endedAt }); // counted: a late "leave" adds nothing more
      }
      await batch.commit();
    }
  }
  const stats = await computeLiveStats(streamId, live);
  await ref.update({ stats });
}

/** End one broadcast everywhere: LiveKit room closed (viewers disconnect), liveStreams + lives/{hostId} ended. */
export async function endBroadcast(streamId: string, liveKitRoom: string, reason: string): Promise<void> {
  if (liveKitRoom && liveKitUrl && liveKitApiKey && liveKitApiSecret) {
    await requireLiveKit().rooms.deleteRoom(liveKitRoom).catch(error => {
      console.warn('[Vercel Live API] LiveKit room cleanup failed', error instanceof Error ? error.message : error);
    });
  }
  await markLiveEnded(streamId, reason);
}

/** A host has ONE live at a time: end every other active broadcast of this host. */
export async function endOtherLivesOfHost(hostId: string, keepStreamId: string | null, reason: string): Promise<number> {
  const active = await requireFirestore().collection('liveStreams').where('hostId', '==', hostId).where('isActive', '==', true).get();
  let ended = 0;
  for (const item of active.docs) {
    if (item.id === keepStreamId) continue;
    await endBroadcast(item.id, String(item.data().liveKitRoom || ''), reason);
    ended++;
  }
  return ended;
}

let lastSweepAt = 0;
/**
 * End camera lives whose host stopped sending heartbeats (app closed, phone died, network lost),
 * including old lives from before heartbeats existed. Throttled per server instance.
 */
export async function sweepStaleLives(): Promise<number> {
  // Lives expire after 3 minutes of silence, so checking once a minute per server instance is enough.
  if (!firestoreInstance || Date.now() - lastSweepAt < 60_000) return 0;
  lastSweepAt = Date.now();
  let ended = 0;
  const [active, pointers] = await Promise.all([
    firestoreInstance.collection('liveStreams').where('isActive', '==', true).get(),
    firestoreInstance.collection('lives').where('status', '==', 'live').get()
  ]);
  for (const item of active.docs) {
    const data = item.data();
    if (!isHeartbeatStale(data, LIVE_HEARTBEAT_EXPIRE_MS)) continue;
    await endBroadcast(item.id, String(data.liveKitRoom || ''), 'heartbeat-timeout');
    ended++;
  }
  for (const item of pointers.docs) {
    const data = item.data();
    if (!isHeartbeatStale(data, LIVE_HEARTBEAT_EXPIRE_MS)) continue;
    await item.ref.update({ status: 'ended', isLive: false, endedAt: Date.now(), endedReason: 'heartbeat-timeout' });
    ended++;
  }
  if (ended) console.info('[Vercel Live API] Ended stale lives', { ended });
  return ended;
}

/** lives/{hostId} → the LiveStream shape the app uses (id = the current streamId). */
export function hostLiveToStream(hostId: string, data: Record<string, any>) {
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
    visibility: data.visibility || 'public',
    thumbnailUrl: String(data.thumbnailUrl || ''),
    viewersCount: Number(data.viewerCount || 0),
    reactionsCount: 0,
    startedAt: Number(data.startedAt || 0),
    updatedAt: Number(data.updatedAt || 0),
    isActive: data.status === 'live',
    status: data.status,
    source: data.source,
    comments: [],
    liveKitRoom: String(data.liveKitRoom || '')
  };
}

function requireFirestore(): Firestore {
  if (!firestoreInstance) throw Object.assign(new Error('Firebase Admin is not configured. Set FIREBASE_SERVICE_ACCOUNT_JSON for live stream storage.'), { status: 503, code: 'firebase-admin-not-configured' });
  return firestoreInstance;
}
/** The app's own database (follows, account blocks, Live-tab notices). */
export function requireAppFirestore(): Firestore {
  requireFirestore();
  return appFirestoreInstance as Firestore;
}
/** The live database, then the app's (once when they are the same): for blocks, which are saved in both. */
export function liveAndAppFirestores(): Firestore[] {
  const live = requireFirestore();
  const app = requireAppFirestore();
  return app === live ? [live] : [live, app];
}
// Lazy proxies keep missing production secrets from crashing module initialization/build.
const firestore = new Proxy({} as Firestore, {
  get(_target, property) {
    const target = requireFirestore();
    const value = Reflect.get(target, property, target) as unknown;
    return typeof value === 'function' ? value.bind(target) : value;
  }
});
const lives = new Proxy({} as CollectionReference, {
  get(_target, property) {
    const target = requireFirestore().collection('liveStreams');
    const value = Reflect.get(target, property, target) as unknown;
    return typeof value === 'function' ? value.bind(target) : value;
  }
});
/** Env values pasted into Vercel often carry stray quotes, spaces or a trailing newline. */
function cleanEnv(value: string | undefined): string {
  return String(value || '').trim().replace(/^(['"])(.*)\1$/s, '$2').trim();
}
const liveKitUrl = cleanEnv(process.env.LIVEKIT_URL).replace(/\/+$/, '');
const liveKitApiKey = cleanEnv(process.env.LIVEKIT_API_KEY);
const liveKitApiSecret = cleanEnv(process.env.LIVEKIT_API_SECRET);

export interface LiveUser {
  uid: string;
  email: string;
  name: string;
  avatar: string;
  role: string;
  liveAccess: string;
  liveAccessMode?: string;
  isVerified: boolean;
  isAdmin?: boolean;
  isBlocked: boolean;
  createdAt: number;
}

type StoredLiveProfile = Record<string, any>;
let mongoConnectPromise: Promise<void> | null = null;

async function getMongoUsersCollection() {
  const uri = process.env.MONGO_URI?.trim();
  if (!uri) return null;
  const mongoose = (await import('mongoose')).default;
  if (mongoose.connection.readyState !== 1) {
    if (!mongoConnectPromise) {
      mongoConnectPromise = mongoose.connect(uri, { serverSelectionTimeoutMS: 7000, maxPoolSize: 2 })
        .then(() => undefined)
        .catch(error => { mongoConnectPromise = null; throw error; });
    }
    await mongoConnectPromise;
  }
  const collection = mongoose.connection.db?.collection('echat_users');
  if (!collection) throw new Error('MongoDB echat_users collection is unavailable.');
  return collection;
}

function toTimestamp(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return value;
  if (value && typeof value === 'object' && 'toMillis' in value && typeof (value as { toMillis?: unknown }).toMillis === 'function') {
    const result = (value as { toMillis: () => number }).toMillis();
    return Number.isFinite(result) && result > 0 ? result : 0;
  }
  return 0;
}

function createProfileFields(data: StoredLiveProfile, uid: string, email: string, isDeveloper: boolean): StoredLiveProfile {
  const name = String(data.name || '').trim() || email.split('@')[0] || 'Echat User';
  return {
    id: uid,
    name,
    email,
    avatar: String(data.avatar || data.photoURL || ''),
    coverPhoto: String(data.coverPhoto || ''),
    bio: String(data.bio || 'Excited to be on Echat! 👋'),
    location: String(data.location || 'Global'),
    work: String(data.work || ''),
    education: String(data.education || ''),
    role: isDeveloper ? 'super_admin' : String(data.role || 'user'),
    canApproveLive: isDeveloper || data.canApproveLive === true,
    liveAccess: isDeveloper ? 'approved' : String(data.liveAccess || 'none'),
    isVerified: Boolean(data.isVerified),
    isOfficialDeveloper: isDeveloper || data.isOfficialDeveloper === true,
    isBlocked: !isDeveloper && Boolean(data.isBlocked),
    isOnline: true,
    lastSeen: Date.now(),
    createdAt: toTimestamp(data.createdAt) || Date.now(),
    friends: Array.isArray(data.friends) ? data.friends : [],
    friendRequestsSent: Array.isArray(data.friendRequestsSent) ? data.friendRequestsSent : [],
    friendRequestsReceived: Array.isArray(data.friendRequestsReceived) ? data.friendRequestsReceived : [],
    liveAuthSecret: typeof data.liveAuthSecret === 'string' && data.liveAuthSecret ? data.liveAuthSecret : randomBytes(32).toString('hex')
  };
}

async function findMongoProfile(uid: string, email: string): Promise<{ profile: StoredLiveProfile; matchedUid: string } | null> {
  if (!process.env.MONGO_URI?.trim()) {
    console.warn('[Vercel Live API] Mongo profile lookup skipped: MONGO_URI is not configured.', { tokenUid: uid, database: 'MongoDB', collection: 'echat_users' });
    return null;
  }
  try {
    const collection = await getMongoUsersCollection();
    if (!collection) return null;
    const record = await collection.findOne({ _id: uid } as any)
      || await collection.findOne({ id: uid } as any)
      || (email ? await collection.findOne({ email } as any) : null);
    if (!record) return null;
    const profile = record as StoredLiveProfile;
    const matchedUid = String(profile.id || profile._id || '');
    console.info('[Vercel Live API] Mongo profile lookup', { tokenUid: uid, matchedUid: matchedUid || null, uidMatches: matchedUid === uid, database: 'MongoDB', collection: 'echat_users' });
    return { profile, matchedUid };
  } catch (error) {
    console.error('[Vercel Live API] Mongo profile lookup failed', { tokenUid: uid, database: 'MongoDB', collection: 'echat_users', code: (error as { code?: string })?.code || null, message: error instanceof Error ? error.message : 'unknown error' });
    return null;
  }
}

async function mirrorProfileToMongo(profile: StoredLiveProfile): Promise<void> {
  if (!process.env.MONGO_URI?.trim()) {
    console.warn('[Vercel Live API] Mongo profile mirror skipped: MONGO_URI is not configured.', { uid: profile.id, collection: 'echat_users' });
    return;
  }
  try {
    const collection = await getMongoUsersCollection();
    if (!collection) return;
    const existing = await collection.findOne({ _id: profile.id } as any) || await collection.findOne({ id: profile.id } as any);
    if (existing) return;
    await collection.replaceOne({ _id: profile.id } as any, { ...profile, _id: profile.id }, { upsert: true });
    console.info('[Vercel Live API] Mongo profile created', { uid: profile.id, collection: 'echat_users' });
  } catch (error) {
    console.error('[Vercel Live API] Mongo profile mirror failed', { uid: profile.id, collection: 'echat_users', code: (error as { code?: string })?.code || null, message: error instanceof Error ? error.message : 'unknown error' });
  }
}

function getHeader(req: ApiRequest, key: string): string {
  const value = req.headers[key.toLowerCase()];
  return Array.isArray(value) ? value[0] || '' : value || '';
}

type FirebaseIdToken = JWTPayload & {
  email?: string;
  email_verified?: boolean;
  name?: string;
  auth_time?: number;
};

let firebaseCerts: { values: Record<string, string>; expiresAt: number } | undefined;

async function getFirebaseCerts(): Promise<Record<string, string>> {
  if (firebaseCerts && firebaseCerts.expiresAt > Date.now()) return firebaseCerts.values;

  const response = await fetch('https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com');
  if (!response.ok) throw Object.assign(new Error('Could not verify the Firebase sign-in token.'), { status: 503, code: 'firebase-certificates-unavailable' });

  const values = await response.json() as Record<string, string>;
  const cacheControl = response.headers.get('cache-control') || '';
  const maxAge = Number(cacheControl.match(/max-age=(\d+)/i)?.[1] || 3600);
  firebaseCerts = { values, expiresAt: Date.now() + Math.max(60, maxAge) * 1000 };
  return values;
}

async function verifyFirebaseIdToken(token: string): Promise<FirebaseIdToken & { uid: string }> {
  const peek = JSON.parse(Buffer.from(token.split('.')[0] || '', 'base64url').toString('utf8')) as { kid?: string; alg?: string };
  if (peek.alg !== 'RS256' || !peek.kid) throw Object.assign(new Error('The Firebase sign-in token is invalid.'), { status: 401, code: 'invalid-token' });
  const certificates = await getFirebaseCerts();
  const certificate = certificates[peek.kid];
  if (!certificate) {
    firebaseCerts = undefined;
    throw Object.assign(new Error('The Firebase signing key is no longer valid. Please sign in again.'), { status: 401, code: 'unknown-signing-key' });
  }

  const key = await importX509(certificate, 'RS256');
  const { payload } = await jwtVerify(token, key, {
    algorithms: ['RS256'],
    audience: projectId,
    issuer: `https://securetoken.google.com/${projectId}`
  });
  if (typeof payload.sub !== 'string' || !payload.sub || payload.sub.length > 128) {
    throw Object.assign(new Error('The Firebase sign-in token has no valid user.'), { status: 401, code: 'invalid-token-subject' });
  }
  return { ...payload, uid: payload.sub } as FirebaseIdToken & { uid: string };
}

/** Firebase sign-in check only (no profile lookups): for frequent calls such as the host heartbeat. */
export async function verifyLiveUid(req: ApiRequest): Promise<string> {
  const authorization = getHeader(req, 'authorization').replace(/^Bearer\s+/i, '');
  const token = getHeader(req, 'x-firebase-id-token') || getHeader(req, 'x-live-auth-token') || authorization;
  if (!token) throw Object.assign(new Error('Sign in to use Go Live.'), { status: 401, code: 'missing-token' });
  try {
    return (await verifyFirebaseIdToken(token)).uid;
  } catch (error) {
    if (error && typeof error === 'object' && 'status' in error) throw error;
    throw Object.assign(new Error('The Firebase sign-in token is invalid or expired. Please sign in again.'), { status: 401, code: 'invalid-token' });
  }
}

export function sendJson(res: ApiResponse, status: number, data: unknown, cacheControl = 'no-store'): void {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', cacheControl);
  res.end(JSON.stringify(data));
}

export async function verifyLiveUser(req: ApiRequest): Promise<{ user: LiveUser; decoded: FirebaseIdToken & { uid: string } }> {
  const authorization = getHeader(req, 'authorization').replace(/^Bearer\s+/i, '');
  const token = getHeader(req, 'x-firebase-id-token') || getHeader(req, 'x-live-auth-token') || authorization;
  if (!token) throw Object.assign(new Error('Sign in to use Go Live.'), { status: 401, code: 'missing-token' });

  let decoded: FirebaseIdToken & { uid: string };
  try {
    decoded = await verifyFirebaseIdToken(token);
  } catch (error) {
    if (error && typeof error === 'object' && 'status' in error) throw error;
    throw Object.assign(new Error('The Firebase sign-in token is invalid or expired. Please sign in again.'), { status: 401, code: 'invalid-token' });
  }
  const email = String(decoded.email || '').trim().toLowerCase();
  const developerUid = String(process.env.SUPER_ADMIN_UID || process.env.VITE_SUPER_ADMIN_UID || '').trim();
  const developer = Boolean(developerUid && decoded.uid === developerUid);

  const users = firestore.collection('users');
  const searchedUid = decoded.uid;
  let snapshot = await users.doc(searchedUid).get();
  let data: StoredLiveProfile = snapshot.exists ? snapshot.data() || {} : {};
  if (!snapshot.exists) {
    console.warn('[Vercel Live API] Firestore profile lookup missed; bootstrapping profile', {
      tokenUid: decoded.uid,
      searchedUid,
      database: 'Firestore',
      projectId,
      databaseId
    });

    let source: StoredLiveProfile = {};
    let sourceUid = '';
    let sourceDatabase = 'Firebase ID token';
    const mongoMatch = await findMongoProfile(decoded.uid, email);
    if (mongoMatch) {
      source = mongoMatch.profile;
      sourceUid = mongoMatch.matchedUid;
      sourceDatabase = 'MongoDB echat_users';
    } else if (process.env.MONGO_URI?.trim()) {
      console.info('[Vercel Live API] Mongo profile lookup missed', { tokenUid: decoded.uid, searchedUid: decoded.uid, database: 'MongoDB', collection: 'echat_users' });
    }

    if (!sourceUid && email) {
      try {
        const emailMatch = await users.where('email', '==', email).limit(1).get();
        const match = emailMatch.docs[0];
        if (match) {
          source = match.data();
          sourceUid = String(source.id || match.id);
          sourceDatabase = `Firestore ${databaseId}`;
          console.info('[Vercel Live API] Firestore email fallback', { tokenUid: decoded.uid, matchedUid: sourceUid, uidMatches: sourceUid === decoded.uid, database: 'Firestore', projectId, databaseId });
        }
      } catch (error) {
        console.warn('[Vercel Live API] Firestore email fallback failed', { tokenUid: decoded.uid, searchedUid, database: 'Firestore', projectId, databaseId, code: (error as { code?: string })?.code || null });
      }
    }

    const exactUidMatch = sourceUid === decoded.uid;
    if (sourceUid && !exactUidMatch) {
      console.warn('[Vercel Live API] Profile UID mismatch; copying public profile fields only', {
        tokenUid: decoded.uid,
        searchedUid,
        matchedUid: sourceUid,
        sourceDatabase,
        targetDatabase: `Firestore ${databaseId}`
      });
    }
    // The Firebase token has a VERIFIED email that matches an older account, so the person owns it:
    // carry over live approval, block status and account age. Role and admin rights are never copied.
    const verifiedEmailLink = !exactUidMatch && Boolean(sourceUid) && decoded.email_verified === true;
    const safeSource = exactUidMatch
      ? source
      : {
          name: source.name,
          avatar: source.avatar || source.photoURL,
          coverPhoto: source.coverPhoto,
          bio: source.bio,
          location: source.location,
          ...(verifiedEmailLink ? { liveAccess: source.liveAccess, isBlocked: source.isBlocked, createdAt: source.createdAt } : {})
        };
    const profile = createProfileFields({
      ...safeSource,
      name: safeSource.name || decoded.name,
      avatar: safeSource.avatar || (decoded as FirebaseIdToken & { picture?: string }).picture || '',
      email,
      ...(developer ? { role: 'super_admin', liveAccess: 'approved', isOfficialDeveloper: true, isVerified: true, isBlocked: false } : {}),
      ...(!exactUidMatch && !developer ? { role: 'user', ...(verifiedEmailLink ? {} : { liveAccess: 'none', isBlocked: false, createdAt: Date.now() }) } : {})
    }, decoded.uid, email, developer);
    await users.doc(decoded.uid).set(profile, { merge: true });
    snapshot = await users.doc(decoded.uid).get();
    data = snapshot.exists ? snapshot.data() || profile : profile;
    console.info('[Vercel Live API] Firestore profile created', { tokenUid: decoded.uid, searchedUid, createdUid: decoded.uid, database: 'Firestore', projectId, databaseId, sourceDatabase });
  }

  data = createProfileFields(data, decoded.uid, email, developer);
  await mirrorProfileToMongo(data);
  const accessConfig = await firestore.collection('siteConfig').doc('site').get().catch(() => null);
  const liveAccessMode = String(accessConfig?.data()?.liveAccessMode || 'sixty_days_plus');
  const createdAt = toTimestamp(data.createdAt);
  return {
    decoded,
    user: {
      uid: decoded.uid,
      email,
      name: String(data.name || decoded.name || (developer ? 'Echat Developer' : 'Echat User')),
      avatar: String(data.avatar || (decoded as FirebaseIdToken & { picture?: string }).picture || ''),
      role: developer ? 'super_admin' : String(data.role || 'user'),
      liveAccess: developer ? 'approved' : String(data.liveAccess || 'none'),
      liveAccessMode: developer ? 'everyone' : liveAccessMode,
      isVerified: Boolean(data.isVerified),
      isAdmin: Boolean(data.isAdmin || data.canApproveLive),
      isBlocked: !developer && Boolean(data.isBlocked),
      // Never later than the user's last sign-in, never replacing an older stored date.
      createdAt: resolveLiveCreatedAt({ storedCreatedAt: createdAt, authTimeMs: decoded.auth_time ? decoded.auth_time * 1000 : 0 })
    }
  };
}

/** Admins always; everyone else once an admin approves them (or when the admin opened Live to everyone). Account age never blocks. */
export function canStartLive(user: LiveUser): boolean {
  const eligibility = getGoLiveEligibility({ role: user.role, isAdmin: user.isAdmin, liveAccess: user.liveAccess, isBlocked: user.isBlocked });
  if (eligibility.developer) return true;
  if (eligibility.blocked) return false;
  return eligibility.approved || user.liveAccessMode === 'everyone';
}

export function requireLiveKit(): { url: string; rooms: RoomServiceClient; apiKey: string; apiSecret: string } {
  if (!liveKitUrl || !liveKitApiKey || !liveKitApiSecret) {
    throw Object.assign(new Error('Live video is not configured. Add LIVEKIT_URL, LIVEKIT_API_KEY, and LIVEKIT_API_SECRET to Vercel Production.'), { status: 503, code: 'livekit-not-configured' });
  }
  const apiHost = liveKitUrl.replace(/^wss:/i, 'https:').replace(/^ws:/i, 'http:');
  return { url: liveKitUrl, rooms: new RoomServiceClient(apiHost, liveKitApiKey, liveKitApiSecret), apiKey: liveKitApiKey, apiSecret: liveKitApiSecret };
}

export async function createRoomToken(user: LiveUser, roomName: string, canPublish: boolean): Promise<string> {
  const lk = requireLiveKit();
  const token = new AccessToken(lk.apiKey, lk.apiSecret, { identity: user.uid, name: user.name, ttl: '2h' });
  token.addGrant({ roomJoin: true, room: roomName, canPublish, canSubscribe: true, canPublishData: true });
  return token.toJwt();
}

/**
 * LiveKit answers 401 "invalid token" when LIVEKIT_API_KEY / LIVEKIT_API_SECRET don't match each other
 * or the project in LIVEKIT_URL. Turn that into a clear setup message (and not a 401, which the app
 * would read as "the user's sign-in expired").
 */
export function describeLiveKitError(error: unknown): unknown {
  if (!(error instanceof TwirpError)) return error;
  if (error.status === 401 || error.status === 403 || /invalid token|unauthenticated|permission/i.test(`${error.code} ${error.message}`)) {
    return Object.assign(new Error('LiveKit rejected the server keys. In Vercel, LIVEKIT_API_KEY and LIVEKIT_API_SECRET must be a matching pair from the same LiveKit project as LIVEKIT_URL (LiveKit Cloud → Settings → API Keys). Fix them, then redeploy.'), { status: 503, code: 'livekit-auth-failed' });
  }
  if (error.status === 404) {
    return Object.assign(new Error('The LiveKit server could not be found. Check LIVEKIT_URL in Vercel (for example wss://your-project.livekit.cloud).'), { status: 503, code: 'livekit-not-found' });
  }
  return Object.assign(new Error(`LiveKit error: ${error.message || 'request failed'}`), { status: 502, code: `livekit-${error.code || 'error'}` });
}

/** Calls LiveKit once with the configured keys. Booleans and a short reason only. */
export async function checkLiveKitCredentials(): Promise<{ ok: boolean; error?: string; code?: string }> {
  if (!liveKitUrl || !liveKitApiKey || !liveKitApiSecret) return { ok: false, code: 'livekit-not-configured' };
  try {
    const { rooms } = requireLiveKit();
    await Promise.race([
      rooms.listRooms(),
      new Promise((_, reject) => setTimeout(() => reject(Object.assign(new Error('LiveKit did not answer within 6 seconds. Check LIVEKIT_URL.'), { code: 'livekit-timeout' })), 6000))
    ]);
    return { ok: true };
  } catch (error) {
    const described = describeLiveKitError(error) as { message?: string; code?: string };
    return { ok: false, error: described?.message || 'LiveKit check failed.', code: described?.code || 'livekit-error' };
  }
}

export async function handleError(res: ApiResponse, error: unknown, label: string): Promise<void> {
  error = describeLiveKitError(error);
  const value = error as { status?: number; code?: string; message?: string };
  const status = Number.isInteger(value?.status) ? value.status! : 500;
  const code = value?.code || 'internal-error';
  console.error(`[Vercel Live API] ${label}`, { status, code, error: error instanceof Error ? error.stack || error.message : error });
  sendJson(res, status, { error: value?.message || 'The live request failed.', code });
}

export { firestore, lives, liveKitUrl };

/**
 * PIN for Live & Payments (Advanced Security): the eChat server keeps a private copy of the PIN check
 * (salt + PBKDF2 hash, never the PIN) in Firestore appLocks/{uid}, a collection no phone can read.
 * When it is on, Go Live starts only with the right PIN (x-app-pin). 5 wrong PINs = wait 15 minutes.
 */
export async function livePinProblem(req: ApiRequest, uid: string): Promise<{ status: number; body: Record<string, unknown> } | null> {
  const ref = firestore.collection('appLocks').doc(uid);
  const snap = await ref.get();
  const lock = snap.exists ? snap.data() || {} : {};
  if (!lock.pinForLive || typeof lock.pinSalt !== 'string' || typeof lock.pinHash !== 'string') return null;
  const recent = (Array.isArray(lock.wrongAt) ? lock.wrongAt as number[] : []).filter(at => Date.now() - at < 15 * 60_000);
  if (recent.length >= 5) return { status: 429, body: { error: 'Too many wrong PINs. Wait 15 minutes and try again.', code: 'pin-required' } };
  const pin = getHeader(req, 'x-app-pin');
  if (!/^\d{4}$/.test(pin)) return { status: 403, body: { error: 'Enter your eChat PIN to Go Live.', code: 'pin-required' } };
  const { pbkdf2 } = await import('node:crypto');
  const hash = await new Promise<string>(resolve => pbkdf2(pin, Buffer.from(lock.pinSalt as string, 'hex'), 150_000, 32, 'sha256', (error, key) => resolve(error ? '' : key.toString('hex'))));
  if (!hash || hash !== lock.pinHash) {
    await ref.set({ wrongAt: [...recent, Date.now()] }, { merge: true }).catch(() => {});
    return { status: 403, body: { error: 'That PIN is not right. No Live without the right PIN.', code: 'pin-required', wrong: true } };
  }
  if (recent.length) await ref.set({ wrongAt: [] }, { merge: true }).catch(() => {});
  return null;
}
