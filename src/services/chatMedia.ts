/**
 * Echat Chat: the "Media, links and docs" library of one chat (server/chatMedia.ts).
 * Everything comes from the chat's own messages; camera photos kept inside a message are fetched through
 * the private route with this person's sign-in (they never get a public link).
 */
import { useEffect, useState } from 'react';
import { apiUrl, assetUrl } from './apiBase';
import { privateHeaders, readResponse } from './api';
import type { CardChat } from './chatCards';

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
  inline?: boolean;
  senderId: string;
  senderName: string;
  createdAt: number;
}
export interface LibraryPage { items: LibraryItem[]; nextBefore: number | null }

export async function loadLibraryPage(chat: CardChat, type: LibraryType, before?: number | null, limit = 60): Promise<LibraryPage> {
  const query = new URLSearchParams({ chat: `${chat.kind}:${chat.id}`, type, limit: String(limit), ...(before ? { before: String(before) } : {}) });
  // A time limit, so a dead connection shows "Try again" instead of loading for ever.
  const res = await fetch(apiUrl(`/api/chat-media?${query}`), { headers: await privateHeaders(), cache: 'no-store', signal: AbortSignal.timeout(25_000) });
  return readResponse<LibraryPage>(res, 'Could not load this chat\'s media. Please try again.');
}

// Camera photos kept in a message: one fetch each, shared by the grid and the viewer, freed at logout.
const inlineCache = new Map<string, Promise<string>>();
export function inlineMediaUrl(messageId: string): Promise<string> {
  let hit = inlineCache.get(messageId);
  if (!hit) {
    hit = (async () => {
      const res = await fetch(apiUrl(`/api/chat-media/inline/${encodeURIComponent(messageId)}`), { headers: await privateHeaders() });
      if (!res.ok) throw new Error('This photo could not be opened.');
      return URL.createObjectURL(await res.blob());
    })();
    hit.catch(() => inlineCache.delete(messageId));
    inlineCache.set(messageId, hit);
  }
  return hit;
}
export function forgetInlineMedia() { inlineCache.forEach(promise => void promise.then(url => URL.revokeObjectURL(url)).catch(() => undefined)); inlineCache.clear(); }
/** The address to show: a real link, or (camera photos) the private copy once fetched. */
export function useLibraryUrl(item: Pick<LibraryItem, 'url' | 'inline' | 'messageId'>): string {
  const [inline, setInline] = useState('');
  useEffect(() => {
    if (!item.inline) return;
    let alive = true;
    void inlineMediaUrl(item.messageId).then(url => { if (alive) setInline(url); }).catch(() => undefined);
    return () => { alive = false; };
  }, [item.inline, item.messageId]);
  return item.inline ? inline : assetUrl(item.url);
}

const CLOUDINARY = /^(https:\/\/res\.cloudinary\.com\/[^/]+\/(image|video)\/upload\/)(.+)$/;
/** A small square picture for the grid (Cloudinary makes it; other links show the file itself). */
export function thumbUrl(item: Pick<LibraryItem, 'url' | 'kind'>, side = 240): string {
  const match = (item.url || '').match(CLOUDINARY);
  if (!match) return item.kind === 'image' ? assetUrl(item.url) : '';
  if (match[2] === 'image') return `${match[1]}c_fill,w_${side},h_${side},q_auto,f_auto/${match[3]}`;
  return `${match[1]}so_0,c_fill,w_${side},h_${side},q_auto/${match[3].replace(/\.[a-z0-9]+(\?.*)?$/i, '.jpg')}`;
}

/** Title / picture of a web page, through the Echat server only (no third-party call from the phone). */
export interface LinkInfo { title?: string; description?: string; image?: string }
const linkCache = new Map<string, Promise<LinkInfo>>();
export function linkInfo(url: string): Promise<LinkInfo> {
  let hit = linkCache.get(url);
  if (!hit) {
    hit = (async () => {
      try {
        const res = await fetch(apiUrl('/api/link-preview'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url }), signal: AbortSignal.timeout(5000) });
        if (!res.ok) return {};
        const data = await res.json() as Record<string, unknown>;
        return {
          ...(typeof data.title === 'string' ? { title: data.title } : {}),
          ...(typeof data.description === 'string' ? { description: data.description } : {}),
          ...(typeof data.image === 'string' && /^https:\/\//.test(data.image) ? { image: data.image } : {})
        };
      } catch { return {}; }
    })();
    linkCache.set(url, hit);
  }
  return hit;
}

const DOC_LABELS: [RegExp, string][] = [
  [/pdf/i, 'PDF'], [/wordprocessingml|msword|\.docx?$/i, 'Word'], [/spreadsheetml|ms-excel|\.xlsx?$|csv/i, 'Excel'],
  [/presentationml|ms-powerpoint|\.pptx?$/i, 'PowerPoint'], [/zip|compressed|rar|7z/i, 'ZIP'], [/^text\/plain|\.txt$/i, 'Text'], [/^audio\//i, 'Audio']
];
export function docLabel(item: Pick<LibraryItem, 'mimeType' | 'name'>): string {
  const ext = (item.name || '').toLowerCase().split('.').pop() || '';
  for (const [test, label] of DOC_LABELS) if (test.test(item.mimeType || '') || test.test(`.${ext}`)) return label;
  return ext ? ext.toUpperCase().slice(0, 6) : 'File';
}
/** Documents the phone can show itself: PDF (the browser's own viewer), plain text, pictures. */
export const canPreviewDoc = (item: Pick<LibraryItem, 'mimeType' | 'name'>) => /pdf|^text\/(plain|csv)|^image\//i.test(item.mimeType || '') || /\.(pdf|txt|csv)$/i.test(item.name || '');
