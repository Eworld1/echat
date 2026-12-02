import type { DirectConversation, DirectMessage } from './api';
import type { User } from '../types';
import { keepInlineMedia } from './inlineMediaStore';

/**
 * Last chats saved on this phone (localStorage), so Messenger opens with old chats when offline.
 * Shared by eChat Messages and eChat Messenger (same site, same storage). Small on purpose:
 * 40 chats, the last 40 messages each, and no inline voice/photo data (only text and links).
 */
const MAX_CHATS = 40;
const MAX_MESSAGES = 40;
const MAX_TEXT = 4000;
const key = (userId: string, part: string) => `echat_chat_cache_${userId}_${part}`;

const read = <T,>(name: string): T | null => {
  try { const raw = localStorage.getItem(name); return raw ? JSON.parse(raw) as T : null; } catch { return null; }
};
const write = (name: string, value: unknown) => {
  try { localStorage.setItem(name, JSON.stringify(value)); } catch { /* storage full or blocked: cache is optional */ }
};
/**
 * Inline base64 voice notes / photos would fill localStorage: the quick cache keeps a short placeholder
 * ("[VOICE]" / "[IMAGE]") and the real data goes to IndexedDB (services/inlineMediaStore), so after a
 * refresh they still play / show at once.
 */
const slim = (message: DirectMessage): DirectMessage => {
  if (!message.text || message.text.length <= MAX_TEXT) return message;
  const kind = /^\[(VOICE|AUDIO)\]/.test(message.text) ? '[VOICE]' : /^\[IMAGE\]/.test(message.text) ? '[IMAGE]' : '[FILE]';
  if (kind !== '[FILE]' && message._id) keepInlineMedia(message._id, message.text);
  return { ...message, text: kind };
};

/**
 * Story likes, reactions and replies stay on the Story. Older app versions sent them to chat as text
 * ("Replying to your story: …", "Reacted ❤️ to your story"); those are never shown in chat.
 */
const STORY_REACTION_TEXT = /^\s*(Replying to your story\b|Reacted \S{1,16} to your story\s*$|❤️ Loved your story!\s*$|🔥 reacted to your Moment:|Answered "[^"\n]{0,200}": )/u;
export const isStoryReactionMessage = (message: Pick<DirectMessage, '_id' | 'text'> | null | undefined) =>
  Boolean(message && String(message._id || '').startsWith('msg_') && typeof message.text === 'string' && STORY_REACTION_TEXT.test(message.text));
export const withoutStoryReactions = (rows: DirectMessage[]) => rows.filter(message => !isStoryReactionMessage(message));

export const readCachedConversations = (userId: string) => (read<DirectConversation[]>(key(userId, 'list')) || []).filter(row => !isStoryReactionMessage(row.lastMessage));
export const saveCachedConversations = (userId: string, rows: DirectConversation[]) =>
  write(key(userId, 'list'), rows.slice(0, MAX_CHATS).map(row => ({ ...row, lastMessage: slim(row.lastMessage) })));

export const readCachedMessages = (userId: string, partnerId: string) => withoutStoryReactions(read<DirectMessage[]>(key(userId, `chat_${partnerId}`)) || []);
export const saveCachedMessages = (userId: string, partnerId: string, rows: DirectMessage[]) =>
  write(key(userId, `chat_${partnerId}`), rows.slice(-MAX_MESSAGES).map(slim));

/** Who was last signed in to Messenger on this phone (for "Continue as …" and the offline screen). */
export type CachedProfile = Pick<User, 'id' | 'name' | 'avatar'>;
const PROFILE_KEY = 'echat_messenger_profile';
export const readCachedProfile = () => read<CachedProfile>(PROFILE_KEY);
export const saveCachedProfile = (user: CachedProfile) => write(PROFILE_KEY, { id: user.id, name: user.name, avatar: user.avatar });
