import { VerifiedBadge } from '../components/VerifiedBadge';
import { PostPhotosButton, PostPhotosPreview, PostPhotosView, usePostPhotos } from '../components/PostPhotos';
import { APPROVAL_MESSAGES, ApprovalToggle, ModerationTabs, PendingPostCard, WaitingBadge } from '../components/PostApproval';
import { UserAvatar } from '../components/UserAvatar';
import { ImagePicker } from '../components/ImagePicker';
import { initialsAvatar, initialsOf } from '../utils/avatar';
import React, { useState, useEffect } from 'react';
import { useAuth } from '../context/AuthContext';
import { api } from '../services/api';
import { Page, PagePost } from '../types';
import {
  Flag,
  Plus,
  ThumbsUp,
  UserPlus,
  UserCheck,
  Share2,
  Send,
  ArrowLeft,
  Search,
  Users,
  Compass,
  PenSquare
} from 'lucide-react';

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
  const [isEditingPhotos, setIsEditingPhotos] = useState(false);
  const [editAvatar, setEditAvatar] = useState('');
  const [editCover, setEditCover] = useState('');
  const [isSavingPhotos, setIsSavingPhotos] = useState(false);
  const [editApproval, setEditApproval] = useState(true);

  // Post approval: admin's Posts / Pending Posts tabs, follower's "waiting" note
  const [feedTab, setFeedTab] = useState<'posts' | 'pending'>('posts');
  const [moderatingId, setModeratingId] = useState('');
  const [postNotice, setPostNotice] = useState('');

  // Post as page
  const [pagePostContent, setPagePostContent] = useState('');
  const postPhotos = usePostPhotos();
  const [isPosting, setIsPosting] = useState(false);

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

  const handleSavePhotos = async () => {
    if (!selectedPageId) return;
    setIsSavingPhotos(true);
    try {
      const updated = await api.updatePage(selectedPageId, { avatar: editAvatar, cover: editCover, postApproval: editApproval });
      setPages(prev => prev.map(p => (p.id === updated.id ? { ...p, ...updated } : p)));
      setIsEditingPhotos(false);
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Could not save the settings. Please try again.');
    } finally {
      setIsSavingPhotos(false);
    }
  };

  // Owner asks Echat for the blue badge (Admin Dashboard shows it as Pending).
  const [requestingBadge, setRequestingBadge] = useState(false);
  const requestBadge = async () => {
    if (!selectedPageId) return;
    setRequestingBadge(true);
    try {
      const updated = await api.requestPlaceVerification('pages', selectedPageId) as Page;
      setPages(prev => prev.map(p => p.id === updated.id ? { ...p, verificationRequestedAt: updated.verificationRequestedAt } : p));
    } catch (e) {
      alert(e instanceof Error ? e.message : 'Could not send the request');
    } finally {
      setRequestingBadge(false);
    }
  };

  const handleModeratePost = async (pageId: string, postId: string, action: 'approve' | 'decline') => {
    setModeratingId(postId);
    try {
      await api.moderatePagePost(pageId, postId, action);
      setPages(prev => prev.map(p => p.id !== pageId ? p : {
        ...p,
        posts: action === 'approve'
          ? (p.posts || []).map(post => post.id === postId ? { ...post, status: 'approved' as const } : post)
          : (p.posts || []).filter(post => post.id !== postId)
      }));
    } catch (e) {
      alert(e instanceof Error ? e.message : 'Could not update this post');
    } finally {
      setModeratingId('');
    }
  };

  const handleCreatePage = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim()) return;
    setIsCreating(true);
    try {
      const created = await api.createPage({
        name: newName.trim(),
        category: newCategory,
        bio: newBio.trim(),
        cover: newCover.trim(),
        avatar: newAvatar.trim()
      });
      setPages(prev => [created, ...prev]);
      setIsCreateModalOpen(false);
      setNewName('');
      setNewBio('');
      setNewCover('');
      setNewAvatar('');
      setSelectedPageId(created.id);
    } catch (e: any) {
      alert(e.message || 'Failed to create page');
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

  const handleCreatePagePost = async (pageId: string) => {
    if (!pagePostContent.trim() && postPhotos.photos.length === 0) return;
    setIsPosting(true);
    setPostNotice('');
    try {
      // Photos go to cloud storage first; the post keeps all their links: images: [url1, url2, ...].
      const images = await postPhotos.uploadAll('echat/pages');
      const newPost = await api.createPagePost(pageId, {
        content: pagePostContent.trim(),
        ...(images.length ? { images } : {})
      });
      setPages(prev => prev.map(p => {
        if (p.id === pageId) {
          return {
            ...p,
            posts: [newPost, ...(p.posts || [])]
          };
        }
        return p;
      }));
      setPagePostContent('');
      postPhotos.clear();
      setPostNotice(newPost.status === 'pending' ? APPROVAL_MESSAGES.waiting : '');
    } catch (e: any) {
      postPhotos.setMessage(e?.message || 'Could not publish the post. Try again.');
    } finally {
      setIsPosting(false);
    }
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
    const isOwner = activePage.ownerId === user?.id || isDeveloper;
    const isFollowing = user ? activePage.followers?.includes(user.id) : false;
    const isLiked = user ? activePage.likes?.includes(user.id) : false;
    const pagePosts = activePage.posts || [];
    const pendingPosts = pagePosts.filter(post => post.status === 'pending');
    // Feed: approved posts, plus my own posts still waiting (the admin sees all of them in Pending Posts).
    const feedPosts = pagePosts.filter(post => (post.status || 'approved') === 'approved' || (!isOwner && post.status === 'pending' && post.authorId === user?.id));
    const canPost = isOwner || Boolean(isFollowing);

    return (
      <div className="ec-human space-y-4 pb-12">
        {/* Back navigation */}
        <button
          onClick={() => setSelectedPageId(null)}
          className="inline-flex items-center gap-2 px-3 py-1.5 bg-white rounded-md border border-[#DADDE1] text-sm font-semibold text-slate-700 hover:bg-slate-50 transition cursor-pointer"
        >
          <ArrowLeft size={16} />
          Back to all Pages
        </button>

        {/* Page Banner & Header */}
        <div className="bg-white rounded-lg border border-[#DADDE1] overflow-hidden">
          <div className="h-48 sm:h-64 w-full bg-slate-800 relative">
            {activePage.cover ? <img src={activePage.cover} alt={activePage.name} className="w-full h-full object-cover" /> : <PageCoverFallback name={activePage.name} />}
            {activePage.cover && <div className="absolute inset-0 bg-gradient-to-t from-black/60 via-transparent to-transparent" />}
            {user && (user.id === activePage.ownerId || isDeveloper) && (
              <button
                onClick={() => {
                  setEditAvatar(activePage.avatar || '');
                  setEditCover(activePage.cover || '');
                  setEditApproval(activePage.postApproval !== false);
                  setIsEditingPhotos(v => !v);
                }}
                className="absolute top-3 right-3 px-3.5 py-2 rounded-md bg-white/90 hover:bg-white text-slate-800 text-xs font-bold shadow cursor-pointer"
              >
                {isEditingPhotos ? 'Close' : 'Settings'}
              </button>
            )}
          </div>

          {isEditingPhotos && (
            <div className="px-6 pt-4 pb-2 border-b border-slate-200 bg-slate-50 grid gap-4 sm:grid-cols-2">
              <ImagePicker label="Cover photo" variant="cover" value={editCover} onChange={setEditCover} fallbackName={activePage.name} />
              <ImagePicker label="Profile picture / logo" variant="avatar" value={editAvatar} onChange={setEditAvatar} fallbackName={activePage.name} />
              <div className="sm:col-span-2"><ApprovalToggle place="page" value={editApproval} onChange={setEditApproval} disabled={isSavingPhotos} /></div>
              {!activePage.isVerified && user?.id === activePage.ownerId && (
                <div className="sm:col-span-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#DADDE1] bg-white p-3">
                  <div className="min-w-0"><p className="text-sm font-semibold text-[#1A1A1A]">Verification</p><p className="text-xs text-[#65676B]">{activePage.verificationRequestedAt ? 'Pending: the Echat admin will check your request.' : 'Ask Echat for the blue badge.'}</p></div>
                  {!activePage.verificationRequestedAt && <button type="button" disabled={requestingBadge} onClick={() => void requestBadge()} className="rounded-md bg-[#F0F2F5] px-3 py-2 text-xs font-semibold text-[#1A1A1A] hover:bg-[#E4E6EB] disabled:opacity-60">Request verification</button>}
                </div>
              )}
              <div className="sm:col-span-2 flex justify-end pb-3">
                <button
                  onClick={handleSavePhotos}
                  disabled={isSavingPhotos}
                  className="px-5 py-2 rounded-md bg-[#0B5C3F] hover:bg-[#094A33] disabled:opacity-60 text-white text-sm font-bold cursor-pointer"
                >
                  {isSavingPhotos ? 'Saving...' : 'Save settings'}
                </button>
              </div>
            </div>
          )}

          <div className="px-6 pb-6 pt-3 relative">
            <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 -mt-16 sm:-mt-20 mb-4">
              <div className="flex items-end gap-4">
                <img
                  src={activePage.avatar || initialsAvatar(activePage.name)}
                  alt={activePage.name}
                  className="w-24 h-24 sm:w-28 sm:h-28 rounded-lg object-cover border-4 border-white bg-white"
                />
                <div className="pb-1">
                  <div className="flex items-center gap-2">
                    <h1 className="text-xl sm:text-2xl font-bold text-slate-900">{activePage.name}</h1>
                    {activePage.isVerified && <VerifiedBadge size={20} title="Verified Page" />}
                  </div>
                  <span className="text-xs font-semibold px-2 py-0.5 rounded-full bg-[#E7F1EC] text-[#0B5C3F]">
                    {activePage.category}
                  </span>
                </div>
              </div>

              {/* Action Buttons */}
              <div className="flex items-center gap-2 flex-wrap">
                <button
                  onClick={() => handleToggleLike(activePage.id)}
                  className={`px-4 py-2 rounded-md text-sm font-bold flex items-center gap-2 transition cursor-pointer ${
                    isLiked
                      ? 'bg-[#0B5C3F] text-white'
                      : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                  }`}
                >
                  <ThumbsUp size={16} className={isLiked ? 'fill-white' : ''} />
                  {isLiked ? 'Liked' : 'Like'} ({activePage.likes?.length || 0})
                </button>

                <button
                  onClick={() => handleToggleFollow(activePage.id)}
                  className={`px-4 py-2 rounded-md text-sm font-bold flex items-center gap-2 transition cursor-pointer ${
                    isFollowing
                      ? 'bg-[#0B5C3F] text-white'
                      : 'bg-[#0B5C3F] text-white hover:bg-[#094A33]'
                  }`}
                >
                  {isFollowing ? <UserCheck size={16} /> : <UserPlus size={16} />}
                  {isFollowing ? 'Following' : 'Follow'} ({activePage.followers?.length || 0})
                </button>
              </div>
            </div>

            {/* Bio */}
            {activePage.bio && (
              <p className="text-sm text-slate-600 mt-2 max-w-2xl leading-relaxed">
                {activePage.bio}
              </p>
            )}

            <div className="flex items-center gap-6 mt-4 pt-4 border-t border-slate-100 text-xs font-semibold text-slate-500">
              <div>
                <strong className="text-slate-900 font-bold">{activePage.followers?.length || 0}</strong> Followers
              </div>
              <div>
                <strong className="text-slate-900 font-bold">{activePage.likes?.length || 0}</strong> Likes
              </div>
              <div>
                <strong className="text-slate-900 font-bold">{activePage.posts?.length || 0}</strong> Posts
              </div>
              <div>
                Created by <span className="text-slate-800 font-bold">{activePage.ownerName || 'Admin'}</span>
              </div>
            </div>
          </div>
        </div>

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
              {isOwner ? `Post as ${activePage.name}` : `Write a post on ${activePage.name}`}
            </div>
            <textarea
              value={pagePostContent}
              onChange={(e) => setPagePostContent(e.target.value)}
              placeholder={isOwner ? `Write something as ${activePage.name}...` : 'Write something…'}
              rows={3}
              className="w-full text-sm p-3 bg-slate-50 rounded-md border border-[#DADDE1] focus:outline-none focus:ring-2 focus:ring-[#0B5C3F]/30 resize-none"
            />
            <PostPhotosPreview state={postPhotos} disabled={isPosting} />
            <div className="mt-2 flex flex-col sm:flex-row gap-2 items-center justify-between">
              <PostPhotosButton state={postPhotos} disabled={isPosting} className="w-full justify-center sm:w-auto" />
              <button
                onClick={() => handleCreatePagePost(activePage.id)}
                disabled={isPosting || (!pagePostContent.trim() && postPhotos.photos.length === 0)}
                className="w-full sm:w-auto px-4 py-2 bg-[#0B5C3F] text-white rounded-md text-xs font-bold hover:bg-[#094A33] transition flex items-center justify-center gap-2 disabled:opacity-50 cursor-pointer"
              >
                <Send size={14} />
                {isPosting ? (postPhotos.uploading ? 'Uploading…' : 'Publishing...') : 'Publish Post'}
              </button>
            </div>
            {postNotice && <p role="status" className="mt-2 rounded-md bg-[#E7F1EC] px-3 py-2 text-xs font-semibold text-[#0B5C3F]">{postNotice}</p>}
          </div>
        )}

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
              <div key={post.id} className="bg-white rounded-lg border border-[#DADDE1] p-4 space-y-3">
                <div className="flex items-center gap-3">
                  {post.authorName
                    ? <UserAvatar src={post.authorAvatar} name={post.authorName} size={40} />
                    : <img
                        src={activePage.avatar || initialsAvatar(activePage.name)}
                        alt={activePage.name}
                        className="w-10 h-10 rounded-md object-cover border border-[#DADDE1]"
                      />}
                  <div className="min-w-0">
                    <h4 className="text-sm font-bold text-slate-900 flex items-center gap-1.5">
                      {post.authorName ? <span className="truncate">{post.authorName}</span> : <>{activePage.name}
                      {activePage.isVerified && <VerifiedBadge size={14} title="Verified Page" />}</>}
                    </h4>
                    <span className="text-[11px] text-slate-400">
                      {new Date(post.createdAt).toLocaleDateString()} at {new Date(post.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                    </span>
                  </div>
                </div>

                <p className="text-sm text-slate-800 whitespace-pre-wrap leading-relaxed">
                  {post.content}
                </p>

                <PostPhotosView images={post.images} mediaUrl={post.mediaUrl} mediaType={post.mediaType} alt={`Photo from ${post.authorName || activePage.name}`} />
                {post.status === 'pending' && <WaitingBadge />}
              </div>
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
                  <div
                    onClick={() => setSelectedPageId(page.id)}
                    className="h-28 w-full bg-slate-800 relative cursor-pointer group"
                  >
                    {page.cover ? <img src={page.cover} alt={page.name} className="w-full h-full object-cover" /> : <PageCoverFallback name={page.name} />}
                    {page.cover && <div className="absolute inset-0 bg-gradient-to-t from-black/50 via-transparent to-transparent" />}
                    <span className="absolute top-2 right-2 text-[10px] font-bold bg-white/90 text-slate-800 px-2 py-0.5 rounded-full">
                      {page.category}
                    </span>
                  </div>

                  <div className="p-4 pt-0 relative">
                    <div className="flex items-end gap-3 -mt-8 mb-2">
                      <img
                        onClick={() => setSelectedPageId(page.id)}
                        src={page.avatar || initialsAvatar(page.name)}
                        alt={page.name}
                        className="w-14 h-14 rounded-md object-cover border-2 border-white bg-white cursor-pointer"
                      />
                      <div className="flex-1 min-w-0">
                        <h3
                          onClick={() => setSelectedPageId(page.id)}
                          className="flex min-w-0 items-center gap-1 text-sm font-bold text-slate-900 hover:text-[#0B5C3F] cursor-pointer"
                        >
                          <span className="truncate">{page.name}</span>
                          {page.isVerified && <VerifiedBadge size={14} title="Verified Page" />}
                        </h3>
                        <p className="text-[11px] text-slate-400">
                          {page.followers?.length || 0} {(page.followers?.length || 0) === 1 ? 'follower' : 'followers'} • {page.likes?.length || 0} {(page.likes?.length || 0) === 1 ? 'like' : 'likes'}
                        </p>
                      </div>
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
