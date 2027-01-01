import { useEffect, useState } from 'react';

/**
 * Chat settings on this phone: a copy of what is saved on the person's account (the server is the source;
 * this copy only makes the chat open with the right wallpaper at once, even offline). Every change goes to
 * the server first and is shown only after it was saved.
 */
export type WallpaperPresetId = 'echat' | 'mint' | 'sky' | 'sand' | 'blush' | 'stone' | 'olive' | 'forest' | 'night' | 'dots';
export type Wallpaper =
  | { kind: 'default'; dim: number }
  | { kind: 'none' }
  | { kind: 'preset'; id: WallpaperPresetId; dim: number }
  | { kind: 'photo'; url: string; dim: number };

export interface ChatSettingsData {
  wallpaperAll?: Wallpaper;
  wallpaperChats?: Record<string, Wallpaper>;
  fontSize?: 'small' | 'medium' | 'large';
  enterIsSend?: boolean;
  /** Echat Android app: save photos and videos people send me to the Gallery. */
  saveToPhotos?: boolean;
  theme?: 'light' | 'dark' | 'system';
  muted?: Record<string, number>;
  disappearing?: Record<string, number>;
  /** Chats pinned to the top (max 3), newest pin first. */
  pinned?: string[];
  /** Chats moved to Archived. */
  archived?: string[];
  /** Echat Chat: chats marked as Favorites (Favorites filter). */
  favorites?: string[];
  notify?: NotifySettings;
  autoDownload?: AutoDownload;
  /** Echat Chat translation: my language and auto-translate (saved on the account). */
  translate?: { language: string; auto: boolean };
}

export type MessageTone = 'chime' | 'pop' | 'bell' | 'soft' | 'none';
export const MESSAGE_TONES: { id: MessageTone; label: string }[] = [
  { id: 'chime', label: 'Chime' }, { id: 'pop', label: 'Pop' }, { id: 'bell', label: 'Bell' }, { id: 'soft', label: 'Soft' }, { id: 'none', label: 'None' }
];
export interface NotifySettings { messageTone: MessageTone; groupTone: MessageTone; vibrate: boolean; popup: boolean }
export const DEFAULT_NOTIFY: NotifySettings = { messageTone: 'chime', groupTone: 'chime', vibrate: true, popup: true };
export interface AutoDownload { wifi: { photos: boolean; videos: boolean }; mobile: { photos: boolean; videos: boolean } }
export const DEFAULT_AUTO_DOWNLOAD: AutoDownload = { wifi: { photos: true, videos: true }, mobile: { photos: true, videos: false } };
export const notifyOf = (settings: ChatSettingsData): NotifySettings => ({ ...DEFAULT_NOTIFY, ...(settings.notify || {}) });
export const autoDownloadOf = (settings: ChatSettingsData): AutoDownload => ({
  wifi: { ...DEFAULT_AUTO_DOWNLOAD.wifi, ...(settings.autoDownload?.wifi || {}) },
  mobile: { ...DEFAULT_AUTO_DOWNLOAD.mobile, ...(settings.autoDownload?.mobile || {}) }
});

export const CHAT_SETTINGS_EVENT = 'echat:chat-settings';
const KEY = 'echat_chat_settings';
let current: { uid: string; settings: ChatSettingsData } | null = null;
const listeners = new Set<() => void>();

function readSaved(): { uid: string; settings: ChatSettingsData } | null {
  try {
    const raw = typeof window !== 'undefined' ? window.localStorage.getItem(KEY) : null;
    const parsed = raw ? JSON.parse(raw) : null;
    return parsed && typeof parsed.uid === 'string' && parsed.settings && typeof parsed.settings === 'object' ? parsed : null;
  } catch { return null; }
}

/** The settings of this signed-in person (empty for anyone else: a shared phone never mixes accounts). */
export function getChatSettings(uid: string | undefined | null): ChatSettingsData {
  if (!uid) return {};
  if (!current) current = readSaved();
  return current?.uid === uid ? current.settings : {};
}

export function setChatSettings(uid: string, settings: ChatSettingsData): void {
  current = { uid, settings: settings || {} };
  try { window.localStorage.setItem(KEY, JSON.stringify(current)); } catch { /* storage full: still works this session */ }
  listeners.forEach(listener => listener());
}

export function useChatSettings(uid: string | undefined | null): ChatSettingsData {
  const [, setTick] = useState(0);
  useEffect(() => {
    const listener = () => setTick(tick => tick + 1);
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  }, []);
  return getChatSettings(uid);
}

export const isChatMuted = (settings: ChatSettingsData, partnerId: string, now = Date.now()) => Number(settings.muted?.[partnerId] || 0) > now;
export const MUTE_ALWAYS = 8_640_000_000_000_000;

/** The wallpaper this chat shows: this chat's own, else the one for all chats, else the Echat default. */
export function wallpaperFor(settings: ChatSettingsData, partnerId: string): Wallpaper {
  return settings.wallpaperChats?.[partnerId] || settings.wallpaperAll || { kind: 'default', dim: 0 };
}
