/**
 * Echat Chat > Settings > Chats > Chat backup: a file with your chats, locked with a password you choose.
 *
 * - Made on this phone: the chats are read from your account, then locked here (AES-256-GCM, the key comes
 *   from the password with PBKDF2-SHA-256, 310 000 rounds). The password never leaves the phone and is not
 *   saved anywhere: without it the file can't be opened, not even by Echat.
 * - The file keeps the text of every message and the links to photos, videos, voice notes and files
 *   (not the media files themselves).
 * - Restore opens a backup file on any phone (with the password) and shows its chats to read.
 */
import { api, type DirectMessage, type GroupMessage } from './api';

export const BACKUP_FORMAT = 'echat-chat-backup';
const ITERATIONS = 310_000;

export interface BackupMessage { id: string; from: string; fromName: string; text: string; at: number; attachments: { url: string; name: string; mimeType: string }[] }
export interface BackupChat { kind: 'chat' | 'group'; id: string; name: string; messages: BackupMessage[] }
export interface BackupData { app: 'Echat Chat'; version: 1; createdAt: number; account: { id: string; name: string }; chats: BackupChat[] }
interface LockedFile { format: typeof BACKUP_FORMAT; version: 1; kdf: { name: 'PBKDF2'; hash: 'SHA-256'; iterations: number; salt: string }; cipher: { name: 'AES-GCM'; iv: string }; data: string }

const toBase64 = (bytes: Uint8Array) => { let out = ''; for (let i = 0; i < bytes.length; i += 0x8000) out += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(out); };
const fromBase64 = (text: string) => Uint8Array.from(atob(text), char => char.charCodeAt(0));

async function keyFrom(password: string, salt: Uint8Array, iterations: number): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt: salt as BufferSource, iterations }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

export const backupPasswordProblem = (password: string, again: string): string =>
  password.length < 8 ? 'Use at least 8 characters.' : password !== again ? 'The two passwords are not the same.' : '';

/** Lock the backup with the password: returns the file's text. */
export async function lockBackup(data: BackupData, password: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await keyFrom(password, salt, ITERATIONS);
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(JSON.stringify(data))));
  const file: LockedFile = { format: BACKUP_FORMAT, version: 1, kdf: { name: 'PBKDF2', hash: 'SHA-256', iterations: ITERATIONS, salt: toBase64(salt) }, cipher: { name: 'AES-GCM', iv: toBase64(iv) }, data: toBase64(sealed) };
  return JSON.stringify(file);
}

/** Open a backup file's text with its password. Wrong password or a damaged file: a clear error. */
export async function openBackup(text: string, password: string): Promise<BackupData> {
  let file: LockedFile;
  try { file = JSON.parse(text); } catch { throw new Error('This is not an Echat Chat backup file.'); }
  if (!file || file.format !== BACKUP_FORMAT || file.version !== 1 || !file.kdf?.salt || !file.cipher?.iv || !file.data) throw new Error('This is not an Echat Chat backup file.');
  const iterations = Number(file.kdf.iterations);
  if (!Number.isInteger(iterations) || iterations < 100_000 || iterations > 5_000_000) throw new Error('This backup file is damaged.');
  const key = await keyFrom(password, fromBase64(file.kdf.salt), iterations);
  let plain: ArrayBuffer;
  try { plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromBase64(file.cipher.iv) as BufferSource }, key, fromBase64(file.data) as BufferSource); }
  catch { throw new Error('Wrong password, or the file is damaged.'); }
  const data = JSON.parse(new TextDecoder().decode(plain)) as BackupData;
  if (data?.app !== 'Echat Chat' || !Array.isArray(data.chats)) throw new Error('This backup file is damaged.');
  return data;
}

const toBackupMessage = (message: DirectMessage | GroupMessage, names: Record<string, string>): BackupMessage => ({
  id: String(message._id || ''),
  from: String(message.senderId || ''),
  fromName: String((message as GroupMessage).senderName || names[message.senderId] || ''),
  text: message.deletedForEveryone ? '' : String(message.text || ''),
  at: Number(message.createdAt || 0),
  attachments: (message.attachments || []).filter(item => item && typeof item.url === 'string' && /^https?:\/\//i.test(item.url)).map(item => ({ url: item.url, name: String(item.name || ''), mimeType: String(item.mimeType || '') }))
});

/** Read every chat and group from the account (progress 0-100), ready to lock. */
export async function collectBackup(me: { id: string; name: string }, onProgress: (percent: number) => void = () => {}): Promise<BackupData> {
  const [conversations, groups] = await Promise.all([api.getDmConversations(me.id, { includeSelf: true }), api.getChatGroups().catch(() => [])]);
  const total = Math.max(1, conversations.length + groups.length);
  const chats: BackupChat[] = [];
  let done = 0;
  for (const row of conversations) {
    const messages = await api.getDmConversation(row.user.id, me.id);
    const names = { [me.id]: me.name, [row.user.id]: row.user.name };
    chats.push({ kind: 'chat', id: row.user.id, name: row.user.id === me.id ? 'You (Message yourself)' : row.user.name, messages: messages.filter(m => !m.deletedForEveryone).map(m => toBackupMessage(m, names)) });
    onProgress(Math.round((++done / total) * 100));
  }
  for (const row of groups) {
    const { messages } = await api.getGroupMessages(row.group.id);
    chats.push({ kind: 'group', id: row.group.id, name: row.group.name, messages: messages.filter(m => !m.system && !m.deletedForEveryone).map(m => toBackupMessage(m, {})) });
    onProgress(Math.round((++done / total) * 100));
  }
  return { app: 'Echat Chat', version: 1, createdAt: Date.now(), account: { id: me.id, name: me.name }, chats };
}

/** Save the locked file to the phone (Downloads). */
export function downloadBackup(text: string, when = new Date()): string {
  const name = `echat-chat-backup-${when.toISOString().slice(0, 10)}.echatbackup`;
  const url = URL.createObjectURL(new Blob([text], { type: 'application/octet-stream' }));
  const link = document.createElement('a');
  link.href = url; link.download = name; link.rel = 'noopener';
  document.body.appendChild(link); link.click(); link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
  return name;
}
