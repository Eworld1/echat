/**
 * Is Echat Chat (the separate app at /chat) really installed on this device, and how can it be installed here?
 *
 * "Installed" is only ever recorded from real proof:
 *  - the browser's own `appinstalled` event, fired on an Echat Chat page (/chat) after the person installed it;
 *  - Echat Chat opening from its own icon: its start address (/chat?source=pwa) while running as an app;
 *  - Chrome on Android answering navigator.getInstalledRelatedApps() with the Echat Chat web app.
 * Never because the page happens to run inside another installed app (the main Echat app, or the Echat
 * Android app): that was the old bug ("Echat Chat installed on this device" while nothing was installed).
 */
import { currentPlatform } from './permissions';
import { isIos, isStandalone } from '../hooks/useInstallPrompt';

const INSTALLED_KEY = 'echat_chat_app_installed';
const RUNNING_KEY = 'echat_chat_app_window';
/** Set by the old (wrong) check: never trusted again. */
const OLD_KEY = 'echat_messenger_installed';
export const CHAT_INSTALL_EVENT = 'echat:chat-install-changed';

const onChatPage = () => typeof window !== 'undefined' && /^\/(chat|messenger)(\/|$)/.test(window.location.pathname);
const read = (store: Storage, key: string) => { try { return store.getItem(key); } catch { return null; } };
const write = (store: Storage, key: string, value: string | null) => { try { if (value === null) store.removeItem(key); else store.setItem(key, value); } catch { /* storage blocked */ } };
const changed = () => { if (typeof window !== 'undefined') window.dispatchEvent(new Event(CHAT_INSTALL_EVENT)); };

/** Inside the Echat Android app (a Trusted Web Activity of the main Echat site). */
export const inEchatAndroidApp = (): boolean => currentPlatform() === 'android-app';

/** This window IS the installed Echat Chat app (opened from its own icon). */
export function runningAsChatApp(): boolean {
  if (typeof window === 'undefined' || !onChatPage() || inEchatAndroidApp()) return false;
  if (!isStandalone()) return false;
  // The app's start address carries source=pwa; remember it for the rest of this app window's life.
  if (/[?&]source=(pwa|shortcut)\b/.test(window.location.search)) write(sessionStorage, RUNNING_KEY, '1');
  return read(sessionStorage, RUNNING_KEY) === '1';
}

/** True only when installing Echat Chat on this device was confirmed (see the top of this file). */
export const isChatInstalled = (): boolean => read(localStorage, INSTALLED_KEY) === '1';

export function markChatInstalled(): void {
  if (isChatInstalled()) return;
  write(localStorage, INSTALLED_KEY, '1');
  changed();
}
/** Chrome offers to install it again: it is not installed (any more). */
export function markChatNotInstalled(): void {
  if (!isChatInstalled()) return;
  write(localStorage, INSTALLED_KEY, null);
  changed();
}

let started = false;
/** Call once on Echat Chat pages: collects the proofs above. */
export function watchChatInstall(): void {
  if (started || typeof window === 'undefined') return;
  started = true;
  write(localStorage, OLD_KEY, null);
  if (!onChatPage()) return;
  if (runningAsChatApp()) markChatInstalled();
  // The older /messenger address has its own (older) manifest: its install prompt is a different app.
  if (!/^\/chat(\/|$)/.test(window.location.pathname)) return;
  window.addEventListener('appinstalled', () => markChatInstalled());
  // Chrome offers the install again: not installed (any more). Never inside the installed app itself.
  window.addEventListener('beforeinstallprompt', () => { if (!runningAsChatApp()) markChatNotInstalled(); });
  const related = (navigator as Navigator & { getInstalledRelatedApps?: () => Promise<{ platform: string; url?: string; id?: string }[]> }).getInstalledRelatedApps;
  if (related) {
    void related.call(navigator).then(apps => {
      if (apps.some(app => app.platform === 'webapp' && /\/chat\/manifest\.webmanifest$/.test(app.url || ''))) markChatInstalled();
    }).catch(() => {});
  }
}

export const chatAppUrl = (): string => `${window.location.origin}/chat`;

/**
 * Android: open Echat Chat's install page in Chrome itself (from the Echat Android app, or from inside the
 * installed Echat web app, where a second app can't be installed). Falls back to the normal web address.
 */
export function chromeInstallLink(): string {
  const fallback = encodeURIComponent(`${chatAppUrl()}?install=1`);
  return `intent://${window.location.host}/chat?install=1#Intent;scheme=https;package=com.android.chrome;S.browser_fallback_url=${fallback};end`;
}

export type InstallRoute =
  | 'running'        // this is the installed Echat Chat
  | 'android-app'    // inside the Echat Android app: open Chrome to install
  | 'other-app'      // inside the installed main Echat web app: open the browser to install
  | 'prompt'         // the browser can show its own install prompt
  | 'ios-safari'     // iPhone / iPad Safari: Share > Add to Home Screen
  | 'ios-other'      // iPhone / iPad, not Safari: open in Safari
  | 'manual';        // no prompt (yet): the browser menu's "Install app" / "Add to Home screen"

export function installRoute(canPrompt: boolean): InstallRoute {
  if (runningAsChatApp()) return 'running';
  if (inEchatAndroidApp()) return 'android-app';
  if (isStandalone()) return 'other-app';
  if (canPrompt) return 'prompt';
  if (isIos()) return /CriOS|FxiOS|EdgiOS|OPiOS/i.test(navigator.userAgent) ? 'ios-other' : 'ios-safari';
  return 'manual';
}

export const isAndroidDevice = (): boolean => typeof navigator !== 'undefined' && /Android/i.test(navigator.userAgent);
