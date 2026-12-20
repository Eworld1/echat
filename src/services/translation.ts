/**
 * Echat Chat message translation (phone side). The phone only ever talks to the Echat server; the server
 * talks to the translation service (MyMemory today, see server/translation.ts). Messages are never changed: a translation
 * is shown next to the original. Translations are kept in memory here so a chat that is opened again does not
 * ask again (the server also caches them, so the same text is never paid for twice).
 */
import { apiUrl } from './apiBase';
import { privateHeaders } from './api';

export interface TranslateLanguage { code: string; name: string; native: string; beta: boolean }
export interface LanguagesInfo { enabled: boolean; provider?: string | null; languages: TranslateLanguage[]; problem?: string }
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

const CODE_MESSAGES: Record<string, string> = {
  quota: 'Translation reached today\'s free limit. Please try again later.',
  busy: 'Translation is busy. Please try again in a moment.',
  unavailable: 'Translation is not available right now.',
  not_configured: 'Translation is not available right now.',
  failed: 'Could not translate. Please try again.'
};

async function request<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(apiUrl(path), { method, headers: await privateHeaders(), cache: 'no-store', ...(body ? { body: JSON.stringify(body) } : {}) });
  } catch { throw new TranslateError('No internet. Check your connection and try again.', 'offline'); }
  const payload = await res.json().catch(() => null) as { error?: string; code?: string } | null;
  if (!res.ok) {
    // The server hides the wording of 5xx answers, so the message comes from the code.
    const code = payload?.code || String(res.status);
    throw new TranslateError(CODE_MESSAGES[code] || (res.status < 500 && payload?.error) || 'Could not translate. Please try again.', code);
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
const BATCH = 6; // MyMemory translates one text per call: small batches show results sooner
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
          const byText = new Map(texts.map((text, index) => [text, result.translations[index]]));
          list.forEach(item => {
            const value = byText.get(item.text);
            if (value) { remember(keyOf(target, item.text), value); item.resolve(value); } else item.reject(new TranslateError('Could not translate. Please try again.'));
          });
        })
        .catch(error => list.forEach(item => item.reject(error)));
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

export function translateText(text: string, target: string): Promise<Translation> {
  const key = keyOf(target, text);
  const hit = memory.get(key);
  if (hit) return Promise.resolve(hit);
  const waiting = pending.get(key);
  if (waiting) return waiting;
  const job = new Promise<Translation>((resolve, reject) => {
    queue.push({ text, target, resolve, reject });
    if (timer === null) timer = window.setTimeout(flush, 60);
  }).finally(() => pending.delete(key));
  pending.set(key, job);
  return job;
}

/** Worth translating: has letters, and is not too long for one request. */
export const canTranslate = (text: string) => text.trim().length > 0 && text.length <= 5000 && /\p{L}/u.test(text);
