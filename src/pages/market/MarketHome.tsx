import React, { useMemo, useState } from 'react';
import { Plus, Search, SlidersHorizontal, X } from 'lucide-react';
import { activeFilterCount, applyFilters, CATEGORIES, categoryOf, DEFAULT_FILTERS, LOCATIONS, type Listing, type ListingFilters, type SortOrder } from '../../services/market';
import { CardSkeleton, EmptyState, ListingCard, MarketNav } from '../../components/market/MarketUI';

interface Props {
  listings: Listing[];
  loading: boolean;
  error: string;
  favorites: Set<string>;
  onToggleFavorite: (listing: Listing) => void;
  onNavigate: (route: string) => void;
  /** People who are my friends: listings their sellers hid from friends are skipped. */
  viewerFriends?: string[];
  /** Show the Categories page instead of the photo grid. */
  categoriesView?: boolean;
}

const SORTS: { id: SortOrder; label: string }[] = [{ id: 'newest', label: 'Newest' }, { id: 'price_low', label: 'Lowest price' }, { id: 'price_high', label: 'Highest price' }];
const selectClass = 'min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900 outline-none focus:border-[#0B5C3F] focus:ring-2 focus:ring-[#0B5C3F]/15';

export const MarketHome: React.FC<Props> = ({ listings: allListings, loading, error, favorites, onToggleFavorite, onNavigate, viewerFriends = [], categoriesView = false }) => {
  const listings = useMemo(() => allListings.filter(item => !(item.hideFromFriends && viewerFriends.includes(item.sellerId))), [allListings, viewerFriends]);
  const [filters, setFilters] = useState<ListingFilters>(() => {
    try { return { ...DEFAULT_FILTERS, ...JSON.parse(window.sessionStorage.getItem('echat_market_filters') || '{}') }; } catch { return DEFAULT_FILTERS; }
  });
  const [panelOpen, setPanelOpen] = useState(false);
  const update = (patch: Partial<ListingFilters>) => setFilters(current => {
    const next = { ...current, ...patch };
    try { window.sessionStorage.setItem('echat_market_filters', JSON.stringify(next)); } catch { /* storage blocked */ }
    return next;
  });
  const results = useMemo(() => applyFilters(listings, filters), [listings, filters]);
  const extraFilters = activeFilterCount(filters);
  const filtered = filters.search || filters.category !== 'All' || extraFilters > 0;

  return (
    <div className="mx-auto max-w-[1200px] space-y-3 pb-[calc(96px+env(safe-area-inset-bottom))] lg:pb-8">
      {/* Top of Marketplace: on phones a full-width white header (title, search, sections, categories) like an
          app screen, not a floating card; on bigger screens a white box. */}
      <header className="space-y-3 bg-white px-3 pt-3 max-sm:-mx-2 max-sm:-mt-4 max-sm:border-b max-sm:border-[#DADDE1] sm:rounded-lg sm:border sm:border-[#DADDE1] sm:px-4 sm:pt-4">
        <div className="flex items-center justify-between gap-3">
          <h1 className="text-[26px] font-bold tracking-tight text-[#050505]">Marketplace</h1>
          <button type="button" onClick={() => onNavigate('/marketplace/sell')} className="ec-btn-blue hidden min-h-9 items-center gap-1.5 rounded-md px-4 text-[15px] font-semibold sm:flex"><Plus size={17} />Create new listing</button>
        </div>
        <div className="flex gap-2">
          <label className="flex min-h-11 flex-1 items-center gap-2 rounded-full bg-[#F0F2F5] px-4 focus-within:ring-2 focus-within:ring-[#0B5C3F]/30">
            <Search size={18} className="shrink-0 text-slate-500" />
            <input value={filters.search} onChange={event => update({ search: event.target.value })} placeholder="Search Marketplace" aria-label="Search Marketplace" type="search" enterKeyHint="search"
              className="min-w-0 flex-1 bg-transparent text-[15px] text-slate-900 outline-none placeholder:text-slate-500" />
            {filters.search && <button type="button" onClick={() => update({ search: '' })} aria-label="Clear search" className="grid h-7 w-7 place-items-center rounded-full bg-slate-300/60"><X size={14} /></button>}
          </label>
          <button type="button" onClick={() => setPanelOpen(value => !value)} aria-expanded={panelOpen} aria-label="Filters"
            className={`relative flex min-h-11 items-center gap-1.5 rounded-full px-3.5 text-sm font-bold ${panelOpen || extraFilters ? 'bg-[#E7F1EC] text-[#0B5C3F]' : 'bg-[#F0F2F5] text-slate-800'}`}>
            <SlidersHorizontal size={17} /><span className="hidden sm:inline">Filters</span>
            {extraFilters > 0 && <span className="grid h-5 min-w-5 place-items-center rounded-full bg-[#0B5C3F] px-1 text-[11px] text-white">{extraFilters}</span>}
          </button>
        </div>
        <MarketNav active={categoriesView ? 'categories' : 'browse'} onNavigate={onNavigate} savedCount={favorites.size} />
        {/* Categories: text tabs with a green line under the open one (the section pills above are actions). */}
        <div className="-mx-3 flex overflow-x-auto border-t border-[#E4E6EB] px-1 [scrollbar-width:none] sm:-mx-4 sm:px-2" role="tablist" aria-label="Categories">
          {['All', ...CATEGORIES].map(category => (
            <button key={category} type="button" role="tab" aria-selected={filters.category === category} onClick={() => update({ category })}
              className={`shrink-0 border-b-[3px] px-2.5 py-2.5 text-[15px] font-semibold transition-colors ${filters.category === category ? 'border-[#0B5C3F] text-[#0B5C3F]' : 'border-transparent text-[#65676B] hover:text-[#050505]'}`}>
              {category}
            </button>
          ))}
        </div>
      </header>

      {panelOpen && (
        <section className="grid gap-3 rounded-lg bg-white p-4 sm:grid-cols-2 lg:grid-cols-4" aria-label="Filters">
          <div>
            <p className="mb-1 text-[15px] font-semibold text-[#050505]">Price (Le)</p>
            <div className="grid grid-cols-2 gap-2">
              <input inputMode="numeric" value={filters.minPrice} onChange={event => update({ minPrice: event.target.value.replace(/[^\d]/g, '') })} placeholder="Min" aria-label="Minimum price" className={selectClass} />
              <input inputMode="numeric" value={filters.maxPrice} onChange={event => update({ maxPrice: event.target.value.replace(/[^\d]/g, '') })} placeholder="Max" aria-label="Maximum price" className={selectClass} />
            </div>
          </div>
          <label className="block">
            <span className="mb-1 block text-[15px] font-semibold text-[#050505]">Location</span>
            <select value={filters.location} onChange={event => update({ location: event.target.value })} className={selectClass}>
              <option value="All">All of Sierra Leone</option>
              {LOCATIONS.map(place => <option key={place}>{place}</option>)}
            </select>
          </label>
          <div>
            <p className="mb-1 text-[15px] font-semibold text-[#050505]">Condition</p>
            <div className="grid grid-cols-3 gap-1 rounded-lg bg-[#F0F2F5] p-1">
              {(['All', 'New', 'Used'] as const).map(value => (
                <button key={value} type="button" onClick={() => update({ condition: value })} aria-pressed={filters.condition === value} className={`min-h-9 rounded-lg text-sm font-bold ${filters.condition === value ? 'bg-white text-[#0B5C3F] shadow-sm' : 'text-slate-600'}`}>{value}</button>
              ))}
            </div>
          </div>
          <label className="block">
            <span className="mb-1 block text-[15px] font-semibold text-[#050505]">Sort by</span>
            <select value={filters.sort} onChange={event => update({ sort: event.target.value as SortOrder })} className={selectClass}>
              {SORTS.map(sort => <option key={sort.id} value={sort.id}>{sort.label}</option>)}
            </select>
          </label>
          <div className="flex items-center justify-between gap-2 sm:col-span-2 lg:col-span-4">
            <p className="text-sm text-slate-600">{results.length} result{results.length === 1 ? '' : 's'}</p>
            <button type="button" onClick={() => update({ ...DEFAULT_FILTERS, search: filters.search, category: filters.category })} className="min-h-9 rounded-full px-3 text-sm font-bold text-[#0B5C3F] hover:bg-[#E7F1EC]">Reset filters</button>
          </div>
        </section>
      )}

      {error && <p role="alert" className="rounded-lg bg-rose-50 p-3 text-sm text-rose-700">{error}</p>}

      {categoriesView ? (
        <section aria-label="All categories" className="rounded-lg bg-white p-3">
          <h2 className="px-1 pb-2 text-[20px] font-bold text-[#050505]">Categories</h2>
          <div className="grid grid-cols-1 gap-1 sm:grid-cols-2">
            {CATEGORIES.map(category => {
              const count = listings.filter(item => item.status === 'active' && (categoryOf(item) === category || (category === 'Free Stuff' && item.price <= 0))).length;
              return (
                <button key={category} type="button" onClick={() => { update({ category }); onNavigate('/marketplace'); }} className="flex min-h-12 items-center justify-between rounded-lg px-3 text-left text-[15px] font-semibold text-[#050505] hover:bg-[#F0F2F5]">
                  {category}<span className="text-[13px] font-normal text-[#65676B]">{count} {count === 1 ? 'item' : 'items'}</span>
                </button>
              );
            })}
          </div>
        </section>
      ) : <>
      <div className="flex items-end justify-between gap-2 px-1">
        <div>
          <h2 className="text-[20px] font-bold text-[#050505]">{filtered ? `${results.length} result${results.length === 1 ? '' : 's'}` : "Today's picks"}</h2>
          <p className="text-[15px] text-[#65676B]">{filters.location === 'All' ? 'All of Sierra Leone' : filters.location}</p>
        </div>
      </div>
      <div className="grid grid-cols-2 gap-x-2 gap-y-4 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
        {loading ? Array.from({ length: 8 }, (_, index) => <CardSkeleton key={index} />)
          : results.length === 0 ? (
            listings.some(item => item.status === 'active' || !item.status)
              ? <EmptyState title="No matching listings" text="Try a different search, category or filter." action={<button type="button" onClick={() => update(DEFAULT_FILTERS)} className="min-h-11 rounded-lg bg-[#0B5C3F] px-5 text-sm font-bold text-white">Clear all filters</button>} />
              : <EmptyState title="No listings yet" text="Items people sell will show here." action={<button type="button" onClick={() => onNavigate('/marketplace/sell')} className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-[#0B5C3F] px-5 text-sm font-bold text-white"><Plus size={17} />Sell something</button>} />
          )
            : results.map(item => <ListingCard key={item.id} item={item} saved={favorites.has(item.id)} onToggleSave={() => onToggleFavorite(item)} onOpen={() => onNavigate(`/marketplace/listing/${encodeURIComponent(item.id)}`)} />)}
      </div>
      </>}
    </div>
  );
};
