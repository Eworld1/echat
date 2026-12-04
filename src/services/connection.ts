import { useSyncExternalStore } from 'react';
import { apiUrl } from './apiBase';

/**
 * One place that knows whether eChat can reach the internet and the eChat server.
 *
 * - The phone says it is offline            -> 'offline'
 * - A request to the eChat API fails on the network and a follow-up check also fails -> 'unreachable'
 * - Everything answers                       -> 'ok'
 *
 * The full-screen "Connecting to eChat..." screen shows while the state is not 'ok', so people never see raw
 * network / Firestore error text. When the connection comes back the screen hides by itself and the
 * current page reloads its data (see useReconnectKey).
 */
export type ConnectionStatus = 'ok' | 'offline' | 'unreachable';

/** Plain message used instead of the browser's "Failed to fetch" / "Load failed" (keeps the word "network"). */
export const NETWORK_ERROR_MESSAGE = 'No network connection. Check your internet and try again.';

/** Fired when the connection is back after an outage: pages refresh their data in place. */
export const RECONNECTED_EVENT = 'echat:reconnected';

/** How often to look again while the screen is showing (ms). */
const RECHECK_MS = 5000;
/** A check that takes longer than this counts as "can't reach" (Render may be waking up; we keep trying). */
const CHECK_TIMEOUT_MS = 12000;

let status: ConnectionStatus = typeof navigator !== 'undefined' && navigator.onLine === false ? 'offline' : 'ok';
let reconnectCount = 0;
let checking: Promise<boolean> | null = null;
let recheckTimer = 0;
const listeners = new Set<() => void>();
let originalFetch: typeof fetch | null = null;

const emit = () => listeners.forEach(listener => listener());

function setStatus(next: ConnectionStatus) {
  if (next === status) return;
  const wasDown = status !== 'ok';
  status = next;
  if (next === 'ok') {
    window.clearTimeout(recheckTimer);
    // Back online after an outage: pages refresh their data in place (nothing is cleared, an open chat stays open).
    if (wasDown) {
      reconnectCount += 1;
      window.dispatchEvent(new Event(RECONNECTED_EVENT));
    }
  } else {
    scheduleRecheck();
  }
  emit();
}

function scheduleRecheck() {
  window.clearTimeout(recheckTimer);
  recheckTimer = window.setTimeout(() => { if (status !== 'ok') void checkConnection(); }, RECHECK_MS);
}

/** True when the eChat server answers (any JSON reply counts, even 503 "degraded": the server is reachable). */
async function serverAnswers(): Promise<boolean> {
  const doFetch = originalFetch || fetch;
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), CHECK_TIMEOUT_MS);
  try {
    const res = await doFetch(apiUrl('/api/push/status'), { cache: 'no-store', signal: controller.signal });
    // 503 = the server is starting a new version: not ready yet, keep showing the small bar.
    return res.status !== 503 && (res.headers.get('content-type') || '').includes('application/json');
  } catch {
    return false;
  } finally {
    window.clearTimeout(timer);
  }
}

/** Checks now (shared if a check is already running). Resolves true when connected. */
export function checkConnection(): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    setStatus('offline');
    return Promise.resolve(false);
  }
  if (!checking) {
    checking = serverAnswers().then(ok => {
      setStatus(ok ? 'ok' : 'unreachable');
      return ok;
    }).finally(() => { checking = null; });
  }
  return checking;
}

const isApiRequest = (input: RequestInfo | URL) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  return /\/api\//.test(url);
};
const isAbort = (error: unknown) => (error as { name?: string })?.name === 'AbortError';

/**
 * Watches the browser: online/offline events, and eChat API requests that fail on the network.
 * API network failures are re-thrown as a TypeError with a plain message (never "Failed to fetch").
 */
export function installConnectionWatcher(): void {
  if (typeof window === 'undefined' || originalFetch) return;
  originalFetch = window.fetch.bind(window);
  const watchedFetch: typeof fetch = async (input, init) => {
    try {
      const res = await originalFetch!(input, init);
      if (isApiRequest(input)) {
        // The server is busy putting a new version live: show the small "Connecting…" bar, keep the page.
        if (res.status === 503 && res.headers.get('Retry-After')) void checkConnection();
        else if (status !== 'ok') setStatus('ok');
      }
      return res;
    } catch (error) {
      if (isAbort(error) || !isApiRequest(input)) throw error;
      void checkConnection();
      throw new TypeError(NETWORK_ERROR_MESSAGE);
    }
  };
  window.fetch = watchedFetch;
  window.addEventListener('offline', () => setStatus('offline'));
  window.addEventListener('online', () => { void checkConnection(); });
  if (status === 'offline') scheduleRecheck();
}

const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };

export function useConnectionStatus(): ConnectionStatus {
  return useSyncExternalStore(subscribe, () => status, () => 'ok');
}

/** Changes after each recovered outage. Use as a React key so the current page reloads its data. */
export function useReconnectKey(): number {
  return useSyncExternalStore(subscribe, () => reconnectCount, () => 0);
}

/** True for messages that are really network / offline problems (browser or Firestore wording). */
export function isNetworkErrorText(text: string): boolean {
  return /failed to fetch|load failed|networkerror|dynamically imported module|importing a module script failed|network request failed|client is offline|unavailable|ERR_INTERNET|ERR_NETWORK|timed out|No network connection/i.test(text);
}

