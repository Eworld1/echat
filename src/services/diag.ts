/**
 * Private developer log (both apps). When something fails in the background (a send, an upload, a request)
 * or the app crashes, a short technical note goes to the Echat server log, so developers can see what really
 * happens on people's phones. People never see it.
 *
 * A note only has: which app, which feature, which operation, the kind of failure, the HTTP status, an
 * operation id (a message's clientId, never its content), whether the phone was online, how many tries,
 * and how it ended. Never message text, passwords, tokens, emails or phone numbers (cleanText removes
 * anything that looks like one). Notes are batched (one request at most every 15 s), the same note is
 * sent once a minute at most, and at most 40 a visit, so it costs almost nothing. Nothing is saved in a
 * database: the server only writes a log line.
 */
import { apiUrl } from './apiBase';

export type DiagOutcome = 'retrying' | 'queued' | 'recovered' | 'refused' | 'failed' | 'gave-up' | 'crash';
export interface DiagNote {
  feature: string;
  op: string;
  category?: string;
  status?: number;
  opId?: string;
  attempts?: number;
  outcome: DiagOutcome;
  detail?: string;
}

const MAX_PER_VISIT = 40;
const FLUSH_MS = 15_000;
const session = Math.random().toString(36).slice(2, 10);
const queue: Record<string, unknown>[] = [];
const lastSent = new Map<string, number>();
let sentThisVisit = 0;
let timer = 0;

const word = (value: unknown, max = 48) => String(value ?? '').replace(/[^A-Za-z0-9_.:/-]/g, '').slice(0, max);

/** A short technical text with anything personal or secret taken out. */
export function cleanText(value: unknown, max = 160): string {
  return String(value ?? '')
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '<email>')
    .replace(/https?:\/\/[^\s"')]+/g, url => url.split(/[?#]/)[0])
    .replace(/data:[^\s"']+/g, '<data>')
    .replace(/\b(bearer|token|key|secret|password|signature)\b[=:\s]+\S+/gi, '$1=<hidden>')
    .replace(/[A-Za-z0-9_-]{24,}(\.[A-Za-z0-9_-]{10,}){0,2}/g, '<id>')
    .replace(/\+?\d[\d\s-]{6,}\d/g, '<number>')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

/** Which app this is: Echat Chat (/chat) or the main Echat. */
const appName = () => (typeof location !== 'undefined' && /^\/chat(\/|$)/.test(location.pathname) ? 'chat' : 'main');

function flush(useBeacon = false) {
  window.clearTimeout(timer);
  timer = 0;
  if (!queue.length) return;
  const body = JSON.stringify({ session, app: appName(), notes: queue.splice(0, queue.length) });
  try {
    const url = apiUrl('/api/diag');
    if (useBeacon && navigator.sendBeacon?.(url, new Blob([body], { type: 'text/plain' }))) return;
    void fetch(url, { method: 'POST', body, headers: { 'Content-Type': 'text/plain' }, keepalive: true, credentials: 'omit' }).catch(() => { /* never matters */ });
  } catch { /* never matters */ }
}

/** Note a background failure / recovery for developers. Never throws, never shows anything. */
export function noteIssue(note: DiagNote): void {
  try {
    if (typeof window === 'undefined' || sentThisVisit >= MAX_PER_VISIT) return;
    const key = `${note.feature}|${note.op}|${note.outcome}|${note.status ?? ''}|${note.category ?? ''}|${note.outcome === 'crash' ? cleanText(note.detail, 60) : ''}`;
    const now = Date.now();
    if (now - (lastSent.get(key) || 0) < 60_000) return;
    lastSent.set(key, now);
    sentThisVisit += 1;
    queue.push({
      at: new Date(now).toISOString(),
      feature: word(note.feature), op: word(note.op), outcome: note.outcome,
      ...(note.category ? { category: word(note.category, 32) } : {}),
      ...(typeof note.status === 'number' ? { status: note.status } : {}),
      ...(note.opId ? { opId: word(note.opId, 64) } : {}),
      ...(typeof note.attempts === 'number' ? { attempts: note.attempts } : {}),
      ...(note.detail ? { detail: cleanText(note.detail) } : {}),
      online: navigator.onLine !== false,
      ...(navigator as Navigator & { connection?: { effectiveType?: string } }).connection?.effectiveType ? { net: word((navigator as Navigator & { connection?: { effectiveType?: string } }).connection!.effectiveType, 8) } : {}
    });
    if (note.outcome === 'crash') flush();
    else if (!timer) timer = window.setTimeout(() => flush(), FLUSH_MS);
  } catch { /* never matters */ }
}

/** The kind of failure, from any thrown error (for the note's category). */
export function categoryOf(error: unknown): string {
  const status = (error as { status?: number } | null)?.status;
  const name = (error as { name?: string } | null)?.name || '';
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return 'offline';
  if (name === 'AbortError') return 'cancelled';
  if (name === 'TimeoutError' || /timed? ?out/i.test(String((error as Error | null)?.message || ''))) return 'timeout';
  if (!status) return 'network';
  if (status === 401 || status === 403) return 'auth';
  if (status === 409) return 'conflict';
  if (status === 413) return 'too-large';
  if (status === 429) return 'rate-limit';
  if (status >= 500) return 'server';
  return 'refused';
}

let installed = false;
/** Crashes nobody caught (both apps call this once at start). */
export function installCrashNotes(): void {
  if (installed || typeof window === 'undefined') return;
  installed = true;
  window.addEventListener('error', event => {
    if (!event.error && !event.message) return;
    noteIssue({ feature: 'app', op: 'uncaught', outcome: 'crash', category: word((event.error as Error | undefined)?.name || 'Error', 32), detail: (event.error as Error | undefined)?.message || event.message });
  });
  window.addEventListener('unhandledrejection', event => {
    const reason = event.reason as { name?: string; message?: string; status?: number } | undefined;
    if (reason?.name === 'AbortError') return;
    noteIssue({ feature: 'app', op: 'unhandled-promise', outcome: 'crash', category: categoryOf(reason), status: reason?.status, detail: reason?.message || String(reason ?? '') });
  });
  window.addEventListener('pagehide', () => flush(true));
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flush(true); });
}
