/**
 * The Echat Android app (Capacitor, capacitor-android/) loads this website in its own WebView and adds native
 * plugins: PushNotifications (FCM) and FirebaseAuthentication (native Google sign-in). This file talks to them
 * through the bridge object the app puts in the page (window.Capacitor), so the website needs no extra package.
 * In a browser, the PWA or the Trusted Web Activity there is no bridge: everything here reports "not available"
 * and the existing web code runs unchanged.
 */
interface CapacitorBridge {
  isNativePlatform?: () => boolean;
  getPlatform?: () => string;
  PluginHeaders?: { name: string }[];
  nativePromise?: (plugin: string, method: string, options?: unknown) => Promise<unknown>;
  nativeCallback?: (plugin: string, method: string, options: unknown, callback: (data: unknown, error?: unknown) => void) => string | Promise<string>;
}
const bridge = (): CapacitorBridge | null => (typeof window === 'undefined' ? null : (window as unknown as { Capacitor?: CapacitorBridge }).Capacitor || null);

/** Inside the Echat Android app. */
export function inAndroidApp(): boolean {
  const cap = bridge();
  return Boolean(cap?.isNativePlatform?.() && cap.getPlatform?.() === 'android');
}

/** This installed app version has the plugin (older test builds don't: the web code then keeps its own path). */
export function nativePlugin(name: string): boolean {
  const cap = bridge();
  return inAndroidApp() && typeof cap?.nativePromise === 'function' && Boolean(cap.PluginHeaders?.some(header => header.name === name));
}

export function nativeCall<T = unknown>(plugin: string, method: string, options: Record<string, unknown> = {}): Promise<T> {
  const cap = bridge();
  if (!cap?.nativePromise) return Promise.reject(new Error('Not in the Echat app.'));
  return cap.nativePromise(plugin, method, options) as Promise<T>;
}

/** Listen to a plugin event (e.g. a notification tapped). Returns a function that stops listening. */
export function nativeListen<T = unknown>(plugin: string, eventName: string, listener: (data: T) => void): () => void {
  const cap = bridge();
  if (!cap?.nativeCallback) return () => {};
  const id = Promise.resolve(cap.nativeCallback(plugin, 'addListener', { eventName }, data => listener(data as T)));
  return () => { void id.then(callbackId => cap.nativePromise?.(plugin, 'removeListener', { eventName, callbackId })).catch(() => {}); };
}
