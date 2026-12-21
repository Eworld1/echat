/**
 * Echat Chat: starred messages. Private to each person (nobody else knows what you starred), per chat.
 *
 * Only a small pointer is saved ({ who, which chat, which message, when }); the message itself stays in
 * the chat. Starring needs the person to be able to see the message right now, and the list only ever
 * shows messages they can still see (deleted / cleared / left-group ones drop out, and their stars are removed).
 */
import type { Express, Request, Response } from 'express';
import { createStoreFactory, type LearnDoc, type StorageInfo } from './learning/store.js';
import type { User } from './types.js';

export interface StarMessage { _id: string; senderId: string; createdAt: number; deletedForEveryone?: boolean; groupId?: string; receiverId?: string; viewOnce?: string }
export interface ChatStarDeps {
  getAuthUser(req: Request): User | null | undefined;
  storage(): StorageInfo;
  /** The message, only if this person may see it now. */
  findVisible(viewerId: string, messageId: string): Promise<StarMessage | null>;
  /** The message as this person receives it in the chat. */
  present(viewerId: string, message: StarMessage): unknown;
  /** The chat's name and photo as this person sees it (all-chats list). */
  chatInfo(viewerId: string, chat: string): { name: string; avatar: string } | null;
}
interface StarDoc extends LearnDoc { uid: string; chat: string; messageId: string; starredAt: number }
const starStore = createStoreFactory({ chatStars: [{ key: { uid: 1, chat: 1 } }, { key: { uid: 1, starredAt: -1 } }] }, 'echat_', 'chatstars');
const PAGE = 40;
const MAX_PER_CHAT = 500;

/** "dm:<other person>" or "group:<group id>", as this person sees the chat. */
export function chatKeyOf(viewerId: string, message: StarMessage): string {
  if (message.groupId) return `group:${message.groupId}`;
  return `dm:${message.senderId === viewerId ? message.receiverId : message.senderId}`;
}

export function registerChatStarRoutes(app: Express, deps: ChatStarDeps) {
  const stars = () => starStore(deps.storage()).collection<StarDoc>('chatStars');
  const authed = (req: Request, res: Response): User | null => {
    const user = deps.getAuthUser(req);
    if (!user) { res.status(401).json({ error: 'Please log in again.' }); return null; }
    return user;
  };
  const chatParam = (value: unknown) => { const text = String(value || ''); return /^(dm|group):[\w-]{1,128}$/.test(text) ? text : ''; };

  /** Star (on: true) or unstar a message. */
  app.put('/api/chat-stars/:messageId', async (req, res) => {
    const user = authed(req, res); if (!user) return;
    const messageId = String(req.params.messageId || '');
    if (!/^[\w-]{1,80}$/.test(messageId)) return res.status(404).json({ error: 'Message not found' });
    const on = req.body?.on !== false;
    const id = `${user.id}_${messageId}`;
    try {
      if (!on) { await stars().remove(id); return res.json({ starred: false }); }
      const message = await deps.findVisible(user.id, messageId);
      if (!message || message.deletedForEveryone || message.viewOnce) return res.status(404).json({ error: 'Message not found' });
      const chat = chatKeyOf(user.id, message);
      if (await stars().get(id)) return res.json({ starred: true, chat });
      if (await stars().count({ uid: user.id, chat }) >= MAX_PER_CHAT) return res.status(400).json({ error: `You can star up to ${MAX_PER_CHAT} messages in one chat.` });
      const now = Date.now();
      await stars().insert({ id, uid: user.id, chat, messageId, starredAt: now, createdAt: now, updatedAt: now });
      res.json({ starred: true, chat });
    } catch (error) {
      console.error('[Stars] save failed:', (error as Error).message);
      res.status(503).json({ error: 'Could not save. Please try again.' });
    }
  });

  /** My starred messages in one chat, newest star first, with the messages as I see them. */
  app.get('/api/chat-stars', async (req, res) => {
    const user = authed(req, res); if (!user) return;
    const chat = chatParam(req.query.chat);
    // No chat named: every starred message of mine (Updates / Chats menu > Starred), newest first, in pages.
    if (!chat && req.query.all === '1') {
      const before = Number(req.query.before) || 0;
      try {
        const rows = await stars().find({ uid: user.id }, { sort: { field: 'starredAt', direction: -1 }, limit: PAGE + 1, ...(before > 0 ? { range: { field: 'starredAt', lt: before } } : {}) });
        const more = rows.length > PAGE;
        const items: { messageId: string; starredAt: number; chat: string; chatName: string; chatAvatar: string; message: unknown }[] = [];
        for (const row of rows.slice(0, PAGE)) {
          const message = await deps.findVisible(user.id, row.messageId).catch(() => null);
          if (!message || message.deletedForEveryone || message.viewOnce) { void stars().remove(row.id).catch(() => false); continue; }
          const key = chatKeyOf(user.id, message);
          const info = deps.chatInfo(user.id, key);
          if (!info) continue;
          items.push({ messageId: row.messageId, starredAt: row.starredAt, chat: key, chatName: info.name, chatAvatar: info.avatar, message: deps.present(user.id, message) });
        }
        res.setHeader('Cache-Control', 'no-store');
        return res.json({ items, next: more ? rows[PAGE - 1].starredAt : 0 });
      } catch (error) {
        console.error('[Stars] list failed:', (error as Error).message);
        return res.status(503).json({ error: 'Could not load starred messages. Please try again.' });
      }
    }
    if (!chat) return res.status(400).json({ error: 'Choose a chat.' });
    try {
      const rows = await stars().find({ uid: user.id, chat }, { sort: { field: 'starredAt', direction: -1 }, limit: MAX_PER_CHAT });
      const items: { messageId: string; starredAt: number; message: unknown }[] = [];
      for (const row of rows) {
        const message = await deps.findVisible(user.id, row.messageId).catch(() => null);
        // Gone for me (deleted, cleared, view once…): the star goes too.
        if (!message || message.deletedForEveryone || message.viewOnce || chatKeyOf(user.id, message) !== chat) { void stars().remove(row.id).catch(() => false); continue; }
        items.push({ messageId: row.messageId, starredAt: row.starredAt, message: deps.present(user.id, message) });
      }
      res.setHeader('Cache-Control', 'no-store');
      res.json({ items });
    } catch (error) {
      console.error('[Stars] list failed:', (error as Error).message);
      res.status(503).json({ error: 'Could not load starred messages. Please try again.' });
    }
  });
}
