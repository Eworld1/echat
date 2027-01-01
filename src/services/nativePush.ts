import { inAndroidApp, nativeCall, nativeListen, nativePlugin } from './nativeApp';

/**
 * Native push notifications in the Echat Android app (Capacitor @capacitor/push-notifications, real FCM).
 * The WebView inside the app has no web push, so the app's own FCM token is saved on the server instead
 * (platform "android"); the server then sends a real Android notification that shows in the foreground,
 * in the background and when Echat is closed. Tapping it opens the chat / page it is about.
 * Used by services/push.ts only when nativePushAvailable(); browsers keep web push.
 */
const PLUGIN = 'PushNotifications';
export const NATIVE_CHANNEL = 'echat_messages';
export const NATIVE_OPEN_EVENT = 'echat:native-open';
const PENDING_KEY = 'echat_native_open';

export const nativePushAvailable = () => nativePlugin(PLUGIN);

type Permission = 'granted' | 'denied' | 'prompt' | 'prompt-with-rationale';
export async function nativePermission(): Promise<Permission> {
  const result = await nativeCall<{ receive: Permission }>(PLUGIN, 'checkPermissions');
  return result.receive;
}
/** Android 13+: shows the system "Allow Echat to send notifications?" question (older Android: granted). */
export async function askNativePermission(): Promise<Permission> {
  const result = await nativeCall<{ receive: Permission }>(PLUGIN, 'requestPermissions');
  return result.receive;
}

let latestToken = '';
const tokenWaiters: ((token: string) => void)[] = [];
let onNewToken: ((token: string) => void) | null = null;

/** Register this phone with FCM and resolve its token (FCM may also hand out a new token later: onTokenChange). */
export function nativeToken(timeoutMs = 20000): Promise<string> {
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new Error('Notifications could not start. Check your internet and try again.')), timeoutMs);
    tokenWaiters.push(token => { window.clearTimeout(timer); resolve(token); });
    void nativeCall(PLUGIN, 'register').catch(error => { window.clearTimeout(timer); reject(error instanceof Error ? error : new Error(String(error))); });
  });
}
/** Called with every new token FCM gives this phone after it was turned on (refreshed / rotated tokens). */
export function onTokenChange(listener: ((token: string) => void) | null) { onNewToken = listener; }
export async function stopNativePush(): Promise<void> {
  latestToken = '';
  await nativeCall(PLUGIN, 'unregister').catch(() => {});
}

/** Open the page a notification is about: in the main app in place; Echat Chat pages by loading them. */
export function openNotificationUrl(url: string) {
  let target: URL;
  try { target = new URL(url || '/home', window.location.origin); } catch { return; }
  if (target.origin !== window.location.origin) return;
  // Echat Chat (/chat) reads ?chat= / ?channel= when it loads; the main app opens it in place (App.tsx).
  if (target.pathname.startsWith('/chat') || window.location.pathname.startsWith('/chat')) { window.location.assign(target.pathname + target.search); return; }
  try { sessionStorage.setItem(PENDING_KEY, target.pathname + target.search); } catch { /* storage blocked */ }
  window.dispatchEvent(new CustomEvent(NATIVE_OPEN_EVENT, { detail: target.pathname + target.search }));
}
/** A notification tapped before Echat had finished starting (the app was closed): open it once, now. */
export function takePendingNotificationUrl(): string | null {
  try { const url = sessionStorage.getItem(PENDING_KEY); sessionStorage.removeItem(PENDING_KEY); return url; } catch { return null; }
}
export function clearPendingNotificationUrl() { try { sessionStorage.removeItem(PENDING_KEY); } catch { /* ignore */ } }

// Set up as soon as Echat loads inside the app, so a tap that started the app (from closed) is not missed.
if (typeof window !== 'undefined' && nativePushAvailable()) {
  void nativeCall(PLUGIN, 'createChannel', { id: NATIVE_CHANNEL, name: 'Messages', description: 'New messages, friend requests and activity', importance: 5, visibility: 1, vibration: true, lights: true, lightColor: '#0B5C3F' }).catch(() => {});
  // Quiet notices with no sound or vibration, e.g. a call from someone who isn't a contact (Silence unknown callers).
  void nativeCall(PLUGIN, 'createChannel', { id: 'echat_quiet', name: 'Silenced calls', description: 'Calls that did not ring because of Silence unknown callers', importance: 2, visibility: 1, vibration: false, lights: false }).catch(() => {});
  nativeListen<{ value: string }>(PLUGIN, 'registration', ({ value }) => {
    if (!value) return;
    const isNew = latestToken && latestToken !== value;
    latestToken = value;
    tokenWaiters.splice(0).forEach(resolve => resolve(value));
    if (isNew) onNewToken?.(value);
  });
  nativeListen<{ error: string }>(PLUGIN, 'registrationError', ({ error }) => console.warn('[Push] The app could not register for notifications:', error));
  // A call notification (Answer on the full-screen call, a missed call) asked the app to open a screen.
  if (nativePlugin('EchatCalls')) {
    const takePending = () => { void nativeCall<{ url?: string }>('EchatCalls', 'takePendingOpen').then(result => { if (result?.url && result.url.startsWith('/')) openNotificationUrl(result.url); }).catch(() => {}); };
    takePending();
    window.addEventListener('echat:native-pending-open', takePending);
  }
  nativeListen<{ notification?: { data?: Record<string, string> } }>(PLUGIN, 'pushNotificationActionPerformed', action => {
    const url = action.notification?.data?.url;
    if (url) openNotificationUrl(url);
  });
}
export const isAndroidAppPush = () => inAndroidApp() && nativePushAvailable();
