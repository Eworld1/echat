import { createHash } from 'node:crypto';
import type { Messaging } from 'firebase-admin/messaging';
import { firebaseAdminApp, firestore } from './firebase-admin';

/**
 * Push notifications with Firebase Cloud Messaging (FCM), sent from this server.
 *
 * Messages, friend requests and group posts live in this server's database (not Firestore), so this
 * server is the one place that sees them happen. FCM sending is free on the Spark plan; a Cloud
 * Function would need the Blaze (billing) plan and could not see these events anyway.
 *
 * Device tokens are stored in Firestore at users/{firebaseUid}/tokens/{sha256(token)}.
 * Browsers / the PWA: data-only messages; public/sw.js draws the notification, so it works when Echat is closed.
 * The Echat Android app (Capacitor, platform "android"): a real Android notification (title + body, high
 * priority, the app's "echat_messages" channel), which Android itself shows in the foreground, the background
 * and when the app is closed; the same data rides along so a tap opens the right chat.
 */

let messaging: Messaging | null = null;
if (firebaseAdminApp) {
  try {
    const sdk = await import('firebase-admin/messaging');
    messaging = sdk.getMessaging(firebaseAdminApp);
  } catch (error) {
    console.warn('[Push] Firebase Messaging could not start:', error instanceof Error ? error.message : error);
  }
} else {
  console.warn('[Push] FIREBASE_SERVICE_ACCOUNT_JSON is unset; push notifications are disabled.');
}

export const pushReady = () => Boolean(messaging && firestore);

export type PushKind = 'message' | 'friend_request' | 'friend_accept' | 'group_post' | 'activity' | 'channel' | 'call';

export interface PushPayload {
  kind: PushKind;
  title: string;
  body: string;
  /** Path opened when the notification is tapped, e.g. /messages?chat=<id>. */
  url: string;
  /** Same tag replaces the previous notification (one per chat / per group). */
  tag: string;
  icon?: string;
  /** Unread count shown on the app icon. */
  badge?: number;
  /** No sound or vibration (e.g. a silenced call): Android's quiet "echat_quiet" channel, a silent web notification. */
  quiet?: boolean;
  /**
   * A 1-to-1 call. ring: the Echat Android app rings full screen itself (data-only message to its native
   * EchatMessagingService), browsers show a notification that stays until tapped. end: stop ringing (and, when
   * missed, a "Missed call" notification).
   */
  call?: { id: string; event: 'ring' | 'end'; missed?: boolean; callType: 'audio' | 'video'; callerName: string; declineUrl?: string; declineToken?: string };
}

const TOKEN_PATTERN = /^[\w:.-]{20,4096}$/;
const MAX_TOKENS_PER_USER = 10;
const DEAD_TOKEN_CODES = new Set([
  'messaging/registration-token-not-registered',
  'messaging/invalid-registration-token',
  'messaging/invalid-argument'
]);

/** Android app tokens: only removed when FCM says the token itself is gone ("invalid-argument" can also mean a bad message). */
const DEAD_ANDROID_TOKEN_CODES = new Set(['messaging/registration-token-not-registered', 'messaging/invalid-registration-token']);

const tokenId = (token: string) => createHash('sha256').update(token).digest('hex').slice(0, 40);
const tokensOf = (uid: string) => firestore!.collection('users').doc(uid).collection('tokens');

export function isValidPushToken(token: unknown): token is string {
  return typeof token === 'string' && TOKEN_PATTERN.test(token);
}

/** Save (or refresh) this device's token for the signed-in user. */
export async function savePushToken(uid: string, token: string, info: { platform?: string; userAgent?: string }): Promise<void> {
  if (!pushReady()) throw new Error('Push notifications are not configured on the server.');
  const now = Date.now();
  const ref = tokensOf(uid).doc(tokenId(token));
  const existing = await ref.get();
  await ref.set({
    token,
    platform: info.platform === 'android' ? 'android' : info.platform === 'pwa' ? 'pwa' : 'browser',
    userAgent: String(info.userAgent || '').slice(0, 300),
    createdAt: existing.exists ? existing.get('createdAt') ?? now : now,
    updatedAt: now
  });
  // Keep only the newest few devices per person.
  const all = await tokensOf(uid).orderBy('updatedAt', 'desc').get();
  await Promise.all(all.docs.slice(MAX_TOKENS_PER_USER).map(doc => doc.ref.delete()));
}

/** Forget this device's token (notifications turned off, or logging out). */
export async function removePushToken(uid: string, token: string): Promise<void> {
  if (!pushReady()) return;
  await tokensOf(uid).doc(tokenId(token)).delete();
}

/** Messages for one person's devices: browsers / PWA get data-only web pushes, the Android app a real notification. */
export function pushMessagesFor(devices: { token: string; platform?: string }[], payload: PushPayload) {
  const data: Record<string, string> = {
    kind: payload.kind,
    title: payload.title.slice(0, 120),
    body: payload.body.slice(0, 240),
    url: payload.url,
    tag: payload.tag,
    icon: payload.icon || '/logo-192.png',
    ...(payload.badge !== undefined ? { badge: String(payload.badge) } : {}),
    ...(payload.quiet ? { quiet: '1' } : {})
  };
  const web = devices.filter(device => device.platform !== 'android');
  const android = devices.filter(device => device.platform === 'android');
  if (payload.call) {
    const call = payload.call;
    const callData: Record<string, string> = {
      ...data,
      echat: call.event === 'ring' ? 'call_ring' : 'call_end',
      callId: call.id, callType: call.callType, callerName: call.callerName.slice(0, 80),
      ...(call.missed ? { missed: '1' } : {}),
      ...(call.declineUrl && call.declineToken ? { declineUrl: call.declineUrl, declineToken: call.declineToken } : {}),
    };
    const ttl = call.event === 'ring' ? 45_000 : 60 * 60 * 1000;
    return {
      // Browsers: the same data-only push (sw.js keeps a ringing call notification up, and closes it at the end).
      web: web.length ? { devices: web, message: { tokens: web.map(device => device.token), data: { ...data, callEvent: call.event, ...(call.missed ? { missed: '1' } : {}) }, webpush: { headers: { Urgency: 'high', TTL: String(Math.round(ttl / 1000)) } } } } : null,
      // The Android app: data only, so its native service rings full screen (or stops ringing) even when closed.
      android: android.length ? { devices: android, message: { tokens: android.map(device => device.token), data: callData, android: { priority: 'high' as const, ttl } } } : null
    };
  }
  return {
    web: web.length ? { devices: web, message: { tokens: web.map(device => device.token), data, webpush: { headers: { Urgency: 'high', TTL: String(24 * 60 * 60) } } } } : null,
    android: android.length ? { devices: android, message: {
      tokens: android.map(device => device.token),
      notification: { title: data.title, body: data.body },
      data,
      android: {
        priority: 'high' as const,
        ttl: 24 * 60 * 60 * 1000,
        collapseKey: payload.tag.slice(0, 100),
        notification: { tag: payload.tag, channelId: payload.quiet ? 'echat_quiet' : 'echat_messages', defaultSound: !payload.quiet, ...(payload.badge !== undefined ? { notificationCount: payload.badge } : {}) }
      }
    } } : null
  };
}

/** Send a push to every device of these users. Never throws: a failed push must not break the request. */
export async function sendPush(uids: string[], payload: PushPayload): Promise<void> {
  if (!pushReady() || uids.length === 0) return;
  await Promise.all([...new Set(uids)].map(async uid => {
    try {
      const snapshot = await tokensOf(uid).get();
      const docs = snapshot.docs.filter(doc => isValidPushToken(doc.get('token')));
      if (docs.length === 0) return;
      const byToken = new Map(docs.map(doc => [doc.get('token') as string, doc]));
      const batches = pushMessagesFor(docs.map(doc => ({ token: doc.get('token') as string, platform: doc.get('platform') as string | undefined })), payload);
      // Web and Android are sent separately: one failing never stops the other.
      await Promise.all([batches.web, batches.android].map(async batch => {
        if (!batch) return;
        try {
          const result = await messaging!.sendEachForMulticast(batch.message);
          await Promise.all(result.responses.map((response, index) => {
            const code = response.error?.code;
            const dead = batch === batches.android ? DEAD_ANDROID_TOKEN_CODES : DEAD_TOKEN_CODES;
            return code && dead.has(code) ? byToken.get(batch.devices[index].token)?.ref.delete() : null;
          }));
        } catch (error) {
          console.warn('[Push] Could not send to', uid, error instanceof Error ? error.message : error);
        }
      }));
    } catch (error) {
      console.warn('[Push] Could not send to', uid, error instanceof Error ? error.message : error);
    }
  }));
}
