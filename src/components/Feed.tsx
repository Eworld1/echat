import { POST_SHARED_EVENT } from './SharePostModal';
import { withRetry } from '../services/retry';
import { FeedReelsRow } from './reels/FeedReelsRow';
import { usePreferences } from '../context/PreferencesContext';
import { UserAvatar, avatarSrc } from './UserAvatar';
import { DraftBanner, PendingPostCards } from './PendingPosts';
import { POST_PUBLISHED_EVENT } from '../services/backgroundPost';
import React, { useState, useEffect, useMemo, useRef } from 'react';
import { useAuth } from '../context/AuthContext';
import { useSocket } from '../context/SocketContext';
import { readLastSeen, saveLastSeen } from '../services/lastSeen';
import { RECONNECTED_EVENT } from '../services/connection';
import { api, invalidateApiReadCache } from '../services/api';
import { LiveStream, Post, User } from '../types';
import { StoriesBar } from './StoriesBar';
import { PostCard } from './PostCard';
import { ProfilePhotoPostCard } from './ProfilePhotoPostCard';
import { cachedProfilePhotoPosts, listenProfilePhotoPosts, removeOldProfilePhotoPosts, type ProfilePhotoPost } from '../services/profilePhotoPosts';
import { firestoreQuotaPaused, keepListening, useFirestoreQuotaPaused } from '../services/firestoreQuota';
import { CreatePostModal } from './CreatePostModal';
import { PageHome } from './PageHome';
import { LiveFeedBanner } from './LiveFeedBanner';
import { useLowDataMode } from '../services/lowData';
import { Video, Image, Mic, Radio, PenSquare, RefreshCw, ArrowDown, UserPlus, Users } from 'lucide-react';
import { VerifiedBadge } from './VerifiedBadge';
import { echatAlert } from './EchatDialog';
import { friendlyError } from '../services/friendlyError';
import { isPostHidden } from '../services/hiddenPosts';



interface FeedProps {
  onOpenChat: (user: User) => void;
  onViewProfile: (userId: string) => void;
  onOpenGoLive: () => void;
  /** Open a live from the LIVE NOW banner. */
  onWatchLive?: (stream: LiveStream) => void;
  /** Stat cards on the dashboard header open these sections. */
  onOpenSection?: (target: 'profile' | 'live' | 'messages' | 'marketplace') => void;
  /** Page mode (switch identity): open the Page itself. */
  onOpenPage?: (pageId: string) => void;
}

export const Feed: React.FC<FeedProps> = ({
  onOpenChat,
  onViewProfile,
  onOpenGoLive,
  onWatchLive,
  onOpenSection,
  onOpenPage,
}) => {
  const { user, refreshUser, activePage, identityReady } = useAuth();
  const { t } = usePreferences();
  const { onNewPost, onPostUpdated, onPostDeleted } = useSocket();
  // Last posts this phone showed: on screen at once, fresh ones replace them (never an empty feed while the
  // server is slow or updating).
  const [posts, setPosts] = useState<Post[]>(() => readLastSeen<Post>('feed', user?.id));
  const [isCreateModalOpen, setIsCreateModalOpen] = useState(false);
  const [composerDraft, setComposerDraft] = useState<{ text: string; files: File[] } | null>(null);
  const [createWithVoice, setCreateWithVoice] = useState(false);
  const [isLoading, setIsLoading] = useState(() => readLastSeen<Post>('feed', user?.id).length === 0);
  /** The last load failed (no internet / server not reachable). With nothing saved, the feed says so (+ Retry). */
  const [loadFailed, setLoadFailed] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  // "[Name] updated their profile picture" posts live in Firestore; merged into the stream by time.
  // Shown from the phone's copy at once (also while Firestore's daily read limit is used up).
  const [photoPosts, setPhotoPosts] = useState<ProfilePhotoPost[]>(cachedProfilePhotoPosts);
  useEffect(() => keepListening((onFail, onLive) => listenProfilePhotoPosts(setPhotoPosts, 20, onFail, onLive)), []);
  const firestoreBusy = useFirestoreQuotaPaused();
  // Clean up profile-picture posts left over from earlier picture changes (keeps only the newest).
  // Once a day per person is plenty (changing the picture cleans up straight away anyway).
  useEffect(() => {
    if (!user?.id || firestoreQuotaPaused()) return;
    const key = `echat_pp_cleanup_${user.id}`;
    try { if (Date.now() - (Number(localStorage.getItem(key)) || 0) < 24 * 60 * 60 * 1000) return; localStorage.setItem(key, String(Date.now())); } catch { /* private mode */ }
    void removeOldProfilePhotoPosts(user.id).catch(() => {});
  }, [user?.id]);
  const touchStartY = useRef<number | null>(null);
  const [pullDistance, setPullDistance] = useState(0);
  const [loadingMore, setLoadingMore] = useState(false);
  const loadMoreRef = useRef<HTMLDivElement>(null);
  // People You May Know suggestions state
  const [allUsers, setAllUsers] = useState<User[]>([]);
  const [sentNow, setSentNow] = useState<Set<string>>(new Set());
  const [removedNow, setRemovedNow] = useState<Set<string>>(new Set());

  const loadSuggestionsUsers = async () => {
    try {
      const list = await api.getUsers();
      if (Array.isArray(list)) {
        setAllUsers(list);
      }
    } catch (err) {
      console.error('Failed to load users for suggestions:', err);
    }
  };

  useEffect(() => {
    void loadSuggestionsUsers();
  }, []);

  const suggestions = user ? allUsers.filter(
    u => u.id !== user.id &&
         !user.friends.includes(u.id) &&
         !user.friendRequestsReceived.includes(u.id) &&
         !user.friendRequestsSent.includes(u.id) &&
         !sentNow.has(u.id) &&
         !removedNow.has(u.id)
  ) : [];

  const handleSendRequest = async (toUserId: string) => {
    setSentNow(prev => new Set(prev).add(toUserId));
    try {
      await withRetry(() => api.sendFriendRequest(toUserId), { feature: 'main-friends', op: 'request' });
      await refreshUser();
      void loadSuggestionsUsers();
    } catch (err) {
      setSentNow(prev => {
        const next = new Set(prev);
        next.delete(toUserId);
        return next;
      });
      echatAlert(friendlyError(err, 'Could not send the friend request. Please try again.'));
    }
  };

  const handleRemoveSuggestion = (userId: string) => {
    setRemovedNow(prev => new Set(prev).add(userId));
  };

  const loadingMoreRef = useRef(false);
  // Low Data Mode: 10 posts at a time and only when "Load More" is tapped (no automatic preloading).
  const [lowData] = useLowDataMode();

  const isFeedPost = (post: Post) => post.type === 'post' && post.isReel !== true && post.videoType !== 'reel';

  /** silent = refresh in place (pull to refresh / after posting) without blanking the feed. */
  const loadPosts = async (silent = false) => {
    if (!silent) setIsLoading(true);
    try {
      const data = await api.getPostsPage();
      setNextCursor(data.nextCursor);
      const fresh = data.posts.filter(isFeedPost);
      setPosts(fresh);
      setLoadFailed(false);
      saveLastSeen('feed', user?.id, fresh, 15);
      void loadSuggestionsUsers();
    } catch (err) {
      // Keep whatever is on screen (last posts); with nothing saved the feed shows "No connection" + Retry.
      console.error('Failed to load posts:', err);
      setLoadFailed(true);
    } finally {
      setIsLoading(false);
    }
  };
  const loadPostsRef = useRef(loadPosts);
  loadPostsRef.current = loadPosts;

  // A share was saved: the new post goes to the top of Home at once (no waiting for the live update), the
  // page scrolls up to it and it is highlighted for a moment, so the person sees it really worked.
  useEffect(() => {
    const onShared = (event: Event) => {
      const shared = (event as CustomEvent<Post>).detail;
      if (!shared?.id) return;
      invalidateApiReadCache('posts');
      setPosts(prev => [shared, ...prev.filter(p => p.id !== shared.id)]);
      window.setTimeout(() => {
        const card = document.getElementById(`post-${shared.id}`);
        if (!card) return;
        card.scrollIntoView({ behavior: 'smooth', block: 'start' });
        card.classList.add('ec-just-shared');
        window.setTimeout(() => card.classList.remove('ec-just-shared'), 2500);
      }, 950);
    };
    window.addEventListener(POST_SHARED_EVENT, onShared);
    return () => window.removeEventListener(POST_SHARED_EVENT, onShared);
  }, []);

  // A post saved from the outbox (also one carried on after a refresh): at the top, once.
  useEffect(() => {
    const onPublished = (event: Event) => {
      const { scope, post } = (event as CustomEvent<{ scope: string; post: Post }>).detail || {};
      if (!post?.id || scope !== `personal:${user?.id}` || !isFeedPost(post)) return;
      invalidateApiReadCache('posts');
      setPosts(prev => [post, ...prev.filter(p => p.id !== post.id)]);
    };
    window.addEventListener(POST_PUBLISHED_EVENT, onPublished);
    return () => window.removeEventListener(POST_PUBLISHED_EVENT, onPublished);
  }, [user?.id]);
  const shownIds = useMemo(() => new Set(posts.map(post => post.id)), [posts]);

  // Connection back after an outage / update: refresh in place (the posts on screen stay until then).
  useEffect(() => {
    const refresh = () => { invalidateApiReadCache('posts'); void loadPostsRef.current(true); };
    window.addEventListener(RECONNECTED_EVENT, refresh);
    return () => window.removeEventListener(RECONNECTED_EVENT, refresh);
  }, []);

  useEffect(() => {
    loadPosts(posts.length > 0);

    const unsubNew = onNewPost((newPost) => {
      if (newPost.type === 'post' && newPost.isReel !== true && newPost.videoType !== 'reel') {
        invalidateApiReadCache('posts');
        setPosts(prev => [newPost, ...prev.filter(p => p.id !== newPost.id)]);
      }
    });

    const unsubUpdate = onPostUpdated((updatedPost) => {
      invalidateApiReadCache('posts');
      setPosts(prev => updatedPost.type === 'post' && updatedPost.isReel !== true && updatedPost.videoType !== 'reel'
        ? prev.map(p => p.id === updatedPost.id ? updatedPost : p)
        : prev.filter(p => p.id !== updatedPost.id));
    });

    const unsubDelete = onPostDeleted((postId) => {
      invalidateApiReadCache('posts');
      setPosts(prev => prev.filter(p => p.id !== postId));
    });

    return () => {
      unsubNew();
      unsubUpdate();
      unsubDelete();
    };
  }, []);

  const handlePostDeleted = (postId: string) => {
    setPosts(prev => prev.filter(p => p.id !== postId));
  };

  const loadMore = async () => {
    if (!nextCursor || loadingMoreRef.current) return;
    loadingMoreRef.current = true;
    setLoadingMore(true);
    try {
      const page = await api.getPostsPage(nextCursor);
      setPosts(current => [...current, ...page.posts.filter(isFeedPost).filter(post => !current.some(item => item.id === post.id))]);
      setNextCursor(page.nextCursor);
    } catch (error) {
      console.error('Failed to load more posts:', error);
    } finally {
      loadingMoreRef.current = false;
      setLoadingMore(false);
    }
  };

  // Infinite scroll: load the next page when the bottom marker comes near the screen.
  useEffect(() => {
    const marker = loadMoreRef.current;
    if (lowData || !marker || !nextCursor || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(entries => { if (entries.some(entry => entry.isIntersecting)) void loadMore(); }, { rootMargin: '800px 0px' });
    observer.observe(marker);
    return () => observer.disconnect();
  }, [nextCursor, posts.length, lowData]); // eslint-disable-line react-hooks/exhaustive-deps

  // Pull to refresh (at the top of the page, drag down).
  const PULL_TRIGGER = 80;
  const handleTouchMove = (event: React.TouchEvent<HTMLDivElement>) => {
    const start = touchStartY.current;
    if (start === null || window.scrollY > 4 || isRefreshing) return;
    const distance = (event.touches[0]?.clientY ?? start) - start;
    setPullDistance(distance > 0 ? Math.min(120, distance * 0.6) : 0);
  };
  const handleTouchEnd = () => {
    const pulled = pullDistance;
    touchStartY.current = null;
    setPullDistance(0);
    if (pulled < PULL_TRIGGER * 0.6 || isRefreshing) return;
    setIsRefreshing(true);
    invalidateApiReadCache('posts');
    loadPosts(true).finally(() => setIsRefreshing(false));
  };

  // Using Echat as a Page: the whole Home is the Page's (never the personal feed mixed in).
  let savedPageIdentity = false;
  try { savedPageIdentity = Boolean(localStorage.getItem('echat_active_page')); } catch { /* private mode */ }
  if (!activePage && !identityReady && savedPageIdentity) {
    return <div className="mx-auto max-w-[620px] space-y-3" role="status" aria-label="Loading">{[0, 1].map(index => <PostSkeleton key={index} withImage={index === 0} />)}</div>;
  }
  if (activePage) return <PageHome key={activePage.id} page={activePage} onGoLive={onOpenGoLive} onOpenPage={pageId => onOpenPage?.(pageId)} />;

  return (
    <div className="ec-human ec-home-feed max-w-[620px] mx-auto pb-16 space-y-3" onTouchStart={event => { touchStartY.current = window.scrollY <= 4 ? event.touches[0]?.clientY ?? null : null; }} onTouchMove={handleTouchMove} onTouchEnd={handleTouchEnd}>
      {(pullDistance > 0 || isRefreshing) && (
        <div className="flex justify-center overflow-hidden transition-[height]" style={{ height: isRefreshing ? 44 : pullDistance * 0.6 }} aria-live="polite">
          <span className="mt-1 grid h-9 w-9 place-items-center rounded-full border border-[#DADDE1] bg-white text-[#0B5C3F]">
            {isRefreshing ? <RefreshCw size={18} className="animate-spin" /> : <ArrowDown size={18} style={{ transform: `rotate(${pullDistance >= PULL_TRIGGER * 0.6 ? 180 : 0}deg)`, transition: 'transform .15s' }} />}
          </span>
          {isRefreshing && <span className="sr-only">Refreshing feed</span>}
        </div>
      )}

      {/* LIVE NOW at the very top: everyone who is live right now (realtime, no refresh) */}
      {onWatchLive && <LiveFeedBanner onWatch={onWatchLive} onSeeAll={() => onOpenSection?.('live')} />}

      {/* Post Composer Card: avatar + "What's on your mind?" + Photo / Video (opens the gallery straight away) */}
      <div className="rounded-lg border border-[#DADDE1] bg-white px-3 pb-1 pt-3 dark:border-white/10 dark:bg-[#242526]" data-testid="feed-composer">
        <div className="flex items-center gap-2">
          <UserAvatar src={user?.avatar} name={user?.name || 'You'} size={40} onClick={() => user && onViewProfile(user.id)} />
          <button
            data-testid="composer-open"
            onClick={() => setIsCreateModalOpen(true)}
            className="min-h-10 flex-1 cursor-pointer rounded-full bg-[#F0F2F5] px-4 py-2 text-left text-[15px] text-[#65676B] hover:bg-[#E4E6EB] dark:bg-white/10 dark:text-slate-400"
          >
            {t('composer_mind', { name: user?.name?.split(' ')[0] || '' })}
          </button>
        </div>
        {/* Photo | Video | Voice Note | Go Live — all four, always (do not remove any of them). */}
        <div className="mt-3 grid grid-cols-4 gap-1 border-t border-[#E4E6EB] pt-1 dark:border-white/10 max-[359px]:gap-0 max-[359px]:text-[12px] max-[359px]:[&>*]:gap-1 max-[359px]:[&>*]:px-0.5 max-[359px]:[&_svg]:h-[17px] max-[359px]:[&_svg]:w-[17px] text-[13px] font-semibold text-[#65676B] sm:text-[15px] dark:text-slate-300" data-testid="composer-actions">
          {([['photo', 'Photo', 'Photo', 'image/*', <Image key="i" size={21} className="shrink-0 text-[#0B5C3F] dark:text-[#6fcf9f]" />], ['video', 'Video', 'Video', 'video/*', <Video key="v" size={21} className="shrink-0 text-[#0B5C3F] dark:text-[#6fcf9f]" />]] as const).map(([kind, label, short, accept, icon]) => (
            <label key={kind} className="flex h-10 min-w-0 cursor-pointer items-center justify-center gap-1.5 rounded-md px-1 hover:bg-[#F0F2F5] dark:hover:bg-white/10">
              {icon}<span className="truncate"><span className="sm:hidden">{short}</span><span className="hidden sm:inline">{label}</span></span>
              <input type="file" accept={accept} multiple={kind === 'photo'} className="hidden" data-testid={`composer-${kind}`} onChange={event => {
                const files = Array.from(event.target.files || []);
                event.target.value = '';
                if (!files.length) return;
                setComposerDraft({ text: '', files });
                setIsCreateModalOpen(true);
              }} />
            </label>
          ))}
          <button type="button" data-testid="composer-voice" aria-label="Voice note" onClick={() => { setCreateWithVoice(true); setIsCreateModalOpen(true); }}
            className="flex h-10 min-w-0 items-center justify-center gap-1.5 rounded-md px-1 hover:bg-[#F0F2F5] dark:hover:bg-white/10">
            <Mic size={21} className="shrink-0 text-[#0B5C3F] dark:text-[#6fcf9f]" /><span className="truncate"><span className="sm:hidden">Voice</span><span className="hidden sm:inline">Voice note</span></span>
          </button>
          <button type="button" data-testid="composer-live" aria-label="Go Live" onClick={onOpenGoLive}
            className="flex h-10 min-w-0 items-center justify-center gap-1.5 rounded-md px-1 hover:bg-[#F0F2F5] dark:hover:bg-white/10">
            <Radio size={21} className="shrink-0 text-[#E41E3F]" /><span className="truncate"><span className="sm:hidden">Live</span><span className="hidden sm:inline">Go Live</span></span>
          </button>
        </div>
      </div>

      {/* 24-Hour Stories: Facebook-style cards */}
      {/* Stories (Facebook style): flat white section with its own header; hidden for this visit if closed. */}
      <StoriesBar onOpenChatWithUser={onOpenChat} />

      {user && <DraftBanner scope={`personal:${user.id}`} onContinue={draft => { setComposerDraft({ text: draft.text, files: draft.files }); setIsCreateModalOpen(true); }} />}
      {user && <PendingPostCards scope={`personal:${user.id}`} authorName={user.name} authorAvatar={avatarSrc(user.avatar, user.name)} hideIds={shownIds} />}

      {/* Firestore's daily read limit is used up: say so instead of Home looking half empty. */}
      {firestoreBusy && (
        <div role="status" data-testid="feed-quota-notice" className="flex items-start gap-3 rounded-lg border border-[#DADDE1] bg-white px-4 py-3 dark:border-white/10 dark:bg-[#242526]">
          <RefreshCw size={18} className="mt-0.5 shrink-0 text-[#65676B] dark:text-slate-400" aria-hidden="true" />
          <p className="text-sm text-[#1A1A1A] dark:text-slate-200">
            <span className="font-semibold">Some updates can't load right now.</span>{' '}
            <span className="text-[#65676B] dark:text-slate-400">Stories, Reels and profile picture updates will come back by themselves. Your posts are safe.</span>
          </p>
        </div>
      )}

      {/* Posts Stream */}
      {isLoading ? (
        <div className="space-y-4" aria-label={t('loading_feed')} role="status">
          {[0, 1, 2].map(index => <PostSkeleton key={index} withImage={index !== 1} />)}
        </div>
      ) : posts.length === 0 && photoPosts.length === 0 && loadFailed ? (
        <div role="status" data-testid="feed-no-connection" className="rounded-lg border border-[#DADDE1] bg-white px-6 py-8 text-center dark:border-white/10 dark:bg-[#242526]">
          <p className="text-[15px] font-semibold text-[#1A1A1A] dark:text-white">No connection - Pull to refresh</p>
          <button type="button" onClick={() => { invalidateApiReadCache('posts'); void loadPosts(true); }} className="mt-3 inline-flex min-h-10 items-center gap-2 rounded-md bg-[#E4E6EB] px-4 text-sm font-semibold text-[#1A1A1A] hover:bg-[#D8DADF] dark:bg-white/10 dark:text-white"><RefreshCw size={15} />Retry</button>
        </div>
      ) : posts.length === 0 && photoPosts.length === 0 ? (
        <div className="rounded-lg border border-[#DADDE1] bg-white px-6 py-8 text-center dark:border-white/10 dark:bg-[#242526]">
          <p className="text-[17px] font-semibold text-[#1A1A1A] dark:text-white">No posts yet</p>
          <p className="mt-1 text-sm text-[#65676B] dark:text-slate-400">{t('no_posts_hint')}</p>
          <button type="button" onClick={() => setIsCreateModalOpen(true)} className="mt-4 inline-flex min-h-10 items-center gap-2 rounded-md bg-[#0B5C3F] px-4 text-sm font-semibold text-white hover:bg-[#094A33]"><PenSquare size={16} />Create post</button>
        </div>
      ) : (
        <>
        {(() => {
          const feedItems = mergeFeed(posts.filter(item => !isPostHidden(item.id)), photoPosts, Boolean(nextCursor));
          const renderedElements: React.ReactNode[] = [];
          let postCount = 0;
          let pymkShown = false;
          let reelsShown = false;

          feedItems.forEach((item, index) => {
            if (item.kind === 'photo') {
              renderedElements.push(
                <ProfilePhotoPostCard key={item.post.id} post={item.post} onViewProfile={onViewProfile} />
              );
              postCount++;
            } else {
              renderedElements.push(
                <PostCard
                  key={item.post.id}
                  post={item.post}
                  onPostUpdated={(updated) => {
                    setPosts(prev => prev.map(p => p.id === updated.id ? updated : p));
                  }}
                  onPostDeleted={handlePostDeleted}
                  onViewProfile={onViewProfile}
                />
              );
              postCount++;
            }

            // Reels row (Facebook style) right after the first post.
            if (postCount === 1 && !reelsShown) { reelsShown = true; renderedElements.push(<FeedReelsRow key="feed-reels" />); }

            // Show People You May Know row ONLY ONCE per feed load, after the 3rd post
            if (postCount === 3 && !pymkShown && suggestions.length > 0) {
              pymkShown = true;
              renderedElements.push(
                <div key={`pymk-${index}-${postCount}`} className="rounded-lg border border-[#DADDE1] bg-white p-3 dark:border-white/10 dark:bg-[#242526]">
                  <div className="flex items-center justify-between mb-2">
                    <h3 className="text-[17px] font-semibold text-[#1A1A1A] dark:text-white flex items-center gap-2">
                      <Users size={18} className="text-[#65676B]" />
                      People you may know
                    </h3>
                  </div>
                  <div className="flex gap-3 overflow-x-auto pb-2 scrollbar-thin scrollbar-thumb-slate-200 dark:scrollbar-thumb-white/10">
                    {suggestions.map(u => {
                      const isDev = u.isOfficialDeveloper || u.email?.toLowerCase().trim() === 'eldermoses89@gmail.com';
                      const displayName = isDev ? 'Echat Official - Developer' : u.name;
                      const mutualCount = user?.friends ? u.friends.filter(fId => user.friends.includes(fId)).length : 0;

                      return (
                        <div key={u.id} className="flex w-44 shrink-0 flex-col overflow-hidden rounded-lg border border-[#DADDE1] bg-white dark:border-white/10 dark:bg-[#242526]">
                          <div className="h-32 overflow-hidden relative cursor-pointer" onClick={() => onViewProfile(u.id)}>
                            <UserAvatar src={u.avatar} name={displayName} fill shape="square" imgClassName="hover:scale-105 transition duration-300" />
                            {isDev && <span className="absolute left-2 top-2 rounded bg-[#0B5C3F] px-1.5 py-0.5 text-[10px] font-semibold text-white">Official</span>}
                          </div>
                          <div className="p-3 flex-1 flex flex-col justify-between">
                            <div>
                              <div className="flex items-center gap-1">
                                <h4 onClick={() => onViewProfile(u.id)} className="font-semibold text-[#1A1A1A] dark:text-white text-[15px] hover:underline cursor-pointer truncate">
                                  {displayName}
                                </h4>
                                {(u.isVerified || isDev) && <VerifiedBadge size={12} />}
                              </div>
                              <p className="text-xs text-[#65676B] dark:text-slate-400 truncate mt-0.5">
                                {mutualCount > 0 ? `${mutualCount} mutual friend${mutualCount > 1 ? 's' : ''}` : (u.location || u.work || 'Suggested')}
                              </p>
                            </div>
                            <div className="mt-3 space-y-1.5">
                              <button
                                onClick={() => handleSendRequest(u.id)}
                                className="w-full py-1.5 bg-[#E7F1EC] hover:bg-[#D3E7DC] text-[#0B5C3F] rounded-md text-sm font-semibold transition-colors flex items-center justify-center gap-1 cursor-pointer dark:bg-white/10 dark:text-[#6fcf9f]"
                              >
                                <UserPlus size={13} />
                                {t('add_friend')}
                              </button>
                              <button
                                onClick={() => handleRemoveSuggestion(u.id)}
                                className="w-full py-1.5 bg-[#E4E6EB] hover:bg-[#D8DADF] dark:bg-white/5 dark:hover:bg-white/10 text-[#1A1A1A] dark:text-slate-300 rounded-md text-sm font-semibold transition-colors cursor-pointer"
                              >
                                Remove
                              </button>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            }
          });

          return renderedElements;
        })()}

        <div ref={loadMoreRef} aria-live="polite">
          {loadingMore && <PostSkeleton withImage={false} />}
          {nextCursor && !loadingMore && <button type="button" onClick={() => void loadMore()} className="w-full rounded-lg border border-[#DADDE1] bg-white py-2.5 text-sm font-semibold text-[#1A1A1A] hover:bg-[#F0F2F5] dark:border-white/10 dark:bg-[#242526] dark:text-slate-200">{lowData ? 'Load More (10 posts)' : 'Load more posts'}</button>}
          {!nextCursor && posts.length > 3 && <p className="py-4 text-center text-sm text-[#65676B]">No more posts for now.</p>}
        </div>
        </>
      )}

      {/* Create Post Modal */}
      <CreatePostModal
        isOpen={isCreateModalOpen}
        startWithVoice={createWithVoice}
        onClose={() => { setIsCreateModalOpen(false); setCreateWithVoice(false); setComposerDraft(null); }}
        onPostCreated={post => {
          // The server saved it: show the real post at the top at once (it replaces the "Posting…" card), then refresh quietly.
          if (post?.id && isFeedPost(post)) { invalidateApiReadCache('posts'); setPosts(prev => [post, ...prev.filter(p => p.id !== post.id)]); }
          void loadPosts(true);
        }}
        initialDraft={composerDraft}
      />
    </div>
  );
};

/** Grey placeholder shaped like a post while the feed loads. */
type FeedItem = { kind: 'post'; post: Post; at: number } | { kind: 'photo'; post: ProfilePhotoPost; at: number };

/**
 * Newest first. A profile-picture post only appears once the loaded server posts reach back to its
 * time (or all are loaded), so it never jumps above newer posts that haven't loaded yet.
 */
function mergeFeed(posts: Post[], photoPosts: ProfilePhotoPost[], hasMore: boolean): FeedItem[] {
  const oldestLoaded = posts.length ? Math.min(...posts.map(post => Number(post.createdAt) || 0)) : 0;
  const photos = photoPosts.filter(post => !hasMore || post.createdAt >= oldestLoaded);
  return [
    ...posts.map(post => ({ kind: 'post' as const, post, at: Number(post.createdAt) || 0 })),
    ...photos.map(post => ({ kind: 'photo' as const, post, at: post.createdAt }))
  ].sort((a, b) => b.at - a.at);
}

const PostSkeleton: React.FC<{ withImage?: boolean }> = ({ withImage = true }) => (
  <div className="animate-pulse overflow-hidden rounded-lg border border-[#DADDE1] bg-white dark:border-white/10 dark:bg-[#242526]" aria-hidden="true">
    <div className="flex items-center gap-3 p-4">
      <div className="h-10 w-10 rounded-full bg-slate-200" />
      <div className="flex-1 space-y-2"><div className="h-3 w-36 rounded bg-slate-200" /><div className="h-2.5 w-20 rounded bg-slate-100" /></div>
    </div>
    <div className="space-y-2 px-4 pb-3"><div className="h-3 w-full rounded bg-slate-100" /><div className="h-3 w-2/3 rounded bg-slate-100" /></div>
    {withImage && <div className="aspect-[4/3] w-full bg-slate-100" />}
    <div className="grid grid-cols-3 gap-2 border-t border-slate-100 p-3"><div className="h-4 rounded bg-slate-100" /><div className="h-4 rounded bg-slate-100" /><div className="h-4 rounded bg-slate-100" /></div>
  </div>
);
