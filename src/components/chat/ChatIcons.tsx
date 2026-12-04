import React from 'react';
import { ArrowDownLeft, ArrowUpRight, Ban, Banknote, Camera, CheckCircle2, File as FileIcon, HandCoins, Mic, Phone, PhoneIncoming, ShoppingBag, Video } from 'lucide-react';

/**
 * Chat icons, WhatsApp / Messenger style, made ONLY from the standard Lucide icon set (no hand-drawn
 * or emoji icons): thick (stroke 2.25), rounded, the same everywhere: Messages list, chat, notifications.
 *
 * Rule for eChat: icons come from lucide-react (or Material). Never draw custom SVG icons, never use
 * emoji as icons in the app's own screens. Phone push notifications stay plain text (phones can't show icons).
 */
export const ICON_STROKE = 2.25;
export const MISSED_RED = '#E41E3F';

/** Classic microphone (filled, thick), like the WhatsApp mic. */
export const MicIcon: React.FC<{ size?: number; className?: string }> = ({ size = 20, className = '' }) => (
  <Mic size={size} strokeWidth={ICON_STROKE} fill="currentColor" className={className} aria-hidden="true" />
);

/**
 * Call icon with the direction arrow, like WhatsApp:
 * missed = red down-left arrow, incoming = down-left, outgoing = up-right.
 * Voice: the standard phone icon with its arrow (PhoneIncoming / PhoneOutgoing style).
 * Video: the standard video camera with a small arrow next to it.
 */
export const CallIcon: React.FC<{ video?: boolean; direction?: 'missed' | 'incoming' | 'outgoing'; size?: number; className?: string }> = ({ video = false, direction = 'missed', size = 16, className = '' }) => {
  const red = direction === 'missed';
  const style = red ? { color: MISSED_RED } : undefined;
  if (!video) {
    const Icon = direction === 'outgoing' ? Phone : PhoneIncoming;
    return (
      <span className={`inline-flex shrink-0 items-center ${className}`} style={style} aria-hidden="true">
        {direction === 'outgoing'
          ? <><Icon size={size} strokeWidth={ICON_STROKE} /><ArrowUpRight size={Math.round(size * 0.7)} strokeWidth={2.75} className="-ml-0.5 -mt-2" /></>
          : <Icon size={size} strokeWidth={ICON_STROKE} />}
      </span>
    );
  }
  const Arrow = direction === 'outgoing' ? ArrowUpRight : ArrowDownLeft;
  return (
    <span className={`inline-flex shrink-0 items-center ${className}`} style={style} aria-hidden="true">
      <Video size={size} strokeWidth={ICON_STROKE} />
      <Arrow size={Math.round(size * 0.7)} strokeWidth={2.75} className="-ml-0.5 -mt-2" />
    </span>
  );
};

/** What the start of a preview means (the shared server preview starts with an emoji word for push text). */
const LEADS: Array<{ re: RegExp; icon: (text: string) => React.ReactNode; missed?: boolean }> = [
  { re: /^📞\s*(Missed video call)/, icon: () => <CallIcon video direction="missed" size={15} />, missed: true },
  { re: /^📞\s*(Missed voice call|Missed call)/, icon: () => <CallIcon direction="missed" size={15} />, missed: true },
  { re: /^📞\s*/, icon: () => <PhoneIncoming size={15} strokeWidth={ICON_STROKE} aria-hidden="true" /> },
  { re: /^🎤\s*/, icon: () => <MicIcon size={15} /> },
  { re: /^📷\s*/, icon: () => <Camera size={15} strokeWidth={ICON_STROKE} aria-hidden="true" /> },
  { re: /^🎥\s*/, icon: () => <Video size={15} strokeWidth={ICON_STROKE} aria-hidden="true" /> },
  { re: /^📎\s*/, icon: () => <FileIcon size={15} strokeWidth={ICON_STROKE} aria-hidden="true" /> },
  { re: /^🛍️\s*/, icon: () => <ShoppingBag size={15} strokeWidth={ICON_STROKE} aria-hidden="true" /> },
  { re: /^💰\s*/, icon: () => <HandCoins size={15} strokeWidth={ICON_STROKE} aria-hidden="true" /> },
  { re: /^✅\s*/, icon: () => <CheckCircle2 size={15} strokeWidth={ICON_STROKE} aria-hidden="true" /> },
  { re: /^💵\s*/, icon: () => <Banknote size={15} strokeWidth={ICON_STROKE} aria-hidden="true" /> },
  { re: /^🚫\s*/, icon: () => <Ban size={15} strokeWidth={ICON_STROKE} aria-hidden="true" /> }
];

/**
 * A message preview line with a real icon instead of the emoji ("🎤 Voice message" → mic icon +
 * "Voice message"; "📞 Missed voice call" → red missed-call icon + text). Plain text stays as it is.
 */
export const PreviewLine: React.FC<{ text: string; className?: string }> = ({ text, className = '' }) => {
  for (const lead of LEADS) {
    const match = text.match(lead.re);
    if (!match) continue;
    const rest = text.replace(lead.re, match[1] || '');
    return (
      <span className={`inline-flex min-w-0 max-w-full items-center gap-1 ${className}`} data-preview-icon={lead.missed ? 'missed' : 'icon'}>
        {lead.icon(text)}
        <span className="truncate">{rest}</span>
      </span>
    );
  }
  return <span className={`truncate ${className}`}>{text}</span>;
};

/** Missed / declined call row inside a chat (WhatsApp style): icon, "Missed voice call", Call back. */
export const CallBubble: React.FC<{ label: string; video: boolean; missed: boolean; outgoing: boolean; meta: React.ReactNode; onCallBack?: () => void; isMine: boolean }> = ({ label, video, missed, outgoing, meta, onCallBack, isMine }) => (
  <div data-testid="call-bubble" className={`flex min-w-[210px] items-center gap-3 rounded-lg px-2.5 py-2 text-[#111B21] shadow-[0_1px_0.5px_rgba(11,20,26,0.13)] ${isMine ? 'bg-[#D9FDD3]' : 'bg-white'}`}>
    <span className={`grid h-10 w-10 shrink-0 place-items-center rounded-full ${missed ? 'bg-[#FDE2E4]' : 'bg-black/[0.06]'}`}>
      <CallIcon video={video} direction={missed ? 'missed' : outgoing ? 'outgoing' : 'incoming'} size={19} />
    </span>
    <span className="min-w-0 flex-1">
      <span className="block text-[14.5px] font-semibold leading-5">{label}</span>
      <span className="flex items-center justify-between gap-2">
        {onCallBack ? <button type="button" onClick={onCallBack} className="text-[13px] font-semibold text-[#0B5C3F]">Call back</button> : <span />}
        {meta}
      </span>
    </span>
  </div>
);

/** Notification text ("John: 🎤 Voice message" / "📞 Missed voice call"): the same real icons as the chat. */
export const NotificationText: React.FC<{ text: string }> = ({ text }) => {
  const split = text.indexOf(': ');
  const head = split > 0 && split < 80 ? text.slice(0, split + 2) : '';
  const tail = head ? text.slice(split + 2) : text;
  if (!/^(📞|🎤|📷|🎥|📎|🛍️|💰|✅|💵|🚫)/.test(tail)) return <>{text}</>;
  return <>{head}<PreviewLine text={tail} className="align-middle" /></>;
};
