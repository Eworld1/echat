import React, { useEffect, useState } from 'react';
import { ArrowLeft, BadgeCheck, Bookmark, CheckCircle2, Eye, EyeOff, Flag, HandCoins, Loader2, MessageCircle, Pencil, Phone, Rocket, RotateCcw, Share2, ShieldCheck, ShoppingCart, Tag, Trash2, UserRound } from 'lucide-react';
import { api, invalidateApiReadCache } from '../../services/api';
import type { User } from '../../types';
import { getMarketSellerProfile, getV2Listing, type MarketSellerProfile } from '../../services/v2Market';
import {
  REPORT_REASONS, boostListing, categoryOf, placeOf, deleteListing, formatPrice, listingLink, marketErrorMessage, recordListingView, reportListing, setListingHidden, setListingSold, timeAgo, type Listing
} from '../../services/market';
import { ConfirmDialog, ListingImage, PhotoGallery } from '../../components/market/MarketUI';
import { BuyNowSheet } from '../../components/market/BuyNowSheet';
import { UserAvatar } from '../../components/UserAvatar';
import { echatAlert } from '../../components/EchatDialog';
import { useBackButton } from '../../hooks/useBackButton';

interface Props {
  id: string;
  /** Live copy from the Marketplace listener (instant updates); fetched directly if not loaded yet. */
  live?: Listing | null;
  me: User | null;
  saved: boolean;
  onToggleSave: (listing: Listing) => void;
  onBack: () => void;
  onNavigate: (route: string) => void;
  /** Older popup chat; Message now opens eChat Messages. */
  onChat?: (listing: Listing, seller: User) => void;
  onViewProfile?: (userId: string) => void;
}

export const ListingDetail: React.FC<Props> = ({ id, live, me, saved, onToggleSave, onBack, onNavigate, onViewProfile }) => {
  const [fetched, setFetched] = useState<Listing | null | undefined>(undefined);
  const [seller, setSeller] = useState<User | null>(null);
  const [sellerProfile, setSellerProfile] = useState<MarketSellerProfile | null>(null);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [reporting, setReporting] = useState(false);
  const listing = live ?? fetched ?? null;
  const [offerOpen, setOfferOpen] = useState(false);
  const [offer, setOffer] = useState('');
  const [sendingOffer, setSendingOffer] = useState(false);
  useBackButton(offerOpen, () => { if (!sendingOffer) setOfferOpen(false); });
  const [opening, setOpening] = useState(false);
  const [buyOpen, setBuyOpen] = useState(false);
  // One view per person per day (the seller's own visits don't count).
  useEffect(() => { if (listing && me && listing.sellerId !== me.id) recordListingView(listing.id); }, [listing?.id, me?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (live) return;
    let active = true;
    void getV2Listing(id).then(item => { if (active) setFetched(item as Listing | null); }).catch(() => { if (active) setFetched(null); });
    return () => { active = false; };
  }, [id, live]);

  const sellerId = listing?.sellerId || '';
  useEffect(() => {
    if (!sellerId) return;
    let active = true;
    void api.getUserProfile(sellerId).then(result => { if (active) setSeller(result.user); }).catch(() => {});
    void getMarketSellerProfile(sellerId).then(profile => { if (active) setSellerProfile(profile); }).catch(() => {});
    return () => { active = false; };
  }, [sellerId]);

  useEffect(() => { if (!notice) return; const timer = window.setTimeout(() => setNotice(''), 3000); return () => window.clearTimeout(timer); }, [notice]);

  if (!listing) {
    if (fetched === undefined && !live) return <div className="mx-auto max-w-5xl animate-pulse space-y-3"><div className="aspect-square rounded-lg bg-slate-200 sm:aspect-[4/3]" /><div className="h-6 w-40 rounded bg-slate-200" /><div className="h-4 w-64 rounded bg-slate-100" /></div>;
    return (
      <div className="mx-auto max-w-xl rounded-lg bg-white p-8 text-center shadow-sm">
        <p className="text-lg font-bold text-slate-900">This listing is no longer available</p>
        <p className="mt-1 text-sm text-slate-600">It may have been deleted by the seller.</p>
        <button type="button" onClick={onBack} className="mt-4 min-h-11 rounded-xl bg-[#0B5C3F] px-5 text-sm font-bold text-white">Back to Marketplace</button>
      </div>
    );
  }

  const isOwner = me?.id === listing.sellerId;
  const sold = listing.status === 'sold';
  const canBuy = !isOwner && !sold && listing.status !== 'hidden' && (Number(listing.price) || 0) > 0;
  const startBuy = () => { if (!me) { setNotice('Sign in to buy.'); return; } setBuyOpen(true); };
  const sellerName = sellerProfile?.shopName || seller?.name || listing.sellerName || 'Seller';
  const joined = seller?.createdAt ? new Date(seller.createdAt).toLocaleDateString([], { month: 'long', year: 'numeric' }) : '';

  /** Open the real eChat chat with the seller (Messages), not a popup. */
  const openChat = (sellerId: string) => {
    invalidateApiReadCache('dm:conversations', me?.id);
    invalidateApiReadCache(`dm:conversation:${sellerId}`, me?.id);
    window.history.pushState({ echatApp: true, tab: 'messages' }, '', `/messages?chat=${encodeURIComponent(sellerId)}`);
    window.dispatchEvent(new Event('echat:navigate'));
  };
  /** Message seller: the listing card ("Hi, is this still available?") is sent once, then the chat opens. */
  const chat = async () => {
    if (!me) { setNotice('Sign in to chat with the seller.'); return; }
    if (opening) return;
    setOpening(true); setError('');
    // Open the chat at once; the listing card arrives live a moment later (sent once per listing).
    const sending = api.contactSeller(listing.id);
    openChat(listing.sellerId);
    try {
      const { sellerId } = await sending;
      invalidateApiReadCache(`dm:conversation:${sellerId}`, me.id);
      window.dispatchEvent(new CustomEvent('echat:dm-refresh', { detail: sellerId }));
    } catch (err) { echatAlert(marketErrorMessage(err)); }
    finally { setOpening(false); }
  };
  const share = async () => {
    const url = listingLink(listing.id);
    try {
      if (navigator.share) await navigator.share({ title: listing.title, text: `${listing.title} — ${formatPrice(listing.price)} on EChat Marketplace`, url });
      else { await navigator.clipboard.writeText(url); setNotice('Link copied'); }
    } catch (err) { if ((err as DOMException)?.name !== 'AbortError') setNotice(url); }
  };
  const toggleSold = async () => {
    setBusy(true);
    try { await setListingSold(listing.id, !sold); setNotice(sold ? 'Listing is available again' : 'Marked as sold'); if (!live) setFetched({ ...listing, status: sold ? 'active' : 'sold' }); }
    catch (err) { setError(marketErrorMessage(err)); }
    finally { setBusy(false); }
  };
  const sendOffer = async () => {
    if (!me) { setNotice('Sign in to make an offer.'); return; }
    const amount = Math.round(Number(offer.replace(/[^\d]/g, '')));
    if (!amount) { setError('Enter your offer in Leones.'); return; }
    setSendingOffer(true); setError('');
    try {
      const { sellerId } = await api.makeOffer(listing.id, amount);
      setOfferOpen(false); setOffer('');
      openChat(sellerId || listing.sellerId);
    } catch (err) { setError(marketErrorMessage(err)); }
    finally { setSendingOffer(false); }
  };
  const boost = async () => {
    setBusy(true);
    try { await boostListing(listing.id); setNotice('Boosted: your listing is back at the top'); }
    catch (err) { setError(marketErrorMessage(err)); }
    finally { setBusy(false); }
  };
  const toggleHidden = async () => {
    setBusy(true);
    try { await setListingHidden(listing.id, listing.status !== 'hidden'); setNotice(listing.status === 'hidden' ? 'Your listing is visible again' : 'Hidden: only you can see it'); }
    catch (err) { setError(marketErrorMessage(err)); }
    finally { setBusy(false); }
  };
  const remove = async () => {
    setBusy(true);
    try { await deleteListing(listing.id); onNavigate('/marketplace/mine'); }
    catch (err) { setError(marketErrorMessage(err)); setBusy(false); setConfirmDelete(false); }
  };
  const report = async (reason: string) => {
    if (!me) return;
    setReporting(false);
    try { await reportListing(listing.id, me.id, reason); setNotice('Thanks — our team will review this listing.'); }
    catch (err) { setError(marketErrorMessage(err)); }
  };

  return (
    <div className="mx-auto max-w-5xl pb-[calc(96px+env(safe-area-inset-bottom))] lg:pb-8">
      <button type="button" onClick={onBack} className="mb-2 flex min-h-10 items-center gap-2 text-sm font-bold text-slate-600 hover:text-slate-900"><ArrowLeft size={18} />Marketplace</button>
      {notice && <div role="status" className="fixed left-1/2 top-[max(1rem,env(safe-area-inset-top))] z-[95] -translate-x-1/2 rounded-full bg-slate-900 px-5 py-3 text-sm font-semibold text-white shadow-md">{notice}</div>}
      {error && <p role="alert" className="mb-3 rounded-xl bg-rose-50 p-3 text-sm text-rose-700">{error}</p>}

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_360px]">
        <div className="overflow-hidden rounded-lg bg-[#1A1A1A] lg:self-start">
          <PhotoGallery photos={listing.photos || []} title={listing.title} />
        </div>

        <div className="space-y-3">
          <section className="rounded-lg bg-white p-4">
            {sold && <span className="mb-2 inline-flex items-center gap-1 rounded-md bg-slate-900 px-2 py-0.5 text-xs font-bold text-white"><CheckCircle2 size={13} />SOLD</span>}
            {listing.status === 'hidden' && <span className="mb-2 inline-flex items-center gap-1 rounded-md bg-[#E4E6EB] px-2 py-0.5 text-xs font-bold text-[#1A1A1A]"><EyeOff size={13} />Hidden: only you can see it</span>}
            <h1 className="text-[22px] font-bold leading-tight text-[#050505]">{listing.title}</h1>
            <p className={`mt-1 text-[20px] font-bold ${listing.price <= 0 ? 'text-[#0B5C3F]' : 'text-[#050505]'}`}>{formatPrice(listing.price)}</p>
            <p className="mt-1 text-[15px] text-[#65676B]">Listed {timeAgo(listing.createdAt)} in {placeOf(listing.location)}</p>

            {canBuy && <button type="button" onClick={startBuy} className="mt-4 flex min-h-11 w-full items-center justify-center gap-2 rounded-md bg-[#0B5C3F] text-[15px] font-semibold text-white hover:bg-[#094A33] max-lg:hidden"><ShoppingCart size={18} />Buy Now · {formatPrice(listing.price)}</button>}
            {!isOwner && (
              <div className="mt-2 grid grid-cols-[1fr_1fr_auto_auto] gap-2 max-lg:hidden">
                <button type="button" onClick={() => void chat()} disabled={sold} className="ec-btn-blue flex min-h-10 items-center justify-center gap-2 rounded-md text-[15px] font-semibold"><MessageCircle size={18} />Message</button>
                <button type="button" onClick={() => setOfferOpen(true)} disabled={sold} className="flex min-h-10 items-center justify-center gap-2 rounded-md bg-[#E4E6EB] text-[15px] font-semibold text-[#050505] hover:bg-[#D8DADF] disabled:opacity-50"><HandCoins size={18} />Make offer</button>
                <button type="button" onClick={() => onToggleSave(listing)} aria-pressed={saved} aria-label={saved ? 'Remove from Saved' : 'Save'} className={`grid h-10 w-10 place-items-center rounded-md ${saved ? 'bg-[#E7F1EC] text-[#0B5C3F]' : 'bg-[#E4E6EB] text-[#050505]'}`}><Bookmark size={19} className={saved ? 'fill-current' : ''} /></button>
                <button type="button" onClick={() => void share()} aria-label="Share" className="grid h-10 w-10 place-items-center rounded-md bg-[#E4E6EB] text-[#050505]"><Share2 size={19} /></button>
              </div>
            )}
            {isOwner && (
              <div className="mt-4 grid grid-cols-2 gap-2">
                <button type="button" onClick={() => onNavigate(`/marketplace/edit/${encodeURIComponent(listing.id)}`)} className="flex min-h-11 items-center justify-center gap-2 rounded-xl bg-[#F0F2F5] text-sm font-bold text-slate-900"><Pencil size={16} />Edit</button>
                <button type="button" onClick={() => void toggleSold()} disabled={busy} className={`flex min-h-11 items-center justify-center gap-2 rounded-xl text-sm font-bold ${sold ? 'bg-[#E7F1EC] text-[#0B5C3F]' : 'bg-[#E7F1EC] text-[#0B5C3F]'}`}>{busy ? <Loader2 size={16} className="animate-spin" /> : sold ? <RotateCcw size={16} /> : <CheckCircle2 size={16} />}{sold ? 'Mark available' : 'Mark as Sold'}</button>
                <button type="button" onClick={() => void share()} className="flex min-h-11 items-center justify-center gap-2 rounded-xl bg-[#F0F2F5] text-sm font-bold text-slate-900"><Share2 size={16} />Share</button>
                <button type="button" onClick={() => void boost()} disabled={busy || listing.status !== 'active'} className="flex min-h-11 items-center justify-center gap-2 rounded-xl bg-[#F0F2F5] text-sm font-bold text-slate-900 disabled:opacity-50"><Rocket size={16} />Boost</button>
                <button type="button" onClick={() => void toggleHidden()} disabled={busy || sold} className="flex min-h-11 items-center justify-center gap-2 rounded-xl bg-[#F0F2F5] text-sm font-bold text-slate-900 disabled:opacity-50">{listing.status === 'hidden' ? <><Eye size={16} />Unhide</> : <><EyeOff size={16} />Hide</>}</button>
                <button type="button" onClick={() => setConfirmDelete(true)} className="col-span-2 flex min-h-11 items-center justify-center gap-2 rounded-xl bg-rose-50 text-sm font-bold text-rose-700"><Trash2 size={16} />Delete</button>
              </div>
            )}
          </section>

          <section className="rounded-lg bg-white p-4">
            <h2 className="text-[17px] font-bold text-[#050505]">Details</h2>
            <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-6 gap-y-1.5 text-sm">
              <dt className="text-slate-500">Condition</dt><dd className="font-semibold text-slate-900">{listing.condition || '—'}</dd>
              <dt className="text-slate-500">Category</dt><dd className="font-semibold text-slate-900">{categoryOf(listing)}</dd>
              <dt className="text-slate-500">Location</dt><dd className="font-semibold text-slate-900">{placeOf(listing.location)}</dd>
            </dl>
            {listing.description && <p className="mt-3 whitespace-pre-wrap break-words text-[15px] leading-relaxed text-slate-800">{listing.description}</p>}
          </section>

          <section className="rounded-lg bg-white p-4">
            <h2 className="mb-3 text-base font-bold text-slate-900">Seller information</h2>
            <div className="flex items-center gap-3">
              <UserAvatar src={seller?.avatar || listing.sellerAvatar} name={sellerName} size={52} />
              <div className="min-w-0 flex-1">
                <p className="flex items-center gap-1 truncate font-bold text-slate-900">{sellerName}{(listing.sellerVerified || seller?.isVerified) && <BadgeCheck size={16} className="shrink-0 text-[#0B5C3F]" />}</p>
                {joined && <p className="text-xs text-slate-500">Joined EChat in {joined}</p>}
                {sellerProfile?.location && <p className="text-xs text-slate-500">{sellerProfile.location}</p>}
              </div>
            </div>
            {!isOwner && (
              <div className="mt-3 grid grid-cols-2 gap-2">
                <button type="button" onClick={() => void chat()} disabled={sold} className="ec-btn-blue flex min-h-10 items-center justify-center gap-2 rounded-md text-[15px] font-semibold"><MessageCircle size={17} />Message</button>
                <button type="button" onClick={() => onToggleSave(listing)} aria-pressed={saved} className="flex min-h-10 items-center justify-center gap-2 rounded-md bg-[#E4E6EB] text-[15px] font-semibold text-[#050505]"><Bookmark size={17} className={saved ? 'fill-current' : ''} />{saved ? 'Saved' : 'Save'}</button>
              </div>
            )}
            <div className="mt-2 grid grid-cols-2 gap-2">
              <button type="button" onClick={() => onViewProfile ? onViewProfile(listing.sellerId) : onNavigate(`/marketplace/seller/${listing.sellerId}`)} className="flex min-h-11 items-center justify-center gap-2 rounded-xl bg-[#F0F2F5] text-sm font-bold text-slate-900"><UserRound size={16} />View Profile</button>
              <button type="button" onClick={() => onNavigate(`/marketplace/seller/${listing.sellerId}`)} className="flex min-h-11 items-center justify-center gap-2 rounded-xl bg-[#F0F2F5] text-sm font-bold text-slate-900"><Tag size={16} />Seller's items</button>
              {!isOwner && sellerProfile?.showContactInfo && sellerProfile.whatsappNumber && <a href={`https://wa.me/${sellerProfile.whatsappNumber.replace(/\D/g, '')}?text=${encodeURIComponent(`Hi, I'm interested in your ${listing.title} on EChat`)}`} target="_blank" rel="noopener noreferrer" className="flex min-h-11 items-center justify-center rounded-xl bg-[#25D366] text-sm font-bold text-white">WhatsApp</a>}
              {!isOwner && sellerProfile?.showContactInfo && sellerProfile.phoneNumber && <a href={`tel:${sellerProfile.phoneNumber}`} className="flex min-h-11 items-center justify-center gap-2 rounded-xl border border-slate-300 text-sm font-bold text-slate-800"><Phone size={16} />Call</a>}
            </div>
          </section>

          <section className="flex gap-3 rounded-lg bg-[#F0F2F5] p-4 ring-1 ring-[#DADDE1]">
            <ShieldCheck size={22} className="mt-0.5 shrink-0 text-[#65676B]" />
            <div className="text-sm text-[#1A1A1A]">
              <p className="font-bold">Stay safe</p>
              <p>Meet in public, check item before paying. Never send money before you see the item.</p>
            </div>
          </section>

          {!isOwner && me && (
            <div className="relative">
              <button type="button" onClick={() => setReporting(value => !value)} className="flex min-h-10 items-center gap-2 text-sm font-semibold text-slate-500 hover:text-rose-600"><Flag size={15} />Report this listing</button>
              {reporting && (
                <div className="mt-1 space-y-1 rounded-lg bg-white p-2 ring-1 ring-slate-200" role="menu">
                  {REPORT_REASONS.map(reason => <button key={reason} type="button" role="menuitem" onClick={() => void report(reason)} className="flex min-h-11 w-full items-center rounded-xl px-3 text-left text-sm font-semibold text-slate-800 hover:bg-slate-50">{reason}</button>)}
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {!isOwner && !sold && (
        <div className="fixed inset-x-0 bottom-[calc(56px+env(safe-area-inset-bottom))] z-30 grid grid-cols-[1fr_1fr_auto] gap-2 border-t border-[#E4E6EB] bg-white p-2 lg:hidden">
          {canBuy && <button type="button" onClick={startBuy} className="col-span-3 flex min-h-11 items-center justify-center gap-2 rounded-md bg-[#0B5C3F] text-[15px] font-semibold text-white"><ShoppingCart size={18} />Buy Now · {formatPrice(listing.price)}</button>}
          <button type="button" onClick={() => void chat()} className="ec-btn-blue flex min-h-11 items-center justify-center gap-2 rounded-md text-[15px] font-semibold"><MessageCircle size={18} />{opening ? <Loader2 size={18} className="animate-spin" /> : null}Message seller</button>
          <button type="button" onClick={() => setOfferOpen(true)} className="flex min-h-11 items-center justify-center gap-2 rounded-md bg-[#E4E6EB] text-[15px] font-semibold text-[#050505]"><HandCoins size={18} />Make offer</button>
          <button type="button" onClick={() => onToggleSave(listing)} aria-pressed={saved} aria-label={saved ? 'Remove from Saved' : 'Save'} className={`grid h-11 w-11 place-items-center rounded-md ${saved ? 'bg-[#E7F1EC] text-[#0B5C3F]' : 'bg-[#E4E6EB] text-[#050505]'}`}><Bookmark size={19} className={saved ? 'fill-current' : ''} /></button>
        </div>
      )}
      {buyOpen && <BuyNowSheet listing={listing} seller={seller} onClose={() => setBuyOpen(false)} onChatSeller={() => { setBuyOpen(false); void chat(); }} onOpenChat={sellerId => { setBuyOpen(false); openChat(sellerId); }} />}
      {offerOpen && (
        <div className="fixed inset-0 z-[96] flex items-end justify-center bg-black/50 sm:items-center" onClick={() => !sendingOffer && setOfferOpen(false)}>
          <form onSubmit={event => { event.preventDefault(); void sendOffer(); }} onClick={event => event.stopPropagation()} role="dialog" aria-label="Make an offer" className="w-full max-w-sm rounded-t-2xl bg-white p-4 pb-[max(1rem,env(safe-area-inset-bottom))] sm:rounded-2xl">
            <p className="text-[17px] font-bold text-[#050505]">Make an offer</p>
            <div className="mt-3 flex items-center gap-3">
              <span className="h-14 w-14 shrink-0 overflow-hidden rounded-lg bg-[#E4E6EB]"><ListingImage src={listing.photos?.[0]} alt="" className="h-full w-full" /></span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[15px] font-semibold text-[#050505]">{listing.title}</span>
                <span className="block text-sm text-[#65676B]">Listed at {formatPrice(listing.price)}</span>
              </span>
            </div>
            <p className="mt-3 text-[13px] font-semibold text-[#65676B]">Your offer (Le)</p>
            <label className="mt-1 flex min-h-12 items-center gap-2 rounded-lg bg-[#F0F2F5] px-3 focus-within:ring-2 focus-within:ring-[#1877F2]/40">
              <span className="font-semibold text-[#65676B]">Le</span>
              <input autoFocus inputMode="numeric" value={offer} onChange={event => setOffer(event.target.value.replace(/[^\d,]/g, ''))} placeholder="Your offer" aria-label="Your offer in Leones" className="min-w-0 flex-1 bg-transparent text-[17px] font-semibold outline-none" />
            </label>
            <div className="mt-3 grid grid-cols-2 gap-2">
              <button type="button" onClick={() => setOfferOpen(false)} disabled={sendingOffer} className="min-h-11 rounded-md bg-[#E4E6EB] text-[15px] font-semibold">Cancel</button>
              <button type="submit" disabled={sendingOffer || !offer} className="ec-btn-blue flex min-h-11 items-center justify-center gap-2 rounded-md text-[15px] font-semibold">{sendingOffer && <Loader2 size={16} className="animate-spin" />}Send offer</button>
            </div>
          </form>
        </div>
      )}
      {confirmDelete && <ConfirmDialog title="Delete listing?" text="Are you sure you want to delete this listing? This cannot be undone." confirmLabel="Delete" danger busy={busy} onConfirm={() => void remove()} onCancel={() => setConfirmDelete(false)} />}
    </div>
  );
};
