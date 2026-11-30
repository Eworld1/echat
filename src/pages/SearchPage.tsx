import { VerifiedBadge } from '../components/VerifiedBadge';
import React, { useEffect, useMemo, useState } from 'react';
import { UserAvatar } from '../components/UserAvatar';
import { FileText, Search, Users, Store, Layers3, Loader2 } from 'lucide-react';
import { api } from '../services/api';
import { getV2Listings, type V2MarketListing } from '../services/v2Market';
import { assetUrl } from '../services/apiBase';
import { initialsOf } from '../utils/avatar';
import { useAuth } from '../context/AuthContext';
import { PostCard } from '../components/PostCard';
import type { AppView } from '../components/Navbar';
import type { Group, Page, Post, User } from '../types';

type SearchTab = 'All' | 'People' | 'Posts' | 'Marketplace' | 'Pages' | 'Groups';
type ResultSet = { users: User[]; posts: Post[]; listings: V2MarketListing[]; pages: Page[]; groups: Group[] };
const blank: ResultSet = { users: [], posts: [], listings: [], pages: [], groups: [] };
const tabs: SearchTab[] = ['All', 'People', 'Posts', 'Marketplace', 'Pages', 'Groups'];

interface Props {
  onViewProfile: (userId: string) => void;
  onOpenListing: (id: string) => void;
  onNavigate: (view: AppView) => void;
}

export const SearchPage: React.FC<Props> = ({ onViewProfile, onOpenListing, onNavigate }) => {
  const { user } = useAuth();
  const [query, setQuery] = useState(() => new URLSearchParams(window.location.search).get('q') || '');
  const [activeTab, setActiveTab] = useState<SearchTab>('All');
  const [results, setResults] = useState<ResultSet>(blank);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [joinedPages, setJoinedPages] = useState<string[]>([]);
  const [joinedGroups, setJoinedGroups] = useState<string[]>([]);
  const [postUpdates, setPostUpdates] = useState<Record<string, Post>>({});

  useEffect(() => {
    const updateQuery = (event: Event) => {
      const detail = (event as CustomEvent<string>).detail;
      setQuery(detail || new URLSearchParams(window.location.search).get('q') || '');
      setActiveTab('All');
    };
    const syncUrl = () => setQuery(new URLSearchParams(window.location.search).get('q') || '');
    window.addEventListener('echat:search-query', updateQuery);
    window.addEventListener('popstate', syncUrl);
    return () => { window.removeEventListener('echat:search-query', updateQuery); window.removeEventListener('popstate', syncUrl); };
  }, []);

  useEffect(() => {
    const term = query.trim();
    if (!term) { setResults(blank); setLoading(false); setError(''); return; }
    let active = true;
    setLoading(true);
    setError('');
    const timer = window.setTimeout(async () => {
      try {
        const [global, allPages, allGroups, allListings] = await Promise.all([
          api.search(term), api.getPages(), api.getGroups(), getV2Listings()
        ]);
        if (!active) return;
        const lower = term.toLowerCase();
        setResults({
          users: global.users.filter(person => `${person.name} ${person.email}`.toLowerCase().includes(lower)),
          posts: global.posts.filter(post => post.type === 'post' && post.isReel !== true && post.videoType !== 'reel' && `${post.content} ${post.author?.name || ''}`.toLowerCase().includes(lower)),
          listings: allListings.filter(item => item.status !== 'sold' && `${item.title} ${item.description} ${item.category} ${item.location} ${item.sellerName}`.toLowerCase().includes(lower)),
          pages: allPages.filter(page => `${page.name} ${page.category} ${page.bio}`.toLowerCase().includes(lower)),
          groups: allGroups.filter(group => `${group.name} ${group.description}`.toLowerCase().includes(lower))
        });
      } catch (reason) {
        if (active) setError(reason instanceof Error ? reason.message : 'Search could not be completed. Try again.');
      } finally { if (active) setLoading(false); }
    }, 300);
    return () => { active = false; window.clearTimeout(timer); };
  }, [query]);

  const counts = useMemo(() => ({
    People: results.users.length, Posts: results.posts.length, Marketplace: results.listings.length,
    Pages: results.pages.length, Groups: results.groups.length
  }), [results]);
  const show = (tab: SearchTab) => activeTab === 'All' || tab === activeTab;
  const setSearch = (value: string) => {
    setQuery(value);
    window.history.replaceState({ ...(window.history.state || {}), echatApp: true, tab: 'search' }, '', `/search?q=${encodeURIComponent(value)}`);
  };

  const togglePageFollow = async (page: Page) => {
    try { const updated = await api.togglePageFollow(page.id); setResults(current => ({ ...current, pages: current.pages.map(item => item.id === page.id ? updated : item) })); }
    catch (reason) { setError(reason instanceof Error ? reason.message : 'Could not follow this Page.'); }
  };
  const joinGroup = async (group: Group) => {
    try { await api.joinGroup(group.id); setJoinedGroups(current => [...new Set([...current, group.id])]); }
    catch (reason) { setError(reason instanceof Error ? reason.message : 'Could not join this group.'); }
  };

  const card = 'flex min-w-0 items-center gap-3 rounded-lg border border-[#DADDE1] bg-white p-3';
  const greenBtn = 'min-h-9 shrink-0 rounded-md bg-[#0B5C3F] px-3 text-[13px] font-semibold text-white hover:bg-[#094A33]';
  const greyBtn = 'min-h-9 shrink-0 rounded-md bg-[#E4E6EB] px-3 text-[13px] font-semibold text-[#1A1A1A] hover:bg-[#D8DADF]';
  const sectionTitle = 'flex items-center gap-2 text-[17px] font-bold text-[#1A1A1A]';
  const plural = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;
  /** Page / group picture, or a flat initials tile when there is none (never a broken image). */
  const tile = (src: string | undefined, name: string) => src
    ? <img src={src} alt="" className="h-12 w-12 shrink-0 rounded-md object-cover"/>
    : <span aria-hidden="true" className="grid h-12 w-12 shrink-0 place-items-center rounded-md bg-[#E7F1EC] text-sm font-bold text-[#0B5C3F]">{initialsOf(name)}</span>;

  const people = results.users.map(person => <article key={person.id} className={card}>
    <button onClick={() => onViewProfile(person.id)} className="shrink-0" aria-label={`View ${person.name}'s profile`}><UserAvatar src={person.avatar} name={person.name} size={48} /></button>
    <div className="min-w-0 flex-1"><button onClick={() => onViewProfile(person.id)} className="block max-w-full truncate text-left text-[15px] font-semibold text-[#1A1A1A] hover:underline">{person.name}</button><p className="truncate text-[13px] text-[#65676B]">{person.location || 'eChat member'}</p></div>
    <button onClick={() => onViewProfile(person.id)} className={greyBtn}>View profile</button>
  </article>);

  return <main className="ec-human mx-auto w-full max-w-5xl space-y-3 pb-[calc(80px+env(safe-area-inset-bottom))] text-[#1A1A1A] min-[769px]:pb-8">
    <header className="rounded-lg border border-[#DADDE1] bg-white p-3 sm:p-4"><h1 className="text-2xl font-bold">Search</h1><label className="mt-3 flex h-11 items-center gap-2 rounded-full border border-transparent bg-[#F0F2F5] px-4 focus-within:border-[#0B5C3F] focus-within:bg-white"><Search size={18} className="shrink-0 text-[#65676B]"/><input autoFocus value={query} onChange={event => setSearch(event.target.value)} placeholder="Search people, posts, products, pages and groups" aria-label="Search eChat" className="min-w-0 flex-1 bg-transparent text-base outline-none" /></label>
      <div role="tablist" aria-label="Search result type" className="mt-3 flex gap-1 overflow-x-auto [scrollbar-width:none]">{tabs.map(tab => <button key={tab} role="tab" aria-selected={activeTab === tab} onClick={() => setActiveTab(tab)} className={`min-h-9 shrink-0 whitespace-nowrap rounded-full px-3.5 text-sm font-semibold ${activeTab === tab ? 'bg-[#E7F1EC] text-[#0B5C3F]' : 'text-[#65676B] hover:bg-[#F0F2F5]'}`}>{tab}{tab !== 'All' && query.trim() ? ` · ${counts[tab]}` : ''}</button>)}</div>
    </header>
    {error && <p role="alert" className="rounded-md border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800">{error}</p>}
    {loading && <div aria-label="Loading search results" className="grid gap-2 sm:grid-cols-2"><div className="h-[74px] animate-pulse rounded-lg bg-white"/><div className="h-[74px] animate-pulse rounded-lg bg-white"/><div className="h-44 animate-pulse rounded-lg bg-white"/><div className="h-44 animate-pulse rounded-lg bg-white"/></div>}
    {!loading && query.trim() && !error && Object.values(counts).every(count => count === 0) && <div className="rounded-lg border border-[#DADDE1] bg-white p-10 text-center"><Search size={28} className="mx-auto mb-2 text-[#65676B]"/><p className="font-semibold">No results for “{query.trim()}”</p><p className="mt-1 text-sm text-[#65676B]">Check the spelling or try another name, post, product or group.</p></div>}
    {!loading && query.trim() && <div className="space-y-4">
      {show('People') && results.users.length > 0 && <section className="space-y-2"><h2 className={sectionTitle}><Users size={18}/>People</h2><div className="grid gap-2 sm:grid-cols-2">{people}</div></section>}
      {show('Posts') && results.posts.length > 0 && <section className="space-y-2"><h2 className={sectionTitle}><FileText size={18}/>Posts</h2>{results.posts.map(post => <PostCard key={post.id} post={postUpdates[post.id] || post} onPostUpdated={updated => setPostUpdates(current => ({ ...current, [updated.id]: updated }))} onPostDeleted={() => {}} onViewProfile={onViewProfile} />)}</section>}
      {show('Marketplace') && results.listings.length > 0 && <section className="space-y-2"><h2 className={sectionTitle}><Store size={18}/>Marketplace</h2><div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">{results.listings.map(item => <button key={item.id} onClick={() => onOpenListing(item.id)} className="min-w-0 overflow-hidden rounded-lg border border-[#DADDE1] bg-white text-left"><div className="aspect-square bg-[#F0F2F5]">{item.photos[0] ? <img src={assetUrl(item.photos[0])} alt={item.title} className="h-full w-full object-cover"/> : <div className="grid h-full place-items-center text-[#65676B]"><Store size={26}/></div>}</div><div className="p-2.5"><p className="font-bold text-[#1A1A1A]">{item.currency}{item.price}</p><p className="line-clamp-2 text-sm">{item.title}</p><p className="truncate text-xs text-[#65676B]">{item.location}</p></div></button>)}</div></section>}
      {show('Pages') && results.pages.length > 0 && <section className="space-y-2"><h2 className={sectionTitle}><Layers3 size={18}/>Pages</h2><div className="grid gap-2 sm:grid-cols-2">{results.pages.map(page => { const following = page.followers.includes(user?.id || ''); return <article key={page.id} className={card}>{tile(page.avatar || page.cover, page.name)}<div className="min-w-0 flex-1"><p className="flex min-w-0 items-center gap-1 text-[15px] font-semibold"><span className="truncate">{page.name}</span>{page.isVerified && <VerifiedBadge size={14} title="Verified Page" />}</p><p className="truncate text-[13px] text-[#65676B]">{page.category} · {plural(page.followers.length, 'follower')}</p></div><button onClick={() => void togglePageFollow(page)} className={following ? greyBtn : greenBtn}>{following ? 'Following' : 'Follow'}</button></article>; })}</div></section>}
      {show('Groups') && results.groups.length > 0 && <section className="space-y-2"><h2 className={sectionTitle}><Users size={18}/>Groups</h2><div className="grid gap-2 sm:grid-cols-2">{results.groups.map(group => { const member = joinedGroups.includes(group.id) || group.members.includes(user?.id || ''); return <article key={group.id} className={card}>{tile(group.avatar || group.cover, group.name)}<div className="min-w-0 flex-1"><p className="flex min-w-0 items-center gap-1 text-[15px] font-semibold"><span className="truncate">{group.name}</span>{group.isVerified && <VerifiedBadge size={14} title="Verified Group" />}</p><p className="truncate text-[13px] text-[#65676B]">{group.privacy === 'private' ? 'Private' : 'Public'} group · {plural(group.members.length, 'member')}</p></div><button onClick={() => member ? onNavigate('groups') : void joinGroup(group)} className={member ? greyBtn : greenBtn}>{member ? 'View' : 'Join'}</button></article>; })}</div></section>}
    </div>}
    {!query.trim() && !loading && <div className="rounded-lg border border-[#DADDE1] bg-white p-8 text-center text-sm text-[#65676B]">Type a name, a post, a product, a page or a group.</div>}
  </main>;
};
