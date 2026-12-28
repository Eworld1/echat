/**
 * Voice notes in chats (Echat Chat and the main app's Messages).
 *
 * A voice note travels inside the message text: "[VOICE]data:audio/…;base64,…" (every app version plays it,
 * and it can wait in the offline queue with no upload). The server takes at most 3 MB per request, so:
 * - recordings are made at voice quality (32 kbit/s, about 0.25 MB a minute) instead of music quality,
 * - a note that is still too big to travel inside the text is uploaded first and goes as
 *   "[VOICE]https://…" (the same voice bubble plays a link), just before it is sent,
 * - the type written in the data (some browsers put a space in "audio/ogg; codecs=opus") is cleaned, so
 *   the server always recognises it as a recording and never as a very long text.
 */
import { api } from './api';

/** Largest recording sent inside the message text (bytes). Its text form is about 2 MB, well under the 3 MB limit. */
export const VOICE_INLINE_MAX_BYTES = 1_500_000;
const INLINE_TEXT_MAX = Math.ceil(VOICE_INLINE_MAX_BYTES * 4 / 3) + 200;
export const VOICE_BITS_PER_SECOND = 32_000;

const PREFERRED = ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus', 'audio/mp4', 'audio/webm', 'audio/aac'];

/** A recorder at voice quality (falls back to the phone's own default when it refuses the settings). */
export function voiceRecorder(stream: MediaStream): MediaRecorder {
  let mimeType = '';
  try { mimeType = PREFERRED.find(type => MediaRecorder.isTypeSupported?.(type)) || ''; } catch { mimeType = ''; }
  try { return new MediaRecorder(stream, { ...(mimeType ? { mimeType } : {}), audioBitsPerSecond: VOICE_BITS_PER_SECOND }); }
  catch { return new MediaRecorder(stream); }
}

/** "data:audio/ogg; codecs=opus;base64,…" → "data:audio/ogg;codecs=opus;base64,…" (only the header changes). */
export function cleanDataUrl(dataUrl: string): string {
  const at = dataUrl.indexOf(';base64,');
  if (!dataUrl.startsWith('data:') || at < 0) return dataUrl;
  return dataUrl.slice(0, at).replace(/\s+/g, '').toLowerCase() + dataUrl.slice(at);
}

/** The recording as voice-note message text ("[VOICE]data:…"). */
export async function voiceNoteText(blob: Blob): Promise<string> {
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
  return `[VOICE]${cleanDataUrl(dataUrl)}`;
}

const extensionOf = (mime: string) => (/ogg/.test(mime) ? 'ogg' : /mp4|aac|m4a/.test(mime) ? 'm4a' : /mpeg/.test(mime) ? 'mp3' : /wav/.test(mime) ? 'wav' : 'webm');

/** True when this voice note is too big to travel inside the message text. */
export const needsVoiceUpload = (text: string) => text.startsWith('[VOICE]data:') && text.length > INLINE_TEXT_MAX;

/**
 * The text to send for a message. Voice notes too big to go inside the text are uploaded now and become
 * "[VOICE]<link>". Everything else is returned as it is (a voice note's data header cleaned).
 * Network trouble during the upload throws (the caller keeps the note queued and tries again later).
 */
export async function readyToSend(text: string, signal?: AbortSignal): Promise<string> {
  if (!text.startsWith('[VOICE]data:')) return text;
  const body = `[VOICE]${cleanDataUrl(text.slice(7))}`;
  if (!needsVoiceUpload(body)) return body;
  const dataUrl = body.slice(7);
  const comma = dataUrl.indexOf(',');
  const mime = dataUrl.slice(5, dataUrl.indexOf(';')) || 'audio/webm';
  const binary = atob(dataUrl.slice(comma + 1));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  const file = new File([bytes], `voice-${Date.now()}.${extensionOf(mime)}`, { type: mime });
  const url = await api.uploadFile(file, signal, 'echat/chat/voice');
  if (!/^(https?:\/\/|\/uploads\/)/.test(url)) throw new Error('The voice note upload did not finish.');
  return `[VOICE]${url}`;
}
