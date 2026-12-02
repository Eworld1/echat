import { PUSH_CHANGED_EVENT, enablePush, getPushState } from './push';

/**
 * The permissions eChat really uses, for the welcome steps and Settings → App permissions.
 * The app is the eChat website inside Chrome (Android app) or a browser (computer), so each one is a
 * browser permission for echat-ivory.vercel.app. A browser never lets a site ask again after "Block":
 * then the person turns it on in settings, and we show exactly where.
 */
export type PermissionKind = 'notifications' | 'microphone' | 'camera';
export type PermissionStatus = 'on' | 'off' | 'blocked' | 'missing' | 'unsupported';
export const PERMISSIONS_CHANGED_EVENT = 'echat:permissions-changed';

const changed = () => window.dispatchEvent(new Event(PERMISSIONS_CHANGED_EVENT));

/** Where eChat runs: the Android app, a phone browser, an iPhone, or a computer. */
export type Platform = 'android-app' | 'android-browser' | 'iphone' | 'computer';
const LAUNCH_KEY = 'echat_launch';
export function currentPlatform(): Platform {
  try {
    // The Android app opens /home?source=android (and Chrome sets this referrer): remember it.
    if (/[?&]source=android\b/.test(window.location.search) || document.referrer.startsWith('android-app://com.echat.app')) sessionStorage.setItem(LAUNCH_KEY, 'android-app');
    if (sessionStorage.getItem(LAUNCH_KEY) === 'android-app') return 'android-app';
  } catch { /* storage blocked */ }
  const ua = navigator.userAgent;
  if (/iphone|ipad|ipod/i.test(ua)) return 'iphone';
  if (/android/i.test(ua)) return 'android-browser';
  return 'computer';
}

async function queryState(name: 'microphone' | 'camera'): Promise<PermissionState | null> {
  try { return (await navigator.permissions.query({ name: name as PermissionName })).state; }
  catch { return null; } // Firefox / older Safari can't tell: treat as "not asked yet"
}

export async function getPermissionStatus(kind: PermissionKind): Promise<PermissionStatus> {
  if (kind === 'notifications') {
    const push = await getPushState();
    return push === 'on' ? 'on' : push === 'blocked' ? 'blocked' : push === 'unsupported' ? 'unsupported' : 'off';
  }
  if (!navigator.mediaDevices?.getUserMedia) return 'unsupported';
  const state = await queryState(kind);
  return state === 'granted' ? 'on' : state === 'denied' ? 'blocked' : 'off';
}

/** Ask now (opens the browser's own Allow / Block box). Must run from a tap. */
export async function requestPermission(kind: PermissionKind): Promise<PermissionStatus> {
  try {
    if (kind === 'notifications') {
      const push = await enablePush();
      return push === 'on' ? 'on' : push === 'blocked' ? 'blocked' : push === 'unsupported' ? 'unsupported' : 'off';
    }
    if (!navigator.mediaDevices?.getUserMedia) return 'unsupported';
    const stream = await navigator.mediaDevices.getUserMedia(kind === 'microphone' ? { audio: true } : { video: true });
    stream.getTracks().forEach(track => track.stop()); // we only needed the "yes"
    return 'on';
  } catch (error) {
    const name = (error as { name?: string })?.name || '';
    if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'missing'; // no microphone / camera on this device
    if (name === 'NotAllowedError' || name === 'SecurityError') return (await getPermissionStatus(kind)) === 'blocked' ? 'blocked' : 'off';
    return 'off';
  } finally {
    changed();
  }
}

/** Plain steps to turn a blocked permission back on, for this device. */
export function howToAllow(kind: PermissionKind, platform: Platform): string {
  const what = kind === 'notifications' ? 'Notifications' : kind === 'microphone' ? 'Microphone' : 'Camera';
  if (platform === 'android-app') {
    return kind === 'notifications'
      ? 'Touch and hold the Echat icon on your home screen → App info → Notifications → turn on.'
      : `Open Chrome → ⋮ (top right) → Settings → Site settings → ${what} → echat-ivory.vercel.app → Allow. Then come back to Echat.`;
  }
  if (platform === 'android-browser') return `Tap the icon on the left of the web address → Permissions → ${what} → Allow. Then reload the page.`;
  if (platform === 'iphone') return kind === 'notifications'
    ? 'Open the Settings app → Notifications → Echat → Allow Notifications.'
    : `Open the Settings app → Safari → ${what} → Allow. Then reload Echat.`;
  return `Click the icon on the left of the web address → Site settings → ${what} → Allow. Then reload the page.`;
}

/** Re-check when the person comes back from settings, or another screen changes something. */
export function onPermissionsChanged(listener: () => void): () => void {
  const events = [PERMISSIONS_CHANGED_EVENT, PUSH_CHANGED_EVENT, 'focus'];
  events.forEach(event => window.addEventListener(event, listener));
  const visible = () => { if (document.visibilityState === 'visible') listener(); };
  document.addEventListener('visibilitychange', visible);
  return () => { events.forEach(event => window.removeEventListener(event, listener)); document.removeEventListener('visibilitychange', visible); };
}

// ----- the one-time welcome steps -----
const INTRO_KEY = 'echat_permissions_intro';
export const permissionsIntroDone = () => { try { return localStorage.getItem(INTRO_KEY) === 'done'; } catch { return true; } };
export const finishPermissionsIntro = () => { try { localStorage.setItem(INTRO_KEY, 'done'); } catch { /* storage blocked */ } };
