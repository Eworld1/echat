/**
 * Live money: Super Chat, Super Stickers and Gifts, paid from the eChat Wallet (Leones).
 * Shared by the app and the live server, so the server always charges these exact prices.
 */

export interface LiveGift { id: 'rose' | 'star' | 'diamond'; name: string; emoji: string; amount: number }
export const LIVE_GIFTS: readonly LiveGift[] = [
  { id: 'rose', name: 'Rose', emoji: '🌹', amount: 5_000 },
  { id: 'star', name: 'Star', emoji: '⭐', amount: 20_000 },
  { id: 'diamond', name: 'Diamond', emoji: '💎', amount: 100_000 }
] as const;

export interface LiveSticker { id: string; name: string; emoji: string; amount: number }
export const LIVE_STICKERS: readonly LiveSticker[] = [
  { id: 'fire', name: 'Fire', emoji: '🔥', amount: 10_000 },
  { id: 'clap', name: 'Clap', emoji: '👏', amount: 10_000 },
  { id: 'laugh', name: 'Laugh', emoji: '😂', amount: 10_000 },
  { id: 'love', name: 'Love', emoji: '💚', amount: 15_000 },
  { id: 'salone', name: 'Salone', emoji: '🇸🇱', amount: 15_000 },
  { id: 'crown', name: 'Crown', emoji: '👑', amount: 25_000 }
] as const;

/** Super Chat: the more you send, the longer it stays pinned at the top of chat. */
export interface SuperChatTier { amount: number; pinMinutes: number; bg: string; text: string; maxChars: number }
export const SUPER_CHAT_TIERS: readonly SuperChatTier[] = [
  { amount: 10_000, pinMinutes: 0, bg: '#E7F1EC', text: '#0B5C3F', maxChars: 50 },
  { amount: 20_000, pinMinutes: 2, bg: '#D7EEE3', text: '#0B5C3F', maxChars: 100 },
  { amount: 50_000, pinMinutes: 5, bg: '#FFF4E5', text: '#8A4B00', maxChars: 150 },
  { amount: 100_000, pinMinutes: 10, bg: '#FFE3CC', text: '#8A3A00', maxChars: 200 },
  { amount: 200_000, pinMinutes: 30, bg: '#FDE2E4', text: '#9B1C2C', maxChars: 200 }
] as const;

export const superChatTier = (amount: number): SuperChatTier =>
  [...SUPER_CHAT_TIERS].reverse().find(tier => amount >= tier.amount) || SUPER_CHAT_TIERS[0];

export const SLOW_MODE_OPTIONS = [0, 5, 10, 30] as const;
export const MAX_LIVE_GUESTS = 3;

/** "Le 20,000" */
export const formatLeones = (amount: number) => `Le ${Math.round(amount).toLocaleString('en-US')}`;
