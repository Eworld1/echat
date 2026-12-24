/**
 * Safe one-line preview of a chat message for notifications, push and chat lists.
 * Never returns base64 / data: URLs: voice -> "🎤 Voice message", photo -> "📷 Photo",
 * video -> "🎥 Video", files -> "📎 File", text -> first 50 characters.
 */
export interface PreviewSource {
  text?: string | null;
  mediaType?: string | null;
  mediaUrl?: string | null;
  attachments?: { mimeType?: string }[] | null;
  deletedForEveryone?: boolean | null;
  viewOnce?: 'photo' | 'voice' | null;
  viewedAt?: number | null;
  /** Echat Chat location / poll messages. */
  location?: { source?: string; name?: string; live?: unknown } | null;
  poll?: { question?: string } | null;
  contact?: { name?: string } | null;
  event?: { title?: string; cancelledAt?: number } | null;
}

const MAX_TEXT = 50;

export function messagePreview(message: PreviewSource): string {
  if (message.deletedForEveryone) return '🚫 This message was deleted';
  if (message.viewOnce) return message.viewedAt ? 'Opened' : message.viewOnce === 'voice' ? '🎤 Voice message (view once)' : '📷 Photo (view once)';
  if (message.poll) return `Poll: ${String(message.poll.question || '')}`.slice(0, 80);
  if (message.event) return `${message.event.cancelledAt ? 'Cancelled event' : 'Event'}: ${String(message.event.title || '')}`.slice(0, 80);
  if (message.contact) return `Contact: ${String(message.contact.name || '')}`.slice(0, 80);
  if (message.location) {
    if (message.location.source === 'live' || message.location.live) return 'Live location';
    return message.location.name ? `Location: ${message.location.name}`.slice(0, 80) : 'Location';
  }
  const text = String(message.text || '').trim();
  const media = String(message.mediaType || '').toLowerCase();
  const mimes = (message.attachments || []).map(item => String(item?.mimeType || '').toLowerCase());
  if (text.startsWith('[LISTING]') || text.startsWith('[OFFER]') || text.startsWith('[OFFER_STATUS]') || text.startsWith('[PAYMENT]')) {
    const card = marketCardOf(text);
    if (card?.type === 'listing') return `🛍️ ${card.text || 'Is this still available?'} · ${card.title}`.slice(0, 80);
    if (card?.type === 'offer') return `💰 Offer: ${formatLe(card.amount)} · ${card.title}`.slice(0, 80);
    if (card?.type === 'payment') return `${card.method === 'wallet' ? '✅ Paid' : '💵 Paid by mobile money'} ${formatLe(card.amount)} · ${card.title}`.slice(0, 80);
    if (card?.type === 'offer_status') return card.status === 'accepted' ? `Offer accepted ✅ · ${card.title}`.slice(0, 80) : `Offer declined · ${card.title}`.slice(0, 80);
    return '🛍️ Marketplace';
  }
  if (text.startsWith('[SIGNAL]')) return '📞 Incoming call';
  if (text.startsWith('[CALL]')) return `📞 ${stripData(text.slice(6)) || 'Call'}`;
  if (text.startsWith('__echat_missed_call__')) return text.includes('video') ? '📞 Missed video call' : '📞 Missed voice call';
  if (text.startsWith('[VOICE]') || text.startsWith('[AUDIO]') || /^data:audio\//i.test(text) || media === 'audio' || (mimes.length && mimes.every(m => m.startsWith('audio/')))) return '🎤 Voice message';
  if (text.startsWith('[VIDEO]') || /^data:video\//i.test(text) || media === 'video' || (mimes.length && mimes.every(m => m.startsWith('video/')))) return '🎥 Video';
  if (text.startsWith('[IMAGE]') || /^data:image\//i.test(text) || media === 'image' || (mimes.length && mimes.every(m => m.startsWith('image/')))) return mimes.length > 1 ? `📷 ${mimes.length} photos` : '📷 Photo';
  if (text.startsWith('[FILE]') || text.startsWith('data:') || media === 'file' || mimes.length) return mimes.length > 1 ? `📎 ${mimes.length} files` : '📎 File';
  const clean = stripData(text);
  if (!clean) return message.mediaUrl ? '📷 Photo' : 'New message';
  return clean.length > MAX_TEXT ? `${clean.slice(0, MAX_TEXT).trimEnd()}…` : clean;
}

/** Removes any data: URL / [TAG]payload that slipped into text, and squashes whitespace. */
function stripData(value: string): string {
  return value
    .replace(/\[(VOICE|AUDIO|IMAGE|VIDEO|FILE)\]\S*/g, '')
    .replace(/data:[a-z]+\/[\w.+-]+;base64,[A-Za-z0-9+/=]*/gi, '')
    .replace(/data:\S+/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Cleans notification text saved before this fix ("Ama: [VOICE]data:audio/webm;base64,...."). */
export function cleanNotificationText(message: string): string {
  if (!/data:|\[(VOICE|AUDIO|IMAGE|VIDEO|FILE|SIGNAL|CALL)\]|__echat_missed_call__/.test(message)) return message;
  const split = message.indexOf(': ');
  if (split > 0 && split < 80) return `${message.slice(0, split)}: ${messagePreview({ text: message.slice(split + 2) })}`;
  return messagePreview({ text: message });
}

/**
 * Story likes, reactions and replies stay on the Story (Firestore storyLikes / storyComments).
 * Older app versions sent them to chat as text like these; they are removed from chat and never accepted again.
 */
const STORY_REACTION_TEXT = /^\s*(Replying to your story\b|Reacted \S{1,16} to your story\s*$|❤️ Loved your story!\s*$|🔥 reacted to your Moment:|Answered "[^"\n]{0,200}": )/u;
export function isStoryReactionText(text: unknown): boolean {
  return typeof text === 'string' && STORY_REACTION_TEXT.test(text);
}

/* ---------- Marketplace chat cards ("[LISTING]{…}", "[OFFER]{…}", "[OFFER_STATUS]{…}") ---------- */
export interface MarketListingCard { type: 'listing'; listingId: string; title: string; price: number; photo: string; text: string }
export interface MarketOfferCard { type: 'offer'; offerId: string; round: number; listingId: string; title: string; price: number; photo: string; amount: number; fromId: string; fromName: string; kind: 'offer' | 'counter' }
export interface MarketOfferStatusCard { type: 'offer_status'; offerId: string; listingId: string; title: string; photo: string; amount: number; status: 'accepted' | 'declined'; byId: string; byName: string }
/** Marketplace payment: paid with Echat Wallet (done), or paid to the seller's mobile money (seller must confirm). */
export interface MarketPaymentCard { type: 'payment'; paymentId: string; listingId: string; title: string; photo: string; amount: number; method: 'wallet' | 'mobile_money'; transactionId: string; buyerId: string; buyerName: string }
export type MarketCard = MarketListingCard | MarketOfferCard | MarketOfferStatusCard | MarketPaymentCard;

export const formatLe = (amount: number) => (!amount || amount <= 0 ? 'Free' : `Le ${Math.round(amount).toLocaleString('en-US')}`);

/** The Marketplace card inside a chat message, or null for a normal message. */
export function marketCardOf(text: string | null | undefined): MarketCard | null {
  const value = String(text || '');
  const match = value.match(/^\[(LISTING|OFFER|OFFER_STATUS|PAYMENT)\](\{[\s\S]*\})$/);
  if (!match) return null;
  try {
    const data = JSON.parse(match[2]) as Record<string, unknown>;
    const type = match[1] === 'LISTING' ? 'listing' : match[1] === 'OFFER' ? 'offer' : match[1] === 'PAYMENT' ? 'payment' : 'offer_status';
    if (typeof data.listingId !== 'string' || typeof data.title !== 'string') return null;
    return { ...data, type } as MarketCard;
  } catch { return null; }
}
