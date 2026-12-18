import type { DirectConversation, DirectMessage, GroupConversation } from './api';
import type { User } from '../types';
import { clearInlineMedia, keepInlineMedia } from './inlineMediaStore';
import { cacheDelete, cacheEntries, cachePut, clearAccount } from './offlineDb';

/**
 * Last chats saved on this phone, so eChat Messages and Echat Chat open with old chats when offline.
 * Kept in IndexedDB (services/offlineDb), per account, and wiped at logout (clearChatCacheFor).
 * Reads are instant: everything is loaded into memory once at start (hydrateChatCache) and writes go to
 * memory first, then to IndexedDB. Small on purpose: 40 chats, the last 40 messages each, and no inline
 * voice/photo data (only text and links).
 */
const MAX_CHATS = 40;
const MAX_MESSAGES = 40;
const MAX_TEXT = 4000;
const key = (userId: string, part: string) => `${userId}:${part}`;
/** Before IndexedDB the cache lived in localStorage under these names; moved over once, then removed. */
const LEGACY = /^echat_chat_cache_([^_]+)_(.+)$/;

const memory = new Map<string, unknown>();
let hydrated: Promise<void> | null = null;

/** Load the saved chats into memory (call once before the first screen; safe to call again). */
export function hydrateChatCache(): Promise<void> {
  if (hydrated) return hydrated;
  hydrated = (async () => {
    for (const [name, value] of await cacheEntries()) if (!memory.has(name)) memory.set(name, value);
    try {
      for (const name of Object.keys(localStorage)) {
        const match = LEGACY.exec(name);
        if (!match) continue;
        const target = key(match[1], match[2]);
        if (!memory.has(target)) {
          try { const value = JSON.parse(localStorage.getItem(name) || 'null'); if (value) { memory.set(target, value); await cachePut(target, value); } } catch { /* damaged: dropped */ }
        }
        localStorage.removeItem(name);
      }
    } catch { /* storage blocked */ }
  })();
  return hydrated;
}

/** A saved list, or [] when nothing (or something damaged) is saved under that name. */
const readList = <T,>(name: string): T[] => {
  const value = memory.get(name);
  return Array.isArray(value) ? (value as unknown[]).filter(row => row && typeof row === 'object') as T[] : [];
};
const pending = new Map<string, number>();
const write = (name: string, value: unknown) => {
  memory.set(name, value);
  // Many quick changes (messages arriving) are saved once, a moment later.
  window.clearTimeout(pending.get(name));
  pending.set(name, window.setTimeout(() => { pending.delete(name); void cachePut(name, memory.get(name)); }, 400));
};

/** Logout / account removed: this account's saved chats, queued messages and saved voice/photo data leave the phone. */
export async function clearChatCacheFor(userId: string): Promise<void> {
  if (!userId) return;
  for (const name of [...memory.keys()]) if (name.startsWith(`${userId}:`)) { memory.delete(name); window.clearTimeout(pending.get(name)); pending.delete(name); }
  try { for (const name of Object.keys(localStorage)) if (name.startsWith(`echat_chat_cache_${userId}_`)) localStorage.removeItem(name); } catch { /* ignore */ }
  await Promise.all([clearAccount(userId), clearInlineMedia()]);
}

/** Settings > Storage: the chats saved on this phone for this account, with their size (bytes). */
export function savedChatSizes(userId: string): { partnerId: string; messages: number; bytes: number }[] {
  const prefix = key(userId, 'chat_');
  return [...memory.entries()].filter(([name]) => name.startsWith(prefix)).map(([name, value]) => ({
    partnerId: name.slice(prefix.length),
    messages: Array.isArray(value) ? value.length : 0,
    bytes: JSON.stringify(value ?? null).length
  })).filter(item => item.messages > 0);
}

/** Settings > Storage > Clear: remove the saved messages of these chats from this phone (the chats stay on the account). */
export async function clearSavedChats(userId: string, partnerIds: string[]): Promise<void> {
  const names = partnerIds.map(id => key(userId, `chat_${id}`));
  for (const name of names) { memory.delete(name); window.clearTimeout(pending.get(name)); pending.delete(name); }
  await cacheDelete(names);
}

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

export const readCachedConversations = (userId: string) => readList<DirectConversation>(key(userId, 'list')).filter(row => row.user && row.lastMessage && !isStoryReactionMessage(row.lastMessage));
export const saveCachedConversations = (userId: string, rows: DirectConversation[]) =>
  write(key(userId, 'list'), rows.slice(0, MAX_CHATS).map(row => ({ ...row, lastMessage: slim(row.lastMessage) })));

export const readCachedMessages = (userId: string, partnerId: string) => withoutStoryReactions(readList<DirectMessage>(key(userId, `chat_${partnerId}`)).filter(row => typeof row._id === 'string'));
export const saveCachedMessages = (userId: string, partnerId: string, rows: DirectMessage[]) =>
  write(key(userId, `chat_${partnerId}`), rows.slice(-MAX_MESSAGES).map(slim));

/** My group chats (Echat Chat groups), for the list when offline. */
export const readCachedGroups = (userId: string) => readList<GroupConversation>(key(userId, 'groups')).filter(row => row.group && typeof row.group.id === 'string');
export const saveCachedGroups = (userId: string, rows: GroupConversation[]) =>
  write(key(userId, 'groups'), rows.slice(0, MAX_CHATS).map(row => ({ ...row, lastMessage: row.lastMessage ? slim(row.lastMessage) as GroupConversation['lastMessage'] : null })));

/** Who was last signed in to Messenger on this phone (for "Continue as …" and the offline screen). */
export type CachedProfile = Pick<User, 'id' | 'name' | 'avatar'>;
const PROFILE_KEY = 'echat_messenger_profile';
export const readCachedProfile = (): CachedProfile | null => {
  try { const raw = localStorage.getItem(PROFILE_KEY); return raw ? JSON.parse(raw) as CachedProfile : null; } catch { return null; }
};
export const saveCachedProfile = (user: CachedProfile) => {
  try { localStorage.setItem(PROFILE_KEY, JSON.stringify({ id: user.id, name: user.name, avatar: user.avatar })); } catch { /* storage full or blocked */ }
};
