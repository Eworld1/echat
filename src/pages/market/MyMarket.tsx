import React, { useEffect, useMemo, useState } from 'react';
import { CheckCircle2, Eye, EyeOff, Heart, Pencil, Plus, Rocket, RotateCcw, Trash2 } from 'lucide-react';
import { getV2Listing } from '../../services/v2Market';
import { boostListing, deleteListing, formatPrice, marketErrorMessage, setListingHidden, setListingSold, timeAgo, type Listing } from '../../services/market';
import { CardSkeleton, ConfirmDialog, EmptyState, ListingCard, ListingImage, MarketNav } from '../../components/market/MarketUI';

interface MineProps { listings: Listing[]; loading: boolean; uid: string; favorites: Set<string>; onNavigate: (route: string) => void }

const STATUS: Record<string, { label: string; className: string }> = {
  active: { label: 'Active', className: 'bg-[#E7F1EC] text-[#0B5C3F]' },
  pending: { label: 'Pending', className: 'bg-[#FFF4E5] text-[#8A5300]' },
  sold: { label: 'Sold', className: 'bg-[#E4E6EB] text-[#1A1A1A]' },
  hidden: { label: 'Hidden', className: 'bg-[#E4E6EB] text-[#65676B]' }
};
type MineTab = 'all' | 'active' | 'pending' | 'sold' | 'hidden';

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
          {(['all', 'active', 'pending', 'sold', 'hidden'] as const).map(id => (
            <button key={id} type="button" role="tab" aria-selected={tab === id} onClick={() => setTab(id)}
              className={`min-h-9 shrink-0 rounded-full px-3.5 text-[15px] font-semibold ${tab === id ? 'bg-[#E7F1EC] text-[#0B5C3F]' : 'bg-[#F0F2F5] text-[#050505]'}`}>
              {id === 'all' ? 'All' : STATUS[id].label} ({count(id)})
            </button>
          ))}
        </div>
      </header>
      {error && <p role="alert" className="rounded-lg bg-rose-50 p-3 text-sm text-rose-700">{error}</p>}
      {loading ? <div className="space-y-2">{[0, 1, 2].map(i => <div key={i} className="flex animate-pulse gap-3 rounded-lg bg-white p-3"><div className="h-24 w-24 rounded-lg bg-[#E4E6EB]" /><div className="flex-1 space-y-2 py-1"><div className="h-4 w-2/3 rounded bg-[#E4E6EB]" /><div className="h-4 w-1/3 rounded bg-[#E4E6EB]" /></div></div>)}</div>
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
