/**
 * Quiet retries for requests that only read (lists, older messages, starred messages…), so a short network
 * blip or a busy server never puts "Could not load…" on screen. A clear "no" from the server (not found,
 * not allowed) is not retried. Offline, it waits for the internet to come back (up to `offlineWaitMs`)
 * instead of failing at once. Only for reads, or writes that are safe to repeat (they send the full state).
 */
import { categoryOf, noteIssue } from './diag';

export function isTemporaryError(error: unknown): boolean {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return true;
  const name = (error as { name?: string } | null)?.name;
  if (name === 'AbortError') return false;
  const status = (error as { status?: number } | null)?.status;
  if (typeof status !== 'number') return true; // the request never got an answer
  return status >= 500 || [401, 408, 409, 425, 429].includes(status);
}

const wait = (ms: number, signal?: AbortSignal) => new Promise<void>((resolve, reject) => {
  if (signal?.aborted) { reject(new DOMException('cancelled', 'AbortError')); return; }
  const timer = window.setTimeout(done, ms);
  function done() { window.clearTimeout(timer); window.removeEventListener('online', done); signal?.removeEventListener('abort', stop); resolve(); }
  function stop() { window.clearTimeout(timer); window.removeEventListener('online', done); reject(new DOMException('cancelled', 'AbortError')); }
  window.addEventListener('online', done);
  signal?.addEventListener('abort', stop, { once: true });
});

export interface RetryOptions {
  /** For the developer note: what this is (e.g. "chat-calls", "load"). */
  feature: string;
  op?: string;
  /** Tries in all (default 4: at once, after ~1 s, ~3 s, ~7 s). */
  tries?: number;
  signal?: AbortSignal;
  /** Offline: how long to wait for the internet before giving up (default 20 s). */
  offlineWaitMs?: number;
}

/** Run `job`, trying again quietly on temporary trouble. Throws the last error if it never works. */
export async function withRetry<T>(job: () => Promise<T>, options: RetryOptions): Promise<T> {
  const tries = options.tries ?? 4;
  let last: unknown;
  for (let attempt = 1; attempt <= tries; attempt += 1) {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) await wait(options.offlineWaitMs ?? 20_000, options.signal);
    try {
      const result = await job();
      if (attempt > 1) noteIssue({ feature: options.feature, op: options.op || 'load', attempts: attempt, outcome: 'recovered' });
      return result;
    } catch (error) {
      last = error;
      if (options.signal?.aborted || !isTemporaryError(error) || attempt === tries) break;
      await wait(Math.min(8_000, 1_000 * (2 ** attempt - 1)) * (0.85 + Math.random() * 0.3), options.signal);
    }
  }
  if (!options.signal?.aborted && (last as { name?: string } | null)?.name !== 'AbortError') {
    noteIssue({ feature: options.feature, op: options.op || 'load', category: categoryOf(last), status: (last as { status?: number } | null)?.status, attempts: tries, outcome: isTemporaryError(last) ? 'gave-up' : 'refused', detail: (last as Error | null)?.message });
  }
  throw last;
}
