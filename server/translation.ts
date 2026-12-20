/**
 * Message translation for Echat Chat (incoming messages, group messages, and a message before it is sent).
 * Only the server talks to the translation service; phones only talk to the Echat server.
 *
 * - Providers sit behind one small interface (TranslationProvider). Today: MyMemory (free, no key, the default).
 *   Google Cloud Translation is also built in (TRANSLATE_PROVIDER=google + GOOGLE_TRANSLATE_API_KEY), and another
 *   service (Microsoft Translator…) only needs one more provider function.
 * - MyMemory takes at most 500 bytes per query: longer messages are split at sentence / word boundaries and
 *   put back together in order.
 * - Messages themselves are never changed: a translation is a separate copy, cached in its own MongoDB
 *   collection (echat_translations, removed after 30 days) under a hash of provider + language + text, so the
 *   same text is never sent twice. The cache holds the translation only, never who asked for it.
 * - Limits per person and for the whole server keep within the free daily quota; when the quota is used up,
 *   translation pauses for a while and says so. Chats keep working whatever happens here.
 * - Message text is never logged. Keys / contact e-mail come from the environment only.
 */
import crypto from 'node:crypto';
import type { Express, Request, Response } from 'express';
import { createStoreFactory, LearningConflictError, LearningStorageError, type IndexSpec, type LearnDoc, type StorageInfo } from './learning/store.js';
import type { User } from './types.js';

/** Languages Echat Chat offers. Krio is only offered when the provider lists it (MyMemory rejects 'kri'). */
export const TRANSLATE_LANGUAGES = [
  { code: 'en', name: 'English', native: 'English' },
  { code: 'fr', name: 'French', native: 'Français' },
  { code: 'pt', name: 'Portuguese', native: 'Português' },
  { code: 'es', name: 'Spanish', native: 'Español' },
  { code: 'ar', name: 'Arabic', native: 'العربية' },
  { code: 'kri', name: 'Krio', native: 'Krio', beta: true }
] as const;
export type TranslateCode = (typeof TRANSLATE_LANGUAGES)[number]['code'];
export const TRANSLATE_CODES: readonly string[] = TRANSLATE_LANGUAGES.map(item => item.code);
export const isTranslateCode = (value: unknown): value is TranslateCode => typeof value === 'string' && TRANSLATE_CODES.includes(value);

const MAX_TEXTS = 25;
const MAX_TEXT = 5000;
const MAX_REQUEST_CHARS = 12_000;
const CACHE_DAYS = 30;
const DAY = 24 * 3600_000;
const HOUR = 3600_000;

/* ------------------------------------------------------------------ providers */

export interface TranslationResult { text: string; detected: string }
export class TranslateSetupError extends Error {}
export class TranslateBusyError extends Error {}
/** The free daily quota is used up: translation pauses (normal chat is not affected). */
export class TranslateQuotaError extends TranslateBusyError {}
export interface TranslationProvider {
  /** Short name, part of the cache key (a new provider never reuses another's translations). */
  id: string;
  translate(texts: string[], target: string, source?: string): Promise<TranslationResult[]>;
  /** Language codes the provider can translate to and from. */
  languages(): Promise<string[]>;
  /** Characters a day the provider allows us (the server stays under it). */
  dailyChars: number;
}

/** HTML entities Google may still return in plain-text mode for some scripts. */
const decodeEntities = (value: string) => value
  .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
  .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

/** Google Cloud Translation (Basic, v2 REST). The key goes in a header, never in the address (addresses get logged). */
export function googleProvider(apiKey: string, endpoint = 'https://translation.googleapis.com', fetchImpl: typeof fetch = fetch): TranslationProvider {
  const base = endpoint.replace(/\/+$/, '');
  const call = async (path: string, init: RequestInit = {}) => {
    let res: globalThis.Response;
    try {
      res = await fetchImpl(`${base}${path}`, { ...init, headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey, ...(init.headers || {}) }, signal: AbortSignal.timeout(15_000) });
    } catch { throw new TranslateBusyError('could not reach the translation service'); }
    const body = await res.json().catch(() => ({})) as { data?: unknown; error?: { message?: string; status?: string; errors?: { reason?: string }[] } };
    if (res.ok) return body.data;
    const reason = body.error?.errors?.[0]?.reason || body.error?.status || `HTTP ${res.status}`;
    // A wrong key, the API not switched on, or billing off: the owner must fix the setup. Quota / overload: try later.
    if (res.status === 400 && /key/i.test(`${reason} ${body.error?.message || ''}`)) throw new TranslateSetupError(`key rejected (${reason})`);
    if (res.status === 401 || (res.status === 403 && !/rate|quota|limit/i.test(reason))) throw new TranslateSetupError(`access denied (${reason})`);
    if (res.status === 429 || res.status >= 500 || /rate|quota|limit/i.test(reason)) throw new TranslateBusyError(reason);
    throw new Error(`translation failed (${reason})`);
  };
  return {
    id: 'google',
    dailyChars: 400_000,
    async translate(texts, target, source) {
      const data = await call('/language/translate/v2', { method: 'POST', body: JSON.stringify({ q: texts, target, format: 'text', ...(source ? { source } : {}) }) }) as { translations?: { translatedText?: string; detectedSourceLanguage?: string }[] } | undefined;
      const list = data?.translations || [];
      if (list.length !== texts.length) throw new Error('translation service gave a wrong answer');
      return list.map(item => ({ text: decodeEntities(String(item.translatedText ?? '')), detected: String(item.detectedSourceLanguage || source || '').toLowerCase() }));
    },
    async languages() {
      const data = await call('/language/translate/v2/languages?target=en', { method: 'GET' }) as { languages?: { language?: string }[] } | undefined;
      return (data?.languages || []).map(item => String(item.language || '').toLowerCase()).filter(Boolean);
    }
  };
}

/**
 * Split text into pieces of at most maxBytes (UTF-8) for services with a size limit: whole sentences when they
 * fit, else whole words, else (one very long word) characters. Joining the pieces gives back the exact text.
 */
export function splitForLimit(text: string, maxBytes: number): string[] {
  const bytes = (value: string) => Buffer.byteLength(value, 'utf8');
  if (bytes(text) <= maxBytes) return [text];
  const pieces: string[] = [];
  let current = '';
  const add = (unit: string) => {
    if (bytes(current + unit) <= maxBytes) { current += unit; return; }
    if (current) { pieces.push(current); current = ''; }
    if (bytes(unit) <= maxBytes) { current = unit; return; }
    // Too big on its own: a sentence goes word by word, a word goes character by character.
    const smaller = /\s/.test(unit.trim()) ? unit.match(/\S+\s*|\s+/g) || [unit] : Array.from(unit);
    for (const part of smaller) add(part);
  };
  for (const sentence of text.match(/[^.!?\u061F\u3002\n]+[.!?\u061F\u3002\n]*\s*|[.!?\u061F\u3002\n]+\s*/g) || [text]) add(sentence);
  if (current) pieces.push(current);
  return pieces;
}

const MYMEMORY_MAX_BYTES = 450; // MyMemory allows 500; a little room for safety
/**
 * MyMemory (https://mymemory.translated.net), free, no key. Text goes in a POST body, never in the address.
 * Anonymous use allows about 5,000 characters a day for the whole server; with a contact e-mail
 * (MYMEMORY_EMAIL, MyMemory's "de" parameter) about 50,000. An optional MYMEMORY_KEY is passed as "key".
 */
export function myMemoryProvider(options: { email?: string; key?: string; endpoint?: string; fetchImpl?: typeof fetch } = {}): TranslationProvider {
  const base = (options.endpoint || 'https://api.mymemory.translated.net').replace(/\/+$/, '');
  const fetchImpl = options.fetchImpl || fetch;
  /** One piece: the translation and the language MyMemory found, or 'same' when it is already in the target. */
  const one = async (q: string, from: string, target: string): Promise<{ text: string; detected: string } | 'same'> => {
    const form = new URLSearchParams({ q, langpair: `${from}|${target}`, mt: '1' });
    if (options.email) form.set('de', options.email);
    if (options.key) form.set('key', options.key);
    let res: globalThis.Response;
    try {
      res = await fetchImpl(`${base}/get`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: form.toString(), signal: AbortSignal.timeout(15_000) });
    } catch { throw new TranslateBusyError('could not reach MyMemory'); }
    if (res.status === 429) throw new TranslateQuotaError('MyMemory quota used up');
    if (res.status >= 500) throw new TranslateBusyError(`MyMemory HTTP ${res.status}`);
    const body = await res.json().catch(() => null) as { responseData?: { translatedText?: string; detectedLanguage?: string }; responseStatus?: number | string; responseDetails?: string; quotaFinished?: boolean | null } | null;
    if (!body) throw new TranslateBusyError(`MyMemory gave no answer (HTTP ${res.status})`);
    const status = Number(body.responseStatus);
    const details = `${body.responseDetails || ''} ${status === 200 ? '' : body.responseData?.translatedText || ''}`;
    if (body.quotaFinished === true || status === 429 || /USED ALL AVAILABLE FREE|MYMEMORY WARNING/i.test(`${details} ${body.responseData?.translatedText || ''}`)) throw new TranslateQuotaError('MyMemory daily quota used up');
    if (/TWO DISTINCT LANGUAGES/i.test(details)) return 'same';
    if (/INVALID (SOURCE|TARGET) LANGUAGE/i.test(details)) throw new Error('language not supported by MyMemory');
    if (status !== 200 || typeof body.responseData?.translatedText !== 'string') throw new TranslateBusyError(`MyMemory status ${body.responseStatus}`);
    return { text: decodeEntities(body.responseData.translatedText), detected: String(body.responseData.detectedLanguage || (from === 'autodetect' ? '' : from)).toLowerCase() };
  };
  const translateOne = async (text: string, target: string, source?: string): Promise<TranslationResult> => {
    let from = source || 'autodetect';
    let detected = source || '';
    const out: string[] = [];
    for (const piece of splitForLimit(text, MYMEMORY_MAX_BYTES)) {
      // Spaces and line breaks around a piece stay exactly as they were.
      const lead = piece.match(/^\s*/)![0];
      const trail = piece.slice(lead.length).match(/\s*$/)![0];
      const words = piece.slice(lead.length, piece.length - trail.length);
      if (!words) { out.push(piece); continue; }
      const result = await one(words, from, target);
      if (result === 'same') {
        if (!detected) detected = target;
        out.push(piece);
        continue;
      }
      if (!detected && result.detected) { detected = result.detected; from = baseOf(detected); }
      out.push(lead + result.text + trail);
    }
    return { text: out.join(''), detected: detected || target };
  };
  return {
    id: 'mymemory',
    dailyChars: options.email || options.key ? 45_000 : 4_500,
    async translate(texts, target, source) {
      // A few at a time (MyMemory takes one text per request).
      const results: TranslationResult[] = new Array(texts.length);
      let next = 0;
      const worker = async () => { while (next < texts.length) { const index = next++; results[index] = await translateOne(texts[index], target, source); } };
      await Promise.all(Array.from({ length: Math.min(3, texts.length) }, worker));
      return results;
    },
    // MyMemory has no language list; these were checked by hand (it rejects 'kri' as an invalid language).
    async languages() { return ['en', 'fr', 'pt', 'es', 'ar']; }
  };
}

/**
 * The provider chosen in the environment (never hard-coded keys):
 *   TRANSLATE_PROVIDER=mymemory (default) — MYMEMORY_EMAIL / MYMEMORY_KEY optional
 *   TRANSLATE_PROVIDER=google — needs GOOGLE_TRANSLATE_API_KEY
 *   TRANSLATE_PROVIDER=off — translation hidden in the app
 */
export function providerFromEnv(env: NodeJS.ProcessEnv = process.env): TranslationProvider | null {
  const choice = (env.TRANSLATE_PROVIDER || 'mymemory').trim().toLowerCase();
  if (choice === 'off') return null;
  if (choice === 'google') {
    const key = (env.GOOGLE_TRANSLATE_API_KEY || '').trim();
    if (!key) { console.error('[Translate] TRANSLATE_PROVIDER=google but GOOGLE_TRANSLATE_API_KEY is not set: translation is off.'); return null; }
    return googleProvider(key, env.GOOGLE_TRANSLATE_ENDPOINT || undefined);
  }
  if (choice !== 'mymemory') console.error(`[Translate] Unknown TRANSLATE_PROVIDER "${choice.slice(0, 20)}": using MyMemory.`);
  return myMemoryProvider({ email: (env.MYMEMORY_EMAIL || '').trim() || undefined, key: (env.MYMEMORY_KEY || '').trim() || undefined, endpoint: env.MYMEMORY_ENDPOINT || undefined });
}

/* ------------------------------------------------------------------ routes */

export interface TranslationDoc extends LearnDoc { target: string; detected: string; text: string; provider: string; expireAt: Date }
const TRANSLATION_COLLECTIONS: Record<'translations', IndexSpec[]> = {
  translations: [{ key: { expireAt: 1 }, expireAfterSeconds: 0 }]
};

export interface TranslationDeps {
  getAuthUser(req: Request): User | null | undefined;
  storage(): StorageInfo;
  provider?: TranslationProvider | null;
  env?: NodeJS.ProcessEnv;
}

class HttpError extends Error { constructor(readonly status: number, message: string, readonly code = '') { super(message); } }

/** Base language of a code ("pt-BR" -> "pt", "zh-CN" stays as it is only for the cache). */
const baseOf = (code: string) => code.toLowerCase().split(/[-_]/)[0];

export function registerTranslationRoutes(app: Express, deps: TranslationDeps) {
  const env = deps.env || process.env;
  const provider = deps.provider === undefined ? providerFromEnv(env) : deps.provider;
  const dailyLimit = Math.max(0, Number(env.TRANSLATE_DAILY_CHAR_LIMIT) || provider?.dailyChars || 0);
  // One person can use part of the day's characters, never all of them.
  const personHour = Math.min(40_000, Math.max(1000, Math.round(dailyLimit * 0.4)));
  const personDay = Math.min(150_000, Math.max(1500, Math.round(dailyLimit * 0.6)));
  const storeFor = createStoreFactory(TRANSLATION_COLLECTIONS, 'echat_', 'translations');
  const cache = () => storeFor(deps.storage()).collection<TranslationDoc>('translations');

  // Small copy in memory in front of the database (most chats show the same few messages again and again).
  const memory = new Map<string, TranslationResult>();
  const remember = (id: string, value: TranslationResult) => {
    memory.delete(id); memory.set(id, value);
    if (memory.size > 5000) memory.delete(memory.keys().next().value as string);
  };
  const inFlight = new Map<string, Promise<TranslationResult>>();

  // Characters sent to the provider (only what was not cached): per person per hour / day, and the whole server per day.
  const usage = new Map<string, number[][]>();
  let serverDay = { day: Math.floor(Date.now() / DAY), chars: 0 };
  const charsUsed = (userId: string, windowMs: number) => (usage.get(userId) || []).filter(([at]) => Date.now() - at < windowMs).reduce((sum, [, chars]) => sum + chars, 0);
  const spend = (userId: string, chars: number) => {
    const now = Date.now();
    if (usage.size > 20_000) for (const [id, list] of usage) if (!list.some(([at]) => now - at < DAY)) usage.delete(id);
    usage.set(userId, [...(usage.get(userId) || []).filter(([at]) => now - at < DAY), [now, chars]]);
    serverDay.chars += chars;
  };
  const checkBudget = (userId: string, chars: number) => {
    const today = Math.floor(Date.now() / DAY);
    if (serverDay.day !== today) serverDay = { day: today, chars: 0 };
    if (charsUsed(userId, HOUR) + chars > personHour) throw new HttpError(429, 'You translated a lot in the last hour. Please try again later.', 'limit');
    if (charsUsed(userId, DAY) + chars > personDay) throw new HttpError(429, 'You reached today\'s translation limit. Please try again tomorrow.', 'limit');
    if (dailyLimit && serverDay.chars + chars > dailyLimit) throw new HttpError(429, 'Translation is busy today. Please try again tomorrow.', 'limit');
  };
  const requests = new Map<string, number[]>();
  const tooManyRequests = (userId: string) => {
    const now = Date.now();
    const list = (requests.get(userId) || []).filter(at => now - at < 60_000);
    if (requests.size > 20_000) for (const [id, times] of requests) if (!times.some(at => now - at < 60_000)) requests.delete(id);
    list.push(now); requests.set(userId, list);
    return list.length > 60;
  };

  // Setup problems are logged once in a while (never the key), so the owner sees them in the Render log.
  let lastSetupLog = 0;
  let setupProblem = '';
  const noteSetupProblem = (error: TranslateSetupError) => {
    setupProblem = error.message;
    if (Date.now() - lastSetupLog > 10 * 60_000) { lastSetupLog = Date.now(); console.error(`[Translate] Google Cloud Translation setup problem: ${error.message}. Check GOOGLE_TRANSLATE_API_KEY, that the Cloud Translation API is enabled and billing is on.`); }
  };

  // Which of our languages the provider really supports (asked once, then every 12 hours).
  let supported: { at: number; codes: Set<string> } | null = null;
  const supportedCodes = async (): Promise<Set<string>> => {
    if (!provider) return new Set();
    if (supported && Date.now() - supported.at < 12 * HOUR) return supported.codes;
    try {
      const codes = new Set((await provider.languages()).map(baseOf));
      supported = { at: Date.now(), codes };
      setupProblem = '';
      if (!codes.has('kri')) console.log('[Translate] The provider does not list Krio (kri): Krio is not offered.');
      return codes;
    } catch (error) {
      if (error instanceof TranslateSetupError) noteSetupProblem(error);
      // The five main languages are always offered; Krio only after the provider confirmed it.
      return new Set(TRANSLATE_CODES.filter(code => code !== 'kri'));
    }
  };

  const cacheId = (target: string, text: string, source = '') => `t_${crypto.createHash('sha256').update(`${provider?.id}\n${source || 'auto'}\n${target}\n${text}`).digest('hex').slice(0, 40)}`;
  const fromCache = async (id: string): Promise<TranslationResult | null> => {
    const hit = memory.get(id);
    if (hit) return hit;
    try {
      const doc = await cache().get(id);
      if (!doc || Date.now() - doc.createdAt > CACHE_DAYS * DAY) return null;
      const value = { text: doc.text, detected: doc.detected };
      remember(id, value);
      return value;
    } catch (error) {
      if (error instanceof LearningStorageError) return null; // no database: translate without the cache
      throw error;
    }
  };
  const saveCache = async (id: string, target: string, value: TranslationResult) => {
    remember(id, value);
    const now = Date.now();
    try { await cache().insert({ id, target, detected: value.detected, text: value.text, provider: provider!.id, createdAt: now, updatedAt: now, expireAt: new Date(now + CACHE_DAYS * DAY) }); }
    catch (error) { if (!(error instanceof LearningConflictError) && !(error instanceof LearningStorageError)) console.error('[Translate] cache save failed:', (error as Error).message); }
  };

  /** Translate many texts: cached ones at once, the rest in one call to the provider. */
  const translateMany = async (user: User, texts: string[], target: string, source?: string) => {
    const ids = texts.map(text => cacheId(target, text, source));
    // Cached, or already being translated for someone else right now (wait for that instead of paying twice).
    const results: (TranslationResult | null)[] = await Promise.all(ids.map(async id => (await fromCache(id)) || (await inFlight.get(id)?.catch(() => null)) || null));
    const missing = [...new Set(texts.filter((_, index) => !results[index]))];
    if (missing.length) {
      if (Date.now() < pausedUntil) throw new HttpError(503, 'Translation reached today\'s free limit. Please try again later.', 'quota');
      checkBudget(user.id, missing.reduce((sum, text) => sum + text.length, 0));
      const job = provider!.translate(missing, target, source);
      job.catch(() => { /* handled below */ });
      missing.forEach((text, index) => {
        const shared = job.then(list => list[index]);
        shared.catch(() => { /* the person waiting on it handles it */ });
        inFlight.set(cacheId(target, text, source), shared);
      });
      try {
        const translated = await job;
        spend(user.id, missing.reduce((sum, text) => sum + text.length, 0));
        await Promise.all(missing.map((text, index) => saveCache(cacheId(target, text, source), target, translated[index])));
        const byText = new Map(missing.map((text, index) => [text, translated[index]]));
        texts.forEach((text, index) => { if (!results[index]) results[index] = byText.get(text)!; });
      } finally {
        missing.forEach(text => inFlight.delete(cacheId(target, text, source)));
      }
    }
    return results as TranslationResult[];
  };

  // The provider's daily quota ran out: stop asking for an hour (cached translations still work).
  let pausedUntil = 0;
  const pauseMs = Math.max(1000, Number(env.TRANSLATE_QUOTA_PAUSE_MS) || HOUR);
  const route = (handler: (req: Request, res: Response, user: User) => Promise<unknown>) => async (req: Request, res: Response) => {
    const user = deps.getAuthUser(req);
    if (!user) return res.status(401).json({ error: 'Please log in again.' });
    try { await handler(req, res, user); }
    catch (error) {
      if (res.headersSent) return;
      if (error instanceof HttpError) return res.status(error.status).json({ error: error.message, ...(error.code ? { code: error.code } : {}) });
      if (error instanceof TranslateSetupError) { noteSetupProblem(error); return res.status(503).json({ error: 'Translation is not available right now.', code: 'unavailable' }); }
      if (error instanceof TranslateQuotaError) {
        if (Date.now() >= pausedUntil) console.error(`[Translate] ${provider?.id} daily quota used up: translation paused for ${Math.round(pauseMs / 60_000)} minutes.`);
        pausedUntil = Date.now() + pauseMs;
        return res.status(503).json({ error: 'Translation reached today\'s free limit. Please try again later.', code: 'quota' });
      }
      if (error instanceof TranslateBusyError) return res.status(503).json({ error: 'Translation is busy. Please try again in a moment.', code: 'busy' });
      console.error('[Translate]', error instanceof Error ? error.message : 'failed');
      res.status(502).json({ error: 'Could not translate. Please try again.', code: 'failed' });
    }
  };

  // Languages this server can translate to (and whether translation is set up at all).
  app.get('/api/translate/languages', route(async (_req, res) => {
    if (!provider) return res.json({ enabled: false, provider: null, languages: [] });
    const codes = await supportedCodes();
    res.json({
      enabled: true,
      provider: provider.id,
      ...(setupProblem ? { problem: 'Translation is not available right now.' } : {}),
      languages: TRANSLATE_LANGUAGES.filter(item => codes.has(item.code)).map(item => ({ code: item.code, name: item.name, native: item.native, beta: 'beta' in item ? item.beta : false }))
    });
  }));

  // { texts: string[], target, source? } -> { target, translations: [{ text, detected, same }] }
  app.post('/api/translate', route(async (req, res, user) => {
    if (!provider) throw new HttpError(503, 'Translation is not set up yet.', 'not_configured');
    const body = (req.body || {}) as { texts?: unknown; target?: unknown; source?: unknown };
    const target = String(body.target || '').toLowerCase();
    if (!isTranslateCode(target)) throw new HttpError(400, 'Choose a language to translate to.');
    const source = body.source === undefined || body.source === null || body.source === '' ? undefined : String(body.source).toLowerCase();
    if (source !== undefined && !isTranslateCode(source)) throw new HttpError(400, 'This language is not supported.');
    if (!Array.isArray(body.texts) || !body.texts.length) throw new HttpError(400, 'Nothing to translate.');
    if (body.texts.length > MAX_TEXTS) throw new HttpError(400, `Up to ${MAX_TEXTS} messages at a time.`);
    const texts = body.texts.map(item => (typeof item === 'string' ? item : ''));
    if (texts.some(text => !text.trim())) throw new HttpError(400, 'Nothing to translate.');
    if (texts.some(text => text.length > MAX_TEXT)) throw new HttpError(400, 'This message is too long to translate.');
    if (texts.reduce((sum, text) => sum + text.length, 0) > MAX_REQUEST_CHARS) throw new HttpError(400, 'Too much text at once. Translate fewer messages.');
    if (tooManyRequests(user.id)) throw new HttpError(429, 'Too many translations at once. Please wait a moment.', 'limit');
    const codes = await supportedCodes();
    if (!codes.has(target)) throw new HttpError(400, 'This language is not available for translation.');
    const results = await translateMany(user, texts, target, source);
    res.json({
      target,
      translations: results.map((item, index) => {
        const same = baseOf(item.detected || '') === target;
        return { text: same ? texts[index] : item.text, detected: item.detected, same };
      })
    });
  }));

  return { enabled: Boolean(provider) };
}
