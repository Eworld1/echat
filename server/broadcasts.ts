/**
 * Echat Chat > Chats ⋮ > Broadcast lists (like WhatsApp).
 *
 * - A list is private to its owner: a name and up to 256 people from the owner's contacts (friends both ways).
 * - Sending to a list sends one normal 1-to-1 message to each person, through the normal send route, so
 *   every chat rule applies (blocked, who can message me, limits). Nobody sees who else got it; replies come
 *   back in the normal private chat.
 * - People who can't get it (blocked, no longer a contact, messages off) are skipped and named in the answer.
 * - Each send is remembered (which message went to whom), so the list shows "Sent to 3 of 4 · Read by 2"
 *   from the real messages (read only where read receipts allow).
 * - Retrying a send with the same clientId never sends twice (each person's message id comes from it).
 */
import crypto from 'node:crypto';
import type { Express, Request, Response } from 'express';
import { createStoreFactory, type LearnDoc, type StorageInfo } from './learning/store.js';
import type { User } from './types.js';
import { db } from './db.js';
import { contactsOf } from './statusPrivacy.js';

export const MAX_RECIPIENTS = 256;
const MAX_LISTS = 50;
const MAX_NAME = 60;
const MAX_LOG = 100;
const CLIENT_ID = /^[A-Za-z0-9_-]{8,40}$/;

interface ListDoc extends LearnDoc { ownerId: string; name: string; recipients: string[] }
interface SentDoc extends LearnDoc {
  ownerId: string; listId: string; clientId: string; preview: string;
  /** Person id -> the message they got (or why they didn't). */
  deliveries: { userId: string; messageId?: string; error?: string }[];
}
const store = createStoreFactory({ broadcastLists: [{ key: { ownerId: 1 } }], broadcastSends: [{ key: { listId: 1, createdAt: -1 } }] }, 'echat_', 'broadcasts');

export interface BroadcastDeps {
  getAuthUser(req: Request): User | null | undefined;
  storage(): StorageInfo;
  /** Send a 1-to-1 message as this person through the normal send route. */
  sendDm(req: Request, toUserId: string, body: Record<string, unknown>): Promise<{ status: number; json: unknown }>;
  /** Would this person see "read" for that message (their read receipts and the reader's allow it)? */
  readFor(ownerId: string, messageId: string): Promise<{ saved: boolean; read: boolean }>;
}

const cleanName = (value: unknown) => String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_NAME); // eslint-disable-line no-control-regex

export function registerBroadcastRoutes(app: Express, deps: BroadcastDeps) {
  const lists = () => store(deps.storage()).collection<ListDoc>('broadcastLists');
  const sends = () => store(deps.storage()).collection<SentDoc>('broadcastSends');
  const authed = (req: Request, res: Response): User | null => {
    const user = deps.getAuthUser(req);
    if (!user) { res.status(401).json({ error: 'Please log in again.' }); return null; }
    return user;
  };
  const person = (id: string, viewerId: string) => {
    const user = db.getUserById(id);
    return user ? { id, name: user.name || 'Echat user', avatar: db.sanitizeUser(user, viewerId).avatar || '' } : { id, name: 'Echat user', avatar: '' };
  };
  const present = (list: ListDoc, viewerId: string, contactIds: Set<string>) => ({
    id: list.id, name: list.name, createdAt: list.createdAt, updatedAt: list.updatedAt,
    recipients: list.recipients.map(id => ({ ...person(id, viewerId), canReceive: contactIds.has(id) }))
  });
  /** The owner's list, or a 404 that says nothing (another person's list is "not found"). */
  const ownList = async (req: Request, res: Response, user: User) => {
    const list = await lists().get(String(req.params.id || '')).catch(() => null);
    if (!list || list.ownerId !== user.id) { res.status(404).json({ error: 'Broadcast list not found.' }); return null; }
    return list;
  };
  const checkRecipients = (raw: unknown, contactIds: Set<string>): string[] | { error: string } => {
    if (!Array.isArray(raw)) return { error: 'Choose who gets this broadcast.' };
    const ids = [...new Set(raw.map(item => String(item || '')))].filter(Boolean);
    if (ids.length < 1) return { error: 'Choose at least one person.' };
    if (ids.length > MAX_RECIPIENTS) return { error: `A broadcast list can have up to ${MAX_RECIPIENTS} people.` };
    if (ids.some(id => !contactIds.has(id))) return { error: 'You can only add your contacts (friends) to a broadcast list.' };
    return ids;
  };
  const fail = (res: Response, error: unknown, what: string) => {
    console.error(`[Broadcast] ${what} failed:`, (error as Error)?.message);
    res.status(503).json({ error: 'Something went wrong. Please try again.' });
  };

  /** My lists, newest change first, plus my contacts to pick from. */
  app.get('/api/broadcasts', async (req, res) => {
    const user = authed(req, res); if (!user) return;
    try {
      const contacts = contactsOf(user);
      const contactIds = new Set(contacts.map(item => item.id));
      const mine = (await lists().find({ ownerId: user.id }, { sort: { field: 'updatedAt', direction: -1 }, limit: MAX_LISTS }));
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        lists: mine.map(list => present(list, user.id, contactIds)),
        contacts: contacts.map(item => person(item.id, user.id)).sort((a, b) => a.name.localeCompare(b.name))
      });
    } catch (error) { fail(res, error, 'list'); }
  });

  app.post('/api/broadcasts', async (req, res) => {
    const user = authed(req, res); if (!user) return;
    try {
      const contactIds = new Set<string>(contactsOf(user).map(item => item.id));
      const recipients = checkRecipients(req.body?.recipients, contactIds);
      if ('error' in recipients) return res.status(400).json(recipients);
      if (await lists().count({ ownerId: user.id }) >= MAX_LISTS) return res.status(400).json({ error: `You can have up to ${MAX_LISTS} broadcast lists.` });
      const now = Date.now();
      const name = cleanName(req.body?.name) || `${recipients.length} recipient${recipients.length === 1 ? '' : 's'}`;
      const list: ListDoc = { id: `bl_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`, ownerId: user.id, name, recipients, createdAt: now, updatedAt: now };
      await lists().insert(list);
      res.status(201).json({ list: present(list, user.id, contactIds) });
    } catch (error) { fail(res, error, 'create'); }
  });

  /** Rename and / or change who is on the list. */
  app.patch('/api/broadcasts/:id', async (req, res) => {
    const user = authed(req, res); if (!user) return;
    try {
      const list = await ownList(req, res, user); if (!list) return;
      const contactIds = new Set<string>(contactsOf(user).map(item => item.id));
      const changes: Partial<ListDoc> = {};
      if ('name' in (req.body || {})) {
        const name = cleanName(req.body.name);
        if (!name) return res.status(400).json({ error: 'Give the list a name.' });
        changes.name = name;
      }
      if ('recipients' in (req.body || {})) {
        // People already on the list who stopped being contacts may stay (they are skipped when sending).
        const raw = Array.isArray(req.body.recipients) ? req.body.recipients as unknown[] : [];
        const kept: string[] = list.recipients.filter(id => raw.includes(id));
        const allowed = new Set<string>([...contactIds, ...kept]);
        const recipients = checkRecipients(raw, allowed);
        if ('error' in recipients) return res.status(400).json(recipients);
        changes.recipients = recipients;
      }
      const updated = await lists().update(list.id, { ...changes, updatedAt: Date.now() });
      res.json({ list: present(updated || { ...list, ...changes }, user.id, contactIds) });
    } catch (error) { fail(res, error, 'edit'); }
  });

  /** Delete the list. Messages already sent stay in each private chat. */
  app.delete('/api/broadcasts/:id', async (req, res) => {
    const user = authed(req, res); if (!user) return;
    try {
      const list = await ownList(req, res, user); if (!list) return;
      await lists().remove(list.id);
      for (const sent of await sends().find({ listId: list.id }, { limit: MAX_LOG * 2 })) await sends().remove(sent.id).catch(() => false);
      res.json({ deleted: true });
    } catch (error) { fail(res, error, 'delete'); }
  });

  /** Send one message (text, and / or one photo or video) to everyone on the list, each privately. */
  app.post('/api/broadcasts/:id/send', async (req, res) => {
    const user = authed(req, res); if (!user) return;
    try {
      const list = await ownList(req, res, user); if (!list) return;
      const clientId = String(req.body?.clientId || '');
      if (!CLIENT_ID.test(clientId)) return res.status(400).json({ error: 'Please try again.' });
      const text = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
      const attachments = Array.isArray(req.body?.attachments) ? req.body.attachments.slice(0, 1) : [];
      if (!text && !attachments.length) return res.status(400).json({ error: 'Type a message or add a photo or video.' });
      if (text.length > 2000) return res.status(400).json({ error: 'Message must be 2000 characters or fewer' });
      const logId = `bs_${crypto.createHash('sha256').update(`${user.id}:${list.id}:${clientId}`).digest('hex').slice(0, 24)}`;
      const already = await sends().get(logId).catch(() => null);
      const contactIds = new Set<string>(contactsOf(user).map(item => item.id));
      const deliveries: SentDoc['deliveries'] = [];
      const queue = [...list.recipients];
      const worker = async () => {
        for (let id = queue.shift(); id; id = queue.shift()) {
          const earlier = already?.deliveries.find(item => item.userId === id && item.messageId);
          if (earlier) { deliveries.push(earlier); continue; }
          if (!contactIds.has(id)) { deliveries.push({ userId: id, error: 'Not a contact any more' }); continue; }
          // Each person's message id comes from this send's clientId: a retry finds it instead of sending again.
          const personClientId = `${clientId}-${crypto.createHash('sha256').update(id).digest('hex').slice(0, 12)}`;
          const answer = await deps.sendDm(req, id, { text, ...(attachments.length ? { attachments } : {}), clientId: personClientId })
            .catch(() => ({ status: 503, json: { error: 'Could not send.' } }));
          const body = answer.json as { _id?: string; error?: string };
          deliveries.push(answer.status < 300 && body?._id ? { userId: id, messageId: body._id } : { userId: id, error: String(body?.error || 'Could not send.').slice(0, 160) });
        }
      };
      await Promise.all(Array.from({ length: Math.min(5, queue.length) }, worker));
      const order = new Map<string, number>(list.recipients.map((id, index) => [id, index] as [string, number]));
      deliveries.sort((a, b) => (order.get(a.userId) ?? 0) - (order.get(b.userId) ?? 0));
      const now = Date.now();
      const preview = (text || (String(attachments[0]?.mimeType || '').startsWith('video/') ? 'Video' : 'Photo')).slice(0, 200);
      if (already) await sends().update(logId, { deliveries, updatedAt: now });
      else await sends().insert({ id: logId, ownerId: user.id, listId: list.id, clientId, preview, deliveries, createdAt: now, updatedAt: now });
      await lists().update(list.id, { updatedAt: now });
      // Keep the history short.
      const old = await sends().find({ listId: list.id }, { sort: { field: 'createdAt', direction: -1 }, limit: MAX_LOG + 20 });
      for (const extra of old.slice(MAX_LOG)) await sends().remove(extra.id).catch(() => false);
      const sent = deliveries.filter(item => item.messageId).length;
      res.status(sent ? 200 : 400).json({
        sent, total: deliveries.length,
        skipped: deliveries.filter(item => !item.messageId).map(item => ({ ...person(item.userId, user.id), reason: item.error })),
        ...(sent ? {} : { error: 'Nobody on this list could get the message.' })
      });
    } catch (error) { fail(res, error, 'send'); }
  });

  /** What I sent to this list, newest last, with "sent to" and "read by" for each message. */
  app.get('/api/broadcasts/:id/messages', async (req, res) => {
    const user = authed(req, res); if (!user) return;
    try {
      const list = await ownList(req, res, user); if (!list) return;
      const rows = await sends().find({ listId: list.id }, { sort: { field: 'createdAt', direction: -1 }, limit: 30 });
      const items = [];
      for (const row of rows.reverse()) {
        const people = [];
        for (const item of row.deliveries) {
          const state = item.messageId ? await deps.readFor(user.id, item.messageId).catch(() => ({ saved: false, read: false })) : { saved: false, read: false };
          people.push({ ...person(item.userId, user.id), sent: Boolean(item.messageId) && state.saved, read: state.read, ...(item.error ? { reason: item.error } : {}) });
        }
        items.push({ id: row.id, preview: row.preview, createdAt: row.createdAt, total: people.length, sent: people.filter(p => p.sent).length, read: people.filter(p => p.read).length, people });
      }
      res.setHeader('Cache-Control', 'no-store');
      res.json({ items });
    } catch (error) { fail(res, error, 'history'); }
  });
}
