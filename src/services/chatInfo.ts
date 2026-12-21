/**
 * Echat Chat Contact info / Group info: starred messages, the media summary, groups in common and reports.
 * Starred messages are private to each person and saved on their account (every device).
 */
import { useCallback, useEffect, useState } from 'react';
import { apiUrl } from './apiBase';
import { privateHeaders, readResponse, type DirectMessage, type GroupMessage } from './api';
import type { CardChat } from './chatCards';
import type { LibraryItem } from './chatMedia';

const key = (chat: CardChat) => `${chat.kind}:${chat.id}`;
async function call<T>(path: string, method: 'GET' | 'POST' | 'PUT', body: Record<string, unknown> | undefined, fallback: string, signal?: AbortSignal): Promise<T> {
  const res = await fetch(apiUrl(path), { method, headers: await privateHeaders(), cache: 'no-store', signal, ...(body ? { body: JSON.stringify(body) } : {}) });
  return readResponse<T>(res, fallback);
}

// ---------- Starred messages ----------
export interface StarredItem { messageId: string; starredAt: number; message: DirectMessage | GroupMessage }
const STAR_EVENT = 'echat:stars-changed';
export const loadStarred = (chat: CardChat, signal?: AbortSignal) =>
  call<{ items: StarredItem[] }>(`/api/chat-stars?chat=${encodeURIComponent(key(chat))}`, 'GET', undefined, 'Could not load starred messages. Please try again.', signal);
export async function setStar(chat: CardChat, messageId: string, on: boolean): Promise<void> {
  await call(`/api/chat-stars/${encodeURIComponent(messageId)}`, 'PUT', { on }, 'Could not save. Please try again.');
  window.dispatchEvent(new CustomEvent(STAR_EVENT, { detail: { chat: key(chat), messageId, on } }));
}
/** The ids I starred in this chat (for the star on the bubble and Star / Unstar in the menu). */
export function useStarredIds(chat: CardChat | null) {
  const [ids, setIds] = useState<Set<string>>(new Set());
  const chatKey = chat ? key(chat) : '';
  useEffect(() => {
    setIds(new Set());
    if (!chat) return;
    const controller = new AbortController();
    void loadStarred(chat, controller.signal).then(result => setIds(new Set(result.items.map(item => item.messageId)))).catch(() => undefined);
    const onChange = (event: Event) => {
      const detail = (event as CustomEvent<{ chat: string; messageId: string; on: boolean }>).detail;
      if (detail?.chat !== chatKey) return;
      setIds(current => { const next = new Set(current); if (detail.on) next.add(detail.messageId); else next.delete(detail.messageId); return next; });
    };
    window.addEventListener(STAR_EVENT, onChange);
    return () => { controller.abort(); window.removeEventListener(STAR_EVENT, onChange); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chatKey]);
  /** Star or unstar: shown at once, put back if saving fails. */
  const toggle = useCallback(async (messageId: string) => {
    if (!chat) return;
    const on = !ids.has(messageId);
    setIds(current => { const next = new Set(current); if (on) next.add(messageId); else next.delete(messageId); return next; });
    try { await setStar(chat, messageId, on); }
    catch (error) { setIds(current => { const next = new Set(current); if (on) next.delete(messageId); else next.add(messageId); return next; }); throw error; }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chatKey, ids]);
  return { ids, toggle };
}

// ---------- Media summary ----------
export interface MediaSummary { counts: { media: number; links: number; docs: number }; recent: LibraryItem[]; capped: boolean }
const summaryCache = new Map<string, MediaSummary>();
export const cachedSummary = (chat: CardChat) => summaryCache.get(key(chat)) || null;
export async function loadMediaSummary(chat: CardChat, signal?: AbortSignal): Promise<MediaSummary> {
  const value = await call<MediaSummary>(`/api/chat-media/summary?chat=${encodeURIComponent(key(chat))}`, 'GET', undefined, 'Could not load this chat\'s media.', signal);
  summaryCache.set(key(chat), value);
  return value;
}

// ---------- Groups in common, reports ----------
export interface CommonGroup { id: string; name: string; photo: string; memberCount: number }
export const groupsInCommon = (userId: string, signal?: AbortSignal) =>
  call<{ groups: CommonGroup[] }>(`/api/chat-groups/in-common/${encodeURIComponent(userId)}`, 'GET', undefined, 'Could not load groups in common.', signal);
export const reportPerson = (userId: string, reason: string) =>
  call(`/api/dm/report-user/${encodeURIComponent(userId)}`, 'POST', { reason }, 'Could not send the report. Please try again.').then(() => undefined);
export const reportGroup = (groupId: string, reason: string) =>
  call(`/api/chat-groups/${encodeURIComponent(groupId)}/report`, 'POST', { reason }, 'Could not send the report. Please try again.').then(() => undefined);

export function forgetChatInfo() { summaryCache.clear(); }
