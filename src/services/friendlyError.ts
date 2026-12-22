/**
 * Members must never see how eChat is built (service names, server words, codes, file paths).
 * Every error shown on screen goes through here: a plain message passes unchanged, a technical
 * one becomes a short friendly sentence. The real detail stays in the console for us.
 */

export const GENERIC_ERROR = 'Something went wrong, please try again.';

const TECHNICAL = new RegExp([
  'cloudinary', 'supabase', 'firebase', 'firestore', 'database', 'backend', 'livekit', 'metered', 'vercel', 'onrender',
  '\\brender\\b', '\\bapi\\b', 'endpoint', 'server', 'upload preset', 'vite_', 'next_public', 'env var', 'environment',
  'http\\s*\\d{3}', 'status \\d{3}', '\\bjson\\b', 'typeerror', 'referenceerror', 'syntaxerror', 'undefined', '\\bnull\\b',
  'is not a function', 'cannot read propert', 'failed to fetch', 'networkerror', 'load failed', 'stack', 'exception',
  'unauthenticated', 'permission[- _]denied', 'insufficient permissions', 'quota', 'deadline', 'auth/', 'storage/',
  'econn', 'etimedout', '\\bcors\\b', 'webhook', 'bucket', 'requires an index', 'no document', 'id token', 'access token',
  'connection token', 'internal', 'stripe', 'flutterwave', 'anthropic', 'claude', 'openai', 'password hash', 'bcrypt',
  'sqlite', 'postgres', 'mongo', 'redis', 'turn relay', 'webrtc', 'ice candidate', 'sdp', 'abort', 'chunk', 'mime',
  // The browser's own words when a request takes too long ("signal timed out", TimeoutError).
  'timed out', 'timeouterror'
].join('|'), 'i');
const FILE_PATH = /(^|[\s(])\/[a-z0-9_.-]+\/[a-z0-9_./-]*|\.(tsx?|jsx?|json|html)\b|[a-z]:\\/;

/** True when a message would show members how eChat works inside. */
export function isTechnicalMessage(text: string): boolean {
  return TECHNICAL.test(text) || FILE_PATH.test(text);
}

function friendlyFor(text: string, fallback: string): string {
  const lower = text.toLowerCase();
  if (/video[^.]*(too long|longer than)/.test(lower)) return 'Video is too long. Please upload a video of 60 seconds or less.';
  if (/too large|file size|413|payload|max(imum)? \d+ ?mb/.test(lower)) return 'File is too large. Please try a smaller file.';
  if (/offline|failed to fetch|networkerror|network[ -]request|load failed|could not reach|cannot reach|can't reach|econn|etimedout|timed? ?out|deadline|unavailable/.test(lower)) {
    return typeof navigator !== 'undefined' && navigator.onLine === false
      ? 'No internet connection. Please check your connection and try again.'
      : 'Could not connect. Please check your internet and try again.';
  }
  if (/format|unsupported|not allowed|invalid image|mime/.test(lower)) return 'This file type is not supported. Please choose another file.';
  if (/permission|insufficient|unauthori[sz]ed|unauthenticated|forbidden|\b40[13]\b|session|id token|sign in/.test(lower)) return 'Please sign in again, then try once more.';
  if (/quota|rate limit|too many|429/.test(lower)) return 'Too many tries. Please wait a minute and try again.';
  return fallback && !isTechnicalMessage(fallback) ? fallback : GENERIC_ERROR;
}

/** A message that is safe to show: plain ones unchanged, technical ones made friendly. */
export function cleanMessage(text: unknown, fallback = GENERIC_ERROR): string {
  const value = typeof text === 'string' ? text.trim() : '';
  if (!value) return fallback && !isTechnicalMessage(fallback) ? fallback : GENERIC_ERROR;
  return isTechnicalMessage(value) ? friendlyFor(value, fallback) : value;
}

/** The friendly message for any thrown error (Error, Firebase error, string, anything). */
export function friendlyError(error: unknown, fallback = GENERIC_ERROR): string {
  const code = typeof error === 'object' && error && 'code' in error ? String((error as { code?: unknown }).code || '') : '';
  const message = error instanceof Error ? error.message
    : typeof error === 'string' ? error
    : typeof error === 'object' && error && 'message' in error ? String((error as { message?: unknown }).message || '') : '';
  if (code === 'permission-denied') return 'Please sign in again, then try once more.';
  if (code === 'unavailable' || code === 'deadline-exceeded') return friendlyFor('could not reach', fallback);
  // A request that took too long (AbortSignal.timeout): a plain "could not connect", never "signal timed out".
  if ((error instanceof DOMException || (error instanceof Error)) && (error as Error).name === 'TimeoutError') return friendlyFor('timed out', fallback);
  if (error instanceof DOMException && error.name === 'AbortError') return fallback && !isTechnicalMessage(fallback) ? fallback : GENERIC_ERROR;
  return cleanMessage(message, fallback);
}
