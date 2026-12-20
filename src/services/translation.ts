/**
 * Echat Chat message translation (phone side). The phone only ever talks to the Echat server; the server
 * talks to the translation services (MyMemory first, then a backup; see server/translation.ts). Messages are
 * never changed: a translation is shown next to the original. Translations are kept in memory here so a chat
 * opened again does not ask again (the server caches them too). When translation is unavailable, automatic
 * translation stops asking for a short while (no flood of failing requests); tapping Retry asks at once.
 */
import { apiUrl } from './apiBase';
import { privateHeaders } from './api';

export interface TranslateLanguage { code: string; name: string; native: string; beta: boolean; rtl?: boolean }
export interface LanguagesInfo { enabled: boolean; provider?: string | null; providers?: string[]; languages: TranslateLanguage[] }
export interface Translation { text: string; detected: string; same: boolean }

export class TranslateError extends Error { constructor(message: string, readonly code = '') { super(message); } }

/** Fallback names (also for "Translated from …" when the detected language is not one of ours). */
const NAMES: Record<string, string> = { en: 'English', fr: 'French', pt: 'Portuguese', es: 'Spanish', ar: 'Arabic', kri: 'Krio', de: 'German', it: 'Italian', zh: 'Chinese', hi: 'Hindi', sw: 'Swahili', yo: 'Yoruba', ha: 'Hausa', ig: 'Igbo', ru: 'Russian', tr: 'Turkish', nl: 'Dutch', ja: 'Japanese', ko: 'Korean' };
export const languageName = (code: string) => NAMES[(code || '').toLowerCase().split(/[-_]/)[0]] || (code ? code.toUpperCase() : 'another language');

/** The phone's own language when we support it, else English. */
export function phoneLanguage(): string {
  const wanted = (typeof navigator !== 'undefined' ? navigator.languages?.[0] || navigator.language : '') || 'en';
  const base = wanted.toLowerCase().split(/[-_]/)[0];
  return ['en', 'fr', 'pt', 'es', 'ar'].includes(base) ? base : 'en';
}

const UNAVAILABLE = 'Translation unavailable right now.';
const CODE_MESSAGES: Record<string, string> = {
  quota: UNAVAILABLE, busy: UNAVAILABLE, unavailable: UNAVAILABLE, not_configured: UNAVAILABLE,
  limit: 'Too many translations at once. Wait a moment.',
  failed: 'Could not translate.'
};
/** Codes after which automatic translation waits a little before asking again. */
const PAUSING = new Set(['quota', 'busy', 'unavailable', 'not_configured', 'limit', 'offline', '502', '503', '504']);
let autoPausedUntil = 0;
/** Retry (or a new choice in Settings): ask again at once. */
export const resumeTranslation = () => { autoPausedUntil = 0; };
/** How long automatic translation still waits (0 = not waiting). */
export const autoPauseLeft = () => Math.max(0, autoPausedUntil - Date.now());
/** Codes that mean "try again a little later" (not "this can never be translated"). */
export const isTemporary = (code: string) => code === 'paused' || PAUSING.has(code);

async function request<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(apiUrl(path), { method, headers: await privateHeaders(), cache: 'no-store', ...(body ? { body: JSON.stringify(body) } : {}) });
  } catch { throw new TranslateError('No internet connection.', 'offline'); }
  const payload = await res.json().catch(() => null) as { error?: string; code?: string } | null;
  if (!res.ok) {
    // The server hides the wording of 5xx answers, so the message comes from the code.
    const code = payload?.code || String(res.status);
    throw new TranslateError(CODE_MESSAGES[code] || (res.status < 500 && payload?.error) || 'Could not translate.', code);
  }
  return payload as T;
}

let languagesPromise: Promise<LanguagesInfo> | null = null;
/** Asked once per app start (again after a failure). */
export function loadLanguages(): Promise<LanguagesInfo> {
  languagesPromise ||= request<LanguagesInfo>('GET', '/api/translate/languages').catch(error => { languagesPromise = null; throw error; });
  return languagesPromise;
}

/* ---------- translate, a few messages per request (the chat asks for many at once when it opens) ---------- */
const memory = new Map<string, Translation>();
const remember = (key: string, value: Translation) => { memory.set(key, value); if (memory.size > 3000) memory.delete(memory.keys().next().value as string); };
const keyOf = (target: string, text: string) => `${target}\n${text}`;
interface Waiting { text: string; target: string; resolve: (value: Translation) => void; reject: (error: unknown) => void }
let queue: Waiting[] = [];
let timer: number | null = null;
const pending = new Map<string, Promise<Translation>>();
const BATCH = 6; // small groups: the first results show sooner
const BATCH_CHARS = 4000;

function flush() {
  timer = null;
  const all = queue;
  queue = [];
  const byTarget = new Map<string, Waiting[]>();
  all.forEach(item => byTarget.set(item.target, [...(byTarget.get(item.target) || []), item]));
  for (const [target, items] of byTarget) {
    // Split into requests the server accepts (number of messages and characters).
    let batch: Waiting[] = [];
    let chars = 0;
    const send = (list: Waiting[]) => {
      if (!list.length) return;
      const texts = [...new Set(list.map(item => item.text))];
      void request<{ translations: Translation[] }>('POST', '/api/translate', { texts, target })
        .then(result => {
          autoPausedUntil = 0; // translation works again: automatic translation goes on at once
          const byText = new Map(texts.map((text, index) => [text, result.translations[index]]));
          list.forEach(item => {
            const value = byText.get(item.text);
            if (value) { remember(keyOf(target, item.text), value); item.resolve(value); } else item.reject(new TranslateError('Could not translate. Please try again.'));
          });
        })
        .catch(error => {
          if (PAUSING.has((error as TranslateError).code)) autoPausedUntil = Date.now() + 60_000;
          list.forEach(item => item.reject(error));
        });
    };
    for (const item of items) {
      if (batch.length >= BATCH || chars + item.text.length > BATCH_CHARS) { send(batch); batch = []; chars = 0; }
      batch.push(item); chars += item.text.length;
    }
    send(batch);
  }
}

/** Already translated in this app session (shown at once, without "Translating…"). */
export const cachedTranslation = (text: string, target: string) => memory.get(keyOf(target, text)) || null;

/**
 * Translate one text (requests are grouped). `auto`: asked by automatic translation, which waits quietly for a
 * minute after translation was unavailable instead of asking again for every message.
 */
export function translateText(text: string, target: string, options: { auto?: boolean } = {}): Promise<Translation> {
  const key = keyOf(target, text);
  const hit = memory.get(key);
  if (hit) return Promise.resolve(hit);
  const waiting = pending.get(key);
  if (waiting) return waiting;
  if (options.auto && Date.now() < autoPausedUntil) return Promise.reject(new TranslateError(UNAVAILABLE, 'paused'));
  const job = new Promise<Translation>((resolve, reject) => {
    queue.push({ text, target, resolve, reject });
    if (timer === null) timer = window.setTimeout(flush, 60);
  }).finally(() => pending.delete(key));
  pending.set(key, job);
  return job;
}

/** Worth translating: has letters, and is not too long for one request. */
export const canTranslate = (text: string) => text.trim().length > 0 && text.length <= 5000 && /\p{L}/u.test(text);
