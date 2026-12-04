import React, { useEffect, useMemo, useState } from 'react';
import { CheckCircle2, Eye, EyeOff, HandCoins, Heart, MessageCircle, Pencil, Plus, Rocket, RotateCcw, Trash2 } from 'lucide-react';
import { getV2Listing } from '../../services/v2Market';
import { api, type MarketOffer, type MarketPayment } from '../../services/api';
import { friendlyError } from '../../services/friendlyError';
import { boostListing, deleteListing, formatPrice, marketErrorMessage, setListingHidden, setListingSold, timeAgo, type Listing } from '../../services/market';
import { CardSkeleton, ConfirmDialog, EmptyState, ListingCard, ListingImage, MarketNav } from '../../components/market/MarketUI';

interface MineProps { listings: Listing[]; loading: boolean; uid: string; favorites: Set<string>; onNavigate: (route: string) => void }

const STATUS: Record<string, { label: string; className: string }> = {
  active: { label: 'Active', className: 'bg-[#E7F1EC] text-[#0B5C3F]' },
  pending: { label: 'Pending', className: 'bg-[#FFF4E5] text-[#8A5300]' },
  sold: { label: 'Sold', className: 'bg-[#E4E6EB] text-[#1A1A1A]' },
  hidden: { label: 'Hidden', className: 'bg-[#E4E6EB] text-[#65676B]' }
};
type MineTab = 'all' | 'active' | 'pending' | 'sold' | 'hidden' | 'offers' | 'payments';

const PAYMENT_STATUS: Record<MarketPayment['status'], { label: string; className: string }> = {
  completed: { label: 'Paid · Sold', className: 'bg-[#E7F1EC] text-[#0B5C3F]' },
  awaiting_seller: { label: 'Waiting for seller', className: 'bg-[#FFF4E5] text-[#8A5300]' },
  not_received: { label: 'Not received', className: 'bg-[#FDE2E4] text-[#9B1C2C]' }
};

/** Transaction history: Buyer, Seller, Product, Amount, Date, Status. Sellers confirm mobile money here too. */
const PaymentsList: React.FC<{ uid: string; onNavigate: (route: string) => void }> = ({ uid, onNavigate }) => {
  const [items, setItems] = useState<MarketPayment[] | null>(null);
  const [error, setError] = useState('');
  const [busyId, setBusyId] = useState('');
  const load = () => api.getMarketPayments().then(setItems).catch(err => { setItems([]); setError(friendlyError(err, 'Could not load payments. Please try again.')); });
  useEffect(() => { void load(); }, []);
  const answer = async (id: string, action: 'confirm' | 'not-received') => {
    setBusyId(id); setError('');
    try { await api.answerMarketPayment(id, action); await load(); }
    catch (err) { setError(friendlyError(err, 'Could not save. Please try again.')); }
    finally { setBusyId(''); }
  };
  if (!items) return <div className="space-y-2">{[0, 1].map(i => <div key={i} className="h-20 animate-pulse rounded-lg bg-white" />)}</div>;
  if (!items.length) return <EmptyState title="No payments yet" text="When you buy or sell with Buy Now, the payment shows here." icon={<HandCoins size={30} />} />;
  return (
    <div className="space-y-2">
      {error && <p role="alert" className="rounded-lg bg-rose-50 p-3 text-sm text-rose-700">{error}</p>}
      <ul className="space-y-2" aria-label="Payments">
        {items.map(item => {
          const selling = item.sellerId === uid;
          const status = PAYMENT_STATUS[item.status] || PAYMENT_STATUS.awaiting_seller;
          return (
            <li key={item.id} className="rounded-lg bg-white p-3">
              <div className="flex gap-3">
                <button type="button" onClick={() => onNavigate(`/marketplace/listing/${encodeURIComponent(item.listingId)}`)} className="h-16 w-16 shrink-0 overflow-hidden rounded-lg bg-[#E4E6EB]" aria-label={`Open ${item.title}`}>
                  <ListingImage src={item.photo} alt={item.title} className="h-full w-full" />
                </button>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[15px] font-semibold text-[#050505]">{item.title}</p>
                  <p className="text-[15px] font-bold">{formatPrice(item.amount)} <span className="text-xs font-normal text-[#65676B]">· {item.method === 'wallet' ? 'eChat Wallet' : 'Mobile money'}</span></p>
                  <p className="text-[13px] text-[#65676B]">Buyer: {item.buyerName}{item.buyerId === uid ? ' (you)' : ''} · Seller: {item.sellerName}{selling ? ' (you)' : ''}</p>
                  <p className="mt-0.5 flex flex-wrap items-center gap-2 text-[13px] text-[#65676B]">
                    <span className={`rounded-full px-2 py-0.5 text-[12px] font-semibold ${status.className}`}>{status.label}</span>
                    <span>{new Date(item.createdAt).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })}</span>
                    {item.method === 'mobile_money' && <span className="font-mono">Txn {item.transactionId}</span>}
                  </p>
                </div>
              </div>
              {selling && item.status === 'awaiting_seller' && <div className="mt-2 grid grid-cols-2 gap-2">
                <button type="button" disabled={busyId === item.id} onClick={() => void answer(item.id, 'confirm')} className="min-h-9 rounded-md bg-[#0B5C3F] text-[13px] font-semibold text-white disabled:opacity-60">Confirm I Received Payment</button>
                <button type="button" disabled={busyId === item.id} onClick={() => void answer(item.id, 'not-received')} className="min-h-9 rounded-md bg-[#E4E6EB] text-[13px] font-semibold disabled:opacity-60">I did not receive it</button>
              </div>}
            </li>
          );
        })}
      </ul>
    </div>
  );
};

const OFFER_STATUS: Record<MarketOffer['status'], { label: string; className: string }> = {
  pending: { label: 'Waiting', className: 'bg-[#FFF4E5] text-[#8A5300]' },
  accepted: { label: 'Accepted', className: 'bg-[#E7F1EC] text-[#0B5C3F]' },
  declined: { label: 'Declined', className: 'bg-[#E4E6EB] text-[#65676B]' }
};

/** Offers on my listings and offers I made, saved in the database; each opens the chat. */
const OffersList: React.FC<{ uid: string; onNavigate: (route: string) => void }> = ({ uid, onNavigate }) => {
  const [offers, setOffers] = useState<MarketOffer[] | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let alive = true;
    api.getOffers().then(list => { if (alive) setOffers(list); }).catch(err => { if (alive) { setOffers([]); setError(friendlyError(err, 'Could not load offers. Please try again.')); } });
    return () => { alive = false; };
  }, []);
  if (!offers) return <div className="space-y-2">{[0, 1].map(i => <div key={i} className="h-20 animate-pulse rounded-lg bg-white" />)}</div>;
  if (error) return <p role="alert" className="rounded-lg bg-rose-50 p-3 text-sm text-rose-700">{error}</p>;
  if (!offers.length) return <EmptyState title="No offers yet" text="When a buyer makes an offer, or you make one, it shows here." icon={<HandCoins size={30} />} />;
  return (
    <ul className="space-y-2">
      {offers.map(offer => {
        const selling = offer.sellerId === uid;
        const partnerId = selling ? offer.buyerId : offer.sellerId;
        const status = OFFER_STATUS[offer.status] || OFFER_STATUS.pending;
        const yourTurn = offer.status === 'pending' && offer.fromId !== uid;
        return (
          <li key={offer.id} className="flex gap-3 rounded-lg bg-white p-3">
            <button type="button" onClick={() => onNavigate(`/marketplace/listing/${encodeURIComponent(offer.listingId)}`)} className="h-16 w-16 shrink-0 overflow-hidden rounded-lg bg-[#E4E6EB]" aria-label={`Open ${offer.title}`}>
              <ListingImage src={offer.photo} alt={offer.title} className="h-full w-full" />
            </button>
            <div className="min-w-0 flex-1">
              <p className="truncate text-[15px] font-semibold text-[#050505]">{offer.title}</p>
              <p className="text-[14px] text-[#050505]"><b>{formatPrice(offer.amount)}</b> <span className="text-[#65676B]">· listed at {formatPrice(offer.listingPrice || offer.price)}</span></p>
              <p className="mt-0.5 flex flex-wrap items-center gap-2 text-[13px] text-[#65676B]">
                <span className={`rounded-full px-2 py-0.5 text-[12px] font-semibold ${status.className}`}>{yourTurn ? 'Your answer needed' : status.label}</span>
                <span>{selling ? `From ${offer.buyerName || 'a buyer'}` : 'Your offer'}</span>
                <span>{timeAgo(offer.updatedAt)}</span>
              </p>
            </div>
            <button type="button" onClick={() => { window.history.pushState({ echatApp: true, tab: 'messages' }, '', `/messages?chat=${encodeURIComponent(partnerId)}`); window.dispatchEvent(new Event('echat:navigate')); }} className="ec-btn-blue flex min-h-9 shrink-0 items-center gap-1.5 self-center rounded-md px-3 text-[13px] font-semibold"><MessageCircle size={15} />Open chat</button>
          </li>
        );
      })}
    </ul>
  );
};

/** My Listings (Facebook style): every listing I made, whatever its status, with quick actions. */
export const MyListings: React.FC<MineProps> = ({ listings, loading, uid, favorites, onNavigate }) => {
  const [tab, setTab] = useState<MineTab>('all');
  const [busyId, setBusyId] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [toDelete, setToDelete] = useState<Listing | null>(null);
  const mine = useMemo(() => listings.filter(item => item.sellerId === uid).sort((a, b) => b.createdAt - a.createdAt), [listings, uid]);
  const statusOf = (item: Listing) => (item.status && STATUS[item.status] ? item.status : 'active');
  const shown = tab === 'all' ? mine : mine.filter(item => statusOf(item) === tab);
  const count = (id: MineTab) => (id === 'all' ? mine.length : mine.filter(item => statusOf(item) === id).length);
  useEffect(() => { if (!notice) return; const timer = window.setTimeout(() => setNotice(''), 2600); return () => window.clearTimeout(timer); }, [notice]);

  const run = async (id: string, task: () => Promise<void>, done?: string) => {
    setBusyId(id); setError('');
    try { await task(); if (done) setNotice(done); } catch (err) { setError(marketErrorMessage(err)); } finally { setBusyId(''); }
  };
  const action = 'flex min-h-9 items-center justify-center gap-1.5 rounded-md bg-[#E4E6EB] px-3 text-[13px] font-semibold text-[#050505] hover:bg-[#D8DADF] disabled:opacity-50';

  return (
    <div className="mx-auto max-w-[900px] space-y-3 pb-[calc(96px+env(safe-area-inset-bottom))] lg:pb-8">
      {notice && <div role="status" className="fixed left-1/2 top-[max(1rem,env(safe-area-inset-top))] z-[95] -translate-x-1/2 rounded-full bg-[#1A1A1A] px-5 py-3 text-sm font-semibold text-white">{notice}</div>}
      <header className="space-y-3 rounded-lg bg-white p-3 sm:p-4">
        <div className="flex items-center justify-between gap-3">
          <h1 className="text-[26px] font-bold tracking-tight text-[#050505]">My Listings</h1>
          <button type="button" onClick={() => onNavigate('/marketplace/sell')} className="ec-btn-blue flex min-h-9 items-center gap-1.5 rounded-md px-4 text-[15px] font-semibold"><Plus size={17} />Create new listing</button>
        </div>
        <MarketNav active="mine" onNavigate={onNavigate} savedCount={favorites.size} />
        <div className="-mx-1 flex gap-2 overflow-x-auto px-1 [scrollbar-width:none]" role="tablist" aria-label="Listing status">
          {(['all', 'active', 'pending', 'sold', 'hidden', 'offers', 'payments'] as const).map(id => (
            <button key={id} type="button" role="tab" aria-selected={tab === id} onClick={() => setTab(id)}
              className={`min-h-9 shrink-0 rounded-full px-3.5 text-[15px] font-semibold ${tab === id ? 'bg-[#E7F1EC] text-[#0B5C3F]' : 'bg-[#F0F2F5] text-[#050505]'}`}>
              {id === 'all' ? 'All' : id === 'offers' ? 'Offers' : id === 'payments' ? 'Payments' : `${STATUS[id].label} (${count(id)})`}{id === 'all' ? ` (${count(id)})` : ''}
            </button>
          ))}
        </div>
      </header>
      {error && <p role="alert" className="rounded-lg bg-rose-50 p-3 text-sm text-rose-700">{error}</p>}
      {tab === 'payments' ? <PaymentsList uid={uid} onNavigate={onNavigate} /> : tab === 'offers' ? <OffersList uid={uid} onNavigate={onNavigate} /> : loading ? <div className="space-y-2">{[0, 1, 2].map(i => <div key={i} className="flex animate-pulse gap-3 rounded-lg bg-white p-3"><div className="h-24 w-24 rounded-lg bg-[#E4E6EB]" /><div className="flex-1 space-y-2 py-1"><div className="h-4 w-2/3 rounded bg-[#E4E6EB]" /><div className="h-4 w-1/3 rounded bg-[#E4E6EB]" /></div></div>)}</div>
        : shown.length === 0 ? (
          mine.length === 0
            ? <EmptyState title="You haven't listed anything yet" text="Snap a photo, set a price and reach buyers across Sierra Leone." action={<button type="button" onClick={() => onNavigate('/marketplace/sell')} className="ec-btn-blue inline-flex min-h-11 items-center gap-2 rounded-md px-5 text-[15px] font-semibold"><Plus size={18} />Create new listing</button>} />
            : <EmptyState title={`No ${STATUS[tab]?.label.toLowerCase() || ''} listings`} text="Choose another tab to see the rest." icon={<CheckCircle2 size={30} />} />
        ) : (
          <ul className="space-y-2">
            {shown.map(item => {
              const status = STATUS[statusOf(item)];
              const busy = busyId === item.id;
              return (
                <li key={item.id} className="rounded-lg bg-white p-3">
                  <div className="flex gap-3">
                    <button type="button" onClick={() => onNavigate(`/marketplace/listing/${encodeURIComponent(item.id)}`)} className="h-24 w-24 shrink-0 overflow-hidden rounded-lg bg-[#E4E6EB]" aria-label={`Open ${item.title}`}>
                      <ListingImage src={item.photos?.[0]} alt={item.title} className="h-full w-full" />
                    </button>
                    <div className="min-w-0 flex-1">
                      <button type="button" onClick={() => onNavigate(`/marketplace/listing/${encodeURIComponent(item.id)}`)} className="block w-full truncate text-left text-[17px] font-semibold text-[#050505] hover:underline">{item.title}</button>
                      <p className="text-[15px] font-bold text-[#050505]">{formatPrice(item.price)}</p>
                      <p className="mt-0.5 flex flex-wrap items-center gap-2 text-[13px] text-[#65676B]">
                        <span className={`rounded-full px-2 py-0.5 text-[12px] font-semibold ${status.className}`}>{status.label}</span>
                        <span className="flex items-center gap-1"><Eye size={13} />{item.views || 0} {item.views === 1 ? 'view' : 'views'}</span>
                        <span>Listed {timeAgo(item.createdAt)}</span>
                      </p>
                    </div>
                  </div>
                  <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-5">
                    <button type="button" disabled={busy} onClick={() => void run(item.id, () => setListingSold(item.id, item.status !== 'sold'), item.status === 'sold' ? 'Listed again' : 'Marked as sold')} className={action}>
                      {item.status === 'sold' ? <><RotateCcw size={14} />Relist</> : <><CheckCircle2 size={14} />Mark as sold</>}
                    </button>
                    <button type="button" disabled={busy} onClick={() => onNavigate(`/marketplace/edit/${encodeURIComponent(item.id)}`)} className={action}><Pencil size={14} />Edit</button>
                    <button type="button" disabled={busy || statusOf(item) !== 'active'} onClick={() => void run(item.id, async () => { await boostListing(item.id); }, 'Boosted: back at the top')} className={action} title="Move it back to the top of Today's picks (once a day)"><Rocket size={14} />Boost</button>
                    <button type="button" disabled={busy || item.status === 'sold'} onClick={() => void run(item.id, () => setListingHidden(item.id, item.status !== 'hidden'), item.status === 'hidden' ? 'Visible again' : 'Hidden: only you can see it')} className={action}>
                      {item.status === 'hidden' ? <><Eye size={14} />Unhide</> : <><EyeOff size={14} />Hide</>}
                    </button>
                    <button type="button" disabled={busy} onClick={() => setToDelete(item)} className={`${action} col-span-2 bg-rose-50 text-rose-700 hover:bg-rose-100 sm:col-span-1`}><Trash2 size={14} />Delete</button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      {toDelete && <ConfirmDialog title="Delete listing?" text={`Delete “${toDelete.title}”? This cannot be undone.`} confirmLabel="Delete" danger busy={busyId === toDelete.id}
        onCancel={() => setToDelete(null)} onConfirm={() => void run(toDelete.id, async () => { await deleteListing(toDelete.id); setToDelete(null); }, 'Listing deleted')} />}
    </div>
  );
};

interface SavedProps { listings: Listing[]; loading: boolean; favorites: Set<string>; onToggleFavorite: (listing: Listing) => void; onNavigate: (route: string) => void }

export const SavedListings: React.FC<SavedProps> = ({ listings, loading, favorites, onToggleFavorite, onNavigate }) => {
  const known = useMemo(() => new Map(listings.map(item => [item.id, item])), [listings]);
  const [extra, setExtra] = useState<Map<string, Listing | null>>(new Map());
  // Saved items not in the live list (e.g. sold long ago): fetch them once.
  useEffect(() => {
    if (loading) return;
    const missing = [...favorites].filter(id => !known.has(id) && !extra.has(id));
    if (!missing.length) return;
    void Promise.all(missing.map(async id => [id, (await getV2Listing(id).catch(() => null)) as Listing | null] as const)).then(entries => setExtra(current => new Map([...current, ...entries])));
  }, [favorites, known, extra, loading]);
  const saved = [...favorites].map(id => known.get(id) || extra.get(id)).filter((item): item is Listing => Boolean(item));
  const gone = [...favorites].filter(id => extra.get(id) === null);

  return (
    <div className="mx-auto max-w-[1200px] space-y-3 pb-[calc(96px+env(safe-area-inset-bottom))] lg:pb-8">
      <header className="space-y-3 rounded-lg bg-white p-3 shadow-sm ring-1 ring-slate-200/70 sm:p-4">
        <h1 className="text-2xl font-bold tracking-tight text-slate-900">Saved items</h1>
        <MarketNav active="saved" onNavigate={onNavigate} savedCount={favorites.size} />
      </header>
      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 sm:gap-3 lg:grid-cols-4">
        {loading ? Array.from({ length: 4 }, (_, index) => <CardSkeleton key={index} />)
          : saved.length === 0 ? <EmptyState title="No saved items yet" text="Tap the ♥ on any listing to save it here." icon={<Heart size={30} />} action={<button type="button" onClick={() => onNavigate('/marketplace')} className="min-h-11 rounded-xl bg-[#0B5C3F] px-5 text-sm font-bold text-white">Browse Marketplace</button>} />
            : saved.map(item => <ListingCard key={item.id} item={item} saved onToggleSave={() => onToggleFavorite(item)} onOpen={() => onNavigate(`/marketplace/listing/${encodeURIComponent(item.id)}`)} />)}
      </div>
      {gone.length > 0 && <p className="px-1 text-xs text-slate-500">{gone.length} saved item{gone.length === 1 ? ' was' : 's were'} removed by the seller.</p>}
    </div>
  );
};
