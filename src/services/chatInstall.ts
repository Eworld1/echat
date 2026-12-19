/**
 * Is Echat Chat (the separate app at /chat) really installed on this device, and how can it be installed here?
 *
 * "Installed" is only ever recorded from real proof:
 *  - the browser's own `appinstalled` event, fired on an Echat Chat page (/chat) after the person installed it;
 *  - Echat Chat opening from its own icon: its start address (/chat?source=pwa) while running as an app;
 *  - Chrome answering navigator.getInstalledRelatedApps() with the Echat Chat web app.
 * It is saved in this browser's storage only, so it belongs to this device (never the account).
 * Never because the page happens to run inside another installed app (the main Echat app, or the Echat
 * Android app): that was the old bug ("Echat Chat installed on this device" while nothing was installed).
 */
import { useEffect, useState } from 'react';
import { currentPlatform } from './permissions';
import { isIos, isStandalone } from '../hooks/useInstallPrompt';

const INSTALLED_KEY = 'echat_chat_app_installed';
const RUNNING_KEY = 'echat_chat_app_window';
/** getInstalledRelatedApps listed Echat Chat on this device at least once (the check works here). */
const RELATED_SEEN_KEY = 'echat_chat_related_seen';
/** Set by the old (wrong) check: never trusted again. */
const OLD_KEY = 'echat_messenger_installed';
export const CHAT_INSTALL_EVENT = 'echat:chat-install-changed';

const onChatPage = () => typeof window !== 'undefined' && /^\/(chat|messenger)(\/|$)/.test(window.location.pathname);
const read = (store: Storage, key: string) => { try { return store.getItem(key); } catch { return null; } };
const write = (store: Storage, key: string, value: string | null) => { try { if (value === null) store.removeItem(key); else store.setItem(key, value); } catch { /* storage blocked */ } };
const changed = () => { if (typeof window !== 'undefined') window.dispatchEvent(new Event(CHAT_INSTALL_EVENT)); };

/** Inside the Echat Android app (a Trusted Web Activity of the main Echat site). */
export const inEchatAndroidApp = (): boolean => currentPlatform() === 'android-app';

/**
 * This window IS the installed Echat Chat app. True when the page is /chat, shown as an app
 * (display-mode standalone, or iOS navigator.standalone), not inside the Echat Android app, and either:
 *  - it was opened from Echat Chat's own icon or shortcut (start address ?source=pwa / shortcut, kept for
 *    this window's life), or
 *  - this device already confirmed Echat Chat is installed (then a /chat app window is Echat Chat, also when
 *    it was opened from a link or brought back by the phone without its start address).
 */
export function runningAsChatApp(): boolean {
  if (typeof window === 'undefined' || !onChatPage() || inEchatAndroidApp()) return false;
  if (!isStandalone()) return false;
  if (/[?&]source=(pwa|shortcut)\b/.test(window.location.search)) write(sessionStorage, RUNNING_KEY, '1');
  return read(sessionStorage, RUNNING_KEY) === '1' || read(localStorage, INSTALLED_KEY) === '1';
}

/**
 * Is Echat Chat installed on THIS device (this browser's storage, never the account: another phone is not
 * affected)? True when this window is the app, or the device confirmed the install (see the top of this file).
 */
export const isChatInstalled = (): boolean => read(localStorage, INSTALLED_KEY) === '1' || runningAsChatApp();

export function markChatInstalled(): void {
  if (read(localStorage, INSTALLED_KEY) === '1') return;
  write(localStorage, INSTALLED_KEY, '1');
  changed();
}
/** The browser says it is not installed (any more): show the install option again. */
export function markChatNotInstalled(): void {
  write(localStorage, RELATED_SEEN_KEY, null);
  if (read(localStorage, INSTALLED_KEY) !== '1') return;
  write(localStorage, INSTALLED_KEY, null);
  changed();
}

type RelatedApp = { platform: string; url?: string; id?: string };
/**
 * Chrome (Android, and desktop for some installs) can list installed web apps named in this page's manifest
 * "related_applications" (both manifests name Echat Chat's). Only an answer the browser really gives counts:
 * no API, or an error, changes nothing. An empty answer only means "uninstalled" once this browser has
 * listed Echat Chat before (so the check is known to work on this device).
 */
async function checkRelatedApps(): Promise<void> {
  const related = (navigator as Navigator & { getInstalledRelatedApps?: () => Promise<RelatedApp[]> }).getInstalledRelatedApps;
  if (!related) return;
  let apps: RelatedApp[];
  try { apps = await related.call(navigator); } catch { return; }
  if (!Array.isArray(apps)) return;
  if (apps.some(app => app.platform === 'webapp' && /\/chat\/manifest\.webmanifest$/.test(app.url || ''))) {
    write(localStorage, RELATED_SEEN_KEY, '1');
    markChatInstalled();
  } else if (read(localStorage, RELATED_SEEN_KEY) === '1' && !runningAsChatApp()) {
    markChatNotInstalled();
  }
}

/** Look again (page load, back to the front, display mode changed). */
export function recheckChatInstall(): void {
  if (typeof window === 'undefined') return;
  if (runningAsChatApp()) markChatInstalled();
  void checkRelatedApps();
}

let started = false;
/** Call once on every page that offers Echat Chat (Echat Chat itself and the main Echat app). */
export function watchChatInstall(): void {
  if (started || typeof window === 'undefined') return;
  started = true;
  write(localStorage, OLD_KEY, null);
  recheckChatInstall();
  document.addEventListener('visibilitychange', () => { if (!document.hidden) recheckChatInstall(); });
  try { window.matchMedia('(display-mode: standalone)').addEventListener('change', recheckChatInstall); } catch { /* old browser */ }
  // Install events belong to the page's own manifest: only on Echat Chat's address do they mean Echat Chat.
  // (The older /messenger address has its own older manifest: a different app.)
  if (!/^\/chat(\/|$)/.test(window.location.pathname)) return;
  window.addEventListener('appinstalled', () => markChatInstalled());
  // Chrome offers the install again: not installed (any more). Never inside the installed app itself.
  window.addEventListener('beforeinstallprompt', () => { if (!runningAsChatApp()) markChatNotInstalled(); });
}

/** React: is Echat Chat installed on this device? Updates when that changes. Starts the checks. */
export function useChatInstalled(): boolean {
  const [installed, setInstalled] = useState(isChatInstalled);
  useEffect(() => {
    watchChatInstall();
    const update = () => setInstalled(isChatInstalled());
    update();
    window.addEventListener(CHAT_INSTALL_EVENT, update);
    window.addEventListener('storage', update);
    return () => { window.removeEventListener(CHAT_INSTALL_EVENT, update); window.removeEventListener('storage', update); };
  }, []);
  return installed;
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
