/**
 * Settings > Chats > Save to Photos (Echat Android app only): photos and videos people send me are saved to the
 * phone's Gallery (Pictures/Echat, Movies/Echat) as they arrive. Never: view-once media, my own messages,
 * anything while Data Saver is on, or the same message twice. Browsers can't save to the Gallery by themselves,
 * so there the setting is not offered.
 */
import { nativeCall, nativePlugin } from './nativeApp';
import { getChatSettings } from './chatSettings';
import { isLowDataMode } from './lowData';
import type { MessageAttachment } from '../types';

const SAVED_KEY = 'echat_saved_to_photos';
export const saveToPhotosAvailable = () => nativePlugin('EchatFiles');

const savedIds = (): string[] => { try { return JSON.parse(localStorage.getItem(SAVED_KEY) || '[]'); } catch { return []; } };
const markSaved = (id: string) => { try { localStorage.setItem(SAVED_KEY, JSON.stringify([...savedIds().filter(item => item !== id), id].slice(-500))); } catch { /* ignore */ } };

export function saveIncomingMedia(uid: string | undefined, message: { _id?: string; senderId?: string; attachments?: MessageAttachment[]; viewOnce?: string } | null | undefined): void {
  if (!uid || !message?._id || message.senderId === uid || message.viewOnce || !saveToPhotosAvailable()) return;
  if ((getChatSettings(uid) as { saveToPhotos?: boolean }).saveToPhotos !== true || isLowDataMode()) return;
  const media = (message.attachments || []).filter(item => /^https:\/\//i.test(item.url) && /^(image|video)\//.test(item.mimeType || ''));
  media.forEach((item, index) => {
    const id = `${message._id}:${index}`;
    if (savedIds().includes(id)) return;
    markSaved(id);
    const extension = (item.mimeType.split('/')[1] || 'jpg').replace('jpeg', 'jpg').replace(/[^a-z0-9]/g, '').slice(0, 5);
    void nativeCall('EchatFiles', 'saveToGallery', { url: item.url, mimeType: item.mimeType, name: `Echat ${new Date().toISOString().slice(0, 19).replace(/[T:]/g, '-')}-${index}.${extension}` })
      .catch(error => console.warn('[Save to Photos] not saved:', error instanceof Error ? error.message : error));
  });
}
