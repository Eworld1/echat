import React, { useEffect, useRef, useState } from 'react';
import { CheckCircle2, Loader2, XCircle } from 'lucide-react';
import { api, invalidateApiReadCache, type MarketOffer, type MarketPayment } from '../../services/api';
import { assetUrl } from '../../services/apiBase';
import { friendlyError } from '../../services/friendlyError';
import { formatLe, type MarketCard, type MarketOfferCard, type MarketPaymentCard } from '../../../server/messagePreview';

/**
 * Marketplace inside eChat chat (Facebook style): the listing card ("Hi, is this still available?"),
 * Offer cards with Accept / Decline / Counter offer, and "Offer accepted ✅" / "Offer declined".
 * Offer state comes from the database (one shared list, refreshed when a card appears or is answered).
 */

// ----- shared offer state -----
const offers = new Map<string, MarketOffer>();
const listeners = new Set<() => void>();
let timer: number | undefined;
let loading: Promise<void> | null = null;
export function refreshOffers(): Promise<void> {
  if (loading) return loading;
  loading = api.getOffers().then(list => {
    offers.clear();
    list.forEach(item => offers.set(item.id, item));
    listeners.forEach(fn => fn());
  }).catch(() => { /* keep what we have */ }).finally(() => { loading = null; });
  return loading;
}
const refreshSoon = () => { window.clearTimeout(timer); timer = window.setTimeout(() => void refreshOffers(), 250); };
function useOffer(offerId: string): MarketOffer | undefined {
  const [, redraw] = useState(0);
  useEffect(() => {
    const update = () => redraw(value => value + 1);
    listeners.add(update);
    refreshSoon();
    return () => { listeners.delete(update); };
  }, [offerId]);
  return offers.get(offerId);
}

export const openListing = (listingId: string) => {
  window.history.pushState({ echatApp: true, tab: 'marketplace' }, '', `/marketplace/listing/${encodeURIComponent(listingId)}`);
  window.dispatchEvent(new Event('echat:navigate'));
};

const shell = (isMine: boolean, tail: boolean) => `relative w-[270px] max-w-full overflow-hidden rounded-lg text-[14.5px] leading-[19px] text-[#111B21] shadow-[0_1px_0.5px_rgba(11,20,26,0.13)] ${isMine ? 'bg-[#D9FDD3]' : 'bg-white'} ${tail ? (isMine ? 'rounded-tr-none' : 'rounded-tl-none') : ''}`;

const Photo: React.FC<{ src: string; title: string; onOpen: () => void; className?: string }> = ({ src, title, onOpen, className = '' }) => (
  <button type="button" onClick={onOpen} aria-label={`View listing: ${title}`} className={`block overflow-hidden bg-[#E9EDEF] ${className}`}>
    {src ? <img src={assetUrl(src)} alt="" loading="lazy" className="h-full w-full object-cover" /> : null}
  </button>
);

export const MarketChatCard: React.FC<{ card: MarketCard; isMine: boolean; myId?: string; tail?: boolean; meta: React.ReactNode }> = ({ card, isMine, myId = '', tail = false, meta }) => {
  if (card.type === 'listing') {
    return (
      <div className={shell(isMine, tail)}>
        <div className="p-[3px]"><Photo src={card.photo} title={card.title} onOpen={() => openListing(card.listingId)} className="aspect-[4/3] w-full rounded-md" /></div>
        <div className="px-2 pb-1.5 pt-1">
          <p className="whitespace-pre-wrap break-words">{card.text || 'Hi, is this still available?'}</p>
          <button type="button" onClick={() => openListing(card.listingId)} className="mt-1.5 block w-full rounded-md bg-black/[0.05] px-2.5 py-2 text-left">
            <span className="block text-[15px] font-bold">{formatLe(card.price)}</span>
            <span className="block truncate text-[13px] text-[#54656F]">{card.title}</span>
            <span className="mt-0.5 block text-[13px] font-semibold ec-tag">View listing</span>
          </button>
          <div className="mt-1 flex justify-end">{meta}</div>
        </div>
      </div>
    );
  }
  if (card.type === 'offer_status') {
    const accepted = card.status === 'accepted';
    const line = accepted
      ? (card.byId === myId ? 'You accepted the offer' : 'Seller accepted your offer')
      : (card.byId === myId ? 'You declined the offer' : 'The offer was declined');
    return (
      <div className={`${shell(isMine, tail)} px-2.5 pb-1.5 pt-2`}>
        <p className={`flex items-center gap-1.5 text-[15px] font-bold ${accepted ? 'text-[#0B5C3F]' : 'text-[#54656F]'}`}>{accepted ? <CheckCircle2 size={18} /> : <XCircle size={18} />}{accepted ? 'Offer accepted ✅' : 'Offer declined'}</p>
        <p className="mt-0.5 text-[13.5px]">{line}: <b>{formatLe(card.amount)}</b> for {card.title}</p>
        {accepted && <p className="mt-0.5 text-[12.5px] text-[#54656F]">The listing is now marked “Pending sale”. Arrange the meet-up here in chat.</p>}
        <div className="mt-1 flex justify-end">{meta}</div>
      </div>
    );
  }
  if (card.type === 'payment') return <PaymentCard card={card} isMine={isMine} myId={myId} tail={tail} meta={meta} />;
  return <OfferCard card={card} isMine={isMine} myId={myId} tail={tail} meta={meta} />;
};

const OfferCard: React.FC<{ card: MarketOfferCard; isMine: boolean; myId: string; tail: boolean; meta: React.ReactNode }> = ({ card, isMine, myId, tail, meta }) => {
  const offer = useOffer(card.offerId);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [countering, setCountering] = useState(false);
  const [counter, setCounter] = useState('');
  const sentByMe = card.fromId === myId || isMine;
  const latest = !offer || (offer.round || 1) === card.round;
  const status = !offer ? 'loading' : !latest ? 'countered' : offer.status;
  const canAnswer = Boolean(!sentByMe && offer && latest && offer.status === 'pending');
  // The buttons appear once the offer has loaded: keep them in view when this card is at the bottom of the chat.
  const cardRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = cardRef.current;
    if (!canAnswer || !el) return;
    const box = el.getBoundingClientRect();
    if (box.top < window.innerHeight && box.bottom > window.innerHeight - 220) el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [canAnswer, countering]);
  const headline = sentByMe
    ? `You ${card.kind === 'counter' ? 'sent a counter offer of' : 'offered'} ${formatLe(card.amount)}`
    : `${card.fromName} ${card.kind === 'counter' ? 'sent a counter offer of' : 'offered'} ${formatLe(card.amount)}`;

  const answer = async (action: 'accept' | 'decline' | 'counter') => {
    const amount = action === 'counter' ? Math.round(Number(counter.replace(/[^\d]/g, ''))) : undefined;
    if (action === 'counter' && !amount) { setError('Enter your counter offer in Leones.'); return; }
    setBusy(action); setError('');
    try {
      await api.respondOffer(card.offerId, action, amount);
      setCountering(false); setCounter('');
      // The new card comes live; also reload this chat in case the live connection is down.
      const partnerId = card.fromId;
      invalidateApiReadCache('dm:conversations', myId);
      invalidateApiReadCache(`dm:conversation:${partnerId}`, myId);
      window.dispatchEvent(new CustomEvent('echat:dm-refresh', { detail: partnerId }));
      await refreshOffers();
    }
    catch (err) { setError(friendlyError(err, 'Could not answer the offer. Please try again.')); await refreshOffers(); }
    finally { setBusy(''); }
  };

  const pill = {
    loading: { text: '…', cls: 'bg-black/[0.06] text-[#54656F]' },
    pending: { text: sentByMe ? 'Waiting for an answer' : 'New offer', cls: 'bg-[#FFF4E5] text-[#8A5300]' },
    accepted: { text: 'Accepted ✅', cls: 'bg-[#E7F1EC] text-[#0B5C3F]' },
    declined: { text: 'Declined', cls: 'bg-black/[0.06] text-[#54656F]' },
    countered: { text: 'Countered', cls: 'bg-black/[0.06] text-[#54656F]' }
  }[status];

  return (
    <div ref={cardRef} className={`${shell(isMine, tail)} scroll-mb-2 p-2`} aria-label="Offer">
      <div className="flex gap-2.5">
        <Photo src={card.photo} title={card.title} onOpen={() => openListing(card.listingId)} className="h-16 w-16 shrink-0 rounded-md" />
        <div className="min-w-0 flex-1">
          <p className="text-[12px] font-semibold uppercase tracking-wide text-[#54656F]">{card.kind === 'counter' ? 'Counter offer' : 'Offer'}</p>
          <p className="text-[14.5px] font-semibold leading-5">{headline}</p>
          <p className="truncate text-[13px] text-[#54656F]">for {card.title} · listed at {formatLe(card.price)}</p>
        </div>
      </div>
      <div className="mt-2 flex items-center justify-between gap-2">
        <span className={`rounded-full px-2 py-0.5 text-[12px] font-semibold ${pill.cls}`}>{pill.text}</span>
        {meta}
      </div>
      {canAnswer && !countering && (
        <div className="mt-2 grid grid-cols-3 gap-1.5">
          <button type="button" disabled={Boolean(busy)} onClick={() => void answer('accept')} className="flex min-h-9 items-center justify-center gap-1 rounded-md bg-[#0B5C3F] text-[13px] font-semibold text-white disabled:opacity-60">{busy === 'accept' && <Loader2 size={13} className="animate-spin" />}Accept</button>
          <button type="button" disabled={Boolean(busy)} onClick={() => void answer('decline')} className="flex min-h-9 items-center justify-center gap-1 rounded-md bg-black/[0.07] text-[13px] font-semibold disabled:opacity-60">{busy === 'decline' && <Loader2 size={13} className="animate-spin" />}Decline</button>
          <button type="button" disabled={Boolean(busy)} onClick={() => { setCountering(true); setError(''); }} className="min-h-9 rounded-md bg-black/[0.07] text-[13px] font-semibold disabled:opacity-60">Counter</button>
        </div>
      )}
      {canAnswer && countering && (
        <form onSubmit={event => { event.preventDefault(); void answer('counter'); }} className="mt-2 flex gap-1.5">
          <label className="flex min-h-9 min-w-0 flex-1 items-center gap-1 rounded-md bg-white px-2 ring-1 ring-black/10">
            <span className="text-[13px] text-[#54656F]">Le</span>
            <input autoFocus inputMode="numeric" value={counter} onChange={event => setCounter(event.target.value.replace(/[^\d,]/g, ''))} placeholder="Your price" aria-label="Counter offer in Leones" className="min-w-0 flex-1 bg-transparent text-[14px] outline-none" />
          </label>
          <button type="submit" disabled={Boolean(busy)} className="ec-btn-blue flex min-h-9 items-center gap-1 rounded-md px-3 text-[13px] font-semibold">{busy === 'counter' && <Loader2 size={13} className="animate-spin" />}Send</button>
          <button type="button" onClick={() => setCountering(false)} className="min-h-9 rounded-md bg-black/[0.07] px-2 text-[13px]">Cancel</button>
        </form>
      )}
      {error && <p role="alert" className="mt-1.5 text-[12.5px] font-semibold text-[#C62828]">{error}</p>}
    </div>
  );
};

// ----- Marketplace payments (Buy Now): status from the database -----
const payments = new Map<string, MarketPayment>();
const paymentListeners = new Set<() => void>();
let paymentsLoading: Promise<void> | null = null;
let paymentsTimer: number | undefined;
export function refreshPayments(): Promise<void> {
  if (paymentsLoading) return paymentsLoading;
  paymentsLoading = api.getMarketPayments().then(list => {
    payments.clear();
    list.forEach(item => payments.set(item.id, item));
    paymentListeners.forEach(fn => fn());
  }).catch(() => { /* keep what we have */ }).finally(() => { paymentsLoading = null; });
  return paymentsLoading;
}
function usePayment(paymentId: string): MarketPayment | undefined {
  const [, redraw] = useState(0);
  useEffect(() => {
    const update = () => redraw(value => value + 1);
    paymentListeners.add(update);
    window.clearTimeout(paymentsTimer);
    paymentsTimer = window.setTimeout(() => void refreshPayments(), 250);
    return () => { paymentListeners.delete(update); };
  }, [paymentId]);
  return payments.get(paymentId);
}

const PaymentCard: React.FC<{ card: MarketPaymentCard; isMine: boolean; myId: string; tail: boolean; meta: React.ReactNode }> = ({ card, isMine, myId, tail, meta }) => {
  const payment = usePayment(card.paymentId);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const buyer = card.buyerId === myId || isMine;
  const status = payment?.status || (card.method === 'wallet' ? 'completed' : 'awaiting_seller');
  const answer = async (action: 'confirm' | 'not-received') => {
    setBusy(action); setError('');
    try { await api.answerMarketPayment(card.paymentId, action); await refreshPayments(); }
    catch (err) { setError(friendlyError(err, 'Could not save. Please try again.')); await refreshPayments(); }
    finally { setBusy(''); }
  };
  const headline = card.method === 'wallet'
    ? (buyer ? `You paid ${formatLe(card.amount)} with eChat Wallet` : `${card.buyerName} paid ${formatLe(card.amount)} with eChat Wallet`)
    : (buyer ? `You paid ${formatLe(card.amount)} by mobile money` : `${card.buyerName} says they paid ${formatLe(card.amount)} to your mobile money`);
  const pill = status === 'completed' ? { text: card.method === 'wallet' ? 'Paid ✅ · SOLD' : 'Payment received ✅ · SOLD', cls: 'bg-[#E7F1EC] text-[#0B5C3F]' }
    : status === 'not_received' ? { text: 'Seller did not receive it', cls: 'bg-[#FDE2E4] text-[#9B1C2C]' }
      : { text: buyer ? 'Waiting for the seller to confirm' : 'Please check and confirm', cls: 'bg-[#FFF4E5] text-[#8A5300]' };
  return (
    <div className={`${shell(isMine, tail)} p-2`} aria-label="Payment">
      <div className="flex gap-2.5">
        <Photo src={card.photo} title={card.title} onOpen={() => openListing(card.listingId)} className="h-16 w-16 shrink-0 rounded-md" />
        <div className="min-w-0 flex-1">
          <p className="text-[12px] font-semibold uppercase tracking-wide text-[#54656F]">Payment</p>
          <p className="text-[14.5px] font-semibold leading-5">{headline}</p>
          <p className="truncate text-[13px] text-[#54656F]">for {card.title}{card.method === 'mobile_money' && card.transactionId ? ` · Txn ${card.transactionId}` : ''}</p>
        </div>
      </div>
      <div className="mt-2 flex items-center justify-between gap-2">
        <span className={`rounded-full px-2 py-0.5 text-[12px] font-semibold ${pill.cls}`}>{pill.text}</span>
        {meta}
      </div>
      {!buyer && status === 'awaiting_seller' && payment && <div className="mt-2 grid gap-1.5">
        <button type="button" disabled={Boolean(busy)} onClick={() => void answer('confirm')} className="flex min-h-9 items-center justify-center gap-1 rounded-md bg-[#0B5C3F] text-[13px] font-semibold text-white disabled:opacity-60">{busy === 'confirm' && <Loader2 size={13} className="animate-spin" />}Confirm I Received Payment</button>
        <button type="button" disabled={Boolean(busy)} onClick={() => void answer('not-received')} className="flex min-h-9 items-center justify-center gap-1 rounded-md bg-black/[0.07] text-[13px] font-semibold disabled:opacity-60">{busy === 'not-received' && <Loader2 size={13} className="animate-spin" />}I did not receive it</button>
      </div>}
      {error && <p role="alert" className="mt-1.5 text-[12.5px] font-semibold text-[#C62828]">{error}</p>}
    </div>
  );
};

/** The product a chat is about: pinned under the chat header, tap to see the listing again. */
export const MarketPinnedBar: React.FC<{ listingId: string; title: string; price: number; photo: string }> = ({ listingId, title, price, photo }) => (
  <button type="button" onClick={() => openListing(listingId)} className="flex w-full shrink-0 items-center gap-3 border-b border-slate-100 bg-white px-3 py-2 text-left hover:bg-[#F7F8FA]" aria-label={`View listing: ${title}`}>
    <span className="h-10 w-10 shrink-0 overflow-hidden rounded-md bg-[#E9EDEF]">{photo && <img src={assetUrl(photo)} alt="" className="h-full w-full object-cover" />}</span>
    <span className="min-w-0 flex-1">
      <span className="block truncate text-[14px] font-semibold text-[#111B21]">{title}</span>
      <span className="block text-[13px] text-[#54656F]">{formatLe(price)}</span>
    </span>
    <span className="shrink-0 text-[13px] font-semibold ec-tag">View listing</span>
  </button>
);
