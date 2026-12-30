import { useLayoutEffect, useState } from 'react';

/**
 * Real screenshot + screen-recording blocking: Android's FLAG_SECURE, switched on by the Echat Android app
 * built with Capacitor (native plugin "EchatPrivacy", capacitor-android/). A browser, the PWA and the Trusted
 * Web Activity have no such switch, so everything here does nothing there (no fake CSS / JS blocking).
 *
 * Fails closed: protected content is shown only after the app confirmed the window is secure. If the app can't
 * switch it on, the content stays hidden (and a view-once photo is not opened at all).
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
/** What the app last confirmed (null = unknown: a new page, or the last call failed). */
let applied: boolean | null = null;
let queue: Promise<unknown> = Promise.resolve();
/** Tell the app what the window should be; calls run in order. Resolves true only if the window is confirmed secure. */
function apply(): Promise<boolean> {
  const run = queue.then(async () => {
    const want = holders > 0;
    if (want !== applied) {
      try { await bridge()!.nativePromise!('EchatPrivacy', 'setSecure', { secure: want }); applied = want; }
      catch (error) {
        applied = null;
        console.warn('[Privacy] The app could not switch screenshot blocking:', error instanceof Error ? error.message : error);
      }
    }
    return applied === true;
  });
  queue = run.catch(() => false);
  return run;
}
// Say where we stand once at start, so the app and the page agree from the first screen.
if (nativeScreenBlocking()) void apply();

/**
 * Ask for protection now (Android app only). `secure` is true once the app confirmed it; call release() when the
 * protected screen closes. Outside the app: secure is false and release does nothing.
 */
export async function holdNativeSecure(): Promise<{ secure: boolean; release: () => void }> {
  if (!nativeScreenBlocking()) return { secure: false, release: () => {} };
  holders += 1;
  let released = false;
  const release = () => { if (released) return; released = true; holders = Math.max(0, holders - 1); void apply(); };
  return { secure: await apply(), release };
}

/**
 * Protect this screen while `active`. `show`: draw the protected content (always true outside the app; in the
 * app only after the window is confirmed secure). `failed`: the app could not switch protection on.
 */
export function useNativeSecure(active: boolean): { show: boolean; failed: boolean } {
  const native = active && nativeScreenBlocking();
  const [state, setState] = useState<'waiting' | 'on' | 'failed'>('waiting');
  useLayoutEffect(() => {
    if (!native) return;
    let alive = true;
    let release: (() => void) | null = null;
    setState('waiting');
    void holdNativeSecure().then(hold => {
      if (!alive) { hold.release(); return; }
      release = hold.release;
      setState(hold.secure ? 'on' : 'failed');
    });
    return () => { alive = false; release?.(); };
  }, [native]);
  return { show: !native || state === 'on', failed: native && state === 'failed' };
}

export const PROTECTION_FAILED = 'Screenshot protection could not be turned on, so this is hidden. Close Echat and open it again.';
