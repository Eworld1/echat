import { PreviewLine } from './ChatIcons';
import { friendlyError } from '../../services/friendlyError';
import React, { useEffect, useRef, useState } from 'react';
import { Copy, CornerUpLeft, Flag, Forward, Info, Languages, Loader2, Pencil, Reply, Trash2, X, Star } from 'lucide-react';
import { useBackButton } from '../../hooks/useBackButton';

/**
 * WhatsApp-style chat actions shared by the private chat (and group chat when it exists):
 * swipe-to-reply + long-press, the action sheet, the "Delete for everyone / Delete for me" box,
 * confirm dialogs, reply quotes and the voice-note preview player.
 */

const SWIPE_TRIGGER = 64;
const LONG_PRESS_MS = 450;

/** Wraps one message: swipe left/right to reply, long-press (or right-click) to open the menu. */
export const SwipeableMessage: React.FC<{
  id: string;
  isMine: boolean;
  highlighted?: boolean;
  onReply: () => void;
  onLongPress: () => void;
  children: React.ReactNode;
}> = ({ id, isMine, highlighted, onReply, onLongPress, children }) => {
  const [dx, setDxState] = useState(0);
  // The live offset is kept in a ref too: pointerup must see the latest value, not the last render's.
  const dxRef = useRef(0);
  const setDx = (value: number) => { dxRef.current = value; setDxState(value); };
  const start = useRef<{ x: number; y: number; pointerId: number; locked: 'x' | 'y' | null } | null>(null);
  const pressTimer = useRef<number | undefined>(undefined);
  const longPressed = useRef(false);

  const cancelPress = () => { window.clearTimeout(pressTimer.current); pressTimer.current = undefined; };
  const reset = () => { cancelPress(); start.current = null; setDx(0); };

  const onPointerDown = (event: React.PointerEvent) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    longPressed.current = false;
    start.current = { x: event.clientX, y: event.clientY, pointerId: event.pointerId, locked: null };
    cancelPress();
    pressTimer.current = window.setTimeout(() => {
      longPressed.current = true;
      setDx(0);
      navigator.vibrate?.(20);
      onLongPress();
    }, LONG_PRESS_MS);
  };
  const onPointerMove = (event: React.PointerEvent) => {
    const s = start.current;
    if (!s || s.pointerId !== event.pointerId) return;
    const moveX = event.clientX - s.x;
    const moveY = event.clientY - s.y;
    if (Math.abs(moveX) > 8 || Math.abs(moveY) > 8) cancelPress();
    if (!s.locked && (Math.abs(moveX) > 10 || Math.abs(moveY) > 10)) s.locked = Math.abs(moveX) > Math.abs(moveY) ? 'x' : 'y';
    if (s.locked === 'x' && !longPressed.current) setDx(Math.max(-90, Math.min(90, moveX)));
  };
  const onPointerUp = () => {
    const swiped = Math.abs(dxRef.current) >= SWIPE_TRIGGER && !longPressed.current;
    reset();
    if (swiped) { navigator.vibrate?.(15); onReply(); }
  };

  useEffect(() => () => cancelPress(), []);
  const progress = Math.min(1, Math.abs(dx) / SWIPE_TRIGGER);

  return (
    <div
      id={`msg-${id}`}
      className={`relative max-w-[82%] touch-pan-y select-none sm:max-w-[70%] ${isMine ? 'self-end' : 'self-start'} ${highlighted ? 'ec-msg-highlight' : ''}`}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={reset}
      onPointerLeave={() => { if (start.current) onPointerUp(); }}
      onContextMenu={event => { event.preventDefault(); cancelPress(); onLongPress(); }}
      onClickCapture={event => { if (longPressed.current) { event.preventDefault(); event.stopPropagation(); longPressed.current = false; } }}
    >
      <span
        aria-hidden="true"
        className={`pointer-events-none absolute top-1/2 grid h-8 w-8 -translate-y-1/2 place-items-center rounded-full bg-white text-slate-600 shadow ${dx >= 0 ? '-left-10' : '-right-10'}`}
        style={{ opacity: progress, transform: `translateY(-50%) scale(${0.6 + progress * 0.4})` }}
      >
        <Reply size={16} className={dx < 0 ? 'scale-x-[-1]' : ''} />
      </span>
      <div style={{ transform: dx ? `translateX(${dx}px)` : undefined, transition: dx ? 'none' : 'transform 180ms ease' }}>{children}</div>
    </div>
  );
};

/** "Moses" + preview inside a bubble (tap scrolls to the original) or above the composer. */
export const ReplyQuote: React.FC<{ name: string; preview: string; isMine?: boolean; onClick?: () => void; onClose?: () => void; compact?: boolean }> = ({ name, preview, isMine, onClick, onClose, compact }) => {
  const box = `flex min-w-0 items-stretch overflow-hidden rounded-md text-left ${onClose ? 'bg-[#F0F2F5]' : 'bg-black/[0.05]'}`;
  const body = (
    <>
      <span className={`w-1 shrink-0 ${isMine ? 'bg-[#0B5C3F]' : 'bg-[#00A884]'}`} />
      <span className="min-w-0 flex-1 px-2.5 py-1.5">
        <span className={`block truncate text-xs font-bold ${isMine ? 'text-[#0B5C3F]' : 'text-[#008069]'}`}>{name}</span>
        <span className="flex min-w-0 text-xs text-[#54656F]"><PreviewLine text={preview} /></span>
      </span>
    </>
  );
  if (onClose) {
    return (
      <div className="mb-2 flex items-center gap-2 rounded-xl bg-slate-50 p-1.5 ring-1 ring-slate-200">
        <CornerUpLeft size={16} className="ml-1 shrink-0 text-emerald-600" />
        <div className={`${box} flex-1 bg-white`}>{body}</div>
        <button type="button" onClick={onClose} aria-label="Cancel reply" className="grid h-8 w-8 shrink-0 place-items-center rounded-full text-slate-500 hover:bg-slate-200"><X size={16} /></button>
      </div>
    );
  }
  return <button type="button" onClick={event => { event.stopPropagation(); onClick?.(); }} className={`${box} ${compact ? '' : 'mb-1.5'} w-full`}>{body}</button>;
};

/** Long-press menu: Reply, Copy, Edit (own text, 15 min), Delete. Bottom sheet on phones, small box on desktop. */
/** The reactions people can add to a message (Facebook-style emoji reactions). */
export const MESSAGE_REACTIONS = ['❤️', '👍', '😂', '😮', '😢', '🙏'];

export const MessageActionSheet: React.FC<{
  preview: string;
  canEdit: boolean;
  canCopy: boolean;
  onReply: () => void;
  onCopy: () => void;
  onEdit: () => void;
  onDelete: () => void;
  onClose: () => void;
  /** Reactions row (hidden when the message can't take reactions). */
  onReact?: (emoji: string | null) => void;
  myReaction?: string;
  onForward?: () => void;
  /** Someone else's message: Report. */
  onReport?: () => void;
  /** Group chats, my message: who has read it. */
  onInfo?: () => void;
  /** Echat Chat only: translate someone else's message (label: "Translate" or "Show original"). */
  onTranslate?: () => void;
  translateLabel?: string;
  /** Echat Chat: Star / Unstar (my private list of starred messages). */
  onStar?: () => void;
  starred?: boolean;
}> = ({ preview, canEdit, canCopy, onReply, onCopy, onEdit, onDelete, onClose, onReact, myReaction, onForward, onReport, onInfo, onTranslate, translateLabel = 'Translate', onStar, starred }) => {
  useBackButton(true, onClose);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);
  const item = 'flex min-h-12 w-full items-center gap-3 rounded-lg px-4 text-left text-[15px] font-semibold text-[#1A1A1A] hover:bg-[#F0F2F5]';
  return (
    <div className="fixed inset-0 z-[120] flex items-end justify-center bg-black/40 sm:items-center" onClick={onClose} role="presentation">
      <div role="menu" aria-label="Message options" onClick={event => event.stopPropagation()} className="w-full max-w-sm rounded-t-xl bg-white p-2 pb-[calc(0.75rem+env(safe-area-inset-bottom))] sm:rounded-xl sm:pb-2">
        {onReact && <div className="mx-1 mb-1 flex items-center justify-between rounded-full bg-[#F0F2F5] px-2 py-1" aria-label="React">
          {MESSAGE_REACTIONS.map(emoji => (
            <button key={emoji} type="button" onClick={() => onReact(myReaction === emoji ? null : emoji)} aria-label={`React ${emoji}`} aria-pressed={myReaction === emoji} data-testid="react-option"
              className={`grid h-11 w-11 place-items-center rounded-full text-[26px] transition-transform active:scale-90 ${myReaction === emoji ? 'bg-[#D9EDE3]' : 'hover:bg-white'}`}>{emoji}</button>
          ))}
        </div>}
        <p className="flex min-w-0 px-4 pb-2 pt-2 text-xs text-[#65676B]"><PreviewLine text={preview} /></p>
        <button type="button" role="menuitem" onClick={onReply} className={item}><Reply size={19} className="text-[#0B5C3F]" />Reply</button>
        {onForward && <button type="button" role="menuitem" onClick={onForward} className={item}><Forward size={19} className="text-[#0B5C3F]" />Forward</button>}
        {onStar && <button type="button" role="menuitem" onClick={onStar} className={item} data-testid="message-star"><Star size={19} className="text-[#F5B400]" fill={starred ? 'currentColor' : 'none'} />{starred ? 'Unstar' : 'Star'}</button>}
        {canCopy && <button type="button" role="menuitem" onClick={onCopy} className={item}><Copy size={19} className="text-[#65676B]" />Copy</button>}
        {onTranslate && <button type="button" role="menuitem" onClick={onTranslate} className={item} data-testid="message-translate"><Languages size={19} className="text-[#0B5C3F]" />{translateLabel}</button>}
        {canEdit && <button type="button" role="menuitem" onClick={onEdit} className={item}><Pencil size={19} className="text-[#65676B]" />Edit</button>}
        {onInfo && <button type="button" role="menuitem" onClick={onInfo} className={item}><Info size={19} className="text-[#65676B]" />Info</button>}
        {onReport && <button type="button" role="menuitem" onClick={onReport} className={item}><Flag size={19} className="text-[#65676B]" />Report</button>}
        <button type="button" role="menuitem" onClick={onDelete} className={`${item} text-red-600`}><Trash2 size={19} />Delete</button>
        <button type="button" onClick={onClose} className="mt-1 min-h-12 w-full rounded-lg bg-[#F0F2F5] text-[15px] font-semibold text-[#1A1A1A]">Cancel</button>
      </div>
    </div>
  );
};

/** Reactions under a message: each emoji with how many; tap to add / take back yours. */
export const ReactionChips: React.FC<{ reactions?: Record<string, string>; myId?: string; isMine: boolean; onToggle: (emoji: string) => void }> = ({ reactions, myId, isMine, onToggle }) => {
  const counts = new Map<string, number>();
  for (const emoji of Object.values(reactions || {})) counts.set(emoji, (counts.get(emoji) || 0) + 1);
  if (!counts.size) return null;
  const mine = myId ? reactions?.[myId] : undefined;
  return (
    <div data-testid="reaction-chips" className={`-mt-1.5 flex gap-1 px-1 ${isMine ? 'justify-end' : 'justify-start'}`}>
      {[...counts.entries()].map(([emoji, count]) => (
        <button key={emoji} type="button" onClick={() => onToggle(emoji)} aria-label={`${emoji} ${count}${mine === emoji ? ', yours' : ''}`}
          className={`relative z-[1] flex h-6 items-center gap-0.5 rounded-full bg-white px-1.5 text-[13px] leading-none ring-1 ${mine === emoji ? 'ring-[#0B5C3F]/50' : 'ring-black/10'}`}>
          <span>{emoji}</span>{count > 1 && <span className="text-[12px] font-semibold text-[#54656F]">{count}</span>}
        </button>
      ))}
    </div>
  );
};

/** "Forwarded" line on a forwarded message. */
export const ForwardedLabel: React.FC<{ isMine: boolean; from?: string }> = ({ isMine, from }) => (
  <span data-testid="forwarded-label" className={`flex min-w-0 items-center gap-1 px-1 pb-0.5 text-[12px] italic text-[#667781] ${isMine ? 'justify-end' : 'justify-start'}`}><Forward size={12} className="shrink-0" /><span className="truncate">Forwarded{from ? ` · from ${from}` : ''}</span></span>
);

const REPORT_REASONS = ['Spam or scam', 'Harassment or bullying', 'Hate speech', 'Nudity or sexual content', 'Violence or threats', 'Something else'];

/** Report a message: pick a reason, it goes to the Echat team with what the message said. */
export const ReportMessageSheet: React.FC<{ name: string; onSend: (reason: string) => Promise<void>; onClose: () => void; onBlock?: () => void;
  /** What is reported: a message (default), the person, or the group. */
  subject?: 'message' | 'person' | 'group';
  /** Asked after a reason is chosen; false = nothing is sent. */
  confirm?: (reason: string) => Promise<boolean>;
}> = ({ name, onSend, onClose, onBlock, subject = 'message', confirm }) => {
  useBackButton(true, onClose);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);
  const what = subject === 'person' ? 'this person' : subject === 'group' ? 'this group' : 'this message';
  const send = async (reason: string) => {
    if (confirm && !(await confirm(reason))) return;
    setBusy(reason); setError('');
    try { await onSend(reason); setDone(true); }
    catch (err) { setError(friendlyError(err, 'Could not send the report.')); }
    finally { setBusy(''); }
  };
  return (
    <div className="fixed inset-0 z-[125] flex items-end justify-center bg-black/40 sm:items-center" onClick={onClose} role="presentation">
      <div role="dialog" aria-modal="true" aria-label={`Report ${subject}`} data-testid="report-sheet" onClick={event => event.stopPropagation()} className="w-full max-w-sm rounded-t-xl bg-white p-2 pb-[calc(0.75rem+env(safe-area-inset-bottom))] sm:rounded-xl sm:pb-2">
        {done ? <div className="px-4 py-5 text-center">
          <p className="text-[17px] font-bold text-[#1A1A1A]">Thanks for reporting</p>
          <p className="mt-1 text-[14px] text-[#65676B]">The Echat team will look at {what}. {subject === 'group' ? 'The group' : name} won't know you reported it.</p>
          {onBlock && <button type="button" onClick={onBlock} className="mt-4 h-11 w-full rounded-lg bg-[#F0F2F5] text-[15px] font-semibold text-[#C62828]">Block {name}</button>}
          <button type="button" onClick={onClose} className="mt-2 h-11 w-full rounded-lg bg-[#0B5C3F] text-[15px] font-semibold text-white">Done</button>
        </div> : <>
          <p className="px-4 pb-1 pt-3 text-[17px] font-bold text-[#1A1A1A]">Why are you reporting {what}?</p>
          <p className="px-4 pb-2 text-[13px] text-[#65676B]">{name} won't know you reported it.</p>
          {REPORT_REASONS.map(reason => <button key={reason} type="button" disabled={Boolean(busy)} onClick={() => void send(reason)} data-testid="report-reason" className="flex min-h-12 w-full items-center justify-between rounded-lg px-4 text-left text-[15px] text-[#1A1A1A] hover:bg-[#F0F2F5] disabled:opacity-60">{reason}{busy === reason && <Loader2 size={17} className="animate-spin" />}</button>)}
          {error && <p role="alert" className="px-4 py-2 text-[13px] text-[#C62828]">{error}</p>}
          <button type="button" onClick={onClose} className="mt-1 min-h-12 w-full rounded-lg bg-[#F0F2F5] text-[15px] font-semibold text-[#1A1A1A]">Cancel</button>
        </>}
      </div>
    </div>
  );
};

/** WhatsApp delete box: centered, asks first, two clear choices. */
export const DeleteMessageModal: React.FC<{
  canDeleteForEveryone: boolean;
  busy: boolean;
  error?: string;
  onEveryone: () => void;
  onMe: () => void;
  onCancel: () => void;
}> = ({ canDeleteForEveryone, busy, error, onEveryone, onMe, onCancel }) => {
  useBackButton(true, () => { if (!busy) onCancel(); });
  return (
  <div className="fixed inset-0 z-[130] flex items-center justify-center bg-black/50 p-6" onClick={busy ? undefined : onCancel} role="presentation">
    <div role="alertdialog" aria-modal="true" aria-labelledby="delete-msg-title" onClick={event => event.stopPropagation()} className="w-full max-w-xs rounded-2xl bg-white p-5 shadow-2xl">
      <h2 id="delete-msg-title" className="text-lg font-bold text-slate-900">Delete message?</h2>
      <p className="mt-1 text-sm text-slate-500">{canDeleteForEveryone ? 'Delete for everyone removes it for both of you.' : 'This removes it only from your chat.'}</p>
      {error && <p role="alert" className="mt-2 text-sm font-semibold text-red-600">{error}</p>}
      <div className="mt-4 flex flex-col gap-2">
        {canDeleteForEveryone && <button type="button" disabled={busy} onClick={onEveryone} className="flex min-h-12 items-center justify-center gap-2 rounded-xl bg-red-600 px-4 text-[15px] font-bold text-white hover:bg-red-700 disabled:opacity-60">{busy ? <Loader2 size={18} className="animate-spin" /> : <span aria-hidden="true">🗑️</span>}Delete for everyone</button>}
        <button type="button" disabled={busy} onClick={onMe} className="flex min-h-12 items-center justify-center gap-2 rounded-xl bg-red-50 px-4 text-[15px] font-bold text-red-700 ring-1 ring-red-200 hover:bg-red-100 disabled:opacity-60"><span aria-hidden="true">🗑️</span>Delete for me</button>
        <button type="button" disabled={busy} onClick={onCancel} className="min-h-12 rounded-xl px-4 text-[15px] font-bold text-slate-600 hover:bg-slate-100 disabled:opacity-60">Cancel</button>
      </div>
    </div>
  </div>
);
};

export const ConfirmDialog: React.FC<{ title: string; message: string; confirmLabel: string; busy: boolean; error?: string; onConfirm: () => void; onCancel: () => void }> = ({ title, message, confirmLabel, busy, error, onConfirm, onCancel }) => {
  useBackButton(true, () => { if (!busy) onCancel(); });
  return (
  <div className="fixed inset-0 z-[130] flex items-center justify-center bg-black/50 p-6" onClick={busy ? undefined : onCancel} role="presentation">
    <div role="alertdialog" aria-modal="true" aria-labelledby="confirm-title" onClick={event => event.stopPropagation()} className="w-full max-w-xs rounded-2xl bg-white p-5 shadow-2xl">
      <h2 id="confirm-title" className="text-lg font-bold text-slate-900">{title}</h2>
      <p className="mt-1 text-sm text-slate-600">{message}</p>
      {error && <p role="alert" className="mt-2 text-sm font-semibold text-red-600">{error}</p>}
      <div className="mt-5 flex justify-end gap-2">
        <button type="button" disabled={busy} onClick={onCancel} className="min-h-11 rounded-xl px-4 text-sm font-bold text-slate-600 hover:bg-slate-100 disabled:opacity-60">Cancel</button>
        <button type="button" disabled={busy} onClick={onConfirm} className="flex min-h-11 items-center gap-2 rounded-xl bg-red-600 px-4 text-sm font-bold text-white hover:bg-red-700 disabled:opacity-60">{busy && <Loader2 size={16} className="animate-spin" />}{confirmLabel}</button>
      </div>
    </div>
  </div>
);
}
