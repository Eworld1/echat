/**
 * Echat Chat > Updates: Status privacy (saved on the account), the audience of a new status (worked out by
 * the server), reshare / forward a status, share a feed post to a status or EWorld story, and the all-chats
 * Starred and Events lists.
 */
import { apiUrl } from './apiBase';
import { privateHeaders, readResponse, type DirectMessage, type GroupMessage } from './api';
import type { ChatEvent } from './chatCards';

async function call<T>(path: string, method: 'GET' | 'POST' | 'PUT', body: Record<string, unknown> | undefined, fallback: string, signal?: AbortSignal): Promise<T> {
  const res = await fetch(apiUrl(path), { method, headers: await privateHeaders(), cache: 'no-store', signal: signal || AbortSignal.timeout(20_000), ...(body ? { body: JSON.stringify(body) } : {}) });
  return readResponse<T>(res, fallback);
}

export type StatusAudience = 'contacts' | 'except' | 'only';
export interface StatusContact { id: string; name: string; avatar: string }
export interface StatusPrivacy {
  audience: StatusAudience;
  except: string[];
  only: string[];
  closeFriends: string[];
  allowSharing: boolean;
  toEworld: boolean;
  /** Security & Privacy > Status is Only Me (nobody sees new statuses). */
  onlyMe: boolean;
}

export const loadStatusPrivacy = (signal?: AbortSignal) =>
  call<StatusPrivacy & { contacts: StatusContact[] }>('/api/status-privacy', 'GET', undefined, 'Could not load your status privacy. Please try again.', signal);
export const saveStatusPrivacy = (patch: Partial<Omit<StatusPrivacy, 'onlyMe'>>) =>
  call<StatusPrivacy>('/api/status-privacy', 'PUT', patch, 'Could not save. Please try again.');

/** Where the status is being made: Echat Chat (Updates) or the EWorld stories row. */
export type StatusSurface = 'chat' | 'eworld';
export interface NewStatusAudience {
  /** Firestore ids of everyone who may see it (me first). */
  viewers: string[];
  audience: 'contacts' | 'except' | 'only' | 'close_friends' | 'only_me';
  closeFriends: boolean;
  allowSharing: boolean;
  placements: ('chat' | 'eworld')[] | null;
}
/** Asked right before saving a new status, so the newest privacy choices always apply. */
export const loadNewStatusAudience = (surface: StatusSurface, closeFriends: boolean) =>
  call<NewStatusAudience>(`/api/status-audience?surface=${surface}${closeFriends ? '&closeFriends=1' : ''}`, 'GET', undefined, 'Could not check your status privacy. Please try again.');
/** The fields saved on a new Firestore status. */
export const statusFields = (audience: NewStatusAudience) => ({
  allowedViewers: audience.viewers,
  statusAudience: audience.audience,
  closeFriends: audience.closeFriends,
  allowSharing: audience.allowSharing,
  ...(audience.placements ? { placements: audience.placements } : {})
});

/** A one-time name for one share, kept while retrying, so a retry never makes a second status / message. */
export const newRequestId = () => `r${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;

export type StatusSource = 'firestore' | 'server';
/** The server's answer to a new status: where it lives, and the status itself (shown at once). */
export interface NewStatusResult { source: StatusSource; id: string; story?: Record<string, unknown> }
/** A status I just made through the server: the stories rows add it now instead of waiting for Firestore. */
export const STORY_ADDED_EVENT = 'echat:story-added';
/** Kept on this device until Firestore delivers it (a reload on a slow phone still shows it). */
export const RECENT_SHARES_KEY = 'echat_recent_shares_v1';
export function recentShares(): NewStatusResult[] {
  try {
    const list = JSON.parse(localStorage.getItem(RECENT_SHARES_KEY) || '[]') as NewStatusResult[];
    return Array.isArray(list) ? list.filter(item => item?.story && Number(item.story.expiresAt) > Date.now()) : [];
  } catch { return []; }
}
const announce = (result: NewStatusResult) => {
  if (result?.id && result.story) {
    if (result.source === 'firestore') {
      try { localStorage.setItem(RECENT_SHARES_KEY, JSON.stringify([...recentShares().filter(item => item.id !== result.id), result].slice(-20))); } catch { /* storage full */ }
    }
    window.dispatchEvent(new CustomEvent(STORY_ADDED_EVENT, { detail: result }));
  }
  return result;
};
/** Sharing can be slow on a weak connection: wait longer than other calls (the request id makes a retry safe). */
const SHARE_WAIT_MS = 45_000;
export const reshareStatus = (source: StatusSource, id: string, requestId: string) =>
  call<NewStatusResult>('/api/statuses/reshare', 'POST', { source, id, requestId }, 'Could not reshare. Please try again.', AbortSignal.timeout(SHARE_WAIT_MS)).then(announce);
export interface ForwardTarget { kind: 'dm' | 'group'; id: string; name: string; avatar?: string }
export const forwardStatus = (source: StatusSource, id: string, to: ForwardTarget[], requestId: string) =>
  call<{ sent: number; results: { kind: string; id: string; ok: boolean; error?: string }[] }>('/api/statuses/forward', 'POST', { source, id, requestId, to: to.map(item => ({ kind: item.kind, id: item.id })) }, 'Could not forward. Please try again.');
export const sharePostToStatus = (postId: string, target: 'chat' | 'eworld', caption: string, requestId: string) =>
  call<NewStatusResult>('/api/statuses/share-post', 'POST', { postId, target, caption, requestId }, 'Could not share. Please try again.', AbortSignal.timeout(SHARE_WAIT_MS)).then(announce);

// ---------- All starred messages / all events (Updates menu) ----------
export interface AllStarredItem { messageId: string; starredAt: number; chat: string; chatName: string; chatAvatar: string; message: DirectMessage | GroupMessage }
export const loadAllStarred = (before = 0, signal?: AbortSignal) =>
  call<{ items: AllStarredItem[]; next: number }>(`/api/chat-stars?all=1${before ? `&before=${before}` : ''}`, 'GET', undefined, 'Could not load starred messages. Please try again.', signal);
export interface AllEventItem { messageId: string; kind: 'dm' | 'group'; chat: string; chatName: string; chatAvatar: string; event: ChatEvent }
export const loadAllEvents = (signal?: AbortSignal) =>
  call<{ items: AllEventItem[] }>('/api/chat-events', 'GET', undefined, 'Could not load events. Please try again.', signal);

/** Open a chat at one message (Starred / Events lists). MessagesPage listens. */
export const OPEN_CHAT_MESSAGE_EVENT = 'echat:open-chat-message';
export function openChatAtMessage(chat: string, messageId: string) {
  window.dispatchEvent(new CustomEvent(OPEN_CHAT_MESSAGE_EVENT, { detail: { chat, messageId } }));
}

/** Chats ⋮ > New group: MessagesPage opens its New group sheet. */
export const OPEN_NEW_GROUP_EVENT = 'echat:open-new-group';

/** Chats ⋮ > Read all: every unread private chat and group is marked read (on the server, for all my devices). */
export const CHATS_READ_ALL_EVENT = 'echat:chats-read-all';
export async function readAllChats(): Promise<{ chats: number; groups: number }> {
  const result = await call<{ chats: number; groups: number }>('/api/chats/read-all', 'POST', {}, 'Could not mark your chats as read. Please try again.');
  window.dispatchEvent(new Event(CHATS_READ_ALL_EVENT));
  return result;
}

/** Chats header (+): open the New chat screen (MessagesPage). */
export const OPEN_NEW_CHAT_EVENT = 'echat:open-new-chat';
/** New chat screen actions handled by the Echat Chat shell (other tabs / the main app). */
export type NewChatAction = 'channel' | 'status' | 'find-people';
export const NEW_CHAT_ACTION_EVENT = 'echat:new-chat-action';
export const newChatAction = (action: NewChatAction) => window.dispatchEvent(new CustomEvent(NEW_CHAT_ACTION_EVENT, { detail: action }));
