/**
 * Files attached to a chat message (private and group chats share these rules).
 *
 * The phone uploads the file first (photos through the shared photo uploader, videos and documents to the
 * media store) and sends only the link here. The server checks every link before it is saved:
 * - https links or this server's own /uploads/ files only (never data:, javascript: or http:),
 * - at most 10 files in one message, each at most 100 MB,
 * - a real looking file type; web pages and SVG drawings are refused (they can run code when opened in a browser),
 * - names, captions and lengths are trimmed.
 */
import type { DirectMessageRecord } from './persistence.js';

export type ChatAttachment = NonNullable<DirectMessageRecord['attachments']>[number];

export const MAX_ATTACHMENTS = 10;
export const MAX_ATTACHMENT_BYTES = 100 * 1024 * 1024;
export const MAX_CAPTION = 1024;
const MIME = /^[a-z]+\/[\w.+-]{1,100}$/i;
/** Files that a browser would run as a page (HTML, SVG, XML with scripts). Never accepted in chats. */
const ACTIVE_TYPES = /^(text\/html|application\/xhtml\+xml|image\/svg\+xml)$/i;
const ACTIVE_NAMES = /\.(html?|xhtml|svgz?)$/i;

// Control characters are removed on purpose (names and captions are shown to other people).
// eslint-disable-next-line no-control-regex
const oneLine = (value: string, max: number) => value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

/** null = nothing attached; { error } = refuse the message; else the clean list to save. */
export function cleanAttachmentList(raw: unknown): { attachments: ChatAttachment[] } | { error: string } {
  if (raw === undefined || raw === null) return { attachments: [] };
  if (!Array.isArray(raw)) return { error: 'One or more attachments are invalid' };
  if (raw.length > MAX_ATTACHMENTS) return { error: `Attach up to ${MAX_ATTACHMENTS} files per message` };
  const out: ChatAttachment[] = [];
  for (const value of raw) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return { error: 'One or more attachments are invalid' };
    const item = value as Record<string, unknown>;
    const { url, name, mimeType, size } = item;
    if (typeof url !== 'string' || url.length > 2000 || (!/^https:\/\/[^\s/]+\//i.test(url) && !/^\/uploads\/[^\s]+$/.test(url))) return { error: 'One or more attachments are invalid' };
    if (typeof name !== 'string' || typeof mimeType !== 'string' || !MIME.test(mimeType.trim())) return { error: 'One or more attachments are invalid' };
    if (typeof size !== 'number' || !Number.isFinite(size) || size < 0) return { error: 'One or more attachments are invalid' };
    if (size > MAX_ATTACHMENT_BYTES) return { error: 'A file is too large. Each file can be up to 100 MB.' };
    const type = mimeType.trim().toLowerCase();
    const cleanName = oneLine(name, 180) || 'file';
    if (ACTIVE_TYPES.test(type) || ACTIVE_NAMES.test(cleanName)) return { error: 'This file type can\'t be sent in a chat.' };
    const attachment: ChatAttachment = { url, name: cleanName, mimeType: type.slice(0, 120), size: Math.round(size) };
    // Optional extras from the new media sender: a caption for this one photo / video, and its length.
    if (typeof item.caption === 'string') {
      const caption = item.caption.replace(/\r\n/g, '\n').trim().slice(0, MAX_CAPTION);
      if (caption) attachment.caption = caption;
    }
    if (typeof item.duration === 'number' && Number.isFinite(item.duration) && item.duration > 0 && item.duration <= 6 * 3600) attachment.duration = Math.round(item.duration * 10) / 10;
    for (const key of ['width', 'height'] as const) {
      const n = item[key];
      if (typeof n === 'number' && Number.isFinite(n) && n > 0 && n <= 20_000) attachment[key] = Math.round(n);
    }
    out.push(attachment);
  }
  return { attachments: out };
}
