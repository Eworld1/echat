import { VerifiedBadge } from '../components/VerifiedBadge';
import { newClientId } from '../services/outbox';
import { withRetry } from '../services/retry';
import { PostPhotosButton, PostPhotosPreview, usePostPhotos } from '../components/PostPhotos';
import { APPROVAL_MESSAGES, ModerationTabs, PendingPostCard } from '../components/PostApproval';
import { PlaceSettings, ReportPlaceDialog, isManager, isModerator, placeLevel } from '../components/PlaceSettings';
import { ImagePicker } from '../components/ImagePicker';
import { PagePeopleSheet } from '../components/PagePeopleSheet';
import { useBackButton } from '../hooks/useBackButton';
import { initialsAvatar, initialsOf } from '../utils/avatar';
import React, { useState, useEffect, useRef } from 'react';
import { useAuth } from '../context/AuthContext';
import { api } from '../services/api';
import { Page, PagePost } from '../types';
import { PlacePostCard } from '../components/PlacePostCard';
import {
  Flag,
  Plus,
  ThumbsUp,
  UserPlus,
  UserCheck,
  Share2,
  Send,
  Search,
  Users,
  Compass,
  PenSquare,
  MapPin,
  Globe,
  Mail,
  Phone,
  Settings as SettingsIcon
} from 'lucide-react';
import { echatAlert } from '../components/EchatDialog';
import { friendlyError } from '../services/friendlyError';
import { startBackgroundPost } from '../services/backgroundPost';
import { DraftBanner, PendingPostCards } from '../components/PendingPosts';
/** A repeat after a lost answer finds it already gone: that counts as done. */
const goneAlready = (error: unknown) => (error as { status?: number })?.status === 404;

interface PagesProps {
  initialPageId?: string | null;
  onNavigateBack?: () => void;
  onOpenChat?: (user: any) => void;
}

const CATEGORIES = [
  'All',
  'Technology & Gaming',
  'Social Network',
  'Entertainment & Media',
  'Business & Startup',
  'Education & Learning',
  'Art & Design',
  'Sports & Fitness'
];

/** Page without a cover photo: flat green tile with its initials (no generated gradient). */
const PageCoverFallback: React.FC<{ name: string }> = ({ name }) => (
  <div className="flex h-full w-full items-center justify-center bg-[#E7F1EC] text-4xl font-bold text-[#0B5C3F]" aria-hidden="true">{initialsOf(name || 'P')}</div>
);

export const Pages: React.FC<PagesProps> = ({ initialPageId, onNavigateBack }) => {
  const { user, isDeveloper } = useAuth();
  const [pages, setPages] = useState<Page[]>([]);
  const [selectedPageId, setSelectedPageId] = useState<string | null>(initialPageId || null);
  const [activeTab, setActiveTab] = useState<'explore' | 'my_pages'>('explore');
  const [selectedCategory, setSelectedCategory] = useState<string>('All');
  const [searchQuery, setSearchQuery] = useState('');
  const [isLoading, setIsLoading] = useState(true);

  // Modal create page
  const [isCreateModalOpen, setIsCreateModalOpen] = useState(false);
  const [newName, setNewName] = useState('');
  const [newCategory, setNewCategory] = useState('Technology & Gaming');
  const [newBio, setNewBio] = useState('');
  const [newCover, setNewCover] = useState('');
  const [newAvatar, setNewAvatar] = useState('');
  const [isCreating, setIsCreating] = useState(false);

  // Owner: change page photos
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [reportOpen, setReportOpen] = useState(false);
  const [peopleList, setPeopleList] = useState<'followers' | 'likes' | null>(null);

  // Phone Back button / swipe back: Page -> all Pages (then the app's own back goes Home).
  const closePage = () => {
    setPeopleList(null);
    setSelectedPageId(null);
    const search = new URLSearchParams(window.location.search);
    if (search.has('page') || search.has('post')) {
      search.delete('page');
      search.delete('post');
      const query = search.toString();
      window.history.replaceState(window.history.state, '', `${window.location.pathname}${query ? `?${query}` : ''}`);
    }
  };
  useBackButton(Boolean(selectedPageId), closePage, 'page-profile');
  useEffect(() => { window.scrollTo({ top: 0 }); setPeopleList(null); }, [selectedPageId]);

  // Post approval: admin's Posts / Pending Posts tabs, follower's "waiting" note
  const [feedTab, setFeedTab] = useState<'posts' | 'pending'>('posts');
  const [moderatingId, setModeratingId] = useState('');
  const [postNotice, setPostNotice] = useState('');

  // Post as page
  const [pagePostContent, setPagePostContent] = useState('');
  const postPhotos = usePostPhotos();

  // Shared links (?post=<id>): scroll to that post once it is on screen.
  useEffect(() => {
    const postId = new URLSearchParams(window.location.search).get('post');
    if (!postId || !selectedPageId) return;
    const timer = window.setTimeout(() => document.getElementById(`post-${postId}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 300);
    return () => window.clearTimeout(timer);
  }, [selectedPageId, pages.length]);

  useEffect(() => {
    loadPages();
  }, []);

  useEffect(() => {
    if (initialPageId) {
      setSelectedPageId(initialPageId);
    }
  }, [initialPageId]);

  const loadPages = async () => {
    setIsLoading(true);
    try {
      const data = await api.getPages();
      setPages(Array.isArray(data) ? data : []);
    } catch (e) {
      console.error('Failed to load pages', e);
    } finally {
      setIsLoading(false);
    }
  };



  const handleModeratePost = async (pageId: string, postId: string, action: 'approve' | 'decline') => {
    setModeratingId(postId);
    try {
      // Tried again quietly on a blip; a declined post that is already gone counts as done.
      await withRetry(() => api.moderatePagePost(pageId, postId, action), { feature: 'main-pages', op: action }).catch(error => { if (!(action === 'decline' && goneAlready(error))) throw error; });
      setPages(prev => prev.map(p => p.id !== pageId ? p : {
        ...p,
        posts: action === 'approve'
          ? (p.posts || []).map(post => post.id === postId ? { ...post, status: 'approved' as const } : post)
          : (p.posts || []).filter(post => post.id !== postId)
      }));
    } catch (e) {
      echatAlert(friendlyError(e, 'Could not update this post'));
    } finally {
      setModeratingId('');
    }
  };

  /** One id for the page being made: sending it again (a lost answer, a double tap) never makes a second one. */
  const createIdRef = useRef(newClientId());
  const handleCreatePage = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim()) return;
    setIsCreating(true);
    try {
      const details = {
        name: newName.trim(),
        category: newCategory,
        bio: newBio.trim(),
        cover: newCover.trim(),
        avatar: newAvatar.trim()
      };
      const clientId = createIdRef.current;
      // Tried again quietly on a blip: the same id comes back as the one already made, never a second page.
      const created = await withRetry(() => api.createPage({ ...details, clientId }), { feature: 'main-pages', op: 'create' });
      createIdRef.current = newClientId();
      setPages(prev => [created, ...prev]);
      setIsCreateModalOpen(false);
      setNewName('');
      setNewBio('');
      setNewCover('');
      setNewAvatar('');
      setSelectedPageId(created.id);
    } catch (e: any) {
      echatAlert(friendlyError(e, 'Could not create the page. Please try again.'));
    } finally {
      setIsCreating(false);
    }
  };

  const handleToggleFollow = async (pageId: string) => {
    try {
      const updated = await api.togglePageFollow(pageId);
      setPages(prev => prev.map(p => p.id === pageId ? updated : p));
    } catch (e: any) {
      console.error(e);
    }
  };

  const handleToggleLike = async (pageId: string) => {
    try {
      const updated = await api.togglePageLike(pageId);
      setPages(prev => prev.map(p => p.id === pageId ? updated : p));
    } catch (e: any) {
      console.error(e);
    }
  };

  /**
   * Facebook style: Publish clears the box at once and the post shows above the Page's posts as
   * "Posting… N%" (real upload progress, Keep E-Chat open, X to cancel) while photos upload in the
   * background. It joins the list only after the server saved it; a failure shows "Tap to Retry".
   */
  const handleCreatePagePost = (pageId: string) => {
    const content = pagePostContent.trim();
    const files = postPhotos.photos.map(photo => photo.file);
    if (!content && files.length === 0) return;
    setPostNotice('');
    startBackgroundPost({
      userId: user?.id || '', scope: `page:${pageId}`, text: content, files, route: { kind: 'page', targetId: pageId },
      onPosted: (newPost: PagePost) => {
        setPages(prev => prev.map(p => p.id === pageId ? { ...p, posts: [newPost, ...(p.posts || []).filter(item => item.id !== newPost.id)] } : p));
        setPostNotice(newPost.status === 'pending' ? APPROVAL_MESSAGES.waiting : '');
      }
    });
    setPagePostContent('');
    postPhotos.clear();
  };

  const activePage = pages.find(p => p.id === selectedPageId);

  // Filtered pages
  const filteredPages = pages.filter(p => {
    const matchesSearch = p.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
      p.bio?.toLowerCase().includes(searchQuery.toLowerCase()) ||
      p.category?.toLowerCase().includes(searchQuery.toLowerCase());
    const matchesCategory = selectedCategory === 'All' || p.category === selectedCategory;
    const matchesTab = activeTab === 'explore' || p.ownerId === user?.id || (p.followers && p.followers.includes(user?.id || ''));
    return matchesSearch && matchesCategory && matchesTab;
  });

  // PAGE DETAIL VIEW
  if (activePage) {
    const level = placeLevel(activePage, user?.id, isDeveloper);
    const canManage = isManager(level);
    const canModerate = isModerator(level);
    // isOwner = the team that approves and deletes (owner, admins, moderators).
    const isOwner = canModerate;
    const canPostAsPage = canManage || level === 'editor';
    const isFollowing = user ? activePage.followers?.includes(user.id) : false;
    const isLiked = user ? activePage.likes?.includes(user.id) : false;
    const pagePosts = activePage.posts || [];
    const pendingPosts = pagePosts.filter(post => post.status === 'pending');
    // Feed: approved posts, plus my own posts still waiting (the admin sees all of them in Pending Posts).
    const feedPosts = pagePosts.filter(post => (post.status || 'approved') === 'approved' || (!isOwner && post.status === 'pending' && post.authorId === user?.id))
      // The pinned post stays at the top.
      .sort((a, b) => Number(b.id === activePage.pinnedPostId) - Number(a.id === activePage.pinnedPostId));
    const whoCanPost = activePage.whoCanPost || 'followers';
    const canPost = canPostAsPage || (whoCanPost === 'everyone' && Boolean(user)) || (whoCanPost === 'followers' && Boolean(isFollowing));

    return (
      <div className="ec-human space-y-4 pb-12">
        {/* Page header: cover, then the picture overlapping its bottom edge; name and info below on white */}
        <div className="overflow-hidden rounded-lg border border-[#DADDE1] bg-white">
          <div className="relative h-40 w-full bg-[#E4E6EB] sm:h-56">
            {activePage.cover ? <img src={activePage.cover} alt="" className="h-full w-full object-cover" /> : <PageCoverFallback name={activePage.name} />}
            {canModerate && (
              <button type="button" onClick={() => setSettingsOpen(true)} className="absolute right-3 top-3 inline-flex h-9 items-center gap-1.5 rounded-md bg-white px-3 text-sm font-semibold text-[#1A1A1A] hover:bg-[#F0F2F5]">
                <SettingsIcon size={16} />Settings
              </button>
            )}
          </div>
          <div className="px-4 pb-4 sm:px-6">
            <img src={activePage.avatar || initialsAvatar(activePage.name)} alt="" className="relative -mt-12 h-24 w-24 rounded-lg border-4 border-white bg-white object-cover sm:-mt-14 sm:h-28 sm:w-28" />
            <div className="mt-2">
              <h1 className="break-words text-2xl font-bold leading-tight text-[#1A1A1A]">
                {activePage.name}
                {activePage.isVerified && <span className="ml-1.5 inline-block align-[-3px]"><VerifiedBadge size={20} title="Verified Page" /></span>}
              </h1>
              <div className="mt-1 flex flex-wrap items-center gap-2">
                {activePage.category && <span className="rounded-full bg-[#E7F1EC] px-2.5 py-0.5 text-xs font-semibold text-[#0B5C3F]">{activePage.category}</span>}
                {activePage.hidden && canManage && <span className="rounded-full bg-[#F0F2F5] px-2.5 py-0.5 text-xs font-semibold text-[#65676B]">Hidden from Search</span>}
              </div>
            </div>
            {activePage.bio && <p className="mt-3 whitespace-pre-wrap break-words text-[15px] leading-relaxed text-[#1A1A1A]">{activePage.bio}</p>}
            {(activePage.website || activePage.email || activePage.phone || activePage.location) && (
              <ul className="mt-3 space-y-1.5 text-sm text-[#1A1A1A]">
                {activePage.location && <li className="flex items-center gap-2"><MapPin size={16} className="shrink-0 text-[#65676B]" /><span className="min-w-0 break-words">{activePage.location}</span></li>}
                {activePage.website && <li className="flex items-center gap-2"><Globe size={16} className="shrink-0 text-[#65676B]" /><a href={activePage.website} target="_blank" rel="noopener noreferrer nofollow" className="min-w-0 break-all font-semibold text-[#0B5C3F] hover:underline">{activePage.website.replace(/^https?:\/\//, '')}</a></li>}
                {activePage.email && <li className="flex items-center gap-2"><Mail size={16} className="shrink-0 text-[#65676B]" /><a href={`mailto:${activePage.email}`} className="min-w-0 break-all hover:underline">{activePage.email}</a></li>}
                {activePage.phone && <li className="flex items-center gap-2"><Phone size={16} className="shrink-0 text-[#65676B]" /><a href={`tel:${activePage.phone.replace(/\s+/g, '')}`} className="hover:underline">{activePage.phone}</a></li>}
              </ul>
            )}
            <div className="mt-4 flex flex-wrap items-center gap-2">
              <button type="button" onClick={() => handleToggleLike(activePage.id)} className={`inline-flex h-10 items-center gap-2 rounded-md px-4 text-sm font-semibold ${isLiked ? 'bg-[#E7F1EC] text-[#0B5C3F]' : 'bg-[#E4E6EB] text-[#1A1A1A] hover:bg-[#D8DADF]'}`}>
                <ThumbsUp size={16} className={isLiked ? 'fill-[#0B5C3F]' : ''} />{isLiked ? 'Liked' : 'Like'}
              </button>
              <button type="button" onClick={() => handleToggleFollow(activePage.id)} className={`inline-flex h-10 items-center gap-2 rounded-md px-4 text-sm font-semibold ${isFollowing ? 'bg-[#E4E6EB] text-[#1A1A1A] hover:bg-[#D8DADF]' : 'bg-[#0B5C3F] text-white hover:bg-[#094A33]'}`}>
                {isFollowing ? <UserCheck size={16} /> : <UserPlus size={16} />}{isFollowing ? 'Following' : 'Follow'}
              </button>
              {user && activePage.ownerId !== user.id && (
                <button type="button" onClick={() => setReportOpen(true)} aria-label={`Report ${activePage.name}`} className="inline-flex h-10 items-center gap-1.5 rounded-md bg-[#E4E6EB] px-3 text-sm font-semibold text-[#1A1A1A] hover:bg-[#D8DADF]"><Flag size={16} />Report</button>
              )}
            </div>
            {/* Tap followers / likes to see the people (buttons, so no text selection or dictionary popup) */}
            <div className="mt-4 flex select-none flex-wrap gap-x-6 gap-y-2 border-t border-[#E4E6EB] pt-3 text-sm text-[#65676B] [-webkit-touch-callout:none] [-webkit-tap-highlight-color:transparent]">
              <button type="button" onClick={() => setPeopleList('followers')} className="hover:underline"><strong className="text-[#1A1A1A]">{activePage.followers?.length || 0}</strong> {(activePage.followers?.length || 0) === 1 ? 'follower' : 'followers'}</button>
              <button type="button" onClick={() => setPeopleList('likes')} className="hover:underline"><strong className="text-[#1A1A1A]">{activePage.likes?.length || 0}</strong> {(activePage.likes?.length || 0) === 1 ? 'like' : 'likes'}</button>
              <span><strong className="text-[#1A1A1A]">{feedPosts.length}</strong> {feedPosts.length === 1 ? 'post' : 'posts'}</span>
            </div>
          </div>
        </div>

        {settingsOpen && (
          <PlaceSettings kind="pages" place={activePage} onClose={() => setSettingsOpen(false)}
            onSaved={updated => setPages(prev => prev.map(item => item.id === updated.id ? { ...item, ...updated, posts: item.posts } as Page : item))}
            onDeleted={() => { setSettingsOpen(false); setPages(prev => prev.filter(item => item.id !== activePage.id)); setSelectedPageId(null); }} />
        )}
        {reportOpen && <ReportPlaceDialog kind="pages" place={activePage} onClose={() => setReportOpen(false)} />}
        {peopleList === 'followers' && (
          <PagePeopleSheet title={`Followers (${activePage.followers?.length || 0})`} ids={activePage.followers || []} emptyText="No followers yet" onClose={() => setPeopleList(null)} />
        )}
        {peopleList === 'likes' && (
          <PagePeopleSheet title="People who liked this Page" ids={activePage.likes || []} emptyText="No likes yet" onClose={() => setPeopleList(null)} />
        )}

        {/* Admin: Posts / Pending Posts */}
        {isOwner && <ModerationTabs active={feedTab} pendingCount={pendingPosts.length} onChange={setFeedTab} />}

        {isOwner && feedTab === 'pending' ? (
          <div className="space-y-3">
            {pendingPosts.length === 0
              ? <div className="rounded-lg border border-[#DADDE1] bg-white p-8 text-center text-sm font-semibold text-[#65676B]">No posts waiting for approval.</div>
              : pendingPosts.map(post => <PendingPostCard key={post.id} post={post} busy={moderatingId === post.id} onApprove={() => void handleModeratePost(activePage.id, post.id, 'approve')} onDecline={() => void handleModeratePost(activePage.id, post.id, 'decline')} />)}
          </div>
        ) : <>
        {/* Post as the Page (owner) or as yourself (followers) */}
        {canPost && (
          <div className="bg-white rounded-lg border border-[#DADDE1] p-4">
            <div className="flex items-center gap-2 text-sm font-semibold text-[#65676B] mb-2">
              <PenSquare size={14} />
              {canPostAsPage ? `Post as ${activePage.name}` : `Write a post on ${activePage.name}`}
            </div>
            <textarea
              value={pagePostContent}
              onChange={(e) => setPagePostContent(e.target.value)}
              placeholder={canPostAsPage ? `Write something as ${activePage.name}...` : 'Write something…'}
              rows={3}
              className="w-full text-sm p-3 bg-slate-50 rounded-md border border-[#DADDE1] focus:outline-none focus:ring-2 focus:ring-[#0B5C3F]/30 resize-none"
            />
            <PostPhotosPreview state={postPhotos} />
            <div className="mt-2 flex flex-col sm:flex-row gap-2 items-center justify-between">
              <PostPhotosButton state={postPhotos} className="w-full justify-center sm:w-auto" />
              <button
                onClick={() => handleCreatePagePost(activePage.id)}
                disabled={!pagePostContent.trim() && postPhotos.photos.length === 0}
                className="w-full sm:w-auto px-4 py-2 bg-[#0B5C3F] text-white rounded-md text-xs font-bold hover:bg-[#094A33] transition flex items-center justify-center gap-2 disabled:opacity-50 cursor-pointer"
              >
                <Send size={14} />
                Publish Post
              </button>
            </div>
            {postNotice && <p role="status" className="mt-2 rounded-md bg-[#E7F1EC] px-3 py-2 text-xs font-semibold text-[#0B5C3F]">{postNotice}</p>}
          </div>
        )}

        {/* "Posting… N%" cards (and a draft left by a closed app) */}
        {user && canPost && <DraftBanner scope={`page:${activePage.id}`} onContinue={draft => { setPagePostContent(draft.text); postPhotos.add(draft.files); }} />}
        {user && <PendingPostCards scope={`page:${activePage.id}`} authorName={canPostAsPage ? activePage.name : user.name} authorAvatar={canPostAsPage ? (activePage.avatar || initialsAvatar(activePage.name)) : (user.avatar || initialsAvatar(user.name))} />}

        {/* Page Posts Feed */}
        <div className="space-y-4">
          <h3 className="text-sm font-bold text-slate-800 uppercase tracking-wider px-1">
            Posts ({feedPosts.filter(post => post.status !== 'pending').length})
          </h3>

          {feedPosts.length === 0 ? (
            <div className="bg-white rounded-lg p-8 text-center border border-[#DADDE1] text-slate-500">
              <Flag size={32} className="mx-auto text-slate-300 mb-2" />
              <p className="text-sm font-semibold">No posts on this page yet.</p>
              {isOwner && <p className="text-xs text-slate-400 mt-1">Use the publisher above to share your first announcement!</p>}
            </div>
          ) : (
            feedPosts.map(post => (
              <PlacePostCard key={post.id} kind="pages" placeId={activePage.id} placeName={activePage.name} placeAvatar={activePage.avatar} placeVerified={activePage.isVerified}
                post={post} isAdmin={isOwner} pinned={post.id === activePage.pinnedPostId} canPin={canManage}
                onPinChange={pin => setPages(prev => prev.map(pg => pg.id === activePage.id ? { ...pg, pinnedPostId: pin ? post.id : undefined } : pg))}
                onChange={next => setPages(prev => prev.map(pg => pg.id === activePage.id ? { ...pg, posts: (pg.posts || []).map(item => item.id === next.id ? next as PagePost : item) } : pg))}
                onRemoved={postId => setPages(prev => prev.map(pg => pg.id === activePage.id ? { ...pg, posts: (pg.posts || []).filter(item => item.id !== postId) } : pg))} />
            ))
          )}
        </div>
        </>}
      </div>
    );
  }

  // ALL PAGES LIST VIEW
  return (
    <div className="ec-human space-y-4 pb-12">
      {/* Top Header */}
      <div className="bg-white rounded-lg p-5 border border-[#DADDE1] flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 text-[#0B5C3F] font-bold text-lg sm:text-xl">
            <Flag size={24} />
            <h2>Pages</h2>
          </div>
          <p className="text-xs text-slate-500 mt-0.5">
            Follow businesses, churches, schools and public figures in Sierra Leone.
          </p>
        </div>

        <button
          onClick={() => setIsCreateModalOpen(true)}
          className="px-4 py-2.5 bg-[#0B5C3F] text-white rounded-md text-sm font-bold hover:bg-[#094A33] transition flex items-center justify-center gap-2 cursor-pointer"
        >
          <Plus size={18} />
          Create page
        </button>
      </div>

      {/* Tabs & Search Filter */}
      <div className="bg-white rounded-lg p-4 border border-[#DADDE1] space-y-3">
        <div className="flex flex-col sm:flex-row gap-3 items-center justify-between">
          <div className="flex items-center gap-2 w-full sm:w-auto">
            <button
              onClick={() => setActiveTab('explore')}
              className={`px-3.5 py-1.5 rounded-md text-xs font-bold transition cursor-pointer ${
                activeTab === 'explore'
                  ? 'bg-[#0B5C3F] text-white'
                  : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
              }`}
            >
              All pages
            </button>
            <button
              onClick={() => setActiveTab('my_pages')}
              className={`px-3.5 py-1.5 rounded-md text-xs font-bold transition cursor-pointer ${
                activeTab === 'my_pages'
                  ? 'bg-[#0B5C3F] text-white'
                  : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
              }`}
            >
              Your pages
            </button>
          </div>

          <div className="relative w-full sm:w-64">
            <Search size={16} className="absolute left-3 top-2.5 text-slate-400" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search pages..."
              className="w-full text-xs pl-9 pr-3 py-2 bg-slate-50 rounded-md border border-[#DADDE1] focus:outline-none focus:ring-2 focus:ring-[#0B5C3F]/30"
            />
          </div>
        </div>

        {/* Categories Bar */}
        <div className="flex gap-1.5 overflow-x-auto pb-1 scrollbar-none">
          {CATEGORIES.map(cat => (
            <button
              key={cat}
              onClick={() => setSelectedCategory(cat)}
              className={`px-3 py-1 rounded-lg text-xs font-semibold whitespace-nowrap transition cursor-pointer ${
                selectedCategory === cat
                  ? 'bg-[#0B5C3F] text-white'
                  : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
              }`}
            >
              {cat}
            </button>
          ))}
        </div>
      </div>

      {/* Pages Grid */}
      {isLoading ? (
        <div className="p-12 text-center text-slate-400">
          <div className="w-8 h-8 rounded-full border-2 border-[#0B5C3F] border-t-transparent animate-spin mx-auto mb-2" />
          <p className="text-xs">Loading pages...</p>
        </div>
      ) : filteredPages.length === 0 ? (
        <div className="bg-white rounded-lg p-10 text-center border border-[#DADDE1]">
          <Flag size={40} className="mx-auto text-slate-300 mb-3" />
          <h3 className="text-base font-bold text-slate-700">No pages found</h3>
          <p className="text-xs text-slate-400 mt-1 max-w-sm mx-auto">
            {searchQuery
              ? `No pages match "${searchQuery}". Try a different keyword.`
              : 'Be the first to create a brand, media, or tech page on Echat!'}
          </p>
          <button
            onClick={() => setIsCreateModalOpen(true)}
            className="mt-4 px-4 py-2 bg-[#0B5C3F] text-white rounded-md text-xs font-bold hover:bg-[#094A33] cursor-pointer"
          >
            Create a Page Now
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          {filteredPages.map(page => {
            const isFollowing = user ? page.followers?.includes(user.id) : false;
            const isLiked = user ? page.likes?.includes(user.id) : false;

            return (
              <div
                key={page.id}
                className="bg-white rounded-lg border border-[#DADDE1] overflow-hidden transition flex flex-col justify-between"
              >
                <div>
                  {/* Cover: 110px, nothing written on it */}
                  <div
                    onClick={() => setSelectedPageId(page.id)}
                    className="h-[110px] w-full cursor-pointer bg-[#E7F1EC]"
                  >
                    {page.cover && <img src={page.cover} alt="" className="h-full w-full object-cover" />}
                  </div>

                  <div className="px-4 pb-4">
                    {/* Profile picture overlaps the cover by 20px only */}
                    <img
                      onClick={() => setSelectedPageId(page.id)}
                      src={page.avatar || initialsAvatar(page.name)}
                      alt={page.name}
                      className="relative -mt-5 h-14 w-14 cursor-pointer rounded-md border-2 border-white bg-white object-cover"
                    />
                    {/* Name fully below the cover and the picture, never cut */}
                    <div className="pt-2">
                      <h3
                        onClick={() => setSelectedPageId(page.id)}
                        className="cursor-pointer break-words text-[15px] font-bold leading-snug text-slate-900 hover:text-[#0B5C3F]"
                      >
                        {page.name}
                        {page.isVerified && <span className="ml-1 inline-block align-[-2px]"><VerifiedBadge size={14} title="Verified Page" /></span>}
                      </h3>
                      <p className="mt-0.5 text-[11px] text-slate-500">
                        {page.followers?.length || 0} {(page.followers?.length || 0) === 1 ? 'follower' : 'followers'} • {page.likes?.length || 0} {(page.likes?.length || 0) === 1 ? 'like' : 'likes'}
                        {page.category && <> • {page.category}</>}
                      </p>
                    </div>

                    <p className="text-xs text-slate-600 line-clamp-2 mt-2 leading-relaxed">
                      {page.bio || 'No bio provided.'}
                    </p>
                  </div>
                </div>

                <div className="p-4 pt-2 border-t border-slate-100 flex items-center gap-2">
                  <button
                    onClick={() => handleToggleFollow(page.id)}
                    className={`flex-1 py-1.5 rounded-md text-xs font-bold transition flex items-center justify-center gap-1.5 cursor-pointer ${
                      isFollowing
                        ? 'bg-[#E7F1EC] text-[#0B5C3F] border border-[#DADDE1]'
                        : 'bg-[#0B5C3F] text-white hover:bg-[#094A33]'
                    }`}
                  >
                    {isFollowing ? <UserCheck size={14} /> : <UserPlus size={14} />}
                    {isFollowing ? 'Following' : 'Follow'}
                  </button>

                  <button
                    onClick={() => setSelectedPageId(page.id)}
                    className="px-3 py-1.5 rounded-md text-xs font-semibold text-slate-600 bg-slate-100 hover:bg-slate-200 transition cursor-pointer"
                  >
                    View Page
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* CREATE PAGE MODAL */}
      {isCreateModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="bg-white rounded-lg max-w-lg w-full p-6 border border-[#DADDE1] space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <div className="flex items-center gap-2 text-slate-900 font-bold text-lg">
                <Flag size={20} className="text-[#0B5C3F]" />
                <h3>Create page</h3>
              </div>
              <button
                onClick={() => setIsCreateModalOpen(false)}
                className="text-slate-400 hover:text-slate-600 text-sm font-bold cursor-pointer"
              >
                ✕
              </button>
            </div>

            <form onSubmit={handleCreatePage} className="space-y-3">
              <div>
                <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                  Page Name *
                </label>
                <input
                  type="text"
                  required
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="e.g. Freetown Tech Innovators"
                  className="w-full text-sm p-2.5 bg-slate-50 rounded-md border border-[#DADDE1] focus:outline-none focus:ring-2 focus:ring-[#0B5C3F]/30"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                  Category *
                </label>
                <select
                  value={newCategory}
                  onChange={(e) => setNewCategory(e.target.value)}
                  className="w-full text-sm p-2.5 bg-slate-50 rounded-md border border-[#DADDE1] focus:outline-none focus:ring-2 focus:ring-[#0B5C3F]/30"
                >
                  {CATEGORIES.filter(c => c !== 'All').map(c => (
                    <option key={c} value={c}>{c}</option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                  Bio / Description
                </label>
                <textarea
                  value={newBio}
                  onChange={(e) => setNewBio(e.target.value)}
                  rows={2}
                  placeholder="Briefly describe what your page is about..."
                  className="w-full text-sm p-2.5 bg-slate-50 rounded-md border border-[#DADDE1] focus:outline-none focus:ring-2 focus:ring-[#0B5C3F]/30 resize-none"
                />
              </div>

              <ImagePicker label="Cover photo" variant="cover" value={newCover} onChange={setNewCover} fallbackName={newName} />
              <ImagePicker label="Profile picture / logo" variant="avatar" value={newAvatar} onChange={setNewAvatar} fallbackName={newName} />

              <div className="pt-2 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setIsCreateModalOpen(false)}
                  className="px-4 py-2 rounded-md text-sm font-semibold text-slate-600 hover:bg-slate-100 transition cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isCreating || !newName.trim()}
                  className="px-5 py-2 rounded-md text-sm font-bold bg-[#0B5C3F] text-white hover:bg-[#094A33] transition disabled:opacity-50 cursor-pointer"
                >
                  {isCreating ? 'Creating Page...' : 'Create Page'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
