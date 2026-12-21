/**
 * Echat Chat: "Media, links and docs" of one chat (private or group).
 *
 * Nothing new is stored: every item is read from the chat's own messages, with the same rules as the chat
 * itself (only people in the chat; nothing they deleted for themselves, cleared, or from before they joined
 * a group; nothing deleted for everyone; never view-once photos).
 *
 * - Media: photos and videos (uploaded files, and camera photos kept inside the message).
 * - Links: web addresses written in messages, and event meeting links.
 * - Docs: every other file (PDF, Word, Excel, PowerPoint, text, ZIP, audio files…).
 *
 * Camera photos kept inside a message (no web address) are served by /api/chat-media/inline/:id, which
 * checks the same membership first, so they never get a public link.
 */
import type { Express, Request, Response } from 'express';
import type { User } from './types.js';

export type ChatRef = { kind: 'dm' | 'group'; id: string };
export interface MediaSourceMessage {
  _id: string;
  senderId: string;
  text?: string;
  mediaUrl?: string;
  mediaType?: string;
  attachments?: { url: string; name: string; mimeType: string; size: number; caption?: string; duration?: number; width?: number; height?: number }[];
  createdAt: number;
  viewOnce?: string;
  deletedForEveryone?: boolean;
  system?: unknown;
  event?: { link?: string; title?: string; cancelledAt?: number } | unknown;
}
export type LibraryType = 'media' | 'links' | 'docs';
export interface LibraryItem {
  id: string;
  messageId: string;
  kind: 'image' | 'video' | 'doc' | 'link';
  url: string;
  name?: string;
  mimeType?: string;
  size?: number;
  caption?: string;
  duration?: number;
  width?: number;
  height?: number;
  domain?: string;
  /** Kept inside the message: open it through the private inline route. */
  inline?: boolean;
  senderId: string;
  senderName: string;
  createdAt: number;
}

export interface ChatMediaDeps {
  getAuthUser(req: Request): User | null | undefined;
  /** Newest first: messages older than `before` (0 = newest) this person may see. null = not their chat. */
  page(viewerId: string, chat: ChatRef, before: number, limit: number): Promise<{ messages: MediaSourceMessage[]; hasMore: boolean } | null>;
  /** One message, only if this person may see it. */
  findVisible(viewerId: string, messageId: string): Promise<MediaSourceMessage | null>;
  nameOf(userId: string): string;
}

const DOC_NAMES: Record<string, string> = {
  pdf: 'application/pdf', doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  txt: 'text/plain', csv: 'text/csv', zip: 'application/zip', rtf: 'application/rtf'
};
const LINK = /\b(?:https?:\/\/|www\.)[^\s<>"'`]+/gi;
const SPECIAL_TEXT = /^(\[(VOICE|AUDIO|IMAGE|VIDEO|FILE|CALL|SIGNAL|LISTING|OFFER|OFFER_STATUS|PAYMENT)\]|data:|__echat_missed_call__)/;
const INLINE_TYPES = /^(image\/(jpeg|png|webp|gif)|video\/(mp4|webm))$/i;

const nameFromUrl = (url: string) => {
  try { return decodeURIComponent(url.split(/[?#]/)[0].split('/').pop() || 'file'); } catch { return 'file'; }
};
const kindOf = (mime: string): 'image' | 'video' | 'audio' | 'file' => (mime.startsWith('image/') ? 'image' : mime.startsWith('video/') ? 'video' : mime.startsWith('audio/') ? 'audio' : 'file');

/** Every web address written in a message (end punctuation trimmed), at most 10 per message. */
export function linksIn(text: string): string[] {
  if (!text || SPECIAL_TEXT.test(text)) return [];
  const out: string[] = [];
  for (const raw of text.match(LINK) || []) {
    let value = raw.replace(/[.,;:!?)\]}>'"]+$/, '');
    if (/^www\./i.test(value)) value = `https://${value}`;
    try {
      const url = new URL(value);
      if ((url.protocol === 'https:' || url.protocol === 'http:') && url.hostname.includes('.') && !out.includes(url.href)) out.push(url.href);
    } catch { /* not a web address */ }
    if (out.length >= 10) break;
  }
  return out;
}

/** The library items one message holds, of one type. */
export function itemsOf(message: MediaSourceMessage, type: LibraryType, senderName: string): LibraryItem[] {
  if (message.deletedForEveryone || message.viewOnce || message.system) return [];
  const base = { messageId: message._id, senderId: message.senderId, senderName, createdAt: Number(message.createdAt) };
  const out: LibraryItem[] = [];
  const text = String(message.text || '');
  if (type === 'links') {
    const event = message.event as { link?: string; title?: string } | undefined;
    const found = linksIn(text);
    if (event?.link && !found.includes(event.link)) found.push(event.link);
    found.forEach((url, index) => {
      let domain = '';
      try { domain = new URL(url).hostname.replace(/^www\./, ''); } catch { /* checked above */ }
      out.push({ ...base, id: `${message._id}-link-${index}`, kind: 'link', url, domain, ...(event?.link === url && event.title ? { caption: event.title } : {}) });
    });
    return out;
  }
  const wantMedia = type === 'media';
  if (message.mediaUrl) {
    const media = message.mediaType === 'image' || message.mediaType === 'video' ? message.mediaType : message.mediaType === 'audio' ? 'audio' : 'file';
    const inline = message.mediaUrl.startsWith('data:');
    const mime = inline ? (message.mediaUrl.match(/^data:([^;,]+)/i)?.[1] || '') : '';
    if (wantMedia && (media === 'image' || media === 'video') && (!inline || INLINE_TYPES.test(mime))) {
      out.push({ ...base, id: `${message._id}-media`, kind: media, url: inline ? '' : message.mediaUrl, ...(inline ? { inline: true } : {}), name: inline ? `${media}` : nameFromUrl(message.mediaUrl) });
    } else if (!wantMedia && media === 'file' && !inline) {
      out.push({ ...base, id: `${message._id}-media`, kind: 'doc', url: message.mediaUrl, name: nameFromUrl(message.mediaUrl), mimeType: 'application/octet-stream' });
    }
  }
  (message.attachments || []).forEach((file, index) => {
    const kind = kindOf(String(file.mimeType || '').toLowerCase());
    const extras = { ...(file.caption ? { caption: file.caption } : {}), ...(file.duration ? { duration: file.duration } : {}), ...(file.width ? { width: file.width } : {}), ...(file.height ? { height: file.height } : {}) };
    if (wantMedia && (kind === 'image' || kind === 'video')) out.push({ ...base, id: `${message._id}-attachment-${index}`, kind, url: file.url, name: file.name, mimeType: file.mimeType, size: file.size, ...extras });
    if (!wantMedia && (kind === 'file' || kind === 'audio')) {
      const ext = String(file.name || '').toLowerCase().split('.').pop() || '';
      const mimeType = file.mimeType === 'application/octet-stream' && DOC_NAMES[ext] ? DOC_NAMES[ext] : file.mimeType;
      out.push({ ...base, id: `${message._id}-attachment-${index}`, kind: 'doc', url: file.url, name: file.name, mimeType, size: file.size, ...extras });
    }
  });
  if (text.startsWith('[IMAGE]') && wantMedia) {
    const url = text.slice(7);
    const inline = url.startsWith('data:');
    if (inline ? INLINE_TYPES.test(url.match(/^data:([^;,]+)/i)?.[1] || '') : /^https:\/\//i.test(url)) {
      out.push({ ...base, id: `${message._id}-legacy-image`, kind: 'image', url: inline ? '' : url, ...(inline ? { inline: true } : {}), name: inline ? 'Camera photo' : nameFromUrl(url) });
    }
  } else if (text.startsWith('[FILE]') && !wantMedia) {
    const body = text.slice(6);
    const split = body.indexOf('|');
    const url = split > 0 ? body.slice(split + 1) : '';
    if (/^https:\/\//i.test(url)) out.push({ ...base, id: `${message._id}-legacy-file`, kind: 'doc', url, name: body.slice(0, split), mimeType: 'application/octet-stream' });
  }
  return out;
}

const SCAN_PAGE = 200;
/** Stop scanning after this many messages for one request (a very long chat answers in parts). */
const SCAN_MAX = 4000;

export function registerChatMediaRoutes(app: Express, deps: ChatMediaDeps) {
  const authed = (req: Request, res: Response): User | null => {
    const user = deps.getAuthUser(req);
    if (!user) { res.status(401).json({ error: 'Please log in again.' }); return null; }
    return user;
  };
  const names = (cache: Map<string, string>, id: string) => {
    if (!cache.has(id)) cache.set(id, deps.nameOf(id));
    return cache.get(id)!;
  };

  /**
   * GET /api/chat-media?chat=dm:<personId>|group:<groupId>&type=media|links|docs&before=<time>&limit=<n>
   * Newest first, in pages: { items, nextBefore } (nextBefore null = nothing older).
   */
  app.get('/api/chat-media', async (req, res) => {
    const user = authed(req, res); if (!user) return;
    const [kind, ...rest] = String(req.query.chat || '').split(':');
    const id = rest.join(':');
    if ((kind !== 'dm' && kind !== 'group') || !/^[\w-]{1,128}$/.test(id)) return res.status(400).json({ error: 'Choose a chat.' });
    const type = String(req.query.type || 'media') as LibraryType;
    if (!['media', 'links', 'docs'].includes(type)) return res.status(400).json({ error: 'Choose Media, Links or Docs.' });
    const limit = Math.min(120, Math.max(1, Math.floor(Number(req.query.limit) || 60)));
    let before = Math.max(0, Number(req.query.before) || 0);
    try {
      const items: LibraryItem[] = [];
      const cache = new Map<string, string>();
      let scanned = 0;
      let more = true;
      while (items.length < limit && scanned < SCAN_MAX && more) {
        const page = await deps.page(user.id, { kind, id }, before, SCAN_PAGE);
        if (!page) return res.status(404).json({ error: 'Chat not found' });
        for (const message of page.messages) {
          items.push(...itemsOf(message, type, names(cache, message.senderId)));
          before = Number(message.createdAt);
          scanned += 1;
          if (items.length >= limit) break;
        }
        more = page.hasMore || (items.length >= limit && page.messages.length > 0);
        if (!page.messages.length) more = false;
      }
      res.setHeader('Cache-Control', 'no-store');
      res.json({ items, nextBefore: more ? before : null });
    } catch (error) {
      console.error('[ChatMedia] list failed:', (error as Error).message);
      res.status(503).json({ error: 'Could not load this chat\'s media. Please try again.' });
    }
  });

  /**
   * GET /api/chat-media/summary?chat=… → how many photos/videos, links and documents the chat has, and
   * the newest few photos / videos (for Contact info and Group info). A very long chat stops counting
   * after 4,000 messages ("capped": the app shows "4,000+").
   */
  app.get('/api/chat-media/summary', async (req, res) => {
    const user = authed(req, res); if (!user) return;
    const [kind, ...rest] = String(req.query.chat || '').split(':');
    const id = rest.join(':');
    if ((kind !== 'dm' && kind !== 'group') || !/^[\w-]{1,128}$/.test(id)) return res.status(400).json({ error: 'Choose a chat.' });
    try {
      const counts = { media: 0, links: 0, docs: 0 };
      const recent: LibraryItem[] = [];
      const cache = new Map<string, string>();
      let before = 0, scanned = 0, more = true;
      while (more && scanned < SCAN_MAX) {
        const page = await deps.page(user.id, { kind, id }, before, SCAN_PAGE);
        if (!page) return res.status(404).json({ error: 'Chat not found' });
        for (const message of page.messages) {
          const media = itemsOf(message, 'media', recent.length < 6 ? names(cache, message.senderId) : '');
          counts.media += media.length;
          counts.links += itemsOf(message, 'links', '').length;
          counts.docs += itemsOf(message, 'docs', '').length;
          for (const item of media) if (recent.length < 6) recent.push(item);
          before = Number(message.createdAt);
          scanned += 1;
        }
        more = page.hasMore && page.messages.length > 0;
      }
      res.setHeader('Cache-Control', 'no-store');
      res.json({ counts, recent, capped: more });
    } catch (error) {
      console.error('[ChatMedia] summary failed:', (error as Error).message);
      res.status(503).json({ error: 'Could not load this chat\'s media. Please try again.' });
    }
  });

  /** A camera photo / clip kept inside a message: only for people who can see that message. */
  app.get('/api/chat-media/inline/:messageId', async (req, res) => {
    const user = authed(req, res); if (!user) return;
    const messageId = String(req.params.messageId || '');
    if (!/^[\w-]{1,80}$/.test(messageId)) return res.status(404).json({ error: 'Not found' });
    try {
      const message = await deps.findVisible(user.id, messageId);
      if (!message || message.deletedForEveryone || message.viewOnce) return res.status(404).json({ error: 'Not found' });
      const text = String(message.text || '');
      const data = message.mediaUrl?.startsWith('data:') ? message.mediaUrl : text.startsWith('[IMAGE]data:') ? text.slice(7) : '';
      const match = /^data:([^;,]+);base64,([A-Za-z0-9+/=\s]+)$/i.exec(data);
      if (!match || !INLINE_TYPES.test(match[1])) return res.status(404).json({ error: 'Not found' });
      const bytes = Buffer.from(match[2], 'base64');
      res.setHeader('Content-Type', match[1].toLowerCase());
      res.setHeader('Content-Length', String(bytes.length));
      res.setHeader('Cache-Control', 'private, max-age=86400');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Disposition', 'inline');
      res.end(bytes);
    } catch (error) {
      console.error('[ChatMedia] inline failed:', (error as Error).message);
      res.status(503).json({ error: 'Could not open this photo.' });
    }
  });
}
