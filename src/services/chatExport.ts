/**
 * Export chat (Settings > Chats > Export chat, and a chat's menu): one conversation as a plain text file, like
 * "[01/01/2027, 10:32] Ama: Hello". Only chats I am in (the server only gives me my own messages).
 * - Without media: photos / videos / files show as "<photo omitted>".
 * - Include media: their links are written in (anyone who has a link can open that file).
 * View-once photos and voice notes are never written in, and deleted messages are left out.
 * Then: Android app = save to Downloads/Echat or share (EchatFiles plugin); a browser = download / share.
 */
import { api, type DirectMessage, type GroupMessage } from './api';
import { nativeCall, nativePlugin } from './nativeApp';

export interface ExportTarget { kind: 'chat' | 'group'; id: string; name: string }
const MAX_MESSAGES = 20_000;
const PAGE = 200;

const stamp = (time: number) => {
  const d = new Date(time);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${two(d.getDate())}/${two(d.getMonth() + 1)}/${d.getFullYear()}, ${two(d.getHours())}:${two(d.getMinutes())}`;
};
const kindOf = (mime: string) => (mime.startsWith('image/') ? 'photo' : mime.startsWith('video/') ? 'video' : mime.startsWith('audio/') ? 'voice note' : 'file');

/** One message as text lines (empty = leave it out). */
export function exportLine(message: DirectMessage | GroupMessage, who: string, includeMedia: boolean): string {
  if (message.deletedForEveryone || (message as GroupMessage).system) return '';
  const view = message as DirectMessage & { viewOnce?: string };
  const parts: string[] = [];
  let text = String(message.text || '');
  // Older voice notes / camera photos live inside the text itself: never a huge data: link in the file.
  if (/^\[(VOICE|AUDIO|IMAGE)\]data:/.test(text)) { parts.push(`<${/^\[IMAGE\]/.test(text) ? 'photo' : 'voice note'} omitted>`); text = ''; }
  if (view.viewOnce) parts.push(`<view once ${view.viewOnce === 'voice' ? 'voice note' : 'photo'}>`);
  else for (const item of message.attachments || []) {
    const kind = kindOf(String(item.mimeType || ''));
    parts.push(includeMedia && /^https:\/\//i.test(item.url) ? `<${kind}: ${item.url}>` : `<${kind} omitted>`);
  }
  if (!view.viewOnce && message.mediaUrl && !(message.attachments || []).length) parts.push(includeMedia && /^https:\/\//i.test(message.mediaUrl) ? `<${message.mediaType || 'file'}: ${message.mediaUrl}>` : `<${message.mediaType === 'image' ? 'photo' : message.mediaType || 'file'} omitted>`);
  if (text.trim()) parts.push(text.trim());
  if (!parts.length) return '';
  return `[${stamp(message.createdAt)}] ${who}: ${parts.join(' ')}`;
}

/** Read the whole conversation (oldest first) and write the text file. */
export async function buildChatExport(me: { id: string; name: string }, target: ExportTarget, includeMedia: boolean, onProgress: (count: number) => void = () => {}): Promise<{ name: string; text: string; count: number }> {
  const all: (DirectMessage | GroupMessage)[] = [];
  let before: number | undefined;
  for (;;) {
    const page = target.kind === 'chat'
      ? await api.getDmPage(target.id, { limit: PAGE, before }, me.id)
      : await api.getGroupMessages(target.id, { limit: PAGE, before }).then(result => ({ messages: result.messages, hasMore: Boolean(result.hasMore) }));
    const older = page.messages.filter(message => !all.some(seen => seen._id === message._id));
    all.unshift(...older);
    onProgress(all.length);
    if (!page.hasMore || !older.length || all.length >= MAX_MESSAGES) break;
    before = Math.min(...older.map(message => Number(message.createdAt || 0)));
  }
  all.sort((a, b) => Number(a.createdAt) - Number(b.createdAt));
  const nameOf = (message: DirectMessage | GroupMessage) => message.senderId === me.id ? me.name : target.kind === 'group' ? String((message as GroupMessage).senderName || 'Someone') : target.name;
  const lines = all.map(message => exportLine(message, nameOf(message), includeMedia)).filter(Boolean);
  const header = [
    `Echat Chat: ${target.kind === 'group' ? 'group' : 'chat with'} ${target.name}`,
    `Exported ${stamp(Date.now())} by ${me.name}${includeMedia ? ', with links to photos, videos and files' : ', without media'}.`,
    'Messages on Echat are encrypted on the way to Echat, not end-to-end. Keep this file private.',
    '',
  ];
  const safe = target.name.replace(/[\\/:*?"<>|]/g, '_').slice(0, 40) || 'chat';
  return { name: `Echat chat - ${safe}.txt`, text: `${header.join('\n')}${lines.join('\n')}\n`, count: lines.length };
}

export const canSaveNatively = () => nativePlugin('EchatFiles');

/** Save the file: Downloads/Echat in the Android app, a download in a browser. */
export async function saveExport(file: { name: string; text: string }): Promise<string> {
  if (canSaveNatively()) {
    await nativeCall('EchatFiles', 'saveText', { name: file.name, text: file.text });
    return `Saved in Downloads/Echat: ${file.name}`;
  }
  const url = URL.createObjectURL(new Blob([file.text], { type: 'text/plain;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url; link.download = file.name; link.rel = 'noopener';
  document.body.appendChild(link); link.click(); link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
  return `Downloaded: ${file.name}`;
}

/** Share the file (Android share sheet; a browser's share sheet when it can share files). False = not possible here. */
export async function shareExport(file: { name: string; text: string }): Promise<boolean> {
  if (canSaveNatively()) { await nativeCall('EchatFiles', 'shareText', { name: file.name, text: file.text, title: 'Share chat' }); return true; }
  const shareable = new File([file.text], file.name, { type: 'text/plain' });
  const nav = navigator as Navigator & { canShare?: (data: { files: File[] }) => boolean };
  if (nav.share && nav.canShare?.({ files: [shareable] })) { await nav.share({ files: [shareable], title: file.name }); return true; }
  return false;
}
