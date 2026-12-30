import { useLayoutEffect, useState } from 'react';

/**
 * Real screenshot + screen-recording blocking: Android's FLAG_SECURE, switched on by the Echat Android app
 * built with Capacitor (native plugin "EchatPrivacy", capacitor-android/). A browser, the PWA and the Trusted
 * Web Activity have no such switch, so everything here does nothing there (no fake CSS / JS blocking).
 *
 * Screens ask for protection with useNativeSecure(); while at least one asks, the window is secure. The hook
 * says "ready" only after the app confirmed, so protected content is never drawn unprotected.
 */
interface CapacitorBridge {
  isNativePlatform?: () => boolean;
  getPlatform?: () => string;
  nativePromise?: (plugin: string, method: string, options?: unknown) => Promise<unknown>;
}
const bridge = (): CapacitorBridge | null => (typeof window === 'undefined' ? null : (window as unknown as { Capacitor?: CapacitorBridge }).Capacitor || null);

/** True only inside the Echat Android app (Capacitor), where screenshots really can be blocked. */
export function nativeScreenBlocking(): boolean {
  const cap = bridge();
  return Boolean(cap?.isNativePlatform?.() && cap.getPlatform?.() === 'android' && typeof cap.nativePromise === 'function');
}

let holders = 0;
let applied: boolean | null = null; // unknown until the first call (a new page always starts unprotected in the app)
let queue: Promise<void> = Promise.resolve();
/** Tell the app the window should (not) be secure; calls run in order so on/off never overtake each other. */
function apply(): Promise<void> {
  queue = queue.then(async () => {
    const want = holders > 0;
    if (want === applied) return;
    try { await bridge()!.nativePromise!('EchatPrivacy', 'setSecure', { secure: want }); applied = want; }
    catch (error) { console.warn('[Privacy] The app could not switch screenshot blocking:', error instanceof Error ? error.message : error); }
  });
  return queue;
}
// Say where we stand once at start, so the app and the page agree from the first screen.
if (nativeScreenBlocking()) void apply();

/**
 * Protect this screen while `active` (Android app only). Returns false until the app confirmed the window is
 * secure: hide the sensitive picture until then. Outside the app it is always true (nothing to wait for).
 */
export function useNativeSecure(active: boolean): boolean {
  const native = active && nativeScreenBlocking();
  const [ready, setReady] = useState(!native);
  useLayoutEffect(() => {
    if (!native) { setReady(true); return; }
    let alive = true;
    setReady(false);
    holders += 1;
    void apply().then(() => { if (alive) setReady(true); });
    return () => { alive = false; holders = Math.max(0, holders - 1); void apply(); };
  }, [native]);
  return !native || ready;
}
