/**
 * Echat Chat > Chats ⋮ > Broadcast lists (server/broadcasts.ts): private lists of contacts; one message is
 * sent to each person privately as a normal 1-to-1 chat.
 */
import { apiUrl } from './apiBase';
import { privateHeaders, readResponse } from './api';

async function call<T>(path: string, method: 'GET' | 'POST' | 'PATCH' | 'DELETE', body: Record<string, unknown> | undefined, fallback: string, timeoutMs = 20_000): Promise<T> {
  const res = await fetch(apiUrl(path), { method, headers: await privateHeaders(), cache: 'no-store', signal: AbortSignal.timeout(timeoutMs), ...(body ? { body: JSON.stringify(body) } : {}) });
  return readResponse<T>(res, fallback);
}

export interface BroadcastPerson { id: string; name: string; avatar: string; canReceive?: boolean }
export interface BroadcastList { id: string; name: string; createdAt: number; updatedAt: number; recipients: BroadcastPerson[] }
export interface BroadcastAttachment { url: string; name: string; mimeType: string; size: number }
export interface BroadcastSendResult { sent: number; total: number; skipped: (BroadcastPerson & { reason?: string })[] }
export interface BroadcastHistoryItem {
  id: string; preview: string; createdAt: number; total: number; sent: number; read: number;
  people: (BroadcastPerson & { sent: boolean; read: boolean; reason?: string })[];
}

export const loadBroadcasts = () => call<{ lists: BroadcastList[]; contacts: BroadcastPerson[] }>('/api/broadcasts', 'GET', undefined, 'Could not load your broadcast lists. Please try again.');
export const createBroadcast = (name: string, recipients: string[]) =>
  call<{ list: BroadcastList }>('/api/broadcasts', 'POST', { name, recipients }, 'Could not make the list. Please try again.');
export const editBroadcast = (id: string, changes: { name?: string; recipients?: string[] }) =>
  call<{ list: BroadcastList }>(`/api/broadcasts/${encodeURIComponent(id)}`, 'PATCH', changes, 'Could not save. Please try again.');
export const deleteBroadcast = (id: string) =>
  call<{ deleted: boolean }>(`/api/broadcasts/${encodeURIComponent(id)}`, 'DELETE', undefined, 'Could not delete the list. Please try again.');
/** Sending to many people can take a while: wait longer. The clientId makes a retry safe (nobody gets it twice). */
export const sendBroadcast = (id: string, message: { text: string; attachments?: BroadcastAttachment[]; clientId: string }) =>
  call<BroadcastSendResult>(`/api/broadcasts/${encodeURIComponent(id)}/send`, 'POST', message, 'Could not send. Please try again.', 90_000);
export const loadBroadcastHistory = (id: string) =>
  call<{ items: BroadcastHistoryItem[] }>(`/api/broadcasts/${encodeURIComponent(id)}/messages`, 'GET', undefined, 'Could not load the messages. Please try again.');
export const newBroadcastClientId = () => `b${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
