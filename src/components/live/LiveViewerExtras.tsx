import React, { useEffect, useMemo, useRef, useState } from 'react';
import { collection, documentId, getDocs, query, where } from 'firebase/firestore';
import { BarChart3, EyeOff, ExternalLink, Gift, HelpCircle, MessageSquareReply, Pin, Shield, ShoppingBag, X } from 'lucide-react';
import { GiftMonimeSheet } from '../payments/PaymentPieces';
import { MONIME_WALLET_LINK, openMonime } from '../../config/payments';
import { auth, db } from '../../services/firebase';
import { api } from '../../services/api';
import { listenWallet } from '../../services/wallet';
import { UserAvatar } from '../UserAvatar';
import { VerifiedBadge } from '../VerifiedBadge';
import { LIVE_GIFTS, LIVE_STICKERS, SUPER_CHAT_TIERS, formatLeones, superChatTier } from '../../config/liveMoney';
import type { LiveComment, LiveRoomState } from '../../types';
import { friendlyError } from '../../services/friendlyError';

/** A paid message only counts when the live server listed its id (a typed copy never looks paid). */
export const isPaid = (comment: LiveComment, room: LiveRoomState | null) =>
  Boolean(comment.kind && comment.kind !== 'question' && room?.paidIds?.includes(comment.id));

const emojiOf = (comment: LiveComment) =>
  comment.kind === 'gift' ? LIVE_GIFTS.find(item => item.id === comment.gift)?.emoji || '🎁'
    : LIVE_STICKERS.find(item => item.id === comment.sticker)?.emoji || '⭐';

/** @Name → bold green. */
const withMentions = (text: string) => text.split(/(@[\p{L}\p{N}_.]+(?:\s[\p{Lu}][\p{L}]+)?)/u).map((part, index) =>
  part.startsWith('@') ? <span key={index} className="font-semibold text-[#7FD1AE]">{part}</span> : <React.Fragment key={index}>{part}</React.Fragment>);

/* ---------------------------------------------------------------- chat line */
const chatTime = (at: number) => {
  const seconds = Math.max(0, Math.round((Date.now() - at) / 1000));
  if (seconds < 60) return 'now';
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m`;
  return new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
};

export const ChatLine: React.FC<{ comment: LiveComment; paid: boolean; onReply?: () => void; actions?: React.ReactNode; hostId?: string; modIds?: string[] }> = ({ comment: c, paid, onReply, actions, hostId, modIds }) => {
  const fromHost = Boolean(c.isHost || (hostId && c.userId === hostId));
  const fromMod = !fromHost && Boolean(modIds?.includes(c.userId));
  if (paid && c.kind === 'superchat') {
    const tier = superChatTier(c.amount || 0);
    return (
      <div className="relative overflow-hidden rounded-lg text-sm" style={{ background: tier.bg, color: tier.text }}>
        <div className="flex items-center gap-2 px-3 py-2">
          <UserAvatar src={c.userAvatar} name={c.userName} size={28} />
          <div className="min-w-0 flex-1"><p className="truncate text-xs font-semibold opacity-80">{c.userName}</p><p className="text-sm font-bold">{formatLeones(c.amount || 0)}</p></div>
          {actions}
        </div>
        {c.text && <p className="break-words border-t border-black/10 px-3 py-2 text-[#1A1A1A]">{c.text}</p>}
      </div>
    );
  }
  if (paid && (c.kind === 'sticker' || c.kind === 'gift')) {
    return (
      <div className="flex items-center gap-3 rounded-lg bg-white/10 px-3 py-2 text-sm">
        <UserAvatar src={c.userAvatar} name={c.userName} size={28} />
        <div className="min-w-0 flex-1"><p className="truncate text-xs font-semibold text-neutral-300">{c.userName} · {formatLeones(c.amount || 0)}</p><p className="text-white">{c.kind === 'gift' ? c.text : 'sent a Super Sticker'}</p></div>
        <span className="ec-live-pop text-4xl" aria-hidden="true">{emojiOf(c)}</span>
        {actions}
      </div>
    );
  }
  return (
    <div data-testid="live-comment" data-host={fromHost ? 'true' : undefined} data-held={c.held ? 'true' : undefined}
      className={`group relative flex items-start gap-3 text-sm ${c.pending || c.held ? 'opacity-60' : ''} ${fromHost ? '-mx-2 rounded-lg bg-[#E41E3F]/15 px-2 py-1.5' : ''}`}>
      <UserAvatar src={c.userAvatar} name={c.userName} size={32} />
      <div className="min-w-0 flex-1">
        <p className="flex min-w-0 items-center gap-1.5 text-xs">
          <span className={`truncate font-semibold ${fromHost ? 'text-white' : 'text-neutral-300'}`}>{c.userName}</span>
          {c.userVerified && <span className="shrink-0" data-testid="live-comment-verified"><VerifiedBadge size={13} /></span>}
          {fromHost && <span className="shrink-0 rounded bg-[#E41E3F] px-1.5 py-px text-[10px] font-bold uppercase text-white">Host</span>}
          {fromMod && <span className="flex shrink-0 items-center gap-0.5 rounded bg-[#0B5C3F] px-1.5 py-px text-[10px] font-bold uppercase text-white" data-testid="live-comment-mod"><Shield size={10} />Mod</span>}
          {c.kind === 'question' && <span className="shrink-0 rounded bg-white/15 px-1.5 py-px text-[10px] font-bold uppercase text-white">Question</span>}
          <span className="shrink-0 text-neutral-500">{c.pending ? 'Sending…' : chatTime(c.createdAt)}</span>
        </p>
        {c.replyTo && <p className="mt-0.5 truncate border-l-2 border-white/30 pl-2 text-xs text-neutral-400">{c.replyTo.userName}: {c.replyTo.text}</p>}
        <p className="break-words text-white">{withMentions(c.text)}</p>
        {c.held && <p className="mt-0.5 flex items-center gap-1 text-[11px] text-neutral-400" data-testid="live-comment-held"><EyeOff size={11} />Hidden by the chat filter. Others can't see it.</p>}
      </div>
      {onReply && <button type="button" onClick={onReply} aria-label={`Reply to ${c.userName}`} className="grid h-7 w-7 shrink-0 place-items-center rounded-full text-neutral-400 hover:bg-white/10"><MessageSquareReply size={14} /></button>}
      {actions}
    </div>
  );
};

/* ------------------------------------------------------- super chat ticker */
export const SuperChatTicker: React.FC<{ comments: LiveComment[]; room: LiveRoomState | null; now: number }> = ({ comments, room, now }) => {
  const active = comments.filter(c => c.kind === 'superchat' && isPaid(c, room) && (c.pinUntil || 0) > now).slice(-8).reverse();
  if (!active.length) return null;
  return (
    <div aria-label="Super Chats" className="flex gap-2 overflow-x-auto border-b border-white/10 px-3 py-2 [scrollbar-width:none]">
      {active.map(c => { const tier = superChatTier(c.amount || 0); return (
        <span key={c.id} className="flex shrink-0 items-center gap-1.5 rounded-full py-1 pl-1 pr-3 text-xs font-bold" style={{ background: tier.bg, color: tier.text }}>
          <UserAvatar src={c.userAvatar} name={c.userName} size={20} />{formatLeones(c.amount || 0)}
        </span>
      ); })}
    </div>
  );
};

/* ------------------------------------------------------------ pinned bar */
export const PinnedBar: React.FC<{ room: LiveRoomState | null; canModerate: boolean; onUnpin: () => void }> = ({ room, canModerate, onUnpin }) => {
  const pinned = room?.pinned;
  if (!pinned) return null;
  return (
    <div role="status" aria-label="Pinned message" className="flex items-start gap-2 border-b border-white/10 bg-white/5 px-3 py-2 text-sm">
      <Pin size={14} className="mt-0.5 shrink-0 text-[#7FD1AE]" />
      <p className="min-w-0 flex-1"><span className="mr-1.5 text-xs font-semibold text-neutral-400">{pinned.userName}</span><span className="break-words text-white">{pinned.text}</span></p>
      {canModerate && <button type="button" onClick={onUnpin} aria-label="Unpin message" className="grid h-6 w-6 shrink-0 place-items-center rounded-full text-neutral-400 hover:bg-white/10"><X size={13} /></button>}
    </div>
  );
};

/* --------------------------------------------------------------- polls */
export const PollCard: React.FC<{ room: LiveRoomState | null; streamId: string; canModerate: boolean; signedIn: boolean; onMessage: (text: string) => void }> = ({ room, streamId, canModerate, signedIn, onMessage }) => {
  const poll = room?.poll;
  const storageKey = poll ? `echat:pollVote:${poll.id}` : '';
  const [voted, setVoted] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!storageKey) { setVoted(null); return; }
    try { const saved = localStorage.getItem(storageKey); setVoted(saved === null ? null : Number(saved)); } catch { setVoted(null); }
  }, [storageKey]);
  if (!poll) return null;
  const showResults = voted !== null || !poll.open || canModerate;
  const vote = async (option: number) => {
    if (!signedIn) { onMessage('Sign in to vote'); return; }
    setBusy(true);
    try {
      await api.liveRoomAction(streamId, 'vote', { pollId: poll.id, option });
      setVoted(option);
      try { localStorage.setItem(storageKey, String(option)); } catch { /* private mode */ }
    } catch (error) {
      const message = friendlyError(error, 'Could not vote');
      if (/already voted/i.test(message)) setVoted(-1);
      onMessage(message);
    } finally { setBusy(false); }
  };
  const moderate = (action: string) => void api.liveRoomAction(streamId, action).catch(error => onMessage(friendlyError(error, 'Could not update the poll')));
  return (
    <section aria-label="Live poll" className="rounded-lg bg-white/10 p-3 text-sm">
      <p className="flex items-center gap-1.5 text-xs font-semibold text-neutral-300"><BarChart3 size={14} />{poll.open ? 'Live poll' : 'Poll closed'} · {poll.total} {poll.total === 1 ? 'vote' : 'votes'}</p>
      <h3 className="mt-1 font-bold text-white">{poll.question}</h3>
      <div className="mt-2 space-y-1.5">
        {poll.options.map((option, index) => {
          const count = poll.counts?.[`o${index}`] || 0;
          const percent = poll.total ? Math.round((count / poll.total) * 100) : 0;
          return showResults ? (
            <div key={index} className="relative overflow-hidden rounded-lg bg-white/10 px-3 py-2">
              <span className="absolute inset-y-0 left-0 bg-[#0B5C3F] transition-all duration-500" style={{ width: `${percent}%` }} aria-hidden="true" />
              <span className="relative flex justify-between gap-2 font-semibold text-white"><span className="min-w-0 truncate">{option}{voted === index ? ' ✓' : ''}</span><span>{percent}%</span></span>
            </div>
          ) : (
            <button key={index} type="button" disabled={busy} onClick={() => void vote(index)} className="w-full rounded-lg bg-white/10 px-3 py-2 text-left font-semibold text-white hover:bg-white/20 disabled:opacity-60">{option}</button>
          );
        })}
      </div>
      {canModerate && <div className="mt-2 flex gap-2">
        {poll.open && <button type="button" onClick={() => moderate('poll-close')} className="h-8 rounded-lg bg-white/15 px-3 text-xs font-semibold text-white">End poll</button>}
        <button type="button" onClick={() => moderate('poll-clear')} className="h-8 rounded-lg bg-white/15 px-3 text-xs font-semibold text-white">Remove</button>
      </div>}
    </section>
  );
};

/* ------------------------------------------------- big question on video */
export const QuestionOverlay: React.FC<{ room: LiveRoomState | null }> = ({ room }) => {
  const q = room?.question;
  if (!q) return null;
  return (
    <div role="status" aria-label="Question on screen" className="pointer-events-none absolute inset-x-3 bottom-14 z-20 mx-auto max-w-xl rounded-lg bg-white p-3 text-[#1A1A1A] shadow-lg animate-in fade-in slide-in-from-bottom-2">
      <p className="flex items-center gap-2 text-xs font-semibold text-[#0B5C3F]"><HelpCircle size={14} />Question from {q.userName}</p>
      <p className="mt-1 break-words text-base font-bold leading-snug sm:text-lg">{q.text}</p>
    </div>
  );
};

/* --------------------------------------------- product card on the video */
export const ProductPopup: React.FC<{ room: LiveRoomState | null; onBuy: (productId: string) => void; inline?: boolean }> = ({ room, onBuy, inline }) => {
  const product = room?.product;
  const [closedId, setClosedId] = useState('');
  if (!product || closedId === `${product.id}:${product.at}`) return null;
  return (
    <div onClick={event => event.stopPropagation()} className={`${inline ? 'relative w-full' : 'absolute bottom-14 left-3 z-20 w-[min(320px,calc(100%-24px))] shadow-lg'} flex items-center gap-3 rounded-lg bg-white p-2 pr-3 text-[#1A1A1A] animate-in fade-in slide-in-from-bottom-2`}>
      {product.photo ? <img src={product.photo} alt="" className="h-14 w-14 shrink-0 rounded-md object-cover" /> : <span className="grid h-14 w-14 shrink-0 place-items-center rounded-md bg-[#F0F2F5]"><ShoppingBag size={20} /></span>}
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-semibold">{product.title}</p>
        <p className="text-sm font-bold text-[#0B5C3F]">{formatLeones(product.price)}</p>
      </div>
      <button type="button" onClick={() => onBuy(product.id)} className="h-9 shrink-0 rounded-lg bg-[#0B5C3F] px-3 text-sm font-semibold text-white hover:bg-[#094A33]">Buy Now</button>
      <button type="button" onClick={() => setClosedId(`${product.id}:${product.at}`)} aria-label="Hide product" className="absolute -right-2 -top-2 grid h-6 w-6 place-items-center rounded-full bg-[#1A1A1A] text-white"><X size={12} /></button>
    </div>
  );
};

/* -------------------------------------- gifts / stickers fly over the video */
export const GiftLayer: React.FC<{ comments: LiveComment[]; room: LiveRoomState | null }> = ({ comments, room }) => {
  const seen = useRef<Set<string> | null>(null);
  const [flying, setFlying] = useState<Array<{ key: string; emoji: string; name: string; big: boolean; top: number }>>([]);
  useEffect(() => {
    const paid = comments.filter(c => (c.kind === 'gift' || c.kind === 'sticker') && isPaid(c, room));
    if (!seen.current) { seen.current = new Set(paid.map(c => c.id)); return; } // don't replay old gifts on open
    const fresh = paid.filter(c => !seen.current!.has(c.id));
    if (!fresh.length) return;
    fresh.forEach(c => seen.current!.add(c.id));
    const items = fresh.slice(-4).map(c => ({ key: c.id, emoji: emojiOf(c), name: c.userName, big: (c.amount || 0) >= 20_000, top: 15 + Math.floor(Math.random() * 45) }));
    setFlying(current => [...current, ...items]);
    // Not cleared on re-render: new chat messages must not cancel the removal of gifts already flying.
    window.setTimeout(() => setFlying(current => current.filter(item => !items.includes(item))), 3200);
  }, [comments, room]);
  return (
    <div className="pointer-events-none absolute inset-0 z-20 overflow-hidden" aria-live="polite">
      <style>{`@keyframes ecLiveFly{0%{transform:translateX(-30%) scale(.6);opacity:0}15%{opacity:1}50%{transform:translateX(150%) scale(1.15)}100%{transform:translateX(330%) scale(.9);opacity:0}}@keyframes ecLivePop{0%{transform:scale(.4)}60%{transform:scale(1.25)}100%{transform:scale(1)}}.ec-live-pop{display:inline-block;animation:ecLivePop .6s ease-out}`}</style>
      {flying.map(item => (
        <div key={item.key} className="absolute left-0 flex items-center gap-2" style={{ top: `${item.top}%`, animation: 'ecLiveFly 3s ease-in-out forwards' }}>
          <span className={item.big ? 'text-7xl' : 'text-5xl'}>{item.emoji}</span>
          <span className="rounded-full bg-black/60 px-2 py-0.5 text-xs font-semibold text-white">{item.name}</span>
        </div>
      ))}
    </div>
  );
};

/* ------------------------------------------------------- shared sheet */
export const Sheet: React.FC<{ title: string; onClose: () => void; children: React.ReactNode }> = ({ title, onClose, children }) => (
  <div className="absolute inset-0 z-[65] flex items-end justify-center bg-black/50 sm:items-center" onClick={onClose}>
    <section role="dialog" aria-label={title} onClick={event => event.stopPropagation()} className="flex max-h-[80%] w-full max-w-md flex-col rounded-t-lg bg-[#212121] text-white sm:rounded-lg animate-in slide-in-from-bottom">
      <header className="flex items-center justify-between border-b border-white/10 px-4 py-3">
        <h2 className="text-base font-bold">{title}</h2>
        <button type="button" onClick={onClose} aria-label={`Close ${title}`} className="grid h-9 w-9 place-items-center rounded-full hover:bg-white/10"><X size={18} /></button>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto p-4">{children}</div>
    </section>
  </div>
);

/* ------------------------------------------ pay: Super Chat / Stickers / Gifts */
export const PaySheet: React.FC<{
  streamId: string; userId: string; hostName: string; hostId?: string; initialTab: 'superchat' | 'sticker' | 'gift';
  features: { superChat: boolean; superStickers: boolean; gifts: boolean };
  onClose: () => void; onSent: (text: string) => void; onTopUp: () => void;
}> = ({ streamId, userId, hostName, hostId = '', initialTab, features, onClose, onSent, onTopUp }) => {
  void onTopUp;
  const [monime, setMonime] = useState<'wallet' | 'direct' | null>(null);
  const tabs = ([['superchat', 'Super Chat', features.superChat], ['sticker', 'Stickers', features.superStickers], ['gift', 'Gifts', features.gifts]] as const).filter(item => item[2]);
  const [tab, setTab] = useState<'superchat' | 'sticker' | 'gift'>(tabs.some(item => item[0] === initialTab) ? initialTab : tabs[0]?.[0] || 'gift');
  const [amount, setAmount] = useState<number>(SUPER_CHAT_TIERS[1].amount);
  const [message, setMessage] = useState('');
  const [choice, setChoice] = useState('');
  const [balance, setBalance] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  // Wallets are kept under the Firebase login id (older accounts have a different app id).
  const walletId = auth.currentUser?.uid || userId;
  useEffect(() => walletId ? listenWallet(walletId, wallet => setBalance(wallet.balance), () => setBalance(null)) : undefined, [walletId]);
  const tier = superChatTier(amount);
  const price = tab === 'superchat' ? amount : tab === 'sticker' ? LIVE_STICKERS.find(item => item.id === choice)?.amount || 0 : LIVE_GIFTS.find(item => item.id === choice)?.amount || 0;
  const short = balance !== null && price > balance;
  const giftLabel = `${tab === 'gift' ? LIVE_GIFTS.find(item => item.id === choice)?.name || 'Gift' : tab === 'sticker' ? 'Super Sticker' : 'Super Chat'} for ${hostName}`;
  const send = async () => {
    if (!price) { setProblem(tab === 'gift' ? 'Choose a gift.' : 'Choose a sticker.'); return; }
    setBusy(true); setProblem('');
    try {
      await api.liveRoomAction(streamId, 'pay', tab === 'superchat' ? { kind: 'superchat', amount, text: message.trim() } : tab === 'sticker' ? { kind: 'sticker', stickerId: choice } : { kind: 'gift', giftId: choice });
      onSent(tab === 'superchat' ? `Super Chat sent · ${formatLeones(amount)}` : tab === 'gift' ? 'Gift sent' : 'Sticker sent');
      onClose();
    } catch (error) { setProblem(friendlyError(error, 'Could not send. Try again.')); }
    finally { setBusy(false); }
  };
  if (!tabs.length) return <Sheet title="Support" onClose={onClose}><p className="text-sm text-neutral-300">{hostName} turned off Super Chat and Gifts for this live.</p></Sheet>;
  return (
    <Sheet title={`Support ${hostName}`} onClose={onClose}>
      <div role="tablist" className="mb-4 grid gap-1 rounded-lg bg-white/10 p-1" style={{ gridTemplateColumns: `repeat(${tabs.length}, 1fr)` }}>
        {tabs.map(([id, label]) => <button key={id} type="button" role="tab" aria-selected={tab === id} onClick={() => { setTab(id); setChoice(''); setProblem(''); }} className={`h-9 rounded-md text-sm font-semibold ${tab === id ? 'bg-white text-[#1A1A1A]' : 'text-neutral-300'}`}>{label}</button>)}
      </div>
      {tab === 'superchat' && <>
        <div className="grid grid-cols-3 gap-2">
          {SUPER_CHAT_TIERS.map(item => <button key={item.amount} type="button" onClick={() => setAmount(item.amount)} aria-pressed={amount === item.amount} className={`rounded-lg border px-2 py-2 text-sm font-bold ${amount === item.amount ? 'border-white' : 'border-transparent'}`} style={{ background: item.bg, color: item.text }}>{formatLeones(item.amount)}</button>)}
        </div>
        <p className="mt-2 text-xs text-neutral-400">{tier.pinMinutes ? `Stays at the top of chat for ${tier.pinMinutes} min.` : 'Highlighted in chat.'} Up to {tier.maxChars} letters.</p>
        <textarea value={message} onChange={event => setMessage(event.target.value.slice(0, tier.maxChars))} rows={2} placeholder="Say something nice (optional)" aria-label="Super Chat message" className="mt-2 w-full resize-none rounded-lg bg-white/10 px-3 py-2 text-sm text-white outline-none placeholder:text-neutral-500 focus:bg-white/15" />
      </>}
      {tab !== 'superchat' && <div className="grid grid-cols-3 gap-2">
        {(tab === 'gift' ? LIVE_GIFTS : LIVE_STICKERS).map(item => <button key={item.id} type="button" onClick={() => setChoice(item.id)} aria-pressed={choice === item.id} className={`flex flex-col items-center rounded-lg border py-3 ${choice === item.id ? 'border-white bg-white/15' : 'border-white/10 bg-white/5'}`}>
          <span className="text-4xl" aria-hidden="true">{item.emoji}</span><span className="mt-1 text-xs font-semibold">{item.name}</span><span className="text-xs text-neutral-300">{formatLeones(item.amount)}</span>
        </button>)}
      </div>}
      <p className="mt-4 flex items-center justify-between text-sm"><span className="text-neutral-400">Echat Wallet</span><span className="font-semibold">{balance === null ? '…' : formatLeones(balance)}</span></p>
      {(problem || short) && <div role="alert" className="mt-2 rounded-lg bg-[#FFF4E5] px-3 py-2 text-sm text-[#1A1A1A]">
        {problem || `Not enough in Wallet. Your balance: ${formatLeones(balance || 0)}`}
        {(short || /wallet/i.test(problem)) && price > 0 && <div className="mt-2 grid gap-2">
          <button type="button" onClick={() => { openMonime(MONIME_WALLET_LINK, { purpose: 'wallet', label: 'Add money to Wallet' }); setMonime('wallet'); }} className="flex h-10 items-center justify-center gap-1.5 rounded-lg bg-[#0B5C3F] text-sm font-semibold text-white"><ExternalLink size={15} />Add Money to Wallet</button>
          <button type="button" onClick={() => { openMonime(MONIME_WALLET_LINK, { purpose: 'gift', amount: price, label: giftLabel, recipientId: hostId, recipientName: hostName }); setMonime('direct'); }} className="flex h-10 items-center justify-center gap-1.5 rounded-lg bg-[#E4E6EB] text-sm font-semibold text-[#050505]"><ExternalLink size={15} />Pay Direct with Monime - {formatLeones(price)}</button>
        </div>}
      </div>}
      {monime && <GiftMonimeSheet mode={monime} amount={price} label={giftLabel} recipientId={hostId} recipientName={hostName} onClose={() => setMonime(null)} />}
      <button type="button" onClick={() => void send()} disabled={busy || !price || short} className="mt-3 flex h-11 w-full items-center justify-center gap-2 rounded-lg bg-[#0B5C3F] text-sm font-semibold text-white hover:bg-[#094A33] disabled:opacity-50"><Gift size={16} />{busy ? 'Sending…' : price ? `Send ${formatLeones(price)}` : 'Send'}</button>
      <p className="mt-2 text-center text-xs text-neutral-500">The money goes to {hostName}'s Echat Wallet.</p>
    </Sheet>
  );
};

/* ------------------------------------------------------------------ Q&A */
export const QaSheet: React.FC<{ comments: LiveComment[]; room: LiveRoomState | null; canModerate: boolean; signedIn: boolean; streamId: string; onAsk: (text: string) => Promise<void>; onClose: () => void; onMessage: (text: string) => void }> = ({ comments, room, canModerate, signedIn, streamId, onAsk, onClose, onMessage }) => {
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const questions = comments.filter(c => c.kind === 'question').slice().reverse();
  const ask = async () => {
    if (!draft.trim()) return;
    setBusy(true);
    try { await onAsk(draft.trim()); setDraft(''); onMessage('Question sent'); } catch (error) { onMessage(friendlyError(error, 'Could not send your question')); }
    finally { setBusy(false); }
  };
  const show = (id: string) => void api.liveRoomAction(streamId, id ? 'show-question' : 'hide-question', { commentId: id }).catch(error => onMessage(friendlyError(error, 'Could not show it')));
  return (
    <Sheet title={`Q&A · ${questions.length}`} onClose={onClose}>
      {signedIn && !canModerate && <div className="mb-4 flex gap-2">
        <input value={draft} onChange={event => setDraft(event.target.value.slice(0, 200))} onKeyDown={event => { if (event.key === 'Enter') void ask(); }} placeholder="Ask the host a question" aria-label="Ask a question" className="min-w-0 flex-1 rounded-lg bg-white/10 px-3 py-2.5 text-sm text-white outline-none placeholder:text-neutral-500" />
        <button type="button" onClick={() => void ask()} disabled={busy || !draft.trim()} className="h-10 rounded-lg bg-[#0B5C3F] px-4 text-sm font-semibold text-white disabled:opacity-50">Ask</button>
      </div>}
      {canModerate && room?.question && <button type="button" onClick={() => show('')} className="mb-3 h-9 w-full rounded-lg bg-white/15 text-sm font-semibold">Take question off screen</button>}
      {questions.length === 0 ? <p className="py-6 text-center text-sm text-neutral-400">No questions yet.</p> : <ul className="space-y-2">
        {questions.map(q => <li key={q.id} className="flex items-start gap-3 rounded-lg bg-white/5 p-3">
          <UserAvatar src={q.userAvatar} name={q.userName} size={28} />
          <div className="min-w-0 flex-1"><p className="text-xs font-semibold text-neutral-400">{q.userName}{q.answered ? ' · Answered' : ''}</p><p className="break-words text-sm">{q.text}</p></div>
          {canModerate && <button type="button" onClick={() => show(q.id)} disabled={room?.question?.id === q.id} className="h-8 shrink-0 rounded-lg bg-[#0B5C3F] px-3 text-xs font-semibold text-white disabled:opacity-50">{room?.question?.id === q.id ? 'On screen' : 'Show'}</button>}
        </li>)}
      </ul>}
    </Sheet>
  );
};

/* ------------------------------------------------------------------ shop */
export interface ShopItem { id: string; title: string; price: number; currency: string; photo: string; status: string }
export function useLiveProducts(productIds: string[] | undefined): ShopItem[] {
  const key = (productIds || []).slice(0, 10).join(',');
  const [items, setItems] = useState<ShopItem[]>([]);
  useEffect(() => {
    const ids = key ? key.split(',') : [];
    if (!ids.length) { setItems([]); return; }
    let alive = true;
    void getDocs(query(collection(db, 'echat_v2_market_listings'), where(documentId(), 'in', ids))).then(snapshot => {
      if (!alive) return;
      setItems(snapshot.docs.map(item => { const v = item.data(); return { id: item.id, title: String(v.title || 'Item'), price: Number(v.price || 0), currency: String(v.currency || 'Le'), photo: Array.isArray(v.photos) ? String(v.photos[0] || '') : '', status: String(v.status || 'active') }; }));
    }).catch(() => { if (alive) setItems([]); });
    return () => { alive = false; };
  }, [key]);
  return items;
}

export const ShopSheet: React.FC<{ items: ShopItem[]; room: LiveRoomState | null; canModerate: boolean; streamId: string; onBuy: (id: string) => void; onClose: () => void; onMessage: (text: string) => void }> = ({ items, room, canModerate, streamId, onBuy, onClose, onMessage }) => {
  const spotlight = (id: string) => void api.liveRoomAction(streamId, id ? 'spotlight' : 'spotlight-clear', { productId: id }).then(() => onMessage(id ? 'Showing on the live' : 'Removed from the live')).catch(error => onMessage(friendlyError(error, 'Could not show it')));
  return (
    <Sheet title="Shop this live" onClose={onClose}>
      {items.length === 0 ? <p className="py-6 text-center text-sm text-neutral-400">No items in this live.</p> : <ul className="space-y-2">
        {items.map(item => <li key={item.id} className="flex items-center gap-3 rounded-lg bg-white/5 p-2">
          {item.photo ? <img src={item.photo} alt="" className="h-14 w-14 shrink-0 rounded-md object-cover" /> : <span className="grid h-14 w-14 shrink-0 place-items-center rounded-md bg-white/10"><ShoppingBag size={18} /></span>}
          <div className="min-w-0 flex-1"><p className="truncate text-sm font-semibold">{item.title}</p><p className="text-sm font-bold text-[#7FD1AE]">{formatLeones(item.price)}</p>{item.status === 'sold' && <p className="text-xs text-neutral-400">Sold</p>}</div>
          {canModerate
            ? <button type="button" onClick={() => spotlight(room?.product?.id === item.id ? '' : item.id)} className="h-9 shrink-0 rounded-lg bg-white/15 px-3 text-xs font-semibold">{room?.product?.id === item.id ? 'Hide' : 'Show on live'}</button>
            : <button type="button" disabled={item.status === 'sold'} onClick={() => onBuy(item.id)} className="h-9 shrink-0 rounded-lg bg-[#0B5C3F] px-3 text-sm font-semibold text-white disabled:opacity-50">Buy Now</button>}
        </li>)}
      </ul>}
    </Sheet>
  );
};

/* ----------------------------------------------------------- guest invite */
export const GuestInvitePrompt: React.FC<{ hostName: string; busy: boolean; onJoin: () => void; onDecline: () => void }> = ({ hostName, busy, onJoin, onDecline }) => (
  <div className="absolute inset-0 z-[66] grid place-items-center bg-black/60 p-4">
    <section role="alertdialog" aria-label="Join the live" className="w-full max-w-sm rounded-lg bg-white p-5 text-[#1A1A1A]">
      <h2 className="text-lg font-bold">Join the live?</h2>
      <p className="mt-2 text-sm text-[#65676B]">{hostName} invited you to join on camera. Everyone watching will see and hear you.</p>
      <div className="mt-5 flex gap-2">
        <button type="button" onClick={onDecline} disabled={busy} className="h-11 flex-1 rounded-lg bg-[#E4E6EB] text-sm font-semibold">Not now</button>
        <button type="button" onClick={onJoin} disabled={busy} className="h-11 flex-1 rounded-lg bg-[#0B5C3F] text-sm font-semibold text-white disabled:opacity-60">{busy ? 'Joining…' : 'Join live'}</button>
      </div>
    </section>
  </div>
);

/* -------------------------------------------------- guest video tiles */
export interface GuestTile { identity: string; name: string; track: { attach: (el: HTMLMediaElement) => HTMLMediaElement; detach: (el?: HTMLMediaElement) => unknown } }
const TileVideo: React.FC<{ tile: GuestTile }> = ({ tile }) => {
  const ref = useRef<HTMLVideoElement | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    tile.track.attach(el);
    return () => { tile.track.detach(el); };
  }, [tile.track]);
  return <video ref={ref} autoPlay playsInline muted className="h-full w-full object-cover" />;
};
/** Split screen: the host's video keeps the left side, guests share the right side. */
export const GuestTiles: React.FC<{ tiles: GuestTile[]; className?: string }> = ({ tiles, className = '' }) => {
  const visible = useMemo(() => tiles.slice(0, 3), [tiles]);
  if (!visible.length) return null;
  return (
    <div className={`absolute inset-y-0 right-0 z-10 grid w-1/2 gap-0.5 bg-black ${className}`} style={{ gridTemplateRows: `repeat(${visible.length}, 1fr)` }}>
      {visible.map(tile => <div key={tile.identity} className="relative min-h-0 overflow-hidden bg-neutral-900">
        <TileVideo tile={tile} />
        <span className="absolute bottom-1 left-1 max-w-[90%] truncate rounded bg-black/60 px-1.5 py-0.5 text-[11px] font-semibold text-white">{tile.name}</span>
      </div>)}
    </div>
  );
};
