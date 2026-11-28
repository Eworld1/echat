import type { DirectConversation, DirectMessage } from './api';
import type { User } from '../types';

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
/** Inline base64 (old voice notes / photos) would fill storage: keep a short placeholder instead. */
const slim = (message: DirectMessage): DirectMessage => (message.text && message.text.length > MAX_TEXT
  ? { ...message, text: /^\[VOICE\]|^\[AUDIO\]/.test(message.text) ? '[VOICE]' : '[FILE]' }
  : message);

export const readCachedConversations = (userId: string) => read<DirectConversation[]>(key(userId, 'list')) || [];
export const saveCachedConversations = (userId: string, rows: DirectConversation[]) =>
  write(key(userId, 'list'), rows.slice(0, MAX_CHATS).map(row => ({ ...row, lastMessage: slim(row.lastMessage) })));

export const readCachedMessages = (userId: string, partnerId: string) => read<DirectMessage[]>(key(userId, `chat_${partnerId}`)) || [];
export const saveCachedMessages = (userId: string, partnerId: string, rows: DirectMessage[]) =>
  write(key(userId, `chat_${partnerId}`), rows.slice(-MAX_MESSAGES).map(slim));

/** Who was last signed in to Messenger on this phone (for "Continue as …" and the offline screen). */
export type CachedProfile = Pick<User, 'id' | 'name' | 'avatar'>;
const PROFILE_KEY = 'echat_messenger_profile';
export const readCachedProfile = () => read<CachedProfile>(PROFILE_KEY);
export const saveCachedProfile = (user: CachedProfile) => write(PROFILE_KEY, { id: user.id, name: user.name, avatar: user.avatar });
