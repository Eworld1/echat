/**
 * Echat Chat: Quick Replies (Settings > Quick Replies, the quick reply button and "/" shortcuts in chats).
 *
 * - Private to each account: one record per person in its own collection (echat_quickReplies), id = the
 *   person's id, so nobody can ever ask for someone else's.
 * - Five starter replies are added once, the first time the person's list is made. Deleting them is
 *   remembered (the record exists), so they never come back by themselves.
 * - The phone names each reply (client id), so a change made offline and sent again later can never
 *   make a second copy. Shortcuts are unique per person.
 * - Every change goes live to the person's other phones and computers ("quick_replies_changed").
 */
import type { Express, Request, Response } from 'express';
import { createStoreFactory, LearningConflictError, type LearnDoc, type StorageInfo } from './learning/store.js';
import type { User } from './types.js';

export interface QuickReply { id: string; shortcut: string; message: string; createdAt: number; updatedAt: number }
interface QuickReplyDoc extends LearnDoc { items: QuickReply[] }

export const MAX_QUICK_REPLIES = 100;
export const MAX_QUICK_MESSAGE = 1000;
const SHORTCUT = /^\/[a-z0-9_-]{1,30}$/;
const REPLY_ID = /^qr_[A-Za-z0-9_-]{4,40}$/;

export const STARTER_REPLIES: { id: string; shortcut: string; message: string }[] = [
  { id: 'qr_starter_hello', shortcut: '/hello', message: 'Hello! Welcome to Echat. How can I help you today?' },
  { id: 'qr_starter_price', shortcut: '/price', message: 'Hello! Please let me know which product or service you are interested in so I can share the price with you.' },
  { id: 'qr_starter_hours', shortcut: '/hours', message: 'We are located in Freetown. Please contact us for our current location and opening hours.' },
  { id: 'qr_starter_thanks', shortcut: '/thanks', message: 'Thank you for contacting us. We appreciate your support!' },
  { id: 'qr_starter_delivery', shortcut: '/delivery', message: 'Yes, delivery is available. Please share your location so we can confirm the delivery arrangements.' }
];

/** "/Price " -> "/price"; adds the slash if missing. Returns '' when it can't be a shortcut. */
export function cleanShortcut(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim().toLowerCase();
  const withSlash = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
  return SHORTCUT.test(withSlash) ? withSlash : '';
}
const cleanMessage = (raw: unknown) => (typeof raw === 'string' ? raw.replace(/\r\n?/g, '\n').replace(/\n{4,}/g, '\n\n\n').trim() : '');

export interface QuickReplyDeps {
  getAuthUser(req: Request): User | null | undefined;
  storage(): StorageInfo;
  sendToUser(userId: string, data: Record<string, unknown>): void;
}

const store = createStoreFactory({ quickReplies: [] }, 'echat_', 'quickreplies');

export function registerQuickReplyRoutes(app: Express, deps: QuickReplyDeps) {
  const collection = () => store(deps.storage()).collection<QuickReplyDoc>('quickReplies');
  // One change at a time per person (two phones saving at once can't lose either change).
  const locks = new Map<string, Promise<unknown>>();
  const serial = <T>(id: string, work: () => Promise<T>): Promise<T> => {
    const run = (locks.get(id) || Promise.resolve()).catch(() => undefined).then(work);
    const tail = run.catch(() => undefined);
    locks.set(id, tail);
    void tail.then(() => { if (locks.get(id) === tail) locks.delete(id); });
    return run;
  };

  /** The person's list; made (with the five starters) the first time only. */
  const listOf = async (userId: string): Promise<QuickReplyDoc> => {
    const existing = await collection().get(userId);
    if (existing) return existing;
    const now = Date.now();
    const doc: QuickReplyDoc = { id: userId, createdAt: now, updatedAt: now, items: STARTER_REPLIES.map(item => ({ ...item, createdAt: now, updatedAt: now })) };
    try { return await collection().insert(doc); }
    catch (error) { if (error instanceof LearningConflictError) return (await collection().get(userId))!; throw error; }
  };
  const shown = (doc: QuickReplyDoc) => [...doc.items].sort((a, b) => a.shortcut.localeCompare(b.shortcut));
  const authed = (req: Request, res: Response): User | null => {
    const user = deps.getAuthUser(req);
    if (!user) { res.status(401).json({ error: 'Please log in again.' }); return null; }
    return user;
  };
  const failed = (res: Response, error: unknown) => {
    console.error('[QuickReplies]', (error as Error).message);
    res.status(503).json({ error: 'Quick replies are not available right now. Please try again.' });
  };
  const changed = (userId: string) => deps.sendToUser(userId, { type: 'quick_replies_changed' });

  app.get('/api/me/quick-replies', async (req, res) => {
    const user = authed(req, res); if (!user) return;
    try {
      const doc = await serial(user.id, () => listOf(user.id));
      res.setHeader('Cache-Control', 'no-store');
      res.json({ items: shown(doc) });
    } catch (error) { failed(res, error); }
  });

  /** Add or change one reply (the phone picks the id, so sending it twice is harmless). */
  app.put('/api/me/quick-replies/:id', async (req, res) => {
    const user = authed(req, res); if (!user) return;
    const id = String(req.params.id || '');
    if (!REPLY_ID.test(id)) return res.status(400).json({ error: 'This quick reply is not valid.' });
    const shortcut = cleanShortcut(req.body?.shortcut);
    const message = cleanMessage(req.body?.message);
    if (!shortcut) return res.status(400).json({ error: 'Shortcut: a / then up to 30 letters, numbers, - or _ (for example /price).', code: 'bad-shortcut' });
    if (!message) return res.status(400).json({ error: 'Write the message.', code: 'empty-message' });
    if (message.length > MAX_QUICK_MESSAGE) return res.status(400).json({ error: `The message can be up to ${MAX_QUICK_MESSAGE} characters.` });
    try {
      const result = await serial(user.id, async () => {
        const doc = await listOf(user.id);
        if (doc.items.some(item => item.shortcut === shortcut && item.id !== id)) return { status: 409, error: `You already have ${shortcut}. Choose another shortcut.`, code: 'duplicate-shortcut' };
        const now = Date.now();
        const old = doc.items.find(item => item.id === id);
        if (!old && doc.items.length >= MAX_QUICK_REPLIES) return { status: 400, error: `You can keep up to ${MAX_QUICK_REPLIES} quick replies.` };
        const item: QuickReply = { id, shortcut, message, createdAt: old?.createdAt || now, updatedAt: now };
        const items = old ? doc.items.map(existing => (existing.id === id ? item : existing)) : [...doc.items, item];
        await collection().update(user.id, { items });
        return { status: old ? 200 : 201, item };
      });
      if (!('item' in result)) return res.status(result.status).json({ error: result.error, ...('code' in result ? { code: result.code } : {}) });
      changed(user.id);
      res.status(result.status).json({ item: result.item });
    } catch (error) { failed(res, error); }
  });

  /** Delete one reply. Deleting one that is already gone is fine (an offline delete sent twice). */
  app.delete('/api/me/quick-replies/:id', async (req, res) => {
    const user = authed(req, res); if (!user) return;
    const id = String(req.params.id || '');
    if (!REPLY_ID.test(id)) return res.status(400).json({ error: 'This quick reply is not valid.' });
    try {
      const removed = await serial(user.id, async () => {
        const doc = await listOf(user.id);
        if (!doc.items.some(item => item.id === id)) return false;
        await collection().update(user.id, { items: doc.items.filter(item => item.id !== id) });
        return true;
      });
      if (removed) changed(user.id);
      res.json({ success: true, removed });
    } catch (error) { failed(res, error); }
  });
}
