import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged } from 'firebase/auth';
import { ArrowLeft, Camera, Music2, Film, RefreshCw, Volume2, VolumeX } from 'lucide-react';
import { api } from '../services/api';
import { auth } from '../services/firebase';
import type { Post } from '../types';
import { PostCard } from '../components/PostCard';
import { useSocket } from '../context/SocketContext';
import { useAuth } from '../context/AuthContext';
import { listenFollowingIds } from '../services/liveDiscovery';
import { ReelView } from '../components/reels/ReelView';
import type { MediaPlayerHandle } from '../components/reels/MediaPlayer';
import { getReelsMuted, setReelsMuted } from '../services/reels/reelSound';
import { CommentsSheet, MoreSheet, ShareSheet, SoundSheet, type Viewer } from '../components/reels/ReelSheets';
import { CreateStudio, type StudioPreset } from '../components/reels/CreateStudio';
import {
  getHiddenReels, getReel, listenMyReelLikes, listenMyReelSaves, listenReels, listenSavedSounds, setReelLike, setReelSave,
  type Reel, type SavedSound
} from '../services/reels/reelsStore';
import { friendlyError } from '../services/friendlyError';
import { playSound } from '../utils/sounds';

interface ReelsProps {
  onViewProfile: (userId: string) => void;
  /** Top-left back button (defaults to the browser back). */
  onBack?: () => void;
}

type FeedTab = 'foryou' | 'following' | 'trending' | 'nearby' | 'saved';
const TABS: { id: FeedTab; label: string }[] = [
  { id: 'foryou', label: 'For you' },
  { id: 'following', label: 'Following' },
  { id: 'trending', label: 'Popular' },
  { id: 'nearby', label: 'Nearby' },
  { id: 'saved', label: 'Saved' }
];

/** Feed item: a new Firebase reel, or an older reel from the Express API (rendered as before). */
type FeedItem = { kind: 'fs'; id: string; createdAt: number; reel: Reel } | { kind: 'legacy'; id: string; createdAt: number; post: Post };

const isLegacyReel = (post: Post) => (post.type === 'reel' || post.isReel === true) && post.mediaType === 'video' && Boolean(post.mediaUrl) && post.privacy === 'public';
const trendScore = (reel: Reel) => reel.likesCount * 3 + reel.commentsCount * 4 + reel.views;

export const Reels: React.FC<ReelsProps> = ({ onViewProfile, onBack }) => {
  const { user, updateUser } = useAuth();
  // Firebase sign-in can finish after the first render; keep uid in state so listeners + "is this mine" update.
  const [uid, setUid] = useState(auth.currentUser?.uid || '');
  useEffect(() => onAuthStateChanged(auth, current => setUid(current?.uid || '')), []);
  const viewer: Viewer | null = user && uid ? { uid, name: user.name, avatar: user.avatar || '', friends: Array.isArray(user.friends) ? user.friends : [] } : null;

  // ---- older Express reels (unchanged loading + paging) ----
  const [posts, setPosts] = useState<Post[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(true);
  const [loadError, setLoadError] = useState('');
  const refreshInFlight = useRef(false);
  const moreInFlight = useRef(false);
  const feedGeneration = useRef(0);
  const nextCursor = useRef<string | null>(null);
  const hasLoaded = useRef(false);
  const { onNewPost, onPostUpdated, onPostDeleted } = useSocket();

  // ---- new Firebase reels ----
  const [reels, setReels] = useState<Reel[]>([]);
  const [reelsReady, setReelsReady] = useState(false);
  const [deepLinked, setDeepLinked] = useState<Reel | null>(null);
  const [likedIds, setLikedIds] = useState<Set<string>>(new Set());
  const [savedIds, setSavedIds] = useState<Set<string>>(new Set());
  const [savedReels, setSavedReels] = useState<Map<string, Reel>>(new Map());
  const [savedSounds, setSavedSounds] = useState<SavedSound[]>([]);
  const [followingIds, setFollowingIds] = useState<string[]>([]);

  const [tab, setTab] = useState<FeedTab>('foryou');
  const [successToast, setSuccessToast] = useState('');
  const [autoplay, setAutoplay] = useState(() => localStorage.getItem('reels_autoplay') !== 'false');
  const [muted, setMuted] = useState(getReelsMuted);
  /** Reels removed on this device right now (deleted / not interested) — hidden instantly, no refresh. */
  const [removedIds, setRemovedIds] = useState<Set<string>>(getHiddenReels);
  const activePlayer = useRef<MediaPlayerHandle | null>(null);
  const setActivePlayer = useCallback((player: MediaPlayerHandle | null) => { activePlayer.current = player; }, []);
  const [activeIndex, setActiveIndex] = useState(0);
  const [studio, setStudio] = useState<StudioPreset | null>(null);
  const [sheet, setSheet] = useState<{ type: 'comments' | 'share' | 'sound' | 'more'; reelId: string } | null>(null);
  const soundHintShown = useRef(false);
  const feedRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!successToast) return;
    const timeout = window.setTimeout(() => setSuccessToast(''), 3500);
    return () => window.clearTimeout(timeout);
  }, [successToast]);

  const load = useCallback(async () => {
    if (refreshInFlight.current) return;
    refreshInFlight.current = true;
    const generation = ++feedGeneration.current;
    moreInFlight.current = false;
    setLoadingMore(false);
    nextCursor.current = null;
    setHasMore(true);
    setActiveIndex(0);
    if (hasLoaded.current) setRefreshing(true);
    setLoading(true);
    setLoadError('');
    try {
      const page = await api.getReels();
      if (generation !== feedGeneration.current) return;
      const legacy = page.reels.filter(isLegacyReel);
      setPosts([...new Map(legacy.map(post => [post.id, post])).values()]);
      nextCursor.current = page.nextCursor;
      setHasMore(Boolean(page.nextCursor));
      hasLoaded.current = true;
    } catch (error) {
      if (generation !== feedGeneration.current) return;
      setLoadError(friendlyError(error, 'Could not load older Reels.'));
    } finally {
      if (generation === feedGeneration.current) {
        refreshInFlight.current = false;
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, []);

  const loadMore = useCallback(async () => {
    const cursor = nextCursor.current;
    if (!cursor || refreshInFlight.current || moreInFlight.current || !hasMore) return;
    moreInFlight.current = true;
    const generation = feedGeneration.current;
    setLoadingMore(true);
    try {
      const page = await api.getReels(cursor);
      if (generation !== feedGeneration.current) return;
      const legacy = page.reels.filter(isLegacyReel);
      setPosts(current => [...new Map([...current, ...legacy].map(post => [post.id, post])).values()]);
      nextCursor.current = page.nextCursor;
      setHasMore(Boolean(page.nextCursor));
    } catch (error) {
      if (generation === feedGeneration.current) setLoadError(friendlyError(error, 'Could not load more Reels.'));
    } finally {
      if (generation === feedGeneration.current) {
        moreInFlight.current = false;
        setLoadingMore(false);
      }
    }
  }, [hasMore]);

  useEffect(() => {
    void load();
    const stopNew = onNewPost(post => { if (isLegacyReel(post)) setPosts(current => [post, ...current.filter(item => item.id !== post.id)]); });
    const stopUpdate = onPostUpdated(post => {
      if (post.type === 'reel' || post.isReel === true) setPosts(current => current.map(item => item.id === post.id ? post : item).filter(item => item.privacy === 'public'));
      else setPosts(current => current.filter(item => item.id !== post.id));
    });
    const stopDelete = onPostDeleted(id => setPosts(current => current.filter(item => item.id !== id)));
    return () => { stopNew(); stopUpdate(); stopDelete(); };
  }, [load, onNewPost, onPostUpdated, onPostDeleted]);

  // Firebase listeners
  useEffect(() => listenReels(uid, items => { setReels(items); setReelsReady(true); }, error => { setReelsReady(true); setLoadError(friendlyError(error)); }), [uid]);
  useEffect(() => listenMyReelLikes(uid, setLikedIds), [uid]);
  useEffect(() => listenMyReelSaves(uid, setSavedIds), [uid]);
  useEffect(() => listenSavedSounds(uid, setSavedSounds), [uid]);
  useEffect(() => listenFollowingIds(uid, setFollowingIds), [uid]);

  // Share links: /reels?r=<id> opens that reel first.
  useEffect(() => {
    const open = () => {
      const id = new URLSearchParams(window.location.search).get('r');
      if (id) void getReel(id).then(reel => {
        if (!reel) { setSuccessToast('That reel is not available.'); return; }
        setDeepLinked(reel); setTab('foryou'); setActiveIndex(0); feedRef.current?.scrollTo({ top: 0 });
      });
    };
    open();
    // Opening another reel from inside the app (hashtag page, notification) while Reels is already open.
    window.addEventListener('echat:navigate', open);
    return () => window.removeEventListener('echat:navigate', open);
  }, []);

  // Saved tab: resolve saved reels that aren't in the loaded feed.
  useEffect(() => {
    if (tab !== 'saved') return;
    const known = new Map(reels.map(reel => [reel.id, reel]));
    const missing = [...savedIds].filter(id => !known.has(id) && !savedReels.has(id));
    if (!missing.length) return;
    void Promise.all(missing.map(getReel)).then(found => setSavedReels(current => {
      const next = new Map(current);
      found.forEach(reel => { if (reel) next.set(reel.id, reel); });
      return next;
    }));
  }, [tab, savedIds, reels]);

  useEffect(() => {
    const syncSettings = () => {
      setAutoplay(localStorage.getItem('reels_autoplay') !== 'false');
      setMuted(getReelsMuted());
    };
    window.addEventListener('echat:reels-settings', syncSettings);
    return () => window.removeEventListener('echat:reels-settings', syncSettings);
  }, []);

  const toggleAutoplay = () => {
    const next = !autoplay;
    setAutoplay(next);
    localStorage.setItem('reels_autoplay', String(next));
    window.dispatchEvent(new Event('echat:reels-settings'));
    if (user) api.updateProfile(user.id, { reelsAutoplay: next }).then(updateUser).catch(() => {});
  };
  /** Sets sound for ALL reels and remembers it. Applied to the playing video inside the tap (phones need that). */
  const applyMuted = (next: boolean) => {
    activePlayer.current?.setMutedNow(next);
    document.querySelectorAll<HTMLVideoElement>('[data-echat-reel-video="true"]').forEach(video => { video.muted = next; });
    setMuted(next);
    setReelsMuted(next);
  };
  const toggleMuted = () => applyMuted(!muted);
  const removeReel = (id: string) => {
    setRemovedIds(current => new Set(current).add(id));
    setSavedReels(current => { if (!current.has(id)) return current; const next = new Map(current); next.delete(id); return next; });
    setDeepLinked(current => (current?.id === id ? null : current));
  };

  const items = useMemo<FeedItem[]>(() => {
    const circle = new Set([...followingIds, ...(Array.isArray(user?.friends) ? user.friends : [])]);
    const city = (user?.location || '').split(',')[0].trim().toLowerCase();
    const fs = reels.filter(reel => !removedIds.has(reel.id)).map(reel => ({ kind: 'fs' as const, id: `fs_${reel.id}`, createdAt: reel.createdAt, reel }));
    const legacy = posts.map(post => ({ kind: 'legacy' as const, id: `legacy_${post.id}`, createdAt: post.createdAt, post }));
    let list: FeedItem[];
    if (tab === 'following') list = [...fs.filter(item => circle.has(item.reel.creatorId)), ...legacy.filter(item => circle.has(item.post.authorId))].sort((a, b) => b.createdAt - a.createdAt);
    else if (tab === 'trending') {
      const weekAgo = Date.now() - 7 * 86400000;
      list = fs.filter(item => item.createdAt >= weekAgo).sort((a, b) => trendScore(b.reel) - trendScore(a.reel));
    } else if (tab === 'nearby') list = city ? fs.filter(item => item.reel.location.toLowerCase().includes(city)) : [];
    else if (tab === 'saved') {
      const known = new Map([...reels, ...savedReels.values()].map(reel => [reel.id, reel]));
      list = [...savedIds].map(id => known.get(id)).filter((reel): reel is Reel => Boolean(reel) && !removedIds.has(reel!.id)).map(reel => ({ kind: 'fs' as const, id: `fs_${reel.id}`, createdAt: reel.createdAt, reel }));
    } else list = [...fs, ...legacy].sort((a, b) => b.createdAt - a.createdAt);
    if (deepLinked && tab === 'foryou') list = [{ kind: 'fs', id: `fs_${deepLinked.id}`, createdAt: deepLinked.createdAt, reel: reels.find(reel => reel.id === deepLinked.id) || deepLinked }, ...list.filter(item => item.id !== `fs_${deepLinked.id}`)];
    return list;
  }, [reels, posts, tab, followingIds, user?.friends, user?.location, savedIds, savedReels, deepLinked, removedIds]);

  // Keep the active index valid when a reel disappears (e.g. just deleted).
  useEffect(() => { setActiveIndex(current => Math.min(current, Math.max(0, items.length - 1))); }, [items.length]);

  useEffect(() => { setActiveIndex(0); feedRef.current?.scrollTo({ top: 0 }); }, [tab]);
  useEffect(() => {
    const feed = feedRef.current;
    if (!feed || tab !== 'foryou' || loading || loadingMore || !hasMore || items.length === 0) return;
    if (feed.scrollHeight <= feed.clientHeight + 200) void loadMore();
  }, [items.length, loading, loadingMore, hasMore, loadMore, tab]);

  const sheetReel = sheet ? (reels.find(reel => reel.id === sheet.reelId) || savedReels.get(sheet.reelId) || (deepLinked?.id === sheet.reelId ? deepLinked : null)) : null;
  const handleLegacyUpdated = (updated: Post) => setPosts(current => current.map(item => item.id === updated.id ? updated : item));
  const handleLegacyDeleted = (id: string) => setPosts(current => current.filter(item => item.id !== id));
  const requireViewer = () => { if (!viewer) setSuccessToast('Sign in to do that.'); return Boolean(viewer); };
  const openStudio = (preset: StudioPreset = {}) => { if (!requireViewer()) return; setSheet(null); setStudio(preset); };

  const emptyMessage: Record<FeedTab, string> = {
    foryou: 'No Reels yet. Make the first one.',
    following: 'No Reels from people you follow yet.',
    trending: 'No popular Reels this week yet.',
    nearby: user?.location ? `No Reels from ${user.location.split(',')[0]} yet.` : 'Add your city to your profile to see Reels near you.',
    saved: 'Tap the bookmark on any Reel to save it here.'
  };
  const isLoading = (loading && !hasLoaded.current) || !reelsReady;

  const goBack = () => { if (onBack) onBack(); else window.history.back(); };

  // Phones: a full-height black Reels screen between the top of the screen and the bottom navigation
  // (it never goes under the bottom nav). Desktop: the same layout in a centred phone-shaped column.
  return <div className="fixed inset-x-0 top-0 bottom-[calc(60px+env(safe-area-inset-bottom))] z-[45] flex flex-col bg-black text-white min-[769px]:relative min-[769px]:inset-auto min-[769px]:bottom-auto min-[769px]:z-auto min-[769px]:mx-auto min-[769px]:h-[calc(100dvh-140px)] min-[769px]:min-h-[520px] min-[769px]:w-full min-[769px]:max-w-[460px] min-[769px]:overflow-hidden min-[769px]:rounded-lg min-[1025px]:h-[calc(100dvh-100px)]">
    {successToast && <div role="status" aria-live="polite" className="fixed left-1/2 top-[max(1rem,env(safe-area-inset-top))] z-[95] -translate-x-1/2 rounded-md bg-[#1A1A1A] px-4 py-2.5 text-sm font-semibold text-white">{successToast}</div>}

    {/* Top bar: back, title, sound, camera */}
    <header className="flex shrink-0 items-center gap-1 px-1.5 pb-1 pt-[max(0.25rem,env(safe-area-inset-top))]">
      <button type="button" onClick={goBack} aria-label="Back" className="grid h-11 w-11 place-items-center rounded-full hover:bg-white/10"><ArrowLeft size={22} /></button>
      <h1 className="flex-1 text-lg font-bold">Reels</h1>
      <button type="button" onClick={() => void load()} disabled={refreshing || loading} aria-label="Refresh Reels" title="Refresh Reels" className="grid h-11 w-11 place-items-center rounded-full hover:bg-white/10 disabled:opacity-50"><RefreshCw size={19} className={refreshing ? 'animate-spin' : ''} /></button>
      <button type="button" onClick={toggleMuted} aria-pressed={!muted} aria-label={muted ? 'Sound is off — tap to turn on' : 'Sound is on — tap to mute'} title={muted ? 'Sound off' : 'Sound on'}
        className={`flex h-11 items-center gap-1 rounded-full px-3 text-sm font-bold ${muted ? 'bg-white/15' : 'bg-[#0B5C3F]'}`}>
        {muted ? <VolumeX size={19} /> : <Volume2 size={19} />}<span className="text-xs">{muted ? 'Off' : 'On'}</span>
      </button>
      <button type="button" onClick={() => openStudio()} aria-label="Create a reel" title="Create a reel" className="grid h-11 w-11 place-items-center rounded-full hover:bg-white/10"><Camera size={22} /></button>
    </header>

    <div className="flex shrink-0 gap-1.5 overflow-x-auto px-2 pb-2 [scrollbar-width:none]" role="tablist" aria-label="Reels feeds">
      {TABS.map(item => <button key={item.id} type="button" role="tab" aria-selected={tab === item.id} onClick={() => setTab(item.id)} className={`min-h-9 shrink-0 rounded-full px-3.5 text-sm font-bold ${tab === item.id ? 'bg-white text-slate-900' : 'bg-white/12 text-white/85 hover:bg-white/20'}`}>{item.label}</button>)}
      <button type="button" onClick={toggleAutoplay} aria-pressed={autoplay} title={`Autoplay ${autoplay ? 'on' : 'off'}`} className={`ml-auto flex min-h-9 shrink-0 items-center gap-1.5 rounded-full px-3 text-xs font-bold ${autoplay ? 'bg-[#0B5C3F] text-white' : 'bg-white/12 text-white/70'}`}><span className={`h-2 w-2 rounded-full ${autoplay ? 'bg-white' : 'bg-white/50'}`} />Auto</button>
    </div>

    {loadError && items.length === 0 && <div role="alert" className="mx-2 mb-2 flex flex-wrap items-center justify-between gap-2 rounded-md bg-rose-500/15 px-3 py-2 text-sm text-rose-100"><span>{loadError}</span><button type="button" onClick={() => void load()} className="min-h-10 rounded-md bg-[#E41E3F] px-3 font-semibold text-white">Try again</button></div>}

    {isLoading ? <div className="grid flex-1 place-items-center text-sm text-white/70"><span className="flex flex-col items-center gap-3"><span className="h-10 w-10 animate-spin rounded-full border-4 border-white/25 border-t-white" />Loading Reels…</span></div>
      : items.length === 0 ? <div className="grid flex-1 place-items-center p-8 text-center"><div><Film size={34} className="mx-auto mb-2 text-white/60" /><p className="font-bold text-white">{emptyMessage[tab]}</p>{tab !== 'saved' && <button onClick={() => openStudio()} className="mt-4 rounded-md bg-[#0B5C3F] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[#094A33]">Create reel</button>}</div></div>
      : <div ref={feedRef} tabIndex={0} aria-label="Reels feed" onScroll={event => { const feed = event.currentTarget; if (tab === 'foryou' && feed.scrollHeight - feed.scrollTop - feed.clientHeight < 500) void loadMore(); }} onKeyDown={event => {
        if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
        event.preventDefault();
        const nextIndex = Math.max(0, Math.min(items.length - 1, activeIndex + (event.key === 'ArrowDown' ? 1 : -1)));
        const feed = feedRef.current;
        const target = feed?.querySelectorAll<HTMLElement>('[data-reel-slide]')[nextIndex];
        if (feed && target) feed.scrollTo({ top: feed.scrollTop + target.getBoundingClientRect().top - feed.getBoundingClientRect().top, behavior: 'smooth' });
      }} className="min-h-0 flex-1 snap-y snap-mandatory overflow-y-scroll overscroll-contain [scrollbar-width:none] [-webkit-overflow-scrolling:touch] touch-pan-y">
        {items.map((item, index) => (
          <Slide key={item.id} index={index} activeIndex={activeIndex} onActive={setActiveIndex} root={feedRef} thumbnail={item.kind === 'fs' ? item.reel.coverUrl : item.post.thumbnailUrl}>
            {near => item.kind === 'fs' ? (
              <ReelView
                reel={item.reel}
                active={index === activeIndex}
                autoplay={autoplay}
                nearby={near}
                muted={muted}
                viewer={viewer}
                liked={likedIds.has(item.reel.id)}
                saved={savedIds.has(item.reel.id)}
                onSetMuted={applyMuted}
                onActivePlayer={setActivePlayer}
                onLike={liked => { if (!requireViewer()) return; if (liked) playSound('like_pop'); void setReelLike(item.reel.id, uid, liked).catch(error => setSuccessToast(friendlyError(error, 'Could not like.'))); }}
                onSave={saved => { if (requireViewer()) void setReelSave(item.reel.id, uid, saved).then(() => setSuccessToast(saved ? 'Saved to Saved Reels' : 'Removed from Saved Reels')).catch(error => setSuccessToast(friendlyError(error, 'Could not save.'))); }}
                onComments={() => setSheet({ type: 'comments', reelId: item.reel.id })}
                onShare={() => setSheet({ type: 'share', reelId: item.reel.id })}
                onSound={() => setSheet({ type: 'sound', reelId: item.reel.id })}
                onMore={() => setSheet({ type: 'more', reelId: item.reel.id })}
                onViewProfile={onViewProfile}
                onSoundBlocked={() => {
                  // The browser refused sound on autoplay: show muted (truthfully) for this session.
                  setMuted(true);
                  setReelsMuted(true, false);
                  if (!soundHintShown.current) { soundHintShown.current = true; setSuccessToast('Tap the video or the speaker to turn sound on'); }
                }}
              />
            ) : (
              <div className="relative h-full w-full">
                {near && <PostCard post={item.post} onPostUpdated={handleLegacyUpdated} onPostDeleted={handleLegacyDeleted} onViewProfile={onViewProfile} reelMode detailMode reelActive={index === activeIndex} reelPreload={Math.abs(index - activeIndex) <= 1 ? 'auto' : 'metadata'} />}
                <span className="pointer-events-none absolute left-3 top-[68px] z-30 flex max-w-[70%] items-center gap-1 truncate rounded-full bg-black/55 px-2.5 py-1 text-[11px] font-semibold text-white"><Music2 size={12} />Original audio · {item.post.author?.name || 'eChat user'}</span>
              </div>
            )}
          </Slide>
        ))}
        <div aria-live="polite" className="flex min-h-12 items-center justify-center py-3 text-sm text-white/60">
          {loadingMore ? <span className="inline-flex items-center gap-2"><RefreshCw size={16} className="animate-spin" />Loading more reels...</span> : tab === 'foryou' && !hasMore ? 'No more reels' : null}
        </div>
      </div>}

    {sheet && sheetReel && sheet.type === 'comments' && <CommentsSheet reel={sheetReel} viewer={viewer} onClose={() => setSheet(null)} />}
    {sheet && sheetReel && sheet.type === 'share' && <ShareSheet reel={sheetReel} viewer={viewer} onClose={() => setSheet(null)} onToast={setSuccessToast} />}
    {sheet && sheetReel && sheet.type === 'sound' && <SoundSheet reel={sheetReel} viewer={viewer} savedSounds={savedSounds} onClose={() => setSheet(null)} onUse={sound => openStudio({ sound })} onToast={setSuccessToast} />}
    {sheet && sheetReel && sheet.type === 'more' && <MoreSheet reel={sheetReel} viewer={viewer} onClose={() => setSheet(null)} onStudio={openStudio} onToast={setSuccessToast} onDeleted={removeReel} onHidden={removeReel} onShare={() => setSheet({ type: 'share', reelId: sheetReel.id })} saved={savedIds.has(sheetReel.id)} onSave={saved => { if (requireViewer()) void setReelSave(sheetReel.id, uid, saved).then(() => setSuccessToast(saved ? 'Saved to Saved Reels' : 'Removed from Saved Reels')).catch(error => setSuccessToast(friendlyError(error, 'Could not save.'))); }} />}

    {studio && <CreateStudio mode="reel" preset={studio} onClose={() => setStudio(null)} onCreated={message => { setStudio(null); setTab('foryou'); setActiveIndex(0); feedRef.current?.scrollTo({ top: 0 }); setSuccessToast(message); }} />}
  </div>;
};

interface SlideProps {
  index: number;
  activeIndex: number;
  onActive: (index: number) => void;
  root: React.RefObject<HTMLDivElement | null>;
  thumbnail?: string;
  children: (nearViewport: boolean) => React.ReactNode;
}

/** Snap slide: only slides near the viewport mount their player (keeps scrolling smooth on phones). */
const Slide: React.FC<SlideProps> = ({ index, activeIndex, onActive, root, thumbnail, children }) => {
  const slideRef = useRef<HTMLElement>(null);
  const [nearViewport, setNearViewport] = useState(index < 2);

  useEffect(() => {
    const slide = slideRef.current;
    const rootElement = root.current;
    if (!slide || !rootElement || typeof IntersectionObserver === 'undefined') return;
    const proximityObserver = new IntersectionObserver(([entry]) => setNearViewport(entry.isIntersecting), { root: rootElement, rootMargin: '180% 0px' });
    const activeObserver = new IntersectionObserver(([entry]) => { if (entry.isIntersecting && entry.intersectionRatio >= 0.6) onActive(index); }, { root: rootElement, threshold: [0, 0.6, 1] });
    proximityObserver.observe(slide);
    activeObserver.observe(slide);
    return () => { proximityObserver.disconnect(); activeObserver.disconnect(); };
  }, [index, onActive, root]);

  return <section ref={slideRef} data-reel-slide className="relative flex h-full min-h-0 w-full shrink-0 snap-start snap-always items-center justify-center bg-black touch-pan-y min-[769px]:rounded-lg">
    <div className="h-full w-full min-[769px]:max-w-[420px]">
      {nearViewport ? children(true) : <div className="h-full w-full bg-black" aria-hidden="true">{thumbnail && <img src={thumbnail} alt="" loading="lazy" className="h-full w-full object-cover opacity-80" />}</div>}
    </div>
    {index === 0 && activeIndex === 0 && <span className="pointer-events-none absolute left-1/2 top-20 z-30 -translate-x-1/2 rounded-full bg-black/70 px-3 py-1.5 text-xs font-semibold text-white min-[769px]:hidden">Swipe up for the next reel</span>}
  </section>;
};
