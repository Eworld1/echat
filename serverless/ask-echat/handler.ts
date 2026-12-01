import { createHash, randomUUID } from 'node:crypto';
import Anthropic from '@anthropic-ai/sdk';
import type { ApiRequest, ApiResponse } from '../live.js';
import { applyLiveCors, firestore, handleError, handleLiveOptions, sendJson, verifyLiveUser } from '../live.js';
import { getGoLiveEligibility } from '../../src/config/featureFlags.js';
import { ASK_ECHAT_SYSTEM, ECHAT_GUIDE } from './guide.js';

/**
 * /api/ask-echat — the ONLY place that talks to Claude for Ask eChat.
 *
 * Phone → POST here → sign-in check → ON/OFF + rate limit → cache → Claude Haiku (server key)
 * → strip private data → save to ai_chats → answer back to the phone.
 * ANTHROPIC_API_KEY is read from the server environment only; it is never sent to the browser.
 */

const MODEL = 'claude-haiku-5-5';
const MAX_TOKENS = 500;
const DAILY_LIMIT = 20;
const MIN_GAP_MS = 5_000;
// Claude Haiku 5.5, prompts under 100K tokens (USD per token).
const PRICE = { input: 0.10 / 1e6, output: 0.50 / 1e6, cacheWrite: 0.125 / 1e6, cacheRead: 0.01 / 1e6 };
// A changed guide or prompt makes old cached answers stale.
const GUIDE_VERSION = createHash('sha256').update(ASK_ECHAT_SYSTEM).digest('hex').slice(0, 12);

export const LIMIT_MESSAGE = 'You don reach today limit. Try tomorrow.';
const OUTSIDE = 'I only help with eChat. For other things, ask in eChat Groups.';
const PRIVATE = "I no fit see anybody password, PIN, OTP, phone number or Wallet balance. eChat staff never ask for your password — don't share it with anybody.";

const fail = (status: number, message: string, code: string) => Object.assign(new Error(message), { status, code });
const today = () => new Date().toISOString().slice(0, 10); // Sierra Leone is on GMT
const normalize = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();

/** Questions that try to get someone's secret: answered here, never sent to Claude. */
export function asksForSecret(question: string): boolean {
  const q = question.toLowerCase();
  const secret = /\b(password|passcode|pass word|pin|otp|verification code|login code)\b/.test(q);
  const howTo = /\b(change|reset|forgot|forget|forgotten|new|how|strong|safe|create|set)\b/.test(q);
  const someoneElse = /\b(balance|phone number|number of|email of|e-mail of|whatsapp of)\b/.test(q) && !/\bmy\b/.test(q);
  return (secret && !howTo) || someoneElse;
}

/** Last line of defence: nothing that looks private leaves the server. */
export function stripPrivate(text: string): string {
  return text
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[hidden]')
    .replace(/(\+?232[\s-]?)?\b0?\d{2}[\s-]?\d{3}[\s-]?\d{3,4}\b/g, match => (match.replace(/\D/g, '').length >= 8 ? '[hidden]' : match))
    .replace(/\b(password|passcode|pin|otp)\s*(is|:|=|na)\s*\S+/gi, '$1 [hidden]')
    .replace(/(balance|wallet)([^.\n]{0,25}?)(le|sle|sll)\s?[\d,.]+/gi, '$1$2[hidden]')
    .trim();
}

/** Test mode / no key / Claude unavailable: short answers from the eChat Guide, $0. Never an error. */
export function mockAnswer(question: string): string {
  const q = question.toLowerCase();
  const pick: Array<[RegExp, string]> = [
    [/badge|verif|blue tick|tick/, 'Open your Profile and tap "Get Verified · Le 150/month". Send Le 150 with Orange Money, add the transaction ID and screenshot, and admin go check am. The blue badge lasts one month.'],
    [/\blive\b|stream|obs|broadcast/, 'To go live: Menu → Go Live. Fill Details, choose Phone camera or OBS, then tap GO LIVE NOW. If you see "Request Live Access", send the request — admin go approve you.'],
    [/sell|market|price|buy/, 'To sell: Menu → Marketplace → Sell. Add clear photos, title, price in Leones and location, then Publish. Meet buyers in a public place and check the item before you pay.'],
    [/caption|bio|write/, 'Here is a caption: "Salone vibes today 🇸🇱 Grateful for every blessing!" You fit change am small to make am yours.'],
    [/profile pic|profile photo|picture|cover/, 'Open your Profile, tap your profile photo (or cover photo), choose a new photo, then Save.'],
    [/password|log ?in|sign ?in|account/, 'Forgot password? On the login screen tap "Forgotten password?" and follow the link sent to your email. eChat staff never ask for your password.'],
    [/story|stories/, 'On Home tap "Create story", pick a photo or video or write text, then Share. Stories go away after 24 hours.'],
    [/reel/, 'Menu → See more → Reels. Tap Create, pick a short video (up to 90 seconds), add a caption, then Post.'],
    [/wallet|top ?up|orange money|africell/, 'Menu → See more → Wallet → Top-up. Send the money with Orange Money or Africell Money, then add the transaction ID and screenshot. Admin approves it.'],
    [/friend/, 'Menu → Friends to see requests and suggestions. Tap Add friend on somebody profile.'],
    [/message|chat|call/, 'Menu → Messages, pick a friend and type. Tap the phone or camera button in a chat to call.'],
    [/page|group/, 'Menu → See more → Pages (or Groups). Tap Create to make your own.'],
    [/photo|post|upload/, 'On Home tap "What\'s on your mind?", write, add photos, choose who can see am, then tap Post.']
  ];
  return pick.find(([pattern]) => pattern.test(q))?.[1] || "I fit help with eChat things: Go Live, selling, posts, photos, Wallet, blue badge, friends and messages. Ask me one of those — or tap Ask Admin.";
}

type Settings = { enabled: boolean; testMode: boolean };
async function readSettings(): Promise<Settings> {
  const data = (await firestore.collection('siteConfig').doc('askEchat').get().catch(() => null))?.data() || {};
  // Test Mode is ON until an admin turns it off (launch: no Claude cost, no surprises).
  return { enabled: data.enabled !== false, testMode: data.testMode !== false };
}

/** 20 questions per day and one every 5 seconds per person (admins: no daily limit). */
async function takeQuota(uid: string, isAdmin: boolean): Promise<number> {
  const ref = firestore.collection('ai_usage').doc(`${uid}_${today()}`);
  return firestore.runTransaction(async tx => {
    const data = (await tx.get(ref)).data() || {};
    const count = Number(data.count || 0);
    const now = Date.now();
    if (!isAdmin && count >= DAILY_LIMIT) throw fail(429, LIMIT_MESSAGE, 'daily-limit');
    if (now - Number(data.lastAt || 0) < MIN_GAP_MS) throw fail(429, 'Wait small — you fit ask again in 5 seconds.', 'too-fast');
    tx.set(ref, { uid, day: today(), count: count + 1, lastAt: now }, { merge: true });
    return isAdmin ? 999 : DAILY_LIMIT - count - 1;
  });
}

export async function askClaude(question: string): Promise<{ answer: string; tokens: number; cost: number }> {
  if (!process.env.ANTHROPIC_API_KEY) throw fail(503, 'Ask eChat is not set up yet. Ask Admin.', 'no-key');
  const client = new Anthropic({ timeout: 15_000, maxRetries: 1 });
  try {
    const response = await client.messages.create({
      model: MODEL,
      max_tokens: MAX_TOKENS,
      // Short help answers: no thinking, low effort = fast replies (allowed on Haiku 5.5 at effort high or below).
      thinking: { type: 'disabled' },
      output_config: { effort: 'low' },
      system: [{ type: 'text', text: ASK_ECHAT_SYSTEM, cache_control: { type: 'ephemeral' } }],
      messages: [{ role: 'user', content: question }]
    });
    const usage = response.usage;
    const cost = usage.input_tokens * PRICE.input + usage.output_tokens * PRICE.output
      + (usage.cache_creation_input_tokens || 0) * PRICE.cacheWrite + (usage.cache_read_input_tokens || 0) * PRICE.cacheRead;
    const tokens = usage.input_tokens + usage.output_tokens + (usage.cache_creation_input_tokens || 0) + (usage.cache_read_input_tokens || 0);
    if (response.stop_reason === 'refusal') return { answer: OUTSIDE, tokens, cost };
    const text = response.content.map(block => (block.type === 'text' ? block.text : '')).join('').trim();
    return { answer: text || "I no know that one for eChat yet. Ask Admin.", tokens, cost };
  } catch (error) {
    if (error instanceof Anthropic.RateLimitError) throw fail(503, 'Ask eChat is busy. Try again in a minute.', 'busy');
    if (error instanceof Anthropic.AuthenticationError) throw fail(503, 'Ask eChat is not set up right. Ask Admin.', 'bad-key');
    if (error instanceof Anthropic.APIError) throw fail(502, 'Ask eChat could not answer now. Try again.', 'claude-error');
    throw error;
  }
}

function query(req: ApiRequest): URLSearchParams {
  return new URL(req.url || '/', 'http://local').searchParams;
}

export default async function handler(req: ApiRequest, res: ApiResponse) {
  applyLiveCors(req, res);
  res.setHeader('Cache-Control', 'no-store');
  if (handleLiveOptions(req, res)) return;
  try {
    const { user } = await verifyLiveUser(req);
    const isAdmin = getGoLiveEligibility({ role: user.role, isAdmin: user.isAdmin }).developer;
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const action = String(req.method === 'GET' ? query(req).get('action') || '' : body.action || '');
    const chats = firestore.collection('ai_chats');

    if (req.method === 'GET' && action === 'history') {
      const snapshot = await chats.where('user_id', '==', user.uid).limit(200).get();
      const items = snapshot.docs.map(doc => doc.data()).sort((a, b) => Number(b.created_at) - Number(a.created_at)).slice(0, 30)
        .map(item => ({ id: item.id, question: item.question, answer: item.answer, createdAt: item.created_at, feedback: item.feedback || null }));
      return sendJson(res, 200, { items, settings: await readSettings() });
    }

    if (req.method === 'GET' && action === 'admin-stats') {
      if (!isAdmin) throw fail(403, 'Admins only.', 'not-admin');
      const [todays, adminAsks, settings] = await Promise.all([chats.where('day', '==', today()).limit(2000).get(), chats.where('ask_admin', '==', true).limit(50).get(), readSettings()]);
      const rows = todays.docs.map(doc => doc.data());
      const counts = new Map<string, { question: string; count: number }>();
      for (const row of rows) { const key = normalize(String(row.question || '')); const item = counts.get(key) || { question: String(row.question || ''), count: 0 }; item.count += 1; counts.set(key, item); }
      return sendJson(res, 200, {
        ...settings,
        keyConfigured: Boolean(process.env.ANTHROPIC_API_KEY),
        model: MODEL,
        questionsToday: rows.length,
        costToday: rows.reduce((sum, row) => sum + Number(row.cost_usd || 0), 0),
        cachedToday: rows.filter(row => row.cached).length,
        topQuestions: [...counts.values()].sort((a, b) => b.count - a.count).slice(0, 8),
        helpful: rows.filter(row => row.feedback === 'up').length,
        notHelpful: rows.filter(row => row.feedback === 'down').length,
        adminQuestions: adminAsks.docs.map(doc => doc.data()).sort((a, b) => Number(b.created_at) - Number(a.created_at)).slice(0, 20)
          .map(item => ({ id: item.id, userName: item.user_name || '', question: item.question, answer: item.answer, createdAt: item.created_at }))
      });
    }

    if (req.method !== 'POST') throw fail(405, 'Method not allowed', 'method-not-allowed');

    if (action === 'admin-settings') {
      if (!isAdmin) throw fail(403, 'Admins only.', 'not-admin');
      const update: Record<string, boolean> = {};
      if (typeof body.enabled === 'boolean') update.enabled = body.enabled;
      if (typeof body.testMode === 'boolean') update.testMode = body.testMode;
      await firestore.collection('siteConfig').doc('askEchat').set({ ...update, updatedAt: Date.now(), updatedBy: user.uid }, { merge: true });
      return sendJson(res, 200, { success: true, ...(await readSettings()) });
    }

    if (action === 'feedback' || action === 'ask-admin') {
      const ref = chats.doc(String(body.id || '').slice(0, 80));
      const chat = (await ref.get()).data();
      if (!chat || chat.user_id !== user.uid) throw fail(404, 'That answer was not found.', 'not-found');
      if (action === 'feedback') await ref.update({ feedback: body.value === 'up' ? 'up' : body.value === 'down' ? 'down' : null });
      else await ref.update({ ask_admin: true, ask_admin_at: Date.now() });
      return sendJson(res, 200, { success: true });
    }

    if (action !== 'ask') throw fail(400, 'Unknown action.', 'bad-request');
    const question = String(body.question || '').replace(/\s+/g, ' ').trim().slice(0, 500);
    if (question.length < 2) throw fail(400, 'Type your question first.', 'empty');
    const settings = await readSettings();
    if (!settings.enabled && !isAdmin) throw fail(503, 'Ask eChat is resting now. Try again later.', 'off');
    const remaining = await takeQuota(user.uid, isAdmin);

    let answer = '';
    let tokens = 0;
    let cost = 0;
    let cached = false;
    if (asksForSecret(question)) answer = PRIVATE;
    else if (settings.testMode || !process.env.ANTHROPIC_API_KEY) answer = mockAnswer(question);
    else {
      const cacheRef = firestore.collection('ai_cache').doc(createHash('sha256').update(`${GUIDE_VERSION}:${normalize(question)}`).digest('hex'));
      const hit = (await cacheRef.get()).data();
      if (hit?.answer) {
        answer = String(hit.answer);
        cached = true;
        void cacheRef.update({ hits: Number(hit.hits || 0) + 1, lastHitAt: Date.now() }).catch(() => {});
      } else {
        try {
          const result = await askClaude(question);
          answer = stripPrivate(result.answer);
          tokens = result.tokens;
          cost = result.cost;
          await cacheRef.set({ question, answer, createdAt: Date.now(), hits: 0, guide: GUIDE_VERSION });
        } catch (error) {
          // Claude busy / key wrong / network: answer from the guide instead of showing an error.
          console.error('[Ask eChat] Claude unavailable, using guide answer', error instanceof Error ? error.message : error);
          answer = mockAnswer(question);
        }
      }
    }
    answer = stripPrivate(answer);
    const id = randomUUID();
    await chats.doc(id).set({ id, user_id: user.uid, user_name: user.name, question, answer, tokens_used: tokens, cost_usd: Number(cost.toFixed(6)), cached, test_mode: settings.testMode, model: MODEL, day: today(), created_at: Date.now() })
      .catch(error => console.error('[Ask eChat] could not save the chat log', error)); // the user still gets the answer
    return sendJson(res, 200, { id, answer, cached, remaining });
  } catch (error) {
    return handleError(res, error, 'ask-echat');
  }
}

export { ECHAT_GUIDE };
