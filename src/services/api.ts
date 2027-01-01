import { LEGACY_API_URL, apiUrl } from './apiBase';
import { MAX_VIDEO_UPLOAD_BYTES, UploadCancelledError, UploadNetworkError, uploadToCloudinary } from './upload';
import { compressImage } from '../utils/image';

const cloudinaryFolderFor = (file: File) => file.type.startsWith('video/') ? 'echat/videos' : file.type.startsWith('image/') ? 'echat/images' : file.type.startsWith('audio/') ? 'echat/audio' : 'echat/files';
import type { AdminAnalytics, AdminSystemInfo, AuditEntry } from '../types/admin';
import type {
  User,
  Post,
  Story,
  Message,
  MessageAttachment,
  Notification,
  AdminStats,
  GlobalSearchResults,
  LiveStream,
  LiveComment,
  LiveAccessRequest,
  LiveAccessMode,
  LivePeople,
  LiveStats,
  ReactionType,
  Page,
  PagePost,
  Group,
  GroupPost,
  EventItem,
  JobItem,
  Comment,
  PlaceReport
} from '../types';
import { auth } from './firebase';
import { withoutStoryReactions } from './chatCache';
import { cleanMessage, isTechnicalMessage } from './friendlyError';
import { mentionedNames, mentionIdsFor } from '../utils/mentions';

const API_READ_CACHE_TTL_MS = 30_000;
type ApiReadCacheEntry = { expiresAt: number; value?: unknown; promise?: Promise<unknown> };
const apiReadCache = new Map<string, ApiReadCacheEntry>();

function getApiCacheUserId(userId?: string): string {
  return userId || (typeof window !== 'undefined' ? window.localStorage.getItem('echat_user_id') : null) || auth.currentUser?.uid || 'anonymous';
}

function getApiCacheKey(key: string, userId?: string): string {
  return `${getApiCacheUserId(userId)}:${key}`;
}

export function invalidateApiReadCache(key: string, userId?: string): void {
  apiReadCache.delete(getApiCacheKey(key, userId));
}

function cachedApiRead<T>(key: string, load: () => Promise<T>, userId?: string): Promise<T> {
  const cacheKey = getApiCacheKey(key, userId);
  const cached = apiReadCache.get(cacheKey);
  if (cached?.promise) return cached.promise as Promise<T>;
  if (cached && cached.expiresAt > Date.now()) return Promise.resolve(cached.value as T);

  const promise = load().then(value => {
    apiReadCache.set(cacheKey, { expiresAt: Date.now() + API_READ_CACHE_TTL_MS, value });
    return value;
  }, error => {
    apiReadCache.delete(cacheKey);
    throw error;
  });
  apiReadCache.set(cacheKey, { expiresAt: 0, promise });
  return promise;
}

/** Go Live setup fields saved on a live / scheduled live / OBS stream details. */
export interface LiveSetupPayload {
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
export interface ScheduledLive extends LiveSetupPayload { id: string; hostId: string; hostName: string; hostAvatar: string; title: string; category: string; location: string; scheduledFor: number; status: 'scheduled' | 'cancelled' | 'started'; createdAt: number; /** Host only: how many tapped Notify me. */ reminders?: number; /** Signed-in viewer: they tapped Notify me. */ reminded?: boolean }

/** One call in Echat Chat > Calls (as seen by me). */
export interface CallHistoryItem {
  id: string;
  partner: User;
  direction: 'outgoing' | 'incoming';
  callType: 'audio' | 'video';
  /** rejected = the receiver said no; cancelled = the caller hung up before an answer; failed = never connected. */
  status: 'ringing' | 'answered' | 'rejected' | 'missed' | 'cancelled' | 'failed';
  /** privacy = my Privacy > Calls setting turned it away; silenced = Silence unknown callers (neither rang). */
  note?: 'privacy' | 'silenced';
  startedAt: number;
  answeredAt: number | null;
  endedAt: number | null;
  /** Seconds, for answered calls that ended (never guessed). Group calls: my own time in the call. */
  duration: number | null;
  /** Group call: everyone else in it and what happened for them (partner = who started it, or the first person). */
  group?: { people: { user: User; outcome: 'joined' | 'invited' | 'no_answer' | 'declined' | 'busy'; started: boolean }[] };
  /** Echat Conference: a call in an Echat Chat group (photo only while I am in the group; live = still on). */
  conference?: { groupId: string; groupName: string; groupPhoto: string; member: boolean; live: boolean };
}

export interface CallHistoryPage { calls: CallHistoryItem[]; hasMore: boolean; unavailable: boolean }

export interface DirectMessage {
  _id: string;
  senderId: string;
  receiverId: string;
  text: string;
  mediaUrl?: string;
  mediaType?: 'image' | 'video' | 'audio' | 'file';
  audioDuration?: number;
  attachments?: MessageAttachment[];
  createdAt: number;
  readAt: number | null;
  /** Edited by the sender (shows "Edited"). */
  editedAt?: number;
  /** Deleted for everyone: no content, shows "This message was deleted". */
  deletedForEveryone?: boolean;
  deletedAt?: number;
  /** Swipe-to-reply quote. */
  replyTo?: { id: string; senderId: string; senderName: string; preview: string };
  /** Sent by the E-Chat Assistant, not typed by the admin. */
  autoReply?: boolean;
  /** Reactions: person id -> emoji. */
  reactions?: Record<string, string>;
  /** Sent with Forward. */
  forwarded?: boolean;
  /** Forwarded into "Message yourself": who wrote the original (set by the server). */
  forwardedFrom?: { name: string };
  /** Disappearing messages: deleted for both people at this time. */
  expiresAt?: number;
  /** View once: the photo / voice note is opened once with api.openViewOnce, then removed. */
  viewOnce?: 'photo' | 'voice';
  viewedAt?: number;
  /** Echat Chat: a shared place or live location. */
  location?: import('./chatCards').ChatLocation;
  /** Echat Chat: a poll (counts, and voter ids only when it is not anonymous). */
  poll?: import('./chatCards').ChatPoll;
  /** Echat Chat: a shared contact (an Echat account, or a phone-book contact the sender picked). */
  contact?: import('./chatCards').ChatContact;
  /** Echat Chat: an event with everyone's answers. */
  event?: import('./chatCards').ChatEvent;
}

import type { ChatSettingsData } from './chatSettings';
import { readAdvanced, requestPin, type AdvancedView } from './advancedSecurity';
export interface SecuritySession { id: string; name: string; country: string; network: string; lastSeen: number; createdAt: number; current: boolean; linked?: boolean }
export interface SecurityEvent { at: number; kind: 'login' | 'password-changed' | '2fa-on' | '2fa-off' | 'logout-device' | 'logout-others'; name: string; country: string; network: string; current: boolean }
export interface AccountEmailView { email: string; status: 'verified' | 'unverified' | 'none'; google: boolean; pending: string; canChange: boolean; sendingAvailable: boolean; twoStep: boolean }
export type PrivacyChoice = 'public' | 'friends' | 'only_me';
export interface SecurityView { email: string; emailWorks: boolean; loginAlerts: boolean; twoFactor: { authenticator: boolean; email: boolean; recoveryCodesLeft: number }; sessions: SecuritySession[]; history: SecurityEvent[]; recoveryCodes?: string[] | null; privacy: Record<'profile' | 'posts' | 'reels' | 'messages' | 'calls' | 'lastSeen', PrivacyChoice> & { readReceipts?: 'on' | 'off'; photo?: PrivacyChoice; about?: PrivacyChoice; status?: 'friends' | 'only_me'; groups?: PrivacyChoice; except?: Partial<Record<'lastSeen' | 'photo' | 'about' | 'groups' | 'calls', string[]>> }; blockedCount: number; appLock: { pinSalt: string; pinHash: string; fingerprint: boolean; autoLockSeconds: number; enabled?: boolean } | null; reports: { id: string; at: number; type: string; subject: string }[]; advanced: AdvancedView }
export interface PostShareItem { postId: string; createdAt: number; text: string; user: User; /** Page / Group shares: where it was shared to. */ where?: string }

export interface VerificationRequestItem {
  id: string; userId: string; name: string; avatar: string; email?: string;
  screenshotUrl: string; transactionId: string; amount: number; method: string;
  status: 'pending' | 'approved' | 'rejected'; createdAt: number; reviewedAt?: number; expiresAt?: number;
}
export interface VerificationStatus {
  status: 'active' | 'expired' | 'pending' | 'rejected' | 'none';
  /** Admin-given tick (never expires). */
  permanent: boolean;
  verifiedUntil: number | null;
  pending: VerificationRequestItem | null;
  latest: VerificationRequestItem | null;
  price: number; days: number;
  payment: { method: string; number: string; name: string };
  flutterwave: boolean;
}

/** Echat Chat group (as one member sees it). */
export interface ChatGroupMember { id: string; name: string; avatar: string }
export interface ChatGroupView {
  id: string; name: string; description: string; photo: string; createdBy: string; createdAt: number;
  members: ChatGroupMember[]; admins: string[]; onlyAdminsSend: boolean; onlyAdminsEdit: boolean;
  joinedAt: Record<string, number>;
  /** My read receipts are on (else readState is empty). */
  receipts: boolean;
  /** Member id -> read up to (only people with read receipts on). */
  readState: Record<string, number>;
}
export type GroupNoticeKind = 'created' | 'added' | 'removed' | 'left' | 'renamed' | 'description' | 'photo' | 'admin' | 'settings';
export type GroupMessage = DirectMessage & {
  groupId: string; senderName: string; senderAvatar?: string; deletedByAdmin?: boolean;
  system?: { kind: GroupNoticeKind; actorId: string; targetIds?: string[]; detail?: string; actorName: string; targetNames: string[] };
};
export interface GroupConversation { group: ChatGroupView; lastMessage: GroupMessage | null; unreadCount: number }
export interface GroupAddResult { group: ChatGroupView; skipped: { id: string; name: string; reason: string }[] }

export interface DirectConversation {
  user: User;
  lastMessage: DirectMessage;
  unreadCount: number;
  /** Echat Chat "You (Message yourself)": my own chat (only Echat Chat's list shows it). */
  self?: boolean;
  /** Marketplace chat: the product it is about (for the photo in the Messages list). */
  market?: { listingId: string; title: string; photo: string; price: number };
}

/** One person who reacted to a post. */
export interface PostLiker { userId: string; name: string; username: string; avatar: string; isVerified: boolean; type: ReactionType; createdAt: number }

/** "I Have Paid" after a Monime payment (checked by an admin). */
export interface PaymentClaim {
  id: string; purpose: 'badge' | 'wallet' | 'gift'; amount: number; transactionId: string; userId: string; username: string; label: string;
  recipientName?: string; status: 'pending' | 'approved' | 'rejected'; createdAt: number; reviewedAt?: number; reason?: string;
}
export interface WithdrawRequest { id: string; userId: string; username: string; amount: number; orangeNumber: string; status: 'pending' | 'paid' | 'rejected'; createdAt: number; reviewedAt?: number; reason?: string }
/** Marketplace payment: Wallet (done at once) or mobile money paid to the seller (seller confirms). */
export interface MarketPayment {
  id: string; listingId: string; title: string; photo: string; amount: number; method: 'wallet' | 'mobile_money';
  status: 'completed' | 'awaiting_seller' | 'not_received'; buyerId: string; buyerName: string; sellerId: string; sellerName: string;
  transactionId: string; paidTo?: string; createdAt: number; completedAt?: number;
}

/** A Marketplace offer thread (one per buyer + listing). */
export interface MarketOffer {
  id: string; listingId: string; title: string; photo: string; listingPrice: number; price: number;
  sellerId: string; buyerId: string; buyerName: string; amount: number; fromId: string; round: number;
  status: 'pending' | 'accepted' | 'declined'; createdAt: number; updatedAt: number;
}

interface DashboardResponse {
  stats: { views: number; likes: number; comments: number; followers: number; posts: number };
  viewsByDay: { date: string; views: number }[];
  posts: Post[];
  reels?: Post[];
}

/** A listing was saved / changed / deleted on the server: Marketplace screens reload the list at once. */
function marketChanged<T>(result: T): T {
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('echat:market-changed', { detail: { local: true } }));
  return result;
}

export async function readResponse<T>(res: Response, fallbackMessage = 'Request failed'): Promise<T> {
  const contentType = res.headers.get('content-type') || '';
  const isJson = contentType.includes('application/json');
  const payload = isJson
    ? await res.json().catch(() => null)
    : await res.text().catch(() => '');

  if (!res.ok) {
    if (!isJson && (res.status === 404 || res.status === 405)) {
      throw new Error(
        'Could not connect. Please check your internet and try again.'
      );
    }
    const message =
      payload && typeof payload === 'object' && 'error' in payload
        ? String((payload as { error?: unknown }).error || fallbackMessage)
        : (typeof payload === 'string' && payload.length < 200 && payload ? payload : fallbackMessage);
    if (isTechnicalMessage(message)) console.error('[Echat] request failed', { status: res.status, message });
    const error = new Error(cleanMessage(message, fallbackMessage)) as Error & { code?: string; status?: number };
    if (payload && typeof payload === 'object') {
      const serverCode = (payload as { code?: unknown }).code;
      if (typeof serverCode === 'string') error.code = serverCode;
      const retryAfter = (payload as { retryAfter?: unknown }).retryAfter;
      if (typeof retryAfter === 'number') (error as Error & { retryAfter?: number }).retryAfter = retryAfter;
    }
    error.status = res.status;
    throw error;
  }

  if (!isJson && typeof payload === 'string') {
    throw new Error(
      'Could not connect. Please check your internet and try again.'
    );
  }

  return payload as T;
}

function reelUploadAbortError() {
  return new DOMException('Upload cancelled', 'AbortError');
}

async function fetchWithTimeout(
  input: RequestInfo | URL,
  init: RequestInit,
  signal: AbortSignal | undefined,
  timeoutMs: number
) {
  if (signal?.aborted) throw reelUploadAbortError();
  const controller = new AbortController();
  const abortFromCaller = () => controller.abort();
  signal?.addEventListener('abort', abortFromCaller, { once: true });
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(input, { ...init, signal: controller.signal });
  } catch (error) {
    if (signal?.aborted) throw reelUploadAbortError();
    if (controller.signal.aborted) throw new Error('Request timed out. Check your connection and retry.');
    throw error;
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener('abort', abortFromCaller);
  }
}

/** The server logged this device out (Settings > Security on another device). */
export const SESSION_REVOKED_EVENT = 'echat:session-revoked';
/** This device must enter its 2-step login code before it can use the account. */
export const TWO_STEP_REQUIRED_EVENT = 'echat:2fa-required';

/**
 * The Echat server only trusts a request that changes data when it also carries the person's real
 * Firebase login token (x-user-id alone could be typed by anyone). Every call to the Echat API that
 * names a user gets that token added here, fresh (Firebase renews it before it runs out).
 */
const API_ORIGINS = new Set<string>();
if (typeof window !== 'undefined') {
  API_ORIGINS.add(window.location.origin);
  try { if (LEGACY_API_URL) API_ORIGINS.add(new URL(LEGACY_API_URL, window.location.href).origin); } catch { /* bad VITE_API_URL */ }
  const nativeFetch = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    try {
      const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const target = new URL(raw, window.location.href);
      if (API_ORIGINS.has(target.origin) && target.pathname.startsWith('/api/')) {
        const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
        // This phone / browser: login alerts, "Where you're logged in", log out a device, 2-step login.
        if (!headers.has('x-device-id')) { headers.set('x-device-id', deviceId()); init = { ...init, headers }; }
        const creating = target.pathname === '/api/auth/register';
        if ((headers.has('x-user-id') || creating) && !headers.has('x-firebase-id-token')) {
          if (!auth.currentUser) await auth.authStateReady(); // app just opened: wait for the saved login
          const token = await auth.currentUser?.getIdToken().catch(() => '') || '';
          if (token) {
            headers.set('x-firebase-id-token', token);
            init = { ...init, headers };
          }
        }
      }
    } catch { /* never block a request because of this */ }
    const response = await nativeFetch(input, init);
    // Security answers from the Echat server: this device was logged out / needs its 2-step code.
    if (response.status === 401 || response.status === 403) {
      try {
        const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        const target = new URL(raw, window.location.href);
        if (API_ORIGINS.has(target.origin) && target.pathname.startsWith('/api/') && (response.headers.get('content-type') || '').includes('application/json')) {
          const body = await response.clone().json().catch(() => null) as { code?: string; reason?: string } | null;
          if (body?.code === 'session-revoked') window.dispatchEvent(new Event(SESSION_REVOKED_EVENT));
          if (body?.code === '2fa-required') window.dispatchEvent(new CustomEvent(TWO_STEP_REQUIRED_EVENT, { detail: { reason: body.reason || '' } }));
        }
      } catch { /* the request's own error handling still runs */ }
    }
    return response;
  };
}

/**
 * PIN for Live & Payments (Advanced Security): ask for the PIN, send it with the request (x-app-pin);
 * the server checks it. A wrong PIN asks again (the server stops after 5 wrong tries).
 */
async function withMoneyPin(send: (pinHeader: Record<string, string>) => Promise<Response>, title: string): Promise<Response> {
  let message = '';
  let pin = '';
  if (readAdvanced()?.pinForMoney) {
    const answer = await requestPin({ title, message });
    if (!answer?.pin) throw Object.assign(new Error('Cancelled. Your PIN is needed for this.'), { code: 'pin-cancelled' });
    pin = answer.pin;
  }
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const res = await send(pin ? { 'x-app-pin': pin } : {});
    if (res.status !== 403 && res.status !== 429) return res;
    const body = await res.clone().json().catch(() => null) as { code?: string; error?: string } | null;
    if (body?.code !== 'pin-required' || res.status === 429) return res;
    message = body.error || 'Enter your Echat PIN.';
    const answer = await requestPin({ title, message: pin ? message : '' });
    if (!answer?.pin) throw Object.assign(new Error('Cancelled. Your PIN is needed for this.'), { code: 'pin-cancelled' });
    pin = answer.pin;
  }
  return send(pin ? { 'x-app-pin': pin } : {});
}

/** What to tell someone whose live comment did not go through. Never the server's internal error text. */
export function liveCommentError(status: number, body?: { error?: string; code?: string; retryAfter?: number } | null): Error & { status: number; code: string; retry: boolean } {
  const code = body?.code || '';
  const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
  let message: string;
  if (status === 0) message = offline ? 'No internet connection. Your comment was not sent.' : 'Could not connect. Your comment was not sent.';
  else if (code === 'session-revoked' || code === '2fa-required') message = body?.error || 'Please log in again to comment.';
  else if (status === 401) message = 'Your login expired. Please log in again to comment.';
  else if (code === 'chat-unavailable') message = 'Live chat is temporarily unavailable. Please try again shortly.';
  else if (code === 'save-failed') message = 'Your comment was not saved. Please try again.';
  else if (status >= 500 || !body?.error) message = 'Echat could not send your comment. Please try again.';
  else message = body.error; // the Echat server's own plain reason: too fast, blocked, live ended, empty…
  // Worth one automatic retry: the connection dropped, or a short server hiccup.
  const retry = status === 0 ? !offline : status === 502 || status === 504 || code === 'save-failed';
  return Object.assign(new Error(message), { status, code: code === 'unavailable' ? 'chat-unavailable' : code, retry });
}

function getHeaders(customHeaders: Record<string, string> = {}) {
  const storage = typeof window !== 'undefined' ? window.localStorage : null;
  const currentUserId = storage?.getItem('echat_user_id') || '';
  const devKey = storage?.getItem('echat_dev_key') || '';
  const pageIdentity = storage?.getItem('echat_active_page') || '';
  return {
    'Content-Type': 'application/json',
    ...(currentUserId ? { 'x-user-id': currentUserId } : {}),
    ...(devKey ? { 'x-developer-key': devKey } : {}),
    ...(pageIdentity ? { 'x-page-id': pageIdentity } : {}),
    ...customHeaders
  };
}

/**
 * Headers for a post sent later from the outbox: as the Page that was chosen when Post was tapped
 * ('' = as myself), not whatever Page is chosen now. undefined = the usual headers.
 */
function headersAs(asPage?: string) {
  if (asPage === undefined) return getHeaders();
  const headers: Record<string, string> = getHeaders();
  delete headers['x-page-id'];
  if (asPage) headers['x-page-id'] = asPage;
  return headers;
}

/**
 * Headers for private data (DMs, notifications, unread counts): the server also checks this Firebase
 * ID token, so nobody can read someone else's messages by typing their user id.
 */
export async function privateHeaders(customHeaders: Record<string, string> = {}) {
  const token = await auth.currentUser?.getIdToken().catch(() => '') || '';
  return getHeaders({ ...(token ? { 'x-firebase-id-token': token } : {}), ...customHeaders });
}

/** Headers for /api/upload-relay (signed-in user + Firebase token), without Content-Type. */
export async function relayUploadHeaders(): Promise<Record<string, string>> {
  const { 'Content-Type': _json, ...headers } = await privateHeaders();
  void _json;
  return headers;
}

/** Same auth headers, but without Content-Type so the browser sets the multipart boundary. */
/**
 * Plan B for photos when the phone cannot reach api.cloudinary.com (Orange SL blocks it, like TURN):
 * send the image to the Echat server, which forwards it to Cloudinary (or keeps it itself).
 */
async function uploadImageViaServer(file: File, folder: string, signal?: AbortSignal): Promise<string> {
  const { 'Content-Type': _json, ...headers } = await privateHeaders();
  void _json;
  const res = await fetch(apiUrl(`/api/upload-relay?folder=${encodeURIComponent(folder)}`), {
    method: 'POST', body: file, signal,
    headers: { ...headers, 'Content-Type': (file.type || 'image/jpeg').split(';')[0] }
  });
  const data = await readResponse<{ url: string; via: string }>(res, 'Upload failed. Please try again.');
  console.info('[Echat upload] sent via Echat server →', data.via);
  return data.url;
}

function getMultipartHeaders() {
  const { 'Content-Type': _json, ...rest } = getHeaders();
  void _json;
  return rest;
}

/** Text fields + optional photo for Jobs / Events. `removeImage` clears the current photo on edit. */
export interface ListingFormInput {
  fields: Record<string, string>;
  image?: File | null;
  removeImage?: boolean;
}

function toListingFormData({ fields, image, removeImage }: ListingFormInput): FormData {
  const form = new FormData();
  for (const [key, value] of Object.entries(fields)) form.append(key, value);
  if (image) form.append('image', image, image.name || 'photo.jpg');
  else if (removeImage) form.append('removeImage', 'true');
  return form;
}

async function fetchDmRequest(path: string, init: RequestInit): Promise<Response> {
  const url = apiUrl(path);
  const method = init.method || 'GET';
  try {
    const response = await fetch(url, init);
    if (!response.ok) {
      console.error('[DM] Request returned an error', { url, method, status: response.status });
    }
    return response;
  } catch (error) {
    console.error('[DM] Network request failed', {
      url,
      method,
      errorName: error instanceof Error ? error.name : 'UnknownError',
      errorMessage: error instanceof Error ? error.message : String(error)
    });
    throw error;
  }
}

async function getVercelLiveHeaders(forceRefresh = false): Promise<Record<string, string>> {
  const proof = typeof window !== 'undefined' ? window.localStorage.getItem('echat_live_auth') || '' : '';
  const currentUserId = typeof window !== 'undefined' ? window.localStorage.getItem('echat_user_id') || '' : '';
  if (auth.currentUser) {
    const firebaseIdToken = await auth.currentUser.getIdToken(forceRefresh);
    const response = await fetch(apiUrl('/api/live/auth'), { method: 'POST', headers: getHeaders({ 'x-firebase-id-token': firebaseIdToken }), body: '{}' });
    const session = await readResponse<{ liveAuthToken: string; userId: string }>(response, 'Could not refresh live sign-in');
    if (currentUserId && session.userId !== currentUserId) throw new Error('The signed-in account changed. Refresh and try again.');
    if (typeof window !== 'undefined') {
      window.localStorage.setItem('echat_live_auth', session.liveAuthToken);
    }
    return getHeaders({ 'x-user-id': session.userId, 'x-live-auth-token': session.liveAuthToken });
  }
  return getHeaders(proof ? { 'x-live-auth-token': proof } : {});
}

/** Render's live-access/admin endpoints use a server-signed session, separate from Vercel's Firebase token. */
async function getLegacyLiveHeaders(forceRefresh = false): Promise<Record<string, string>> {
  const proof = typeof window !== 'undefined' ? window.localStorage.getItem('echat_live_auth') || '' : '';
  const currentUserId = typeof window !== 'undefined' ? window.localStorage.getItem('echat_user_id') || '' : '';
  if (auth.currentUser) {
    const firebaseIdToken = await auth.currentUser.getIdToken(forceRefresh);
    const response = await fetch(`${LEGACY_API_URL}/api/live/auth`, {
      method: 'POST',
      headers: getHeaders({ 'x-firebase-id-token': firebaseIdToken }),
      body: '{}'
    });
    const session = await readResponse<{ liveAuthToken: string; userId: string }>(response, 'Could not refresh live sign-in');
    if (currentUserId && session.userId !== currentUserId) throw new Error('The signed-in account changed. Refresh and try again.');
    if (typeof window !== 'undefined') window.localStorage.setItem('echat_live_auth', session.liveAuthToken);
    return getHeaders({ 'x-user-id': session.userId, 'x-live-auth-token': session.liveAuthToken });
  }
  return getHeaders(proof ? { 'x-live-auth-token': proof } : {});
}

export type PlaceKindPath = 'pages' | 'groups';
type PlaceUser = { id: string; name: string; avatar: string };
export interface PlaceManageData {
  level: 'owner' | 'admin' | 'moderator' | 'editor' | 'none';
  roles: (PlaceUser & { role: 'admin' | 'moderator' | 'editor' })[];
  blocked: PlaceUser[];
  banned: PlaceUser[];
  muted: (PlaceUser & { until: number })[];
  pendingMembers: PlaceUser[];
  activity: { id: string; actorId: string; actorName: string; action: string; detail?: string; at: number }[];
  verificationStatus: 'not_verified' | 'pending' | 'verified' | 'paid';
}
export interface PlaceTrashEntry { id: string; kind: 'page' | 'group'; placeName: string; ownerId: string; ownerName: string; deletedAt: number; reason: string; note: string; avatar: string }
/** This phone / browser (login alerts, "Where you're logged in", 2-step login, Page login alerts). */
export function deviceId(): string {
  try {
    let id = localStorage.getItem('echat_device_id');
    if (!id) { id = `dev_${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`; localStorage.setItem('echat_device_id', id); }
    return id;
  } catch { return 'dev_unknown'; }
}
const placePostPath = (kind: PlaceKindPath, placeId: string, postId: string) => `/api/${kind}/${encodeURIComponent(placeId)}/posts/${encodeURIComponent(postId)}`;

export const api = {
  async getCallIceConfig(signal?: AbortSignal, userId?: string): Promise<RTCConfiguration & { provider?: string; hasTurn?: boolean; ttlSeconds?: number }> {
    const res = await fetch(apiUrl('/api/calls/ice-config'), { headers: getHeaders(userId ? { 'x-user-id': userId } : {}), cache: 'no-store', signal });
    return readResponse<RTCConfiguration & { provider?: string; hasTurn?: boolean; ttlSeconds?: number }>(res, 'Could not load call network configuration');
  },
  // File upload (profile photos, cover photos, media). Returns a loadable URL.
  /** Uploads any file (photo, video, attachment) to Cloudinary and returns its https URL. */
  /** onProgress: the real upload percentage (0-100), for the "Posting… 45%" card. */
  async uploadFile(file: File, signal?: AbortSignal, folder = cloudinaryFolderFor(file), onProgress?: (percent: number) => void): Promise<string> {
    // Photos (posts, profile picture, cover, chat, payment screenshots…): the shared photo uploader.
    if (file.type.startsWith('image/') || /\.(jpe?g|png|webp|gif|heic|heif)$/i.test(file.name)) {
      const { uploadPhoto } = await import('./photoUpload');
      return uploadPhoto(file, folder, { signal, onProgress });
    }
    try {
      return await uploadToCloudinary(file, { folder, signal, onProgress }).promise;
    } catch (error) {
      if (error instanceof UploadCancelledError) throw reelUploadAbortError();
      const relayable = file.type.startsWith('image/') || (file.type.startsWith('audio/') && file.size <= 10 * 1024 * 1024);
      if (error instanceof UploadNetworkError && relayable && navigator.onLine !== false) {
        console.warn('[Echat upload] Cloudinary unreachable from this network, retrying via the Echat server');
        const small = file.type.startsWith('image/') ? await compressImage(file, 1600, 0.82).catch(() => file) : file;
        return uploadImageViaServer(small, folder, signal);
      }
      throw error;
    }
  },

  /**
   * Video upload with progress (posts / reels / old stories / chat videos), now via Cloudinary.
   * Same signature as before so every caller keeps working; uploadId is no longer used.
   */
  async uploadReelFile(
    file: File,
    onProgress: (percent: number, status?: string) => void,
    options: { signal?: AbortSignal; maxBytes?: number; maxAttempts?: number; chunkTimeoutMs?: number } = {}
  ): Promise<{ url: string; uploadId: string }> {
    if (file.size > Math.min(options.maxBytes ?? MAX_VIDEO_UPLOAD_BYTES, MAX_VIDEO_UPLOAD_BYTES)) throw new Error('Video must be 30MB or less');
    if (options.signal?.aborted) throw reelUploadAbortError();
    const toMb = (bytes: number) => (bytes / (1024 * 1024)).toFixed(1);
    try {
      const url = await uploadToCloudinary(file, {
        folder: 'echat/videos',
        signal: options.signal,
        onProgress: percent => onProgress(percent, percent >= 100 ? 'Upload complete' : `Uploading ${toMb((file.size * percent) / 100)} / ${toMb(file.size)} MB (${percent}%)`)
      }).promise;
      onProgress(100, 'Upload complete');
      return { url, uploadId: '' };
    } catch (error) {
      if (error instanceof UploadCancelledError) throw reelUploadAbortError();
      throw error;
    }
  },

  // Global Search
  async search(query: string): Promise<GlobalSearchResults> {
    const res = await fetch(apiUrl(`/api/search?q=${encodeURIComponent(query)}`), {
      headers: getHeaders()
    });
    return readResponse<GlobalSearchResults>(res, 'Search failed');
  },

  // Auth
  async register(data: {
    id?: string;
    name: string;
    email: string;
    password: string;
    dob: string;
    avatar?: string;
    bio?: string;
    location?: string;
    termsAccepted: boolean;
  }) {
    const res = await fetch(apiUrl('/api/auth/register'), {
      method: 'POST',
      headers: getHeaders(),
      body: JSON.stringify(data)
    });
    return readResponse<{ user: User; token: string; liveAuthToken?: string }>(res, 'Registration failed');
  },

  async login(data: { email: string; password: string }) {
    const res = await fetch(apiUrl('/api/auth/login'), {
      method: 'POST',
      headers: getHeaders(),
      body: JSON.stringify(data)
    });
    return readResponse<{ user: User; token: string; liveAuthToken?: string }>(res, 'Login failed');
  },

  async getMe(): Promise<User | null> {
    const res = await fetch(apiUrl('/api/auth/me'), { headers: getHeaders() });
    if (res.status === 401 || res.status === 403) return null;
    const data = await readResponse<{ user: User }>(res, 'Failed to load current user');
    return data.user;
  },

  // Copies the real (Firebase) profile onto the server's placeholder account after login/session restore.
  async syncProfile(profile: Pick<User, 'name' | 'avatar' | 'coverPhoto' | 'bio' | 'location'>): Promise<void> {
    const res = await fetch(apiUrl('/api/auth/sync-profile'), {
      method: 'POST',
      headers: getHeaders(),
      body: JSON.stringify(profile)
    });
    await readResponse<{ synced: boolean }>(res, 'Profile sync failed');
  },

  async quickSwitch(userId: string) {
    const res = await fetch(apiUrl('/api/auth/quick-switch'), {
      method: 'POST',
      headers: getHeaders(),
      body: JSON.stringify({ userId })
    });
    return readResponse<{ user: User; token: string }>(res, 'Switch failed');
  },

  // Users
  async getUsers(): Promise<User[]> {
    try {
      const res = await fetch(apiUrl('/api/users'), { headers: getHeaders() });
      if (!res.ok) return [];
      const data = await readResponse<User[] | { users: User[] }>(res);
      if (Array.isArray(data)) return data;
      if (data && Array.isArray(data.users)) return data.users;
      return [];
    } catch (e) {
      console.warn('Failed to fetch users:', e);
      return [];
    }
  },
  async getConversationPartners(): Promise<string[]> {
    const res = await fetch(apiUrl('/api/conversations'), { headers: await privateHeaders() });
    return readResponse<string[]>(res, 'Could not load conversations');
  },
  /** The Echat support account (E-Chat Admin / EWORLD); chats with it get E-Chat Assistant replies. */
  async getSupportContact(): Promise<User> {
    const res = await fetch(apiUrl('/api/support/contact'), { headers: await privateHeaders(), cache: 'no-store' });
    return (await readResponse<{ user: User }>(res, 'Support is not available right now.')).user;
  },
  /** React to a message (❤️ 👍 😂 😮 😢 🙏), or null to remove my reaction. */
  async reactDm(messageId: string, emoji: string | null): Promise<DirectMessage> {
    const res = await fetchDmRequest(`/api/dm/message/${encodeURIComponent(messageId)}/react`, { method: 'POST', headers: await privateHeaders(), body: JSON.stringify({ emoji }) });
    return readResponse<DirectMessage>(res, 'Could not react. Please try again.');
  },
  /** Report someone's message to the Echat team. */
  async reportDm(messageId: string, reason: string): Promise<void> {
    const res = await fetchDmRequest(`/api/dm/message/${encodeURIComponent(messageId)}/report`, { method: 'POST', headers: await privateHeaders(), body: JSON.stringify({ reason }) });
    await readResponse(res, 'Could not send the report. Please try again.');
  },
  // ---- Echat Chat groups ----
  async groupCall<T>(path: string, method: 'GET' | 'POST' | 'PATCH' | 'DELETE' = 'GET', body?: Record<string, unknown>, fallback = 'Could not load the group. Please try again.'): Promise<T> {
    const res = await fetchDmRequest(`/api/chat-groups${path}`, { method, headers: await privateHeaders(), cache: 'no-store', ...(body ? { body: JSON.stringify(body) } : {}) });
    return readResponse<T>(res, fallback);
  },
  async getChatGroups(): Promise<GroupConversation[]> {
    const data = await api.groupCall<{ groups: GroupConversation[] }>('', 'GET', undefined, 'Could not load your groups');
    return Array.isArray(data.groups) ? data.groups : [];
  },
  createChatGroup(name: string, memberIds: string[], description = ''): Promise<GroupAddResult> {
    return api.groupCall<GroupAddResult>('', 'POST', { name, memberIds, ...(description ? { description } : {}) }, 'Could not make the group. Please try again.');
  },
  async getChatGroup(id: string): Promise<ChatGroupView> {
    return (await api.groupCall<{ group: ChatGroupView }>(`/${encodeURIComponent(id)}`)).group;
  },
  async updateChatGroup(id: string, change: Partial<Pick<ChatGroupView, 'name' | 'description' | 'photo' | 'onlyAdminsSend' | 'onlyAdminsEdit'>>): Promise<ChatGroupView> {
    return (await api.groupCall<{ group: ChatGroupView }>(`/${encodeURIComponent(id)}`, 'PATCH', change, 'Could not save. Please try again.')).group;
  },
  addGroupMembers(id: string, userIds: string[]): Promise<GroupAddResult> {
    return api.groupCall<GroupAddResult>(`/${encodeURIComponent(id)}/members`, 'POST', { userIds }, 'Could not add people. Please try again.');
  },
  async removeGroupMember(id: string, userId: string): Promise<ChatGroupView> {
    return (await api.groupCall<{ group: ChatGroupView }>(`/${encodeURIComponent(id)}/members/${encodeURIComponent(userId)}`, 'DELETE', undefined, 'Could not remove. Please try again.')).group;
  },
  async setGroupAdmin(id: string, userId: string, admin: boolean): Promise<ChatGroupView> {
    return (await api.groupCall<{ group: ChatGroupView }>(`/${encodeURIComponent(id)}/admins/${encodeURIComponent(userId)}`, 'POST', { admin }, 'Could not save. Please try again.')).group;
  },
  async leaveChatGroup(id: string): Promise<void> {
    await api.groupCall(`/${encodeURIComponent(id)}/leave`, 'POST', {}, 'Could not exit the group. Please try again.');
  },
  /** Group chat. Paged (slow networks): { limit: 50 } = newest 50; add `before` (a time) for older ones. */
  getGroupMessages(id: string, page?: { limit: number; before?: number }): Promise<{ messages: GroupMessage[]; group: ChatGroupView; hasMore?: boolean }> {
    const query = page ? `?limit=${page.limit}${page.before ? `&before=${page.before}` : ''}` : '';
    return api.groupCall(`/${encodeURIComponent(id)}/messages${query}`, 'GET', undefined, 'Could not load messages');
  },
  /** `clientId` names this message once (offline queue / retries never make a second copy). */
  sendGroupMessage(id: string, text: string, attachments?: MessageAttachment[], replyToId?: string, clientId?: string, forwarded?: boolean): Promise<GroupMessage> {
    return api.groupCall<GroupMessage>(`/${encodeURIComponent(id)}/messages`, 'POST', { text, ...(attachments?.length ? { attachments } : {}), ...(replyToId ? { replyToId } : {}), ...(clientId ? { clientId } : {}), ...(forwarded ? { forwarded: true } : {}) }, 'Could not send this message');
  },
  editGroupMessage(id: string, messageId: string, text: string): Promise<GroupMessage> {
    return api.groupCall<GroupMessage>(`/${encodeURIComponent(id)}/messages/${encodeURIComponent(messageId)}`, 'PATCH', { text }, 'Could not edit this message');
  },
  async deleteGroupMessage(id: string, messageId: string, scope: 'everyone' | 'me'): Promise<void> {
    await api.groupCall(`/${encodeURIComponent(id)}/messages/${encodeURIComponent(messageId)}/delete`, 'POST', { scope }, 'Could not delete this message');
  },
  reactGroupMessage(id: string, messageId: string, emoji: string | null): Promise<GroupMessage> {
    return api.groupCall<GroupMessage>(`/${encodeURIComponent(id)}/messages/${encodeURIComponent(messageId)}/react`, 'POST', { emoji }, 'Could not react. Please try again.');
  },
  async reportGroupMessage(id: string, messageId: string, reason: string): Promise<void> {
    await api.groupCall(`/${encodeURIComponent(id)}/messages/${encodeURIComponent(messageId)}/report`, 'POST', { reason }, 'Could not send the report. Please try again.');
  },
  async markGroupRead(id: string): Promise<void> {
    await api.groupCall(`/${encodeURIComponent(id)}/read`, 'POST', {});
  },
  async clearGroupChat(id: string): Promise<void> {
    await api.groupCall(`/${encodeURIComponent(id)}/clear`, 'POST', {}, 'Could not clear this chat.');
  },
  /** My 1-to-1 calls, newest first (Echat Chat > Calls). */
  /** My calls, newest first (30 a page; `before` = the oldest startedAt already shown). */
  async getCallHistory(before?: number): Promise<CallHistoryPage> {
    const query = before ? `?before=${before}` : '';
    const res = await fetch(apiUrl(`/api/calls${query}`), { headers: await privateHeaders(), cache: 'no-store' });
    const data = await readResponse<{ calls: CallHistoryItem[]; hasMore?: boolean; warnings?: string[] }>(res, 'Could not load your calls');
    return { calls: Array.isArray(data.calls) ? data.calls : [], hasMore: data.hasMore === true, unavailable: Boolean(data.warnings?.includes('unavailable')) };
  },
  /** Tell the server these calls changed: it reads them itself and saves them in call history. */
  async syncCalls(ids: string[]): Promise<Record<string, string>> {
    const res = await fetch(apiUrl('/api/calls/sync'), { method: 'POST', headers: await privateHeaders({ 'Content-Type': 'application/json' }), body: JSON.stringify({ ids }) });
    const data = await readResponse<{ results?: Record<string, string> }>(res, 'Could not save the call');
    return data.results || {};
  },
  /** My chats. The "Message yourself" chat only when asked for (Echat Chat's list, backup): never in other lists. */
  async getDmConversations(authUserId?: string, options: { includeSelf?: boolean } = {}): Promise<DirectConversation[]> {
    const all = await cachedApiRead('dm:conversations', async () => {
      const headers = authUserId ? await privateHeaders({ 'x-user-id': authUserId }) : await privateHeaders();
      const res = await fetchDmRequest('/api/dm/conversations', { headers, cache: 'no-store' });
      const data = await readResponse<{ conversations: DirectConversation[] }>(res, 'Could not load direct messages');
      return Array.isArray(data.conversations) ? data.conversations : [];
    }, authUserId);
    return options.includeSelf ? all : all.filter(item => !item.self && (!authUserId || item.user?.id !== authUserId));
  },
  async getDmConversation(userId: string, authUserId?: string): Promise<DirectMessage[]> {
    return cachedApiRead(`dm:conversation:${userId}`, async () => {
      const headers = authUserId ? await privateHeaders({ 'x-user-id': authUserId }) : await privateHeaders();
      const res = await fetchDmRequest(`/api/dm/${encodeURIComponent(userId)}`, { headers, cache: 'no-store' });
      // Old story replies / reactions never show in chat (they live on the Story).
      return withoutStoryReactions(await readResponse<DirectMessage[]>(res, 'Could not load this conversation'));
    }, authUserId);
  },
  /**
   * One page of a chat (slow networks): the newest `limit` messages, or those before `before` (a time).
   * Oldest first; hasMore = there are older ones on the server.
   */
  async getDmPage(userId: string, page: { limit: number; before?: number }, authUserId?: string): Promise<{ messages: DirectMessage[]; hasMore: boolean }> {
    const headers = authUserId ? await privateHeaders({ 'x-user-id': authUserId }) : await privateHeaders();
    const res = await fetchDmRequest(`/api/dm/${encodeURIComponent(userId)}?limit=${page.limit}${page.before ? `&before=${page.before}` : ''}`, { headers, cache: 'no-store' });
    const data = await readResponse<{ messages: DirectMessage[]; hasMore: boolean } | DirectMessage[]>(res, 'Could not load this conversation');
    // A server from before paging sends the whole chat as a list.
    if (Array.isArray(data)) return { messages: withoutStoryReactions(data), hasMore: false };
    return { messages: withoutStoryReactions(data.messages || []), hasMore: Boolean(data.hasMore) };
  },
  /** `clientId` names this message once: sending it again (offline queue, retry) never makes a second copy. */
  /** `forwardOf`: the message being forwarded (into "Message yourself" the server notes who wrote it). */
  async sendDm(userId: string, text: string, attachments?: MessageAttachment[], authUserId?: string, replyToId?: string, clientId?: string, forwarded?: boolean, forwardOf?: string): Promise<DirectMessage> {
    const headers = authUserId ? await privateHeaders({ 'x-user-id': authUserId }) : await privateHeaders();
    const res = await fetchDmRequest(`/api/dm/${encodeURIComponent(userId)}`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ text, attachments, ...(replyToId ? { replyToId } : {}), ...(clientId ? { clientId } : {}), ...(forwarded ? { forwarded: true } : {}), ...(forwarded && forwardOf ? { forwardOf } : {}) })
    });
    const message = await readResponse<DirectMessage>(res, 'Could not send this message');
    invalidateApiReadCache('dm:conversations', authUserId);
    invalidateApiReadCache(`dm:conversation:${userId}`, authUserId);
    return message;
  },
  /** Edit my own text message (within 15 minutes). */
  async editDm(messageId: string, text: string): Promise<DirectMessage> {
    const res = await fetch(apiUrl(`/api/dm/message/${encodeURIComponent(messageId)}`), { method: 'PATCH', headers: await privateHeaders(), body: JSON.stringify({ text }) });
    invalidateApiReadCache('dm:conversations');
    return readResponse<DirectMessage>(res, 'Could not edit this message');
  },
  /** Delete for everyone (my own messages) or only for me. */
  async deleteDm(messageId: string, scope: 'everyone' | 'me'): Promise<void> {
    const res = await fetch(apiUrl(`/api/dm/message/${encodeURIComponent(messageId)}/delete`), { method: 'POST', headers: await privateHeaders(), body: JSON.stringify({ scope }) });
    await readResponse<{ success: boolean }>(res, 'Could not delete this message');
    invalidateApiReadCache('dm:conversations');
  },
  // ---- Login security (Settings > Security & Privacy) ----
  async securityCall<T = SecurityView>(path: string, method: 'GET' | 'POST' | 'PATCH' = 'POST', body?: Record<string, unknown>): Promise<T> {
    const res = await fetch(apiUrl(`/api/security${path}`), { method, headers: await privateHeaders(), cache: 'no-store', ...(body ? { body: JSON.stringify(body) } : {}) });
    return readResponse<T>(res, 'Could not save. Please try again.');
  },
  getSecurity() { return this.securityCall('', 'GET'); },
  /** The account's email and its verification status (the server's answer, from Firebase). */
  getAccountEmail(): Promise<AccountEmailView> { return api.securityCall<AccountEmailView>('/email', 'GET'); },
  async sendEmailCode(email: string, twoFactorCode = ''): Promise<{ sent: boolean; email: string; resendAfterSeconds: number }> {
    try { return await api.securityCall<{ sent: boolean; email: string; resendAfterSeconds: number }>('/email/send', 'POST', { email, ...(twoFactorCode ? { twoFactorCode } : {}) }); }
    catch (error) {
      // The server hides its own text on 5xx answers: say what really happened from the code.
      const code = (error as { code?: string }).code;
      if (code === 'email-failed') throw Object.assign(new Error('We couldn\'t send the email right now. Please try again in a minute.'), { code });
      if (code === 'not-configured') throw Object.assign(new Error('Echat can\'t send email codes yet. Please try again later.'), { code });
      throw error;
    }
  },
  confirmEmailCode(code: string): Promise<AccountEmailView & { keepSignedInToken: string }> { return api.securityCall<AccountEmailView & { keepSignedInToken: string }>('/email/confirm', 'POST', { code }); },
  claimEmailReminder(): Promise<{ show: boolean }> { return api.securityCall<{ show: boolean }>('/email/reminder', 'POST'); },
  /** Advanced Security: one setting at a time (some need the PIN). */
  advancedSetting(setting: string, value: unknown, pin?: string) { return this.securityCall('/advanced', 'PATCH', { setting, value, ...(pin ? { pin } : {}) }); },
  /** View once: get the photo / voice note one time (then the server removes it). */
  async openViewOnce(messageId: string): Promise<{ text: string; mediaUrl?: string; mediaType?: string; attachments?: { url: string; name: string; mimeType: string; size: number }[]; audioDuration?: number }> {
    const res = await fetch(apiUrl(`/api/dm/message/${encodeURIComponent(messageId)}/open-once`), { method: 'POST', headers: await privateHeaders(), cache: 'no-store' });
    return readResponse(res, 'Could not open it. Please try again.');
  },
  /** Screenshot Block: a screenshot key was pressed while this chat was open. */
  async reportScreenshot(partnerId: string): Promise<void> {
    await fetch(apiUrl(`/api/dm/${encodeURIComponent(partnerId)}/screenshot`), { method: 'POST', headers: await privateHeaders() }).catch(() => undefined);
  },
  /** Suspicious Login Lockdown: tell the server a password was wrong on this device (no login, no token). */
  async reportLoginFailure(email: string): Promise<void> {
    await fetch(apiUrl('/api/security/login-failed'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email }) }).catch(() => undefined);
  },

  /** Chat settings saved on the account (wallpaper, text size, Enter is Send, theme, muted chats, disappearing). */
  async getChatSettings(): Promise<{ settings: ChatSettingsData; blockedUsers: string[] }> {
    const res = await fetch(apiUrl('/api/me/chat-settings'), { headers: await privateHeaders(), cache: 'no-store' });
    return readResponse(res, 'Could not load chat settings');
  },
  async updateChatSettings(change: Record<string, unknown>): Promise<ChatSettingsData> {
    const res = await fetch(apiUrl('/api/me/chat-settings'), { method: 'PATCH', headers: await privateHeaders(), body: JSON.stringify(change) });
    return (await readResponse<{ settings: ChatSettingsData }>(res, 'Could not save. Please try again.')).settings;
  },
  async setDisappearingMessages(partnerId: string, seconds: number): Promise<void> {
    const res = await fetch(apiUrl(`/api/dm/${encodeURIComponent(partnerId)}/disappearing`), { method: 'POST', headers: await privateHeaders(), body: JSON.stringify({ seconds }) });
    await readResponse(res, 'Could not save. Please try again.');
  },
  /** Delete chat (for me): the chat leaves my list. */
  async deleteDmChat(partnerId: string): Promise<void> {
    const res = await fetch(apiUrl(`/api/dm/${encodeURIComponent(partnerId)}/delete-chat`), { method: 'POST', headers: await privateHeaders() });
    await readResponse(res, 'Could not delete this chat');
    invalidateApiReadCache('dm:conversations');
    invalidateApiReadCache(`dm:conversation:${partnerId}`);
  },
  async setBlocked(userId: string, blocked: boolean): Promise<string[]> {
    const res = await fetch(apiUrl(`/api/users/${encodeURIComponent(userId)}/block`), { method: 'POST', headers: await privateHeaders(), body: JSON.stringify({ blocked }) });
    return (await readResponse<{ blockedUsers: string[] }>(res, blocked ? 'Could not block. Please try again.' : 'Could not unblock. Please try again.')).blockedUsers;
  },

  /** Clear chat for me only (the other person keeps their copy). */
  /** Settings > Chats: archive / clear / delete ALL my chats (only for me), after the phone asked to confirm. */
  async chatsAll(action: 'archive' | 'clear' | 'delete'): Promise<{ chats: number; groups: number }> {
    const res = await fetch(apiUrl('/api/chats/all'), { method: 'POST', headers: await privateHeaders(), body: JSON.stringify({ action, confirm: action }) });
    const data = await readResponse<{ chats: number; groups: number }>(res, 'Could not do this. Please try again.');
    invalidateApiReadCache('dm:conversations');
    return data;
  },
  async clearDmChat(partnerId: string): Promise<void> {
    const res = await fetch(apiUrl(`/api/dm/${encodeURIComponent(partnerId)}/clear`), { method: 'POST', headers: await privateHeaders() });
    await readResponse<{ success: boolean }>(res, 'Could not clear this chat');
    invalidateApiReadCache('dm:conversations');
    invalidateApiReadCache(`dm:conversation:${partnerId}`);
  },
  async markDmRead(userId: string, authUserId?: string): Promise<void> {
    const headers = authUserId ? await privateHeaders({ 'x-user-id': authUserId }) : await privateHeaders();
    const res = await fetchDmRequest(`/api/dm/${encodeURIComponent(userId)}/read`, { method: 'POST', headers });
    await readResponse<{ success: boolean }>(res, 'Could not mark messages as read');
    invalidateApiReadCache('dm:conversations', authUserId);
    invalidateApiReadCache(`dm:conversation:${userId}`, authUserId);
  },
  async getSiteConfig(): Promise<import('../types').SiteConfig> {
    const res = await fetch(apiUrl('/api/site-config'));
    return readResponse<import('../types').SiteConfig>(res, 'Could not load welcome page settings');
  },
  async updateSiteConfig(config: import('../types').SiteConfig): Promise<import('../types').SiteConfig> {
    const res = await fetch(apiUrl('/api/admin/site-config'), { method: 'PUT', headers: getHeaders(), body: JSON.stringify(config) });
    return readResponse<import('../types').SiteConfig>(res, 'Could not save welcome page settings');
  },

  async getUserProfile(id: string, signal?: AbortSignal): Promise<{ user: User; posts: Post[]; reels?: Post[]; friends: User[]; profileLocked?: 'friends' | 'only_me' }> {
    const res = await fetch(apiUrl(`/api/users/${id}`), { headers: getHeaders(), signal });
    return readResponse<{ user: User; posts: Post[]; friends: User[] }>(res, 'User not found');
  },

  async updateProfile(id: string, updates: Partial<User>): Promise<User> {
    const res = await fetch(apiUrl(`/api/users/${id}`), {
      method: 'PUT',
      headers: getHeaders(),
      body: JSON.stringify(updates)
    });
    return readResponse<User>(res, 'Update failed');
  },

  // Friends
  async sendFriendRequest(toUserId: string) {
    const res = await fetch(apiUrl('/api/friends/request'), {
      method: 'POST',
      headers: getHeaders(),
      body: JSON.stringify({ toUserId })
    });
    return readResponse(res);
  },

  async acceptFriendRequest(fromUserId: string) {
    const res = await fetch(apiUrl('/api/friends/accept'), {
      method: 'POST',
      headers: getHeaders(),
      body: JSON.stringify({ fromUserId })
    });
    return readResponse(res);
  },

  async rejectFriendRequest(fromUserId: string) {
    const res = await fetch(apiUrl('/api/friends/reject'), {
      method: 'POST',
      headers: getHeaders(),
      body: JSON.stringify({ fromUserId })
    });
    return readResponse(res);
  },

  async unfriend(friendId: string) {
    const res = await fetch(apiUrl('/api/friends/unfriend'), {
      method: 'POST',
      headers: getHeaders(),
      body: JSON.stringify({ friendId })
    });
    return readResponse(res);
  },

  // Posts
  async getPosts(): Promise<Post[]> {
    return cachedApiRead('posts', async () => {
      try {
        const res = await fetch(apiUrl('/api/posts'), { headers: getHeaders() });
        if (!res.ok) return [];
        const data = await readResponse<{ posts: Post[]; nextCursor: string | null }>(res);
        return Array.isArray(data.posts) ? data.posts : [];
      } catch {
        return [];
      }
    });
  },
  async getPostsPage(cursor?: string): Promise<{ posts: Post[]; nextCursor: string | null }> {
    const query = cursor ? `?cursor=${encodeURIComponent(cursor)}` : '';
    const res = await fetch(apiUrl(`/api/posts${query}`), { headers: getHeaders(), cache: 'no-store' });
    const data = await readResponse<{ posts: Post[]; nextCursor: string | null }>(res, 'Could not load posts');
    if (!Array.isArray(data.posts) || (data.nextCursor !== null && typeof data.nextCursor !== 'string')) throw new Error('Could not load the feed. Refresh and try again.');
    return data;
  },
  async getReels(cursor?: string): Promise<{ reels: Post[]; nextCursor: string | null }> {
    const query = cursor ? `?cursor=${encodeURIComponent(cursor)}` : '';
    const res = await fetch(apiUrl(`/api/reels${query}`), { headers: getHeaders(), cache: 'no-store' });
    const data = await readResponse<{ reels: Post[]; nextCursor: string | null }>(res, 'Could not load Reels');
    if (!data || !Array.isArray(data.reels) || (data.nextCursor !== null && typeof data.nextCursor !== 'string')) {
      throw new Error('Could not load Reels. Refresh to try again.');
    }
    return data;
  },
  async getDashboard(): Promise<DashboardResponse> {
    return cachedApiRead<DashboardResponse>('dashboard', async () => {
      const res = await fetch(apiUrl('/api/dashboard'), { headers: getHeaders() });
      return readResponse<DashboardResponse>(res, 'Could not load dashboard');
    });
  },

  async createPost(data: {
    content: string;
    mediaUrl?: string;
    mediaUrls?: string[];
    images?: string[];
    imagesCount?: number;
    v2?: { feeling?: string; privacy?: 'public' | 'friends' | 'only_me'; [key: string]: unknown };
    mediaType?: 'image' | 'video' | 'audio';
    type?: 'post' | 'reel';
    thumbnailUrl?: string;
    mediaDuration?: number;
    mediaSize?: number;
    feeling?: string;
    privacy?: 'public' | 'friends' | 'only_me';
    taggedUserIds?: string[];
    /** One id per new post, reused on every retry (the server never saves it twice). */
    clientPostId?: string;
  }, signal?: AbortSignal, asPage?: string): Promise<Post> {
    const res = await fetchWithTimeout(apiUrl('/api/posts'), {
      method: 'POST',
      headers: headersAs(asPage),
      body: JSON.stringify({ ...data, mentionIds: mentionIdsFor(data.content || '') }),
      signal
    }, signal, 60_000);
    const post = await readResponse<Post>(res, 'Failed to create post');
    invalidateApiReadCache('posts');
    invalidateApiReadCache('dashboard');
    return post;
  },

  // ----- Marketplace listings (saved through the Echat server, which also keeps the one copy phones read) -----
  /** All listings this person may see, from the server's copy (no Firestore read per phone). */
  async getMarketFeed(): Promise<{ listings: Record<string, unknown>[]; version: number }> {
    const res = await fetch(apiUrl('/api/market/feed'), { headers: getHeaders(), cache: 'no-store' });
    return readResponse(res, 'Marketplace is loading. Please try again in a moment.');
  },
  async createListing(input: Record<string, unknown>): Promise<Record<string, unknown> & { id: string }> {
    const res = await fetch(apiUrl('/api/market/listings'), { method: 'POST', headers: getHeaders(), body: JSON.stringify(input) });
    return marketChanged(await readResponse(res, 'Could not publish your listing. Please try again.'));
  },
  async updateListing(id: string, changes: Record<string, unknown>): Promise<Record<string, unknown>> {
    const res = await fetch(apiUrl(`/api/market/listings/${encodeURIComponent(id)}`), { method: 'PATCH', headers: getHeaders(), body: JSON.stringify(changes) });
    return marketChanged(await readResponse(res, 'Could not save your changes. Please try again.'));
  },
  async boostListing(id: string): Promise<{ bumpedAt: number }> {
    const res = await fetch(apiUrl(`/api/market/listings/${encodeURIComponent(id)}/boost`), { method: 'POST', headers: getHeaders() });
    return marketChanged(await readResponse(res, 'Could not boost right now. Please try again.'));
  },
  async deleteListing(id: string): Promise<void> {
    const res = await fetch(apiUrl(`/api/market/listings/${encodeURIComponent(id)}`), { method: 'DELETE', headers: getHeaders() });
    await readResponse(res, 'Could not delete right now. Please try again.');
    marketChanged(null);
  },
  /** Message seller: sends the listing card once and returns the seller's id to open the chat. */
  async contactSeller(listingId: string): Promise<{ sellerId: string; sent: boolean }> {
    const res = await fetch(apiUrl(`/api/market/listings/${encodeURIComponent(listingId)}/contact`), { method: 'POST', headers: getHeaders() });
    return readResponse(res, 'Could not open the chat. Please try again.');
  },
  async makeOffer(listingId: string, amount: number): Promise<{ offerId: string; sellerId: string }> {
    const res = await fetch(apiUrl(`/api/market/listings/${encodeURIComponent(listingId)}/offers`), { method: 'POST', headers: getHeaders(), body: JSON.stringify({ amount }) });
    return readResponse(res, 'Could not send your offer. Please try again.');
  },
  async respondOffer(offerId: string, action: 'accept' | 'decline' | 'counter', amount?: number): Promise<{ status: string }> {
    const res = await fetch(apiUrl(`/api/market/offers/${encodeURIComponent(offerId)}/respond`), { method: 'POST', headers: getHeaders(), body: JSON.stringify({ action, ...(amount ? { amount } : {}) }) });
    return readResponse(res, 'Could not answer the offer. Please try again.');
  },
  async getOffers(): Promise<MarketOffer[]> {
    const res = await fetch(apiUrl('/api/market/offers'), { headers: getHeaders() });
    const data = await readResponse<{ offers: MarketOffer[] }>(res, 'Could not load offers. Please try again.');
    return Array.isArray(data.offers) ? data.offers : [];
  },

  /** Count one view (once a day per person; never blocks anything). */
  recordListingView(id: string): void {
    void fetch(apiUrl(`/api/market/listings/${encodeURIComponent(id)}/view`), { method: 'POST', headers: getHeaders() }).catch(() => {});
  },

  /** Every post you may see that has this #hashtag, newest first. */
  async getHashtagPosts(tag: string): Promise<Post[]> {
    const res = await fetch(apiUrl(`/api/hashtags/${encodeURIComponent(tag.replace(/^#/, ''))}`), { headers: getHeaders() });
    const data = await readResponse<{ posts: Post[] }>(res, 'Could not load these posts');
    return Array.isArray(data.posts) ? data.posts : [];
  },

  /** Tell people @mentioned (or tagged) in a reel / story / their comments. Never blocks posting. */
  async notifyMentions(kind: 'reel' | 'reel_comment' | 'story' | 'story_comment', targetId: string, text: string, alsoTagged = false): Promise<void> {
    if (!targetId || (!alsoTagged && !mentionedNames(text).length)) return;
    try {
      await fetch(apiUrl('/api/notifications/mention'), { method: 'POST', headers: getHeaders(), body: JSON.stringify({ kind, targetId, userIds: mentionIdsFor(text) }) });
    } catch (error) {
      console.warn('[Echat] mention notification failed', error);
    }
  },

  /** `saved`: the state wanted (safe to send again: it changes nothing the second time). Without it the save flips. */
  async toggleSavePost(postId: string, saved?: boolean): Promise<{ saved: boolean; savedPosts: string[] }> {
    const res = await fetch(apiUrl(`/api/posts/${postId}/save`), { method: 'POST', headers: getHeaders(), ...(typeof saved === 'boolean' ? { body: JSON.stringify({ saved }) } : {}) });
    return readResponse<{ saved: boolean; savedPosts: string[] }>(res, 'Could not save this post');
  },
  async recordPostView(postId: string): Promise<{ viewsCount: number }> {
    const res = await fetch(apiUrl(`/api/posts/${postId}/view`), { method: 'POST', headers: getHeaders() });
    return readResponse<{ viewsCount: number }>(res, 'Could not record post view');
  },
  async getPostViewers(postId: string): Promise<{ id: string; name: string; avatar: string; viewedAt: number }[]> {
    const res = await fetch(apiUrl(`/api/posts/${postId}/viewers`), { headers: getHeaders() });
    return readResponse<{ id: string; name: string; avatar: string; viewedAt: number }[]>(res, 'Could not load post viewers');
  },
  async getSavedPosts(): Promise<Post[]> {
    const res = await fetch(apiUrl('/api/saved'), { headers: getHeaders() });
    return readResponse<Post[]>(res, 'Could not load saved posts');
  },
  async getTrending(): Promise<{ tag: string; count: number }[]> {
    try {
      const res = await fetch(apiUrl('/api/trending'), { headers: getHeaders() });
      if (!res.ok) return [];
      return await readResponse<{ tag: string; count: number }[]>(res);
    } catch {
      return [];
    }
  },
  async editPost(postId: string, data: { content?: string; privacy?: 'public' | 'friends' | 'only_me'; feeling?: string }): Promise<Post> {
    const res = await fetch(apiUrl(`/api/posts/${postId}`), { method: 'PUT', headers: getHeaders(), body: JSON.stringify(data) });
    const post = await readResponse<Post>(res, 'Failed to edit post');
    invalidateApiReadCache('posts');
    invalidateApiReadCache('dashboard');
    return post;
  },
  /** state: 'on' / 'off' sets my reaction exactly (used by the instant Like); without it the server toggles. */
  async reactToPost(postId: string, type: ReactionType | string, state?: 'on' | 'off'): Promise<Post> {
    const res = await fetch(apiUrl(`/api/posts/${postId}/react`), {
      method: 'POST',
      headers: getHeaders(),
      body: JSON.stringify(state ? { type, state } : { type })
    });
    const post = await readResponse<Post>(res);
    invalidateApiReadCache('posts');
    invalidateApiReadCache('dashboard');
    return post;
  },

  async likePostComment(postId: string, commentId: string, liked: boolean): Promise<{ liked: boolean; likes: string[] }> {
    const res = await fetch(apiUrl(`/api/posts/${encodeURIComponent(postId)}/comments/${encodeURIComponent(commentId)}/like`), { method: 'POST', headers: getHeaders(), body: JSON.stringify({ liked }) });
    return readResponse<{ liked: boolean; likes: string[] }>(res, 'Could not like this comment');
  },

  /** parentId: reply to that comment (Facebook-style thread). */
  async commentPost(postId: string, content: string, audio?: { url: string; duration: number }, parentId?: string, clientCommentId?: string, asPage?: string): Promise<Post> {
    const res = await fetch(apiUrl(`/api/posts/${postId}/comment`), {
      method: 'POST',
      headers: headersAs(asPage),
      body: JSON.stringify({ content, mentionIds: mentionIdsFor(content), ...(audio ? { audioUrl: audio.url, audioDuration: audio.duration } : {}), ...(parentId ? { parentId } : {}), ...(clientCommentId ? { clientCommentId } : {}) })
    });
    const post = await readResponse<Post>(res, 'Failed to post comment');
    invalidateApiReadCache('posts');
    invalidateApiReadCache('dashboard');
    return post;
  },

  /** Without options: counts a share made outside Echat. With toTimeline: re-shares onto your own timeline. */
  async sharePost(
    postId: string,
    options?: { toTimeline?: boolean; comment?: string; privacy?: 'public' | 'friends' | 'only_me' }
  ): Promise<{ success: boolean; sharesCount?: number; post?: Post }> {
    const res = await fetch(apiUrl(`/api/posts/${postId}/share`), {
      method: 'POST',
      headers: getHeaders(),
      body: JSON.stringify(options ?? {})
    });
    const result = await readResponse<{ success: boolean; sharesCount?: number; post?: Post }>(res, 'Could not share this post');
    invalidateApiReadCache('posts');
    invalidateApiReadCache('dashboard');
    return result;
  },

  async reportPost(postId: string, reason: string) {
    const res = await fetch(apiUrl(`/api/posts/${postId}/report`), {
      method: 'POST',
      headers: getHeaders(),
      body: JSON.stringify({ reason })
    });
    return readResponse(res);
  },

  async deletePost(postId: string) {
    const res = await fetch(apiUrl(`/api/posts/${postId}`), {
      method: 'DELETE',
      headers: getHeaders()
    });
    const result = await readResponse(res);
    invalidateApiReadCache('posts');
    invalidateApiReadCache('dashboard');
    return result;
  },

  // Stories
  async getStories(): Promise<Story[]> {
    try {
      // Stories are for members only: the server checks this Firebase token.
      const res = await fetch(apiUrl('/api/stories'), { headers: await privateHeaders() });
      if (!res.ok) return [];
      const data = await readResponse<Story[]>(res);
      return Array.isArray(data) ? data : [];
    } catch {
      return [];
    }
  },

  async createStory(data: {
    type: 'text' | 'image' | 'video';
    mediaUrl?: string;
    text?: string;
    backgroundGradient?: string;
    /** Echat Chat status: where it was made, and Close friends only. */
    surface?: 'chat' | 'eworld';
    closeFriends?: boolean;
    /** One id per new story, reused on every retry (the server never saves it twice). */
    clientStoryId?: string;
  }): Promise<Story> {
    const res = await fetch(apiUrl('/api/stories'), {
      method: 'POST',
      headers: await privateHeaders(),
      body: JSON.stringify(data)
    });
    return readResponse<Story>(res);
  },

  async viewStory(id: string): Promise<{ success: boolean; story: Story | null }> {
    const res = await fetch(apiUrl(`/api/stories/${id}/view`), {
      method: 'POST',
      headers: await privateHeaders()
    });
    return readResponse<{ success: boolean; story: Story | null }>(res);
  },

  // Messages
  async getMessages(partnerId: string): Promise<Message[]> {
    return cachedApiRead(`messages:${partnerId}`, async () => {
      try {
        const res = await fetch(apiUrl(`/api/messages/${partnerId}`), { headers: await privateHeaders() });
        if (!res.ok) return [];
        const data = await readResponse<Message[]>(res);
        return Array.isArray(data) ? data : [];
      } catch {
        return [];
      }
    });
  },

  async sendMessage(data: {
    receiverId: string;
    text?: string;
    mediaUrl?: string;
    mediaType?: 'image' | 'video' | 'audio';
    audioDuration?: number;
    attachments?: MessageAttachment[];
    v2_market_order?: Message['v2_market_order'];
    /** Names this message once: sending it again returns the saved one (never a second copy). */
    clientId?: string;
  }): Promise<Message> {
    const res = await fetch(apiUrl('/api/messages'), {
      method: 'POST',
      headers: await privateHeaders(),
      body: JSON.stringify(data)
    });
    const message = await readResponse<Message>(res);
    invalidateApiReadCache(`messages:${data.receiverId}`);
    return message;
  },

  async editMessage(messageId: string, text: string): Promise<Message> {
    const res = await fetch(apiUrl(`/api/messages/${messageId}`), { method: 'PUT', headers: await privateHeaders(), body: JSON.stringify({ text }) });
    return readResponse<Message>(res, 'Could not edit this message');
  },

  async deleteMessage(messageId: string): Promise<void> {
    const res = await fetch(apiUrl(`/api/messages/${messageId}`), { method: 'DELETE', headers: await privateHeaders() });
    await readResponse<{ success: boolean }>(res, 'Could not delete this message');
  },

  async markMessagesSeen(partnerId: string) {
    const res = await fetch(apiUrl('/api/messages/seen'), {
      method: 'POST',
      headers: await privateHeaders(),
      body: JSON.stringify({ partnerId })
    });
    const result = await readResponse(res);
    invalidateApiReadCache('notifications');
    // lets the navbar refresh its unread-message badge straight away
    if (typeof window !== 'undefined') window.dispatchEvent(new Event('echat:messages-seen'));
    return result;
  },

  // Notifications
  /** Unread messages + unread notifications (the same numbers the live badges show). */
  async getUnreadCounts(): Promise<{ messages: number; notifications: number }> {
    const res = await fetch(apiUrl('/api/unread'), { headers: await privateHeaders(), cache: 'no-store' });
    return readResponse<{ messages: number; notifications: number }>(res, 'Could not load unread counts');
  },
  /** Tell the owner about a like / comment stored in Firestore (Marketplace item, profile picture). */
  async notifyActivity(kind: 'market_like' | 'photo_like' | 'photo_comment', targetId: string): Promise<void> {
    await fetch(apiUrl('/api/notifications/notify'), { method: 'POST', headers: await privateHeaders(), body: JSON.stringify({ kind, targetId }) }).catch(() => {});
    invalidateApiReadCache('notifications');
  },
  async getBirthdays(): Promise<{ user: User; daysUntil: number; turns?: number }[]> {
    const res = await fetch(apiUrl('/api/birthdays'), { headers: getHeaders() });
    return readResponse<{ user: User; daysUntil: number; turns?: number }[]>(res, 'Failed to load birthdays');
  },

  async getNotifications(): Promise<Notification[]> {
    return cachedApiRead('notifications', async () => {
      try {
        const res = await fetch(apiUrl('/api/notifications'), { headers: await privateHeaders() });
        if (!res.ok) {
          return [];
        }
        const data = await readResponse<Notification[]>(res, 'Failed to get notifications');
        return Array.isArray(data) ? data : [];
      } catch {
        return [];
      }
    });
  },

  async markNotificationsRead(options: { exceptMessages?: boolean; ids?: string[]; /** Only clear the badge; each stays new until tapped. */ seenOnly?: boolean } = {}) {
    const res = await fetch(apiUrl('/api/notifications/read'), {
      method: 'POST',
      headers: await privateHeaders(),
      body: JSON.stringify(options)
    });
    if (res.status === 401) {
      return { success: true };
    }
    const result = await readResponse(res);
    invalidateApiReadCache('notifications');
    return result;
  },

  // Admin / Developer
  async getAdminStats(): Promise<AdminStats> {
    const res = await fetch(apiUrl('/api/admin/stats'), { headers: getHeaders() });
    return readResponse<AdminStats>(res, 'Developer access denied');
  },

  async getAdminUsers(): Promise<User[]> {
    const res = await fetch(apiUrl('/api/admin/users'), { headers: getHeaders() });
    return readResponse<User[]>(res, 'Developer access denied');
  },

  async claimAdmin(setupPassword: string): Promise<{ user: User }> {
    const res = await fetch(apiUrl('/api/admin/claim'), { method: 'POST', headers: getHeaders(), body: JSON.stringify({ setupPassword }) });
    return readResponse<{ user: User }>(res, 'Could not claim admin access');
  },
  async getAdminAnalytics(days = 14): Promise<AdminAnalytics> {
    const res = await fetch(apiUrl(`/api/admin/analytics?days=${days}`), { headers: getHeaders() });
    return readResponse<AdminAnalytics>(res, 'Could not load analytics');
  },
  async getAdminSystem(): Promise<AdminSystemInfo> {
    const res = await fetch(apiUrl('/api/admin/system'), { headers: getHeaders() });
    return readResponse<AdminSystemInfo>(res, 'Could not load system status');
  },
  async getAdminAudit(limit = 300): Promise<AuditEntry[]> {
    const res = await fetch(apiUrl(`/api/admin/audit?limit=${limit}`), { headers: getHeaders() });
    return readResponse<AuditEntry[]>(res, 'Could not load the activity log');
  },
  async sendAnnouncement(message: string): Promise<{ success: boolean; sent: number }> {
    const res = await fetch(apiUrl('/api/admin/announce'), { method: 'POST', headers: getHeaders(), body: JSON.stringify({ message }) });
    return readResponse<{ success: boolean; sent: number }>(res, 'Could not send the announcement');
  },
  async toggleVerifyUser(userId: string): Promise<User> {
    const res = await fetch(apiUrl(`/api/admin/users/${userId}/verify`), { method: 'POST', headers: getHeaders() });
    return readResponse<User>(res, 'Could not change verification');
  },
  async toggleBlockUser(userId: string): Promise<User> {
    const res = await fetch(apiUrl(`/api/admin/users/${userId}/toggle-block`), {
      method: 'POST',
      headers: getHeaders()
    });
    return readResponse<User>(res);
  },

  async getAdminReports(): Promise<Post[]> {
    const res = await fetch(apiUrl('/api/admin/reports'), { headers: getHeaders() });
    return readResponse<Post[]>(res);
  },

  async dismissReport(postId: string) {
    const res = await fetch(apiUrl(`/api/admin/reports/${postId}/dismiss`), {
      method: 'POST',
      headers: getHeaders()
    });
    return readResponse(res);
  },

  // Developer Profile Controls
  async updateDeveloperProfile(data: {
    name?: string;
    avatar?: string;
    bio?: string;
    location?: string;
    work?: string;
    education?: string;
    coverPhoto?: string;
  }): Promise<{ success: boolean; user: User }> {
    const res = await fetch(apiUrl('/api/admin/developer-profile'), {
      method: 'POST',
      headers: getHeaders(),
      body: JSON.stringify(data)
    });
    return readResponse<{ success: boolean; user: User }>(res, 'Failed to update developer profile');
  },

  // Self-verify developer account
  async verifySelf(): Promise<{ success: boolean; user: User }> {
    const res = await fetch(apiUrl('/api/admin/verify-self'), {
      method: 'POST',
      headers: getHeaders()
    });
    return readResponse<{ success: boolean; user: User }>(res, 'Failed to verify account');
  },

  // Boost developer account
  async boostUser(userId: string): Promise<{ success: boolean; hasBoosted: boolean; boostsCount: number }> {
    const res = await fetch(apiUrl(`/api/users/${userId}/boost`), {
      method: 'POST',
      headers: getHeaders()
    });
    return readResponse<{ success: boolean; hasBoosted: boolean; boostsCount: number }>(res, 'Failed to boost user');
  },

  // Admin-controlled Go-Live access
  async getLiveAccess(forceRefresh = false): Promise<{ liveAccess: NonNullable<User['liveAccess']>; mode: LiveAccessMode; canGoLive: boolean; request: LiveAccessRequest | null; accountAgeDays: number; daysUntilEligible: number; autoApproved: boolean }> {
    const res = await fetch(LEGACY_API_URL + '/api/live/access', { headers: await getLegacyLiveHeaders(forceRefresh) });
    return readResponse(res, 'Could not check Go Live access');
  },

  async requestLiveAccess(reason: string): Promise<{ success: boolean; liveAccess: 'pending'; request: LiveAccessRequest }> {
    const res = await fetch(LEGACY_API_URL + '/api/live/request', { method: 'POST', headers: await getLegacyLiveHeaders(), body: JSON.stringify({ reason }) });
    return readResponse(res, 'Could not send Go Live request');
  },

  async cancelLiveAccessRequest(): Promise<{ success: boolean; liveAccess: 'none' }> {
    const res = await fetch(LEGACY_API_URL + '/api/live/request/cancel', { method: 'POST', headers: await getLegacyLiveHeaders() });
    return readResponse(res, 'Could not cancel Go Live request');
  },

  async getAdminLiveAccess(): Promise<{ requests: LiveAccessRequest[]; mode: LiveAccessMode; users: User[] }> {
    const res = await fetch(LEGACY_API_URL + '/api/admin/live-access', { headers: await getLegacyLiveHeaders() });
    return readResponse(res, 'Could not load Go Live access requests');
  },

  // ----- Paid verification (blue tick) -----
  async getMyVerification(): Promise<VerificationStatus> {
    const res = await fetch(apiUrl('/api/verification/me'), { headers: await privateHeaders(), cache: 'no-store' });
    return readResponse<VerificationStatus>(res, 'Could not load your verification');
  },
  async submitVerificationRequest(screenshotUrl: string, transactionId: string): Promise<VerificationStatus> {
    const res = await fetch(apiUrl('/api/verification/request'), { method: 'POST', headers: await privateHeaders({ 'Content-Type': 'application/json' }), body: JSON.stringify({ screenshotUrl, transactionId }) });
    return readResponse<VerificationStatus>(res, 'Could not send your request');
  },
  async startFlutterwaveCheckout(): Promise<{ link: string }> {
    const res = await fetch(apiUrl('/api/verification/flutterwave/checkout'), { method: 'POST', headers: await privateHeaders({ 'Content-Type': 'application/json' }) });
    return readResponse<{ link: string }>(res, 'Card payment is not available yet');
  },
  async getVerificationRequests(): Promise<{ pending: VerificationRequestItem[]; recent: VerificationRequestItem[] }> {
    const res = await fetch(apiUrl('/api/admin/verification-requests'), { headers: await privateHeaders(), cache: 'no-store' });
    return readResponse(res, 'Could not load verification requests');
  },
  /** Main admin: give / remove the blue badge on a page or group. */
  async setPlaceVerified(kind: 'pages' | 'groups', id: string, verified: boolean): Promise<Page | Group> {
    const res = await fetch(apiUrl(`/api/admin/place-verification/${kind}/${encodeURIComponent(id)}`), { method: 'POST', headers: await privateHeaders({ 'Content-Type': 'application/json' }), body: JSON.stringify({ verified }) });
    return readResponse<Page | Group>(res, verified ? 'Could not verify' : 'Could not remove verification');
  },
  /** Owner: ask the admin for the blue badge. */
  async requestPlaceVerification(kind: 'pages' | 'groups', id: string): Promise<Page | Group> {
    const res = await fetch(apiUrl(`/api/${kind}/${encodeURIComponent(id)}/request-verification`), { method: 'POST', headers: getHeaders() });
    return readResponse<Page | Group>(res, 'Could not send the request');
  },
  async reviewVerificationRequest(id: string, decision: 'approved' | 'rejected'): Promise<void> {
    const res = await fetch(apiUrl(`/api/admin/verification-requests/${encodeURIComponent(id)}/review`), { method: 'POST', headers: await privateHeaders({ 'Content-Type': 'application/json' }), body: JSON.stringify({ decision }) });
    await readResponse(res, 'Could not save the decision');
  },

  async reviewLiveAccessRequest(requestId: string, decision: 'approved' | 'rejected' | 'blocked'): Promise<void> {
    const res = await fetch(LEGACY_API_URL + `/api/admin/live-access/requests/${encodeURIComponent(requestId)}/review`, { method: 'POST', headers: await getLegacyLiveHeaders(), body: JSON.stringify({ decision }) });
    await readResponse(res, 'Could not review Go Live request');
  },

  async updateUserLiveAccess(userId: string, action: 'grant' | 'revoke' | 'block' | 'unblock'): Promise<User> {
    const res = await fetch(LEGACY_API_URL + `/api/admin/live-access/users/${encodeURIComponent(userId)}`, { method: 'POST', headers: await getLegacyLiveHeaders(), body: JSON.stringify({ action }) });
    return readResponse(res, 'Could not change user Go Live access');
  },

  async updateLiveAccessMode(mode: LiveAccessMode): Promise<void> {
    const res = await fetch(LEGACY_API_URL + '/api/admin/live-access/settings', { method: 'PUT', headers: await getLegacyLiveHeaders(), body: JSON.stringify({ mode }) });
    await readResponse(res, 'Could not update Go Live settings');
  },

  // Live broadcast system
  /** The newest live that is on air now, or a specific one by host id / stream id (share links). */
  async getCurrentLive(id?: string): Promise<{ live: LiveStream | null }> {
    const path = id ? `/api/live/current?id=${encodeURIComponent(id)}` : '/api/live/current';
    return cachedApiRead(id ? `live:current:${id}` : 'live:current', async () => {
      const res = await fetch(apiUrl(path), { headers: getHeaders(), cache: 'no-store' });
      if (!res.ok) return { live: null };
      return readResponse<{ live: LiveStream | null }>(res);
    });
  },

  /** Streaming software: is MY OBS / RTMP app on air right now? (asks LiveKit; starts / ends the live to match) */
  async getRtmpStatus(): Promise<{ publishing: boolean; ingressStatus: number; hasIngress: boolean; held: boolean; live: LiveStream | null; input?: { videoKbps: number; width: number; height: number; framerate: number; audioKbps: number; channels: number; sampleRate: number } | null }> {
    const res = await fetch(apiUrl('/api/live/rtmp-status'), { headers: await getVercelLiveHeaders(), cache: 'no-store' });
    return readResponse(res, 'Could not check your streaming app');
  },

  /** Re-check which lives are on air (server also confirms streaming-app lives with LiveKit). Not cached. */
  async syncLives(): Promise<void> {
    await fetch(apiUrl('/api/live/current'), { cache: 'no-store' }).catch(() => undefined);
  },

  /** One host's live right now, never cached (player). status: 'live' | 'ended' | 'missing'. */
  async getLiveState(id: string): Promise<{ live: LiveStream | null; state?: { status: 'live' | 'ended' | 'missing'; endedAt: number | null; stale: boolean; hostId?: string } }> {
    const res = await fetch(apiUrl(`/api/live/current?id=${encodeURIComponent(id)}`), { cache: 'no-store' });
    return readResponse(res, 'Could not check this live');
  },

  /** Like (1) / dislike (-1) / clear (0) a live; returns my vote + live counts. value omitted = just read. */
  async voteLive(streamId: string, value?: 1 | -1 | 0): Promise<{ myVote: number; likesCount: number; dislikesCount: number }> {
    const res = value === undefined
      ? await fetch(apiUrl(`/api/live/like?streamId=${encodeURIComponent(streamId)}`), { headers: await getVercelLiveHeaders(), cache: 'no-store' })
      : await fetch(apiUrl('/api/live/like'), { method: 'POST', headers: await getVercelLiveHeaders(), body: JSON.stringify({ streamId, value }) });
    return readResponse(res, 'Could not update your like');
  },

  /** Host heartbeat (every 10 s while live). Throws an error with code 'live-ended' (410) when the live is over. */
  async sendLiveHeartbeat(streamId: string): Promise<void> {
    const res = await fetch(apiUrl('/api/live/heartbeat'), { method: 'POST', headers: await getVercelLiveHeaders(), body: JSON.stringify({ streamId }), cache: 'no-store' });
    await readResponse(res, 'Live heartbeat failed');
  },

  /** My live's video connection dropped: a fresh ticket for the same room. Error code 'live-ended' (410) when it is over. */
  async rejoinLive(streamId: string): Promise<{ liveKitUrl: string; liveKitToken: string }> {
    const res = await fetch(apiUrl('/api/live/rejoin'), { method: 'POST', headers: await getVercelLiveHeaders(), body: JSON.stringify({ streamId }), cache: 'no-store' });
    return readResponse(res, 'Could not reconnect your live');
  },

  /** End my live while the page is closing (keepalive, cached sign-in token). */
  async endLiveOnPageClose(streamId: string): Promise<void> {
    const idToken = await auth.currentUser?.getIdToken().catch(() => '') || '';
    if (!idToken) return;
    await fetch(apiUrl('/api/live/end'), { method: 'POST', headers: getHeaders({ 'x-firebase-id-token': idToken }), body: JSON.stringify({ streamId }), keepalive: true }).catch(() => undefined);
  },

  async startLive(title?: string, taggedPageIds: string[] = [], options: { category?: string; location?: string } & Partial<LiveSetupPayload> = {}): Promise<{ success: boolean; live: LiveStream; liveKitUrl?: string; liveKitToken?: string }> {
    // PIN for Live & Payments: the Go Live server checks the PIN (wrong / no PIN = no Live).
    const body = JSON.stringify({ title, taggedPageIds, ...options });
    const res = await withMoneyPin(async pin => fetch(apiUrl('/api/live/start'), { method: 'POST', headers: { ...await getVercelLiveHeaders(), ...pin }, body }), 'Enter your PIN to Go Live');
    const result = await readResponse<{ success: boolean; live: LiveStream; liveKitUrl?: string; liveKitToken?: string }>(res, 'Failed to start live stream');
    invalidateApiReadCache('live:current');
    return result;
  },

  async stopLive(streamId?: string, signal?: AbortSignal): Promise<{ success: boolean; live?: LiveStream }> {
    const res = await fetch(apiUrl('/api/live/end'), {
      method: 'POST',
      headers: await getVercelLiveHeaders(),
      body: JSON.stringify({ streamId }),
      signal
    });
    const result = await readResponse<{ success: boolean; live?: LiveStream }>(res);
    invalidateApiReadCache('live:current');
    return result;
  },

  /** Ask Echat AI (server route; the Claude key is only on the server). */
  async askEchat<T = Record<string, unknown>>(action: string, data: Record<string, unknown> = {}, method: 'GET' | 'POST' = 'POST'): Promise<T> {
    const res = method === 'GET'
      ? await fetch(apiUrl(`/api/ask-echat?action=${encodeURIComponent(action)}`), { headers: await getVercelLiveHeaders(), cache: 'no-store' })
      : await fetch(apiUrl('/api/ask-echat'), { method: 'POST', headers: await getVercelLiveHeaders(), body: JSON.stringify({ ...data, action }) });
    return readResponse(res, 'Ask Echat could not answer now');
  },

  /** People who reacted to a post (newest first): name, @username, photo, reaction. */
  async getPostLikes(postId: string): Promise<{ total: number; likers: PostLiker[] }> {
    const res = await fetch(apiUrl(`/api/posts/${encodeURIComponent(postId)}/likes`), { headers: getHeaders(), cache: 'no-store' });
    if (res.status === 404) throw Object.assign(new Error('This post is no longer available.'), { code: 'post-unavailable' });
    return readResponse(res, 'Could not load who reacted. Please try again.');
  },

  /** One post (Post screen). Throws with code 'post-unavailable' when it was deleted or can't be seen. */
  async getPost(postId: string): Promise<Post> {
    const res = await fetch(apiUrl(`/api/posts/${encodeURIComponent(postId)}`), { headers: getHeaders(), cache: 'no-store' });
    if (res.status === 404) throw Object.assign(new Error('This post is no longer available.'), { code: 'post-unavailable' });
    return readResponse<Post>(res, 'Could not open this post. Please try again.');
  },

  /** "2 shares" tapped: the people who shared this post to their timeline, newest first. */
  async getPostShares(postId: string): Promise<{ shares: PostShareItem[]; total: number }> {
    const res = await fetch(apiUrl(`/api/posts/${encodeURIComponent(postId)}/shares`), { headers: getHeaders(), cache: 'no-store' });
    return readResponse<{ shares: PostShareItem[]; total: number }>(res, 'Could not load who shared this.');
  },

  // ---- Payments (Wallet / Monime / withdraw / Marketplace) ----
  async payBadgeWithWallet(): Promise<VerificationStatus & { balance: number }> {
    const res = await withMoneyPin(pin => fetch(apiUrl('/api/wallet/pay-badge'), { method: 'POST', headers: getHeaders(pin) }), 'Enter your PIN to pay');
    return readResponse(res, 'Could not pay for the badge. Please try again.');
  },
  async submitPaymentClaim(claim: { purpose: 'badge' | 'wallet' | 'gift'; amount: number; transactionId: string; recipientId?: string; recipientName?: string; label?: string }): Promise<{ claim: PaymentClaim }> {
    const res = await withMoneyPin(pin => fetch(apiUrl('/api/payments/claims'), { method: 'POST', headers: getHeaders(pin), body: JSON.stringify(claim) }), 'Enter your PIN to send this payment');
    return readResponse(res, 'Could not send your payment details. Please try again.');
  },
  async getMyPaymentClaims(): Promise<PaymentClaim[]> {
    const res = await fetch(apiUrl('/api/payments/claims/mine'), { headers: getHeaders(), cache: 'no-store' });
    return (await readResponse<{ claims: PaymentClaim[] }>(res, 'Could not load your payments.')).claims || [];
  },
  async requestWithdraw(amount: number, orangeNumber: string): Promise<{ balance: number }> {
    const res = await withMoneyPin(pin => fetch(apiUrl('/api/wallet/withdraw'), { method: 'POST', headers: getHeaders(pin), body: JSON.stringify({ amount, orangeNumber }) }), 'Enter your PIN to withdraw');
    return readResponse(res, 'Could not create the withdraw request. Please try again.');
  },
  async adminPaymentClaims(): Promise<{ pending: PaymentClaim[]; recent: PaymentClaim[] }> {
    const res = await fetch(apiUrl('/api/admin/payment-claims'), { headers: getHeaders(), cache: 'no-store' });
    return readResponse(res, 'Could not load payments.');
  },
  async reviewPaymentClaim(id: string, decision: 'approved' | 'rejected', reason = ''): Promise<void> {
    const res = await fetch(apiUrl(`/api/admin/payment-claims/${encodeURIComponent(id)}/review`), { method: 'POST', headers: getHeaders(), body: JSON.stringify({ decision, reason }) });
    await readResponse(res, 'Could not save. Please try again.');
  },
  async adminWithdrawals(): Promise<{ pending: WithdrawRequest[]; recent: WithdrawRequest[] }> {
    const res = await fetch(apiUrl('/api/admin/withdrawals'), { headers: getHeaders(), cache: 'no-store' });
    return readResponse(res, 'Could not load withdraw requests.');
  },
  async reviewWithdrawal(id: string, decision: 'paid' | 'rejected', reason = ''): Promise<void> {
    const res = await fetch(apiUrl(`/api/admin/withdrawals/${encodeURIComponent(id)}/review`), { method: 'POST', headers: getHeaders(), body: JSON.stringify({ decision, reason }) });
    await readResponse(res, 'Could not save. Please try again.');
  },
  async savePaymentSettings(info: { orangeMoney: string; name: string; other: string }): Promise<{ user: User }> {
    const res = await fetch(apiUrl('/api/me/payment-settings'), { method: 'PUT', headers: getHeaders(), body: JSON.stringify(info) });
    return readResponse(res, 'Could not save your payment settings. Please try again.');
  },
  async buyListingWithWallet(listingId: string): Promise<{ balance: number; payment: MarketPayment; sellerId: string }> {
    const res = await withMoneyPin(pin => fetch(apiUrl(`/api/market/listings/${encodeURIComponent(listingId)}/buy`), { method: 'POST', headers: getHeaders(pin) }), 'Enter your PIN to pay');
    return readResponse(res, 'Could not pay. Please try again.');
  },
  async payListingDirect(listingId: string, transactionId: string): Promise<{ payment: MarketPayment; sellerId: string }> {
    const res = await withMoneyPin(pin => fetch(apiUrl(`/api/market/listings/${encodeURIComponent(listingId)}/direct-payment`), { method: 'POST', headers: getHeaders(pin), body: JSON.stringify({ transactionId }) }), 'Enter your PIN to pay');
    return readResponse(res, 'Could not send your payment details. Please try again.');
  },
  async answerMarketPayment(paymentId: string, action: 'confirm' | 'not-received'): Promise<{ status: string }> {
    const res = await fetch(apiUrl(`/api/market/payments/${encodeURIComponent(paymentId)}/${action}`), { method: 'POST', headers: getHeaders() });
    return readResponse(res, 'Could not save. Please try again.');
  },
  async getMarketPayments(): Promise<MarketPayment[]> {
    const res = await fetch(apiUrl('/api/market/payments'), { headers: getHeaders(), cache: 'no-store' });
    return (await readResponse<{ payments: MarketPayment[] }>(res, 'Could not load payments.')).payments || [];
  },

  /** Live chat: saved and read through the Echat server (works for every account, every live). */
  async getLiveComments(streamId: string): Promise<LiveComment[]> {
    const res = await fetch(apiUrl(`/api/live/${encodeURIComponent(streamId)}/comments`), { headers: getHeaders(), cache: 'no-store' });
    const data = await readResponse<{ comments: LiveComment[] }>(res, 'Could not load comments. Please try again.');
    return Array.isArray(data.comments) ? data.comments : [];
  },
  /**
   * Send a live comment. `clientId` names this send, so a retry can never create a second comment.
   * Every failure comes back with its own plain message and a code (see liveCommentError).
   */
  async postLiveComment(streamId: string, comment: { text: string; clientId: string; kind?: 'question'; replyTo?: LiveComment['replyTo'] }): Promise<LiveComment> {
    const send = async (freshLogin = false) => {
      const token = freshLogin ? await auth.currentUser?.getIdToken(true).catch(() => '') : '';
      // Never "Sending…" for ever: a send that hangs is stopped and tried again once (same clientId, no duplicate).
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 25_000);
      try { return await fetch(apiUrl(`/api/live/${encodeURIComponent(streamId)}/comments`), { method: 'POST', headers: getHeaders(token ? { 'x-firebase-id-token': token } : {}), body: JSON.stringify(comment), signal: controller.signal }); }
      finally { clearTimeout(timer); }
    };
    let res: Response;
    try {
      res = await send();
      // An expired login: renew it once and send again before bothering the person.
      if (res.status === 401 && auth.currentUser) res = await send(true);
    } catch {
      throw liveCommentError(0);
    }
    const body = await res.json().catch(() => null) as { comment?: LiveComment; error?: string; code?: string; retryAfter?: number } | null;
    if (res.ok && body?.comment) return body.comment;
    throw liveCommentError(res.status, body);
  },
  async deleteLiveComment(streamId: string, commentId: string): Promise<void> {
    const res = await fetch(apiUrl(`/api/live/${encodeURIComponent(streamId)}/comments/${encodeURIComponent(commentId)}`), { method: 'DELETE', headers: getHeaders() });
    await readResponse(res, 'Could not delete the comment. Please try again.');
  },
  async blockLiveViewer(streamId: string, userId: string): Promise<void> {
    const res = await fetch(apiUrl(`/api/live/${encodeURIComponent(streamId)}/block`), { method: 'POST', headers: getHeaders(), body: JSON.stringify({ userId }) });
    await readResponse(res, 'Could not block this person. Please try again.');
  },

  /** Host / moderator: time someone out of this live's chat (checked and saved by the server). */
  async timeoutLiveUser(streamId: string, userId: string, minutes: number): Promise<{ expiresAt: number }> {
    const res = await fetch(apiUrl(`/api/live/${encodeURIComponent(streamId)}/timeout`), { method: 'POST', headers: getHeaders(), body: JSON.stringify({ userId, minutes }) });
    return readResponse(res, 'Could not time out this person. Please try again.');
  },
  /** Report one live comment to the Echat team. */
  async reportLiveComment(streamId: string, commentId: string, reason: string): Promise<void> {
    const res = await fetch(apiUrl(`/api/live/${encodeURIComponent(streamId)}/comments/${encodeURIComponent(commentId)}/report`), { method: 'POST', headers: getHeaders(), body: JSON.stringify({ reason }) });
    await readResponse(res, 'Could not send the report. Please try again.');
  },

  /** Report a live (its host) to the Echat admins: one report per person per live. */
  async reportLive(streamId: string, targetUserId: string, reason: string): Promise<void> {
    const res = await fetch(apiUrl(`/api/live/${encodeURIComponent(streamId)}/report`), { method: 'POST', headers: getHeaders(), body: JSON.stringify({ targetUserId, reason }) });
    await readResponse(res, 'This report could not be submitted.');
  },

  /** Admins: mark a live report reviewed or dismissed. */
  async resolveLiveReport(reportId: string, status: 'reviewed' | 'dismissed'): Promise<void> {
    const res = await fetch(apiUrl(`/api/live/reports/${encodeURIComponent(reportId)}/resolve`), { method: 'POST', headers: getHeaders(), body: JSON.stringify({ status }) });
    await readResponse(res, 'Could not update the report. Please try again.');
  },

  /** Host only: the live's real numbers (and, with people, who is watching / banned / timed out). */
  async liveStats(streamId: string, people = false): Promise<{ stats: LiveStats; people?: LivePeople }> {
    const res = await fetch(apiUrl(`/api/live/stats?streamId=${encodeURIComponent(streamId)}${people ? '&people=1' : ''}`), { headers: await getVercelLiveHeaders(), cache: 'no-store' });
    return readResponse(res, 'Could not load the live numbers');
  },

  /** Live interactions (pin, slow mode, polls, Q&A, shop, guests, co-hosts, Super Chat / Gifts). */
  async liveRoomAction<T = { success: boolean }>(streamId: string, action: string, data: Record<string, unknown> = {}): Promise<T> {
    const res = await fetch(apiUrl('/api/live/room'), {
      method: 'POST',
      headers: await getVercelLiveHeaders(),
      body: JSON.stringify({ ...data, streamId, action })
    });
    return readResponse(res, 'Could not update the live');
  },

  /** create=false: only a key this person already has (empty if none); true: make one if needed. */
  async getLiveStreamKey(create = true): Promise<{ success: boolean; streamKey: string; serverUrl: string; ingestConfigured: boolean }> {
    const res = await fetch(apiUrl(`/api/live/stream-key${create ? '' : '?create=0'}`), {
      headers: await getVercelLiveHeaders(),
      cache: 'no-store'
    });
    return readResponse(res, 'Could not load your stream key');
  },

  /** Echat admins: the project's stream keys (LiveKit ingresses); remove=true deletes the orphans only. */
  async liveStreamKeyAudit(remove = false): Promise<{ success: boolean; removed: number; limit: number; items: Array<{ id: string; ownerUid: string; ownerName: string; status: string; streaming: boolean; inUse: boolean; orphan: boolean; echat: boolean }> }> {
    const res = await fetch(apiUrl('/api/live/stream-keys'), remove
      ? { method: 'POST', headers: await getVercelLiveHeaders(), body: JSON.stringify({ action: 'remove-orphans' }) }
      : { headers: await getVercelLiveHeaders(), cache: 'no-store' });
    return readResponse(res, 'Could not load the stream keys');
  },

  async resetLiveStreamKey(): Promise<{ success: boolean; streamKey: string; serverUrl: string; ingestConfigured: boolean }> {
    const res = await fetch(apiUrl('/api/live/stream-key/reset'), {
      method: 'POST',
      headers: await getVercelLiveHeaders(),
      body: JSON.stringify({})
    });
    return readResponse(res, 'Could not reset your stream key');
  },

  /** Viewer token for the host's CURRENT live room (looked up by host on the server). */
  async getLiveKitViewerToken(streamId: string, hostId?: string): Promise<{ url: string; token: string; streamId?: string }> {
    const params = new URLSearchParams({ streamId, ...(hostId ? { hostId } : {}) });
    const res = await fetch(apiUrl(`/api/live/watch?${params}`), { headers: await getVercelLiveHeaders(), cache: 'no-store' });
    return readResponse(res, 'Could not join this live stream');
  },

  async getLiveKitHostToken(streamId: string): Promise<{ url: string; token: string }> {
    const res = await fetch(apiUrl('/api/live/publish'), { method: 'POST', headers: await getVercelLiveHeaders(), body: JSON.stringify({ streamId }), cache: 'no-store' });
    return readResponse(res, 'Could not publish your live broadcast');
  },

  /** Which live settings the server has (booleans only). */
  async getLiveConfigStatus(): Promise<{ ready: boolean; missing: string[]; liveKitUrlLooksValid: boolean; webhookUrl: string; liveKitAuthOk?: boolean | null; liveKitError?: string }> {
    const res = await fetch(apiUrl('/api/live/status'), { cache: 'no-store' });
    return readResponse(res, 'Could not check Live right now');
  },

  /** Count this user as a viewer of a LiveKit live (one per account). */
  async joinLiveStream(streamId: string): Promise<{ success: boolean; viewersCount: number }> {
    const res = await fetch(apiUrl('/api/live/viewer/join'), { method: 'POST', headers: await getVercelLiveHeaders(), body: JSON.stringify({ streamId }), cache: 'no-store' });
    return readResponse(res, 'Could not join this live stream');
  },

  /** Leave a live. keepalive lets it finish while the page closes. */
  async leaveLiveStream(streamId: string): Promise<void> {
    // Cached Firebase ID token (no extra round trip), so this also works while the page is closing.
    const idToken = await auth.currentUser?.getIdToken().catch(() => '') || '';
    if (!idToken) return;
    await fetch(apiUrl('/api/live/viewer/leave'), { method: 'POST', headers: getHeaders({ 'x-firebase-id-token': idToken }), body: JSON.stringify({ streamId }), keepalive: true }).catch(() => undefined);
  },

  /** Send a batch of hearts / reactions for a LiveKit live. */
  async sendLiveStreamReaction(streamId: string, emoji: string, count: number): Promise<void> {
    // The Echat server sends hearts straight to screens (no database read per viewer).
    const res = await fetch(apiUrl(`/api/live/${encodeURIComponent(streamId)}/reactions`), { method: 'POST', headers: getHeaders(), body: JSON.stringify({ emoji, count }) });
    await readResponse(res, 'Could not send reaction');
  },

  async getRtmpStreamDetails(): Promise<{ title: string; category: string; location: string }> {
    const res = await fetch(apiUrl('/api/live/rtmp-details'), { headers: await getVercelLiveHeaders(), cache: 'no-store' });
    return readResponse(res, 'Could not load your stream details');
  },

  /** Go Live → Schedule for later. */
  async scheduleLive(data: LiveSetupPayload & { title: string; category: string; location: string; scheduledFor: number }): Promise<{ success: boolean; scheduled: ScheduledLive }> {
    const res = await fetch(apiUrl('/api/live/schedule'), { method: 'POST', headers: await getVercelLiveHeaders(), body: JSON.stringify(data) });
    return readResponse(res, 'Could not schedule your live');
  },
  /** Upcoming lives of a host (public ones; all of them for the host). */
  async getScheduledLives(hostId: string): Promise<ScheduledLive[]> {
    let headers: Record<string, string> = {};
    try { headers = await getVercelLiveHeaders(); } catch { /* signed out: public ones only */ }
    const res = await fetch(apiUrl(`/api/live/schedule?hostId=${encodeURIComponent(hostId)}`), { headers, cache: 'no-store' });
    const data = await readResponse<{ scheduled: ScheduledLive[] }>(res, 'Could not load scheduled lives');
    return Array.isArray(data.scheduled) ? data.scheduled : [];
  },
  /** Live page: public scheduled lives of the next 14 days. */
  async getUpcomingLives(): Promise<ScheduledLive[]> {
    const res = await fetch(apiUrl('/api/live/schedule?upcoming=1'));
    const data = await readResponse<{ scheduled: ScheduledLive[] }>(res, 'Could not load upcoming lives');
    return Array.isArray(data.scheduled) ? data.scheduled : [];
  },
  /** "Notify me" when this scheduled live starts (or turn it off). */
  async remindScheduledLive(id: string, on: boolean): Promise<void> {
    const res = await fetch(apiUrl('/api/live/schedule'), { method: 'POST', headers: await getVercelLiveHeaders(), body: JSON.stringify({ action: on ? 'remind' : 'unremind', id }) });
    await readResponse(res, 'Could not update your reminder');
  },
  async cancelScheduledLive(id: string): Promise<void> {
    const res = await fetch(apiUrl(`/api/live/schedule?id=${encodeURIComponent(id)}`), { method: 'DELETE', headers: await getVercelLiveHeaders() });
    await readResponse(res, 'Could not cancel the scheduled live');
  },
  /** Go Live → Test connection: upload ~400 KB and time it. Returns kbit/s. */
  async testUploadSpeed(): Promise<number> {
    const bytes = new Uint8Array(400 * 1024);
    crypto.getRandomValues(bytes.subarray(0, 65536));
    const started = performance.now();
    const res = await fetch(apiUrl('/api/net-test'), { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: bytes, cache: 'no-store' });
    if (!res.ok) throw new Error('Connection test failed');
    await res.text();
    const seconds = Math.max(0.05, (performance.now() - started) / 1000);
    return Math.round((bytes.length * 8) / 1000 / seconds);
  },

  async saveRtmpStreamDetails(details: { title: string; category: string; location: string } & Partial<LiveSetupPayload>): Promise<{ title: string; category: string; location: string }> {
    const res = await fetch(apiUrl('/api/live/rtmp-details'), { method: 'POST', headers: await getVercelLiveHeaders(), body: JSON.stringify(details) });
    return readResponse(res, 'Could not save your stream details');
  },

  async sendLiveComment(text: string): Promise<{ success: boolean; comment: LiveComment }> {
    const res = await fetch(LEGACY_API_URL + '/api/live/comment', {
      method: 'POST',
      headers: getHeaders(),
      body: JSON.stringify({ text })
    });
    return readResponse(res, 'Failed to send comment');
  },

  async sendLiveReaction(emoji: string): Promise<{ success: boolean; reactionsCount: number }> {
    const res = await fetch(LEGACY_API_URL + '/api/live/reaction', {
      method: 'POST',
      headers: getHeaders(),
      body: JSON.stringify({ emoji })
    });
    return readResponse(res);
  },

  async joinLive(): Promise<{ success: boolean; viewersCount: number }> {
    const res = await fetch(LEGACY_API_URL + '/api/live/join', {
      method: 'POST',
      headers: getHeaders()
    });
    return readResponse(res);
  },

  async leaveLive(): Promise<{ success: boolean; viewersCount: number }> {
    const res = await fetch(LEGACY_API_URL + '/api/live/leave', {
      method: 'POST',
      headers: getHeaders()
    });
    return readResponse(res);
  },

  // Pages
  async getPages(): Promise<Page[]> {
    try {
      const res = await fetch(apiUrl('/api/pages'), { headers: getHeaders() });
      if (!res.ok) return [];
      const data = await readResponse<Page[]>(res);
      return Array.isArray(data) ? data : [];
    } catch {
      return [];
    }
  },

  async getPage(id: string): Promise<Page> {
    const res = await fetch(apiUrl(`/api/pages/${id}`), { headers: getHeaders() });
    return readResponse<Page>(res, 'Page not found');
  },
  async getMyPages(): Promise<Page[]> {
    const res = await fetch(apiUrl('/api/my-pages'), { headers: getHeaders() });
    return readResponse<Page[]>(res, 'Could not load your pages');
  },

  /** `clientId` names the new page once: sending it again returns the page already made. */
  async createPage(data: { name: string; category: string; bio: string; cover: string; avatar?: string; clientId?: string }): Promise<Page> {
    const res = await fetch(apiUrl('/api/pages'), {
      method: 'POST',
      headers: getHeaders(),
      body: JSON.stringify(data)
    });
    return readResponse<Page>(res, 'Failed to create page');
  },

  async updatePage(pageId: string, data: { name?: string; category?: string; bio?: string; avatar?: string; cover?: string; postApproval?: boolean }): Promise<Page> {
    const res = await fetch(apiUrl(`/api/pages/${pageId}`), { method: 'PUT', headers: getHeaders(), body: JSON.stringify(data) });
    return readResponse<Page>(res, 'Could not update the page');
  },
  async updateGroup(groupId: string, data: { name?: string; description?: string; privacy?: 'public' | 'private'; avatar?: string; cover?: string; postApproval?: boolean }): Promise<Group> {
    const res = await fetch(apiUrl(`/api/groups/${groupId}`), { method: 'PUT', headers: getHeaders(), body: JSON.stringify(data) });
    return readResponse<Group>(res, 'Could not update the group');
  },
  async togglePageFollow(pageId: string): Promise<Page> {
    const res = await fetch(apiUrl(`/api/pages/${pageId}/follow`), {
      method: 'POST',
      headers: getHeaders()
    });
    return readResponse<Page>(res, 'Failed to toggle follow');
  },

  async togglePageLike(pageId: string): Promise<Page> {
    const res = await fetch(apiUrl(`/api/pages/${pageId}/like`), {
      method: 'POST',
      headers: getHeaders()
    });
    return readResponse<Page>(res, 'Failed to toggle like');
  },

  async createPagePost(pageId: string, data: { content: string; mediaUrl?: string; mediaType?: 'image' | 'video'; images?: string[]; clientPostId?: string }, asPage?: string): Promise<PagePost> {
    const res = await fetch(apiUrl(`/api/pages/${pageId}/posts`), {
      method: 'POST',
      headers: headersAs(asPage),
      body: JSON.stringify(data)
    });
    return readResponse<PagePost>(res, 'Failed to publish post');
  },

  // Groups
  async getGroups(): Promise<Group[]> {
    try {
      const res = await fetch(apiUrl('/api/groups'), { headers: getHeaders() });
      if (!res.ok) return [];
      const data = await readResponse<Group[]>(res);
      return Array.isArray(data) ? data : [];
    } catch {
      return [];
    }
  },

  async getGroup(id: string): Promise<Group> {
    const res = await fetch(apiUrl(`/api/groups/${id}`), { headers: getHeaders() });
    return readResponse<Group>(res, 'Group not found');
  },

  /** `clientId` names the new group once: sending it again returns the group already made. */
  async createGroup(data: { name: string; privacy: 'public' | 'private'; description: string; cover: string; avatar?: string; clientId?: string }): Promise<Group> {
    const res = await fetch(apiUrl('/api/groups'), {
      method: 'POST',
      headers: getHeaders(),
      body: JSON.stringify(data)
    });
    return readResponse<Group>(res, 'Failed to create group');
  },

  async joinGroup(groupId: string): Promise<Group> {
    const res = await fetch(apiUrl(`/api/groups/${groupId}/join`), {
      method: 'POST',
      headers: getHeaders()
    });
    return readResponse<Group>(res, 'Failed to join group');
  },

  async leaveGroup(groupId: string): Promise<Group> {
    const res = await fetch(apiUrl(`/api/groups/${groupId}/leave`), {
      method: 'POST',
      headers: getHeaders()
    });
    return readResponse<Group>(res, 'Failed to leave group');
  },

  async createGroupPost(groupId: string, data: { content: string; mediaUrl?: string; mediaType?: 'image' | 'video'; images?: string[]; clientPostId?: string }, asPage?: string): Promise<GroupPost> {
    const res = await fetch(apiUrl(`/api/groups/${groupId}/posts`), {
      method: 'POST',
      headers: headersAs(asPage),
      body: JSON.stringify(data)
    });
    return readResponse<GroupPost>(res, 'Failed to post in group');
  },

  async approveGroupPost(groupId: string, postId: string): Promise<{ success: boolean; group: Group }> {
    const res = await fetch(apiUrl(`/api/groups/${groupId}/posts/${postId}/approve`), {
      method: 'POST',
      headers: getHeaders()
    });
    return readResponse<{ success: boolean; group: Group }>(res, 'Failed to approve post');
  },

  // ----- Page / Group settings, roles, members, security, pin (Settings screen) -----
  async getPlaceManage(kind: PlaceKindPath, id: string): Promise<PlaceManageData> {
    const res = await fetch(apiUrl(`/api/${kind}/${encodeURIComponent(id)}/manage`), { headers: getHeaders({ 'x-device-id': deviceId() }) });
    return readResponse<PlaceManageData>(res, 'Could not load settings');
  },
  async savePlaceSettings(kind: PlaceKindPath, id: string, data: Record<string, unknown>): Promise<Page & Group> {
    const res = await fetch(apiUrl(`/api/${kind}/${encodeURIComponent(id)}/settings`), { method: 'PATCH', headers: getHeaders(), body: JSON.stringify(data) });
    return readResponse<Page & Group>(res, 'Could not save settings');
  },
  async placeMemberAction(kind: PlaceKindPath, id: string, userId: string, action: 'block' | 'unblock' | 'ban' | 'unban' | 'mute' | 'unmute' | 'approve' | 'decline' | 'remove', days?: number): Promise<void> {
    const res = await fetch(apiUrl(`/api/${kind}/${encodeURIComponent(id)}/members/${encodeURIComponent(userId)}/${action}`), { method: 'POST', headers: getHeaders(), body: JSON.stringify(days ? { days } : {}) });
    await readResponse(res, 'Could not do that');
  },
  /** Two-step check: removing an admin needs a fresh login (sent with the Firebase token). */
  async setPlaceRole(kind: PlaceKindPath, id: string, userId: string, role: 'admin' | 'moderator' | 'editor' | null): Promise<{ roles: PlaceManageData['roles'] }> {
    const res = await fetch(apiUrl(`/api/${kind}/${encodeURIComponent(id)}/roles`), { method: 'POST', headers: await privateHeaders(), body: JSON.stringify({ userId, role }) });
    return readResponse(res, 'Could not change the role');
  },
  async transferPlace(kind: PlaceKindPath, id: string, userId: string): Promise<Page & Group> {
    const res = await fetch(apiUrl(`/api/${kind}/${encodeURIComponent(id)}/transfer`), { method: 'POST', headers: await privateHeaders(), body: JSON.stringify({ userId }) });
    return readResponse<Page & Group>(res, 'Could not transfer ownership');
  },
  async deletePlace(kind: PlaceKindPath, id: string, confirmName: string): Promise<void> {
    const res = await fetch(apiUrl(`/api/${kind}/${encodeURIComponent(id)}`), { method: 'DELETE', headers: await privateHeaders(), body: JSON.stringify({ confirmName }) });
    await readResponse(res, 'Could not delete');
  },
  async pinPlacePost(kind: PlaceKindPath, id: string, postId: string, pinned: boolean): Promise<{ pinnedPostId: string | null }> {
    const res = await fetch(apiUrl(`/api/${kind}/${encodeURIComponent(id)}/posts/${encodeURIComponent(postId)}/pin`), { method: 'POST', headers: getHeaders(), body: JSON.stringify({ pinned }) });
    return readResponse(res, pinned ? 'Could not pin the post' : 'Could not unpin the post');
  },
  async hidePlace(kind: PlaceKindPath, id: string, hidden: boolean): Promise<{ hidden: boolean }> {
    const res = await fetch(apiUrl(`/api/${kind}/${encodeURIComponent(id)}/hide`), { method: 'POST', headers: getHeaders(), body: JSON.stringify({ hidden }) });
    return readResponse(res, 'Could not change this');
  },
  async inviteToGroup(groupId: string, userId: string): Promise<void> {
    const res = await fetch(apiUrl(`/api/groups/${encodeURIComponent(groupId)}/invite`), { method: 'POST', headers: getHeaders(), body: JSON.stringify({ userId }) });
    await readResponse(res, 'Could not send the invite');
  },
  async reportPlace(kind: PlaceKindPath, id: string, data: { reason: string; note?: string; targetUserId?: string }): Promise<void> {
    const res = await fetch(apiUrl(`/api/${kind}/${encodeURIComponent(id)}/report`), { method: 'POST', headers: getHeaders(), body: JSON.stringify(data) });
    await readResponse(res, 'Could not send the report');
  },
  // Echat admin (super admin)
  async getPlaceReports(): Promise<PlaceReport[]> {
    const res = await fetch(apiUrl('/api/admin/place-reports'), { headers: await privateHeaders() });
    return readResponse<PlaceReport[]>(res, 'Could not load reports');
  },
  async closePlaceReport(id: string): Promise<void> {
    const res = await fetch(apiUrl(`/api/admin/place-reports/${encodeURIComponent(id)}/close`), { method: 'POST', headers: await privateHeaders() });
    await readResponse(res, 'Could not close the report');
  },
  async moderatePlace(kind: PlaceKindPath, id: string, action: 'warn' | 'delete', data: { reason?: string; note: string }): Promise<void> {
    const res = await fetch(apiUrl(`/api/admin/place-moderation/${kind}/${encodeURIComponent(id)}/${action}`), { method: 'POST', headers: await privateHeaders({ 'Content-Type': 'application/json' }), body: JSON.stringify(data) });
    await readResponse(res, action === 'warn' ? 'Could not send the warning' : 'Could not delete');
  },
  async getPlaceTrash(): Promise<PlaceTrashEntry[]> {
    const res = await fetch(apiUrl('/api/admin/place-trash'), { headers: await privateHeaders() });
    return readResponse<PlaceTrashEntry[]>(res, 'Could not load Trash');
  },
  async restorePlace(trashId: string): Promise<void> {
    const res = await fetch(apiUrl(`/api/admin/place-trash/${encodeURIComponent(trashId)}/restore`), { method: 'POST', headers: await privateHeaders() });
    await readResponse(res, 'Could not restore');
  },

  // ----- Page / Group posts: edit, delete, like, comments, share (kind = 'pages' | 'groups') -----
  async editPlacePost(kind: PlaceKindPath, placeId: string, postId: string, data: { content: string; images: string[] }): Promise<PagePost & GroupPost> {
    const res = await fetch(apiUrl(placePostPath(kind, placeId, postId)), { method: 'PATCH', headers: getHeaders(), body: JSON.stringify(data) });
    return readResponse<PagePost & GroupPost>(res, 'Could not save your changes');
  },
  async deletePlacePost(kind: PlaceKindPath, placeId: string, postId: string): Promise<void> {
    const res = await fetch(apiUrl(placePostPath(kind, placeId, postId)), { method: 'DELETE', headers: getHeaders() });
    await readResponse(res, 'Could not delete the post');
  },
  async likePlacePost(kind: PlaceKindPath, placeId: string, postId: string, liked: boolean): Promise<{ liked: boolean; likes: string[] }> {
    const res = await fetch(apiUrl(`${placePostPath(kind, placeId, postId)}/like`), { method: 'POST', headers: getHeaders(), body: JSON.stringify({ liked }) });
    return readResponse(res, 'Like failed, try again');
  },
  async getPlacePostLikers(kind: PlaceKindPath, placeId: string, postId: string): Promise<{ id: string; name: string; avatar: string }[]> {
    const res = await fetch(apiUrl(`${placePostPath(kind, placeId, postId)}/likes`), { headers: getHeaders() });
    return readResponse(res, 'Could not load likes');
  },
  async addPlaceComment(kind: PlaceKindPath, placeId: string, postId: string, content: string, parentId?: string, clientCommentId?: string, asPage?: string): Promise<Comment> {
    const res = await fetch(apiUrl(`${placePostPath(kind, placeId, postId)}/comments`), { method: 'POST', headers: headersAs(asPage), body: JSON.stringify({ content, ...(parentId ? { parentId } : {}), ...(clientCommentId ? { clientCommentId } : {}) }) });
    return readResponse<Comment>(res, 'Comment failed, try again');
  },
  async editPlaceComment(kind: PlaceKindPath, placeId: string, postId: string, commentId: string, content: string): Promise<Comment> {
    const res = await fetch(apiUrl(`${placePostPath(kind, placeId, postId)}/comments/${encodeURIComponent(commentId)}`), { method: 'PATCH', headers: getHeaders(), body: JSON.stringify({ content }) });
    return readResponse<Comment>(res, 'Could not save the comment');
  },
  async deletePlaceComment(kind: PlaceKindPath, placeId: string, postId: string, commentId: string): Promise<void> {
    const res = await fetch(apiUrl(`${placePostPath(kind, placeId, postId)}/comments/${encodeURIComponent(commentId)}`), { method: 'DELETE', headers: getHeaders() });
    await readResponse(res, 'Could not delete the comment');
  },
  async likePlaceComment(kind: PlaceKindPath, placeId: string, postId: string, commentId: string, liked: boolean): Promise<{ liked: boolean; likes: string[] }> {
    const res = await fetch(apiUrl(`${placePostPath(kind, placeId, postId)}/comments/${encodeURIComponent(commentId)}/like`), { method: 'POST', headers: getHeaders(), body: JSON.stringify({ liked }) });
    return readResponse(res, 'Like failed, try again');
  },
  async sharePlacePost(kind: PlaceKindPath, placeId: string, postId: string, data: { to: 'profile' | 'page' | 'group' | 'chat' | 'link'; targetId?: string; text?: string }): Promise<{ sharesCount: number; link: string; /** Saved as a post (profile / Page / Group): the count changed. */ counted?: boolean }> {
    const res = await fetch(apiUrl(`${placePostPath(kind, placeId, postId)}/share`), { method: 'POST', headers: getHeaders(), body: JSON.stringify(data) });
    return readResponse(res, 'Share failed, try again');
  },

  /** "N Shares" on a Page / Group post: who shared it, and where. */
  async getPlacePostShares(kind: PlaceKindPath, placeId: string, postId: string): Promise<{ shares: PostShareItem[]; total: number }> {
    const res = await fetch(apiUrl(`${placePostPath(kind, placeId, postId)}/shares`), { headers: getHeaders(), cache: 'no-store' });
    return readResponse<{ shares: PostShareItem[]; total: number }>(res, 'Could not load who shared this.');
  },

  /** Admin declines a pending group post (it is deleted, the member is told). */
  async declineGroupPost(groupId: string, postId: string): Promise<{ success: boolean; group: Group }> {
    const res = await fetch(apiUrl(`/api/groups/${groupId}/posts/${postId}/decline`), { method: 'POST', headers: getHeaders() });
    return readResponse<{ success: boolean; group: Group }>(res, 'Could not decline this post');
  },

  /** Page admin approves or declines a follower's post. */
  async moderatePagePost(pageId: string, postId: string, action: 'approve' | 'decline'): Promise<{ success: boolean; page: Page }> {
    const res = await fetch(apiUrl(`/api/pages/${pageId}/posts/${postId}/${action}`), { method: 'POST', headers: getHeaders() });
    return readResponse<{ success: boolean; page: Page }>(res, action === 'approve' ? 'Could not approve this post' : 'Could not decline this post');
  },

  // Events
  async getEvents(): Promise<EventItem[]> {
    try {
      const res = await fetch(apiUrl('/api/events'), { headers: getHeaders() });
      if (!res.ok) return [];
      const data = await readResponse<EventItem[]>(res);
      return Array.isArray(data) ? data : [];
    } catch {
      return [];
    }
  },

  async getEvent(id: string): Promise<EventItem> {
    const res = await fetch(apiUrl(`/api/events/${id}`), { headers: getHeaders() });
    return readResponse<EventItem>(res, 'Event not found');
  },

  async createEvent(data: { title: string; date: string; location: string; cover: string; description: string }): Promise<EventItem> {
    const res = await fetch(apiUrl('/api/events'), {
      method: 'POST',
      headers: getHeaders(),
      body: JSON.stringify(data)
    });
    return readResponse<EventItem>(res, 'Failed to create event');
  },

  async toggleEventGoing(eventId: string): Promise<EventItem> {
    const res = await fetch(apiUrl(`/api/events/${eventId}/going`), {
      method: 'POST',
      headers: getHeaders()
    });
    return readResponse<EventItem>(res, 'Failed to update RSVP');
  },

  async toggleEventInterested(eventId: string): Promise<EventItem> {
    const res = await fetch(apiUrl(`/api/events/${eventId}/interested`), {
      method: 'POST',
      headers: getHeaders()
    });
    return readResponse<EventItem>(res, 'Failed to update interest');
  },

  async createEventWithPhoto(input: ListingFormInput): Promise<EventItem> {
    const res = await fetch(apiUrl('/api/events'), { method: 'POST', headers: getMultipartHeaders(), body: toListingFormData(input) });
    return readResponse<EventItem>(res, 'Failed to create event');
  },

  async updateEvent(eventId: string, input: ListingFormInput): Promise<EventItem> {
    const res = await fetch(apiUrl(`/api/events/${eventId}`), { method: 'PUT', headers: getMultipartHeaders(), body: toListingFormData(input) });
    return readResponse<EventItem>(res, 'Failed to update event');
  },

  async deleteEvent(eventId: string): Promise<{ success: boolean }> {
    const res = await fetch(apiUrl(`/api/events/${eventId}`), { method: 'DELETE', headers: getHeaders() });
    return readResponse<{ success: boolean }>(res, 'Failed to delete event');
  },

  // Jobs
  async getJobs(): Promise<JobItem[]> {
    const res = await fetch(apiUrl('/api/jobs'), { headers: getHeaders() });
    const data = await readResponse<JobItem[]>(res, 'Could not load jobs');
    return Array.isArray(data) ? data : [];
  },

  async createJob(input: ListingFormInput): Promise<JobItem> {
    const res = await fetch(apiUrl('/api/jobs'), { method: 'POST', headers: getMultipartHeaders(), body: toListingFormData(input) });
    return readResponse<JobItem>(res, 'Failed to post job');
  },

  async updateJob(jobId: string, input: ListingFormInput): Promise<JobItem> {
    const res = await fetch(apiUrl(`/api/jobs/${jobId}`), { method: 'PUT', headers: getMultipartHeaders(), body: toListingFormData(input) });
    return readResponse<JobItem>(res, 'Failed to update job');
  },

  async deleteJob(jobId: string): Promise<{ success: boolean }> {
    const res = await fetch(apiUrl(`/api/jobs/${jobId}`), { method: 'DELETE', headers: getHeaders() });
    return readResponse<{ success: boolean }>(res, 'Failed to delete job');
  },

  // Account Settings
  async changePassword(userId: string, data: { currentPassword?: string; newPassword: string }): Promise<{ success: boolean; message: string }> {
    const res = await fetch(apiUrl(`/api/users/${userId}/change-password`), {
      method: 'POST',
      headers: getHeaders(),
      body: JSON.stringify(data)
    });
    return readResponse<{ success: boolean; message: string }>(res, 'Failed to change password');
  },

  /**
   * Delete my account (after "Confirm it's you"): own reels, stories and listings, the Echat server record
   * and posts, the Firebase profile, then the login itself.
   */
  async deleteAccount(userId: string): Promise<{ success: boolean; message: string }> {
    const current = auth.currentUser;
    if (!current) throw new Error('Please log in again.');
    const [{ collection, deleteDoc, doc, getDocs, query, updateDoc, where }, { deleteUser }, { db }] = await Promise.all([import('firebase/firestore'), import('firebase/auth'), import('./firebase')]);
    const uid = current.uid;
    const mine = [
      query(collection(db, 'reels'), where('creatorId', '==', uid), where('allowedViewers', 'array-contains', uid)),
      query(collection(db, 'stories'), where('userId', '==', uid), where('allowedViewers', 'array-contains', uid)),
      query(collection(db, 'echat_v2_market_listings'), where('sellerId', '==', uid))
    ];
    for (const own of mine) await Promise.all((await getDocs(own)).docs.map(item => deleteDoc(item.ref)));
    const res = await fetch(apiUrl(`/api/users/${userId}`), { method: 'DELETE', headers: getHeaders() });
    // 404 = the server record is already gone (a second try): carry on with Firebase.
    const result = res.status === 404 ? { success: true, message: '' } : await readResponse<{ success: boolean; message: string }>(res, 'Failed to delete account');
    await updateDoc(doc(db, 'users', userId), { name: 'Deleted account', email: '', phone: '', phoneNumber: '', avatar: '', coverPhoto: '', bio: '', location: '', work: '', education: '', dob: '', isOnline: false, friends: [], friendRequestsSent: [], friendRequestsReceived: [], v2: null, deletedAt: Date.now() });
    await deleteUser(current);
    return result;
  }
};
