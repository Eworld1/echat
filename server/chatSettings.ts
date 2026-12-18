/**
 * Chat settings (WhatsApp style), saved on the person's account so they come back after closing the app,
 * on every phone and on the website: wallpaper (all chats / one chat, with dim), message text size,
 * Enter is Send, theme, muted chats. Disappearing messages are per chat and shared by both people.
 * Every value is checked here: nothing the app sends is stored without passing these rules.
 */

export const WALLPAPER_PRESETS = ['echat', 'mint', 'sky', 'sand', 'blush', 'stone', 'olive', 'forest', 'night', 'dots'] as const;
export type Wallpaper =
  | { kind: 'default'; dim: number }
  | { kind: 'none' }
  | { kind: 'preset'; id: (typeof WALLPAPER_PRESETS)[number]; dim: number }
  | { kind: 'photo'; url: string; dim: number };

export interface ChatSettings {
  wallpaperAll?: Wallpaper;
  /** partnerId -> wallpaper for that chat only (wins over wallpaperAll). */
  wallpaperChats?: Record<string, Wallpaper>;
  fontSize?: 'small' | 'medium' | 'large';
  enterIsSend?: boolean;
  theme?: 'light' | 'dark' | 'system';
  /** partnerId -> muted until (ms). MUTE_ALWAYS = until unmuted. */
  muted?: Record<string, number>;
  /** partnerId -> seconds new messages live (0 / missing = off). Same value on both people. */
  disappearing?: Record<string, number>;
  /** Chats pinned to the top of the list (max 3, like WhatsApp), newest pin first. */
  pinned?: string[];
  /** Chats moved to Archived (hidden from the main list). */
  archived?: string[];
}

export const MAX_PINNED = 3;

export const MUTE_ALWAYS = 8_640_000_000_000_000; // the largest JS date: "Always"
export const DISAPPEARING_CHOICES = [0, 24 * 3600, 7 * 24 * 3600, 90 * 24 * 3600];
const MAX_CHATS = 500;

const cleanDim = (value: unknown) => Math.max(0, Math.min(80, Math.round(Number(value) || 0)));
const cleanId = (value: unknown) => (typeof value === 'string' && /^[\w-]{1,128}$/.test(value) ? value : '');

/** A wallpaper the app sent, or null if it is not allowed. Photos must be real uploaded images (https). */
export function cleanWallpaper(value: unknown): Wallpaper | null {
  if (!value || typeof value !== 'object') return null;
  const w = value as Record<string, unknown>;
  if (w.kind === 'none') return { kind: 'none' };
  if (w.kind === 'default') return { kind: 'default', dim: cleanDim(w.dim) };
  if (w.kind === 'preset' && WALLPAPER_PRESETS.includes(w.id as (typeof WALLPAPER_PRESETS)[number])) return { kind: 'preset', id: w.id as (typeof WALLPAPER_PRESETS)[number], dim: cleanDim(w.dim) };
  if (w.kind === 'photo' && typeof w.url === 'string' && w.url.length <= 1000 && (/^https:\/\/[^\s"'<>]+$/i.test(w.url) || /^\/uploads\/[\w./-]+$/.test(w.url))) return { kind: 'photo', url: w.url, dim: cleanDim(w.dim) };
  return null;
}

/**
 * Apply one change from the app. Returns the new settings, or an error message.
 * Body shapes: { wallpaper: { scope: 'all' | 'chat', partnerId?, value } }, { fontSize }, { enterIsSend },
 * { theme }, { mute: { partnerId, until } } (until: ms, 'always', or null to unmute),
 * { pin: { partnerId, on } }, { archive: { partnerId, on } }.
 */
export function applyChatSettingsChange(current: ChatSettings | undefined, body: Record<string, unknown>, now = Date.now()): { settings: ChatSettings } | { error: string } {
  const next: ChatSettings = { ...(current || {}), wallpaperChats: { ...(current?.wallpaperChats || {}) }, muted: { ...(current?.muted || {}) } };
  let changed = false;

  if (body.wallpaper !== undefined) {
    const change = body.wallpaper as Record<string, unknown> | null;
    if (!change || typeof change !== 'object') return { error: 'Choose a wallpaper.' };
    const value = cleanWallpaper(change.value);
    if (!value) return { error: 'This wallpaper can\'t be used.' };
    if (change.scope === 'chat') {
      const partnerId = cleanId(change.partnerId);
      if (!partnerId) return { error: 'Choose a chat.' };
      next.wallpaperChats![partnerId] = value;
      if (Object.keys(next.wallpaperChats!).length > MAX_CHATS) return { error: 'Too many chat wallpapers.' };
    } else if (change.scope === 'all') {
      next.wallpaperAll = value;
      next.wallpaperChats = {}; // "All chats" really means every chat (like WhatsApp's reset)
    } else return { error: 'Choose "This chat only" or "All chats".' };
    changed = true;
  }
  if (body.fontSize !== undefined) {
    if (!['small', 'medium', 'large'].includes(String(body.fontSize))) return { error: 'Choose Small, Medium or Large.' };
    next.fontSize = body.fontSize as ChatSettings['fontSize'];
    changed = true;
  }
  if (body.enterIsSend !== undefined) {
    if (typeof body.enterIsSend !== 'boolean') return { error: 'Choose On or Off.' };
    next.enterIsSend = body.enterIsSend;
    changed = true;
  }
  if (body.theme !== undefined) {
    if (!['light', 'dark', 'system'].includes(String(body.theme))) return { error: 'Choose Light, Dark or System.' };
    next.theme = body.theme as ChatSettings['theme'];
    changed = true;
  }
  if (body.mute !== undefined) {
    const mute = body.mute as Record<string, unknown> | null;
    const partnerId = cleanId(mute?.partnerId);
    if (!partnerId) return { error: 'Choose a chat.' };
    if (mute?.until === null) delete next.muted![partnerId];
    else if (mute?.until === 'always') next.muted![partnerId] = MUTE_ALWAYS;
    else {
      const until = Number(mute?.until);
      if (!Number.isFinite(until) || until <= now || until > now + 366 * 24 * 3600_000) return { error: 'Choose how long to mute.' };
      next.muted![partnerId] = Math.round(until);
    }
    // Old mutes that already ended are dropped.
    for (const [id, until] of Object.entries(next.muted!)) if (until <= now) delete next.muted![id];
    if (Object.keys(next.muted!).length > MAX_CHATS) return { error: 'Too many muted chats.' };
    changed = true;
  }
  // Pin / unpin a chat: { pin: { partnerId, on } }. A pinned chat is never archived.
  if (body.pin !== undefined) {
    const pin = body.pin as Record<string, unknown> | null;
    const partnerId = cleanId(pin?.partnerId);
    if (!partnerId || typeof pin?.on !== 'boolean') return { error: 'Choose a chat.' };
    const pinned = (next.pinned || []).filter(id => id !== partnerId);
    if (pin.on) {
      if (pinned.length >= MAX_PINNED) return { error: `You can pin up to ${MAX_PINNED} chats.` };
      pinned.unshift(partnerId);
      next.archived = (next.archived || []).filter(id => id !== partnerId);
    }
    next.pinned = pinned;
    changed = true;
  }
  // Archive / unarchive a chat: { archive: { partnerId, on } }. Archiving unpins it.
  if (body.archive !== undefined) {
    const archive = body.archive as Record<string, unknown> | null;
    const partnerId = cleanId(archive?.partnerId);
    if (!partnerId || typeof archive?.on !== 'boolean') return { error: 'Choose a chat.' };
    const archived = (next.archived || []).filter(id => id !== partnerId);
    if (archive.on) {
      archived.unshift(partnerId);
      next.pinned = (next.pinned || []).filter(id => id !== partnerId);
    }
    if (archived.length > MAX_CHATS) return { error: 'Too many archived chats.' };
    next.archived = archived;
    changed = true;
  }
  if (!changed) return { error: 'Nothing to change.' };
  return { settings: next };
}

export const isChatMuted = (settings: ChatSettings | undefined, partnerId: string, now = Date.now()) => Number(settings?.muted?.[partnerId] || 0) > now;
export const disappearingSeconds = (settings: ChatSettings | undefined, partnerId: string) => Number(settings?.disappearing?.[partnerId] || 0);
