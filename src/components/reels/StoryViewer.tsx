import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Bookmark, Check, ChevronDown, ChevronUp, Eye, Heart, Loader2, MessageCircle, MoreVertical, Pencil, Repeat2, Send, Share2, SlidersHorizontal, Star, Trash2, Volume2, VolumeX, X } from 'lucide-react';
import { StatusShareActions } from './StatusShareActions';
import { useAuth } from '../../context/AuthContext';
import { auth } from '../../services/firebase';
import { api } from '../../services/api';
import { MediaPlayer } from './MediaPlayer';
import { VoiceStoryPlayer } from './VoiceStoryPlayer';
import { isLowDataMode, lightImageUrl } from '../../services/lowData';
import { listenFollowingIds } from '../../services/liveDiscovery';
import { StickerPreview } from './CreateStudio';
import {
  DEFAULT_EDIT, IMAGE_SECONDS, MAX_STORY_SECONDS, addStoryComment, countStoryShare, deleteStory, deleteStoryComment, editStoryComment, filterCss,
  listenMyStoryLikes, listenMyStorySaves, listenStoryComments, listenStoryLikers, listenStoryViewers, listenStoryVotes, recordStoryView, setStoryLike, setStorySave, voteOnStory,
  type MediaEdit, type StoryComment, type StoryLikeRecord, type StorySticker, type StoryViewRecord
} from '../../services/reels/reelsStore';
import { UserAvatar } from '../UserAvatar';
import { OPEN_PROFILE_EVENT, openUserProfile } from '../../utils/profileNav';
import type { User } from '../../types';
import { useLiveList } from '../../services/liveProfiles';
import { friendlyError } from '../../services/friendlyError';
import { RichText } from '../RichText';
import { useMentions } from '../MentionPicker';
import { openHashtag } from '../../utils/mentions';
import { playSound } from '../../utils/sounds';
import { ShareAppsRow } from '../ShareApps';
import { useBackButton } from '../../hooks/useBackButton';
import { useContentProtection } from '../security/ContentShield';
import { useProtectedUser } from '../../services/advancedSecurity';
const NO_COMMENTS: StoryComment[] = [];

/* ------------------------------------------------------------------ types */

export interface StorySlide { url: string; kind: 'image' | 'video' }
export interface StoryMusic { id: string; url: string; title: string; artist: string }

export interface ViewerStory {
  key: string;
  source: 'firestore' | 'legacy';
  id: string;
  authorId: string;
  authorName: string;
  authorAvatar: string;
  createdAt: number;
  kind: 'image' | 'video' | 'text' | 'voice';
  mediaUrl: string;
  coverUrl: string;
  text?: string;
  background?: string;
  edit: MediaEdit;
  stickers: StorySticker[];
  views: number;
  legacyAuthor?: User;
  /** Server (legacy) stories carry their viewers inline. */
  legacyViewers?: { userId: string; viewedAt: number; name?: string; avatar?: string }[];
  /** TikTok-style photo carousel (new stories): each photo is its own slide, music plays across them. */
  carousel?: boolean;
  slides?: StorySlide[];
  caption?: string;
  hashtags?: string[];
  music?: StoryMusic | null;
  likesCount?: number;
  commentsCount?: number;
  savesCount?: number;
  sharesCount?: number;
  /** Voice story: recording on a coloured background (kind 'voice'). */
  voice?: { url: string; duration: number; color: string; waveform: number[] };
  /** Echat Chat status extras: close friends only, may others reshare / forward it, and where it came from. */
  closeFriends?: boolean;
  allowSharing?: boolean;
  resharedFrom?: { storyId: string; userId: string; userName: string };
  sharedPost?: { postId: string; authorId: string; authorName: string };
}

export interface StoryGroup { authorId: string; authorName: string; authorAvatar: string; stories: ViewerStory[] }

interface StoryViewerProps {
  groups: StoryGroup[];
  startGroup: number;
  /** Open on this story inside the start group (shared links). */
  startStoryId?: string;
  onClose: () => void;
  onSeen: (story: ViewerStory) => void;
  onLegacyView?: (story: ViewerStory) => void;
  /** "Use this sound": start a new story with the same music. */
  onUseSound?: (music: StoryMusic) => void;
  /** Composer preview: no tabs, likes, comments or view counting. */
  preview?: boolean;
  /** Echat Chat Updates ('chat') or EWorld: only the words change (status / story). */
  surface?: 'chat' | 'eworld';
}

type Tab = 'community' | 'following' | 'foryou';
type Pos = { g: number; s: number };
interface FlatSlide { key: string; story: ViewerStory; index: number; count: number; url: string; kind: 'image' | 'text' | 'media' | 'voice' }

const PHOTO_MS = 5000;
const TEXT_MS = IMAGE_SECONDS * 1000;
const ANIM_MS = 280;
/** Liked heart: Echat green (stays green until unliked). */
const LIKE_GREEN = '#0B5C3F';
const ECHAT_GREEN = '#0B5C3F';
const VOLUME_KEY = 'echat_story_volume';
const MUTED_KEY = 'echat_story_muted';

const readNumber = (key: string, fallback: number) => { try { const value = Number(localStorage.getItem(key)); return Number.isFinite(value) && localStorage.getItem(key) !== null ? value : fallback; } catch { return fallback; } };
const store = (key: string, value: string) => { try { localStorage.setItem(key, value); } catch { /* storage blocked */ } };
const compact = (count: number) => count >= 1_000_000 ? `${(count / 1_000_000).toFixed(1).replace(/\.0$/, '')}M` : count >= 1000 ? `${(count / 1000).toFixed(1).replace(/\.0$/, '')}K` : String(Math.max(0, count));
/** WhatsApp-style: "Today, 14:32" / "Yesterday, 09:05". */
const viewedTime = (at: number) => {
  const date = new Date(at);
  const clock = date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const today = new Date(); today.setHours(0, 0, 0, 0);
  if (at >= today.getTime()) return `Today, ${clock}`;
  if (at >= today.getTime() - 86_400_000) return `Yesterday, ${clock}`;
  return `${date.toLocaleDateString([], { day: 'numeric', month: 'short' })}, ${clock}`;
};
const timeAgo = (at: number) => {
  const minutes = Math.max(1, Math.round((Date.now() - at) / 60000));
  return minutes < 60 ? `${minutes}m` : `${Math.round(minutes / 60)}h`;
};

/** Phone-sized photos: 1080px from Cloudinary (800px economy copy in Low Data Mode). Local previews untouched. */
export function storyImageUrl(url: string): string {
  if (isLowDataMode()) return lightImageUrl(url);
  return url.replace(/^(https:\/\/res\.cloudinary\.com\/[^/]+\/image\/upload\/)(?!c_|w_|q_|f_)/, '$1c_limit,w_1080,q_auto,f_auto/');
}

export function slidesOf(group: StoryGroup | undefined): FlatSlide[] {
  if (!group) return [];
  return group.stories.flatMap<FlatSlide>(story => story.carousel && story.slides?.length
    ? story.slides.map((slide, index) => ({ key: `${story.key}#${index}`, story, index, count: story.slides!.length, url: slide.url, kind: 'image' as const }))
    : [{ key: story.key, story, index: 0, count: 1, url: story.mediaUrl, kind: story.kind === 'text' ? 'text' as const : story.kind === 'voice' && story.voice ? 'voice' as const : 'media' as const }]);
}

export const storyShareLink = (story: Pick<ViewerStory, 'id'>) => `${window.location.origin}/home?story=${encodeURIComponent(story.id)}`;

/* ------------------------------------------------------------------ viewer */

export const StoryViewer: React.FC<StoryViewerProps> = ({ groups, startGroup, startStoryId, onClose, onSeen, onLegacyView, onUseSound, preview = false, surface = 'eworld' }) => {
  useBackButton(true, onClose);
  const { user } = useAuth();
  const uid = auth.currentUser?.uid || user?.id || '';

  // Group order is frozen while the viewer is open (seen / like changes must not reshuffle people under the finger).
  const [tab, setTab] = useState<Tab>('community');
  const [followingIds, setFollowingIds] = useState<string[]>([]);
  const [order, setOrder] = useState<string[]>(() => groups.map(group => group.authorId));
  useEffect(() => preview || !uid ? undefined : listenFollowingIds(uid, setFollowingIds, () => setFollowingIds([])), [uid, preview]);

  const list = useMemo(() => order.map(id => groups.find(group => group.authorId === id)).filter(Boolean) as StoryGroup[], [order, groups]);

  const [pos, setPos] = useState<Pos>(() => {
    const group = groups[startGroup];
    const slides = slidesOf(group);
    const index = startStoryId ? slides.findIndex(slide => slide.story.id === startStoryId) : -1;
    return { g: Math.max(0, startGroup), s: Math.max(0, index) };
  });

  const group = list[pos.g];
  // Screenshot Block: this person's stories are protected while they are on screen.
  useContentProtection(useProtectedUser(group?.authorId));
  const slides = useMemo(() => slidesOf(group), [group]);
  const slide = slides[Math.min(pos.s, Math.max(0, slides.length - 1))];
  const story = slide?.story;
  const isOwn = Boolean(story && story.authorId === uid);
  const interactive = !preview && story?.source === 'firestore' && Boolean(uid);
  // The owner chose (when sharing it) whether people may reshare / forward it: no Share button otherwise.
  const canShare = !preview && Boolean(uid) && Boolean(story) && (isOwn || story!.allowSharing !== false);

  const switchTab = (next: Tab) => {
    if (next === tab) return;
    const friends = new Set([...(user?.friends || []), ...followingIds]);
    let ids = groups.map(item => item.authorId);
    if (next === 'following') ids = ids.filter(id => friends.has(id) && id !== uid);
    if (next === 'foryou') {
      const score = (item: StoryGroup) => item.stories.reduce((sum, entry) => sum + (entry.likesCount || 0) * 3 + (entry.commentsCount || 0) * 4 + (entry.views || 0), 0);
      ids = [...groups].filter(item => item.authorId !== uid).sort((a, b) => score(b) - score(a)).map(item => item.authorId);
    }
    setTab(next);
    setOrder(ids);
    setPos({ g: 0, s: 0 });
  };

  /* ---- neighbours ---- */
  const nextPos = (from: Pos): Pos | null => {
    const count = slidesOf(list[from.g]).length;
    if (from.s + 1 < count) return { g: from.g, s: from.s + 1 };
    return from.g + 1 < list.length ? { g: from.g + 1, s: 0 } : null;
  };
  const prevPos = (from: Pos): Pos | null => {
    if (from.s > 0) return { g: from.g, s: from.s - 1 };
    if (from.g === 0) return null;
    return { g: from.g - 1, s: Math.max(0, slidesOf(list[from.g - 1]).length - 1) };
  };
  const slideAt = (at: Pos | null) => (at ? slidesOf(list[at.g])[at.s] : undefined);
  const next = nextPos(pos);
  const prev = prevPos(pos);

  /* ---- pause state ---- */
  const [held, setHeld] = useState(false);
  const [typing, setTyping] = useState(false);
  const [sheet, setSheet] = useState<'' | 'comments' | 'share' | 'volume' | 'menu' | 'viewers' | 'storyMenu' | 'deleteStory'>('');
  const [hidden, setHidden] = useState(() => document.hidden);
  useEffect(() => { const onVisibility = () => setHidden(document.hidden); document.addEventListener('visibilitychange', onVisibility); return () => document.removeEventListener('visibilitychange', onVisibility); }, []);

  /* ---- slide animation ---- */
  const [anim, setAnim] = useState<'' | 'next' | 'prev'>('');
  const [dragX, setDragX] = useState(0);
  const [dragY, setDragY] = useState(0);
  const [settling, setSettling] = useState(false);
  const animTimer = useRef(0);
  const paused = held || typing || hidden || Boolean(sheet && sheet !== 'volume') || Boolean(anim) || dragX !== 0;

  const go = useCallback((direction: 'next' | 'prev') => {
    if (anim) return;
    const target = direction === 'next' ? nextPos(pos) : prevPos(pos);
    if (!target) {
      if (direction === 'next' && preview) { setPos({ g: 0, s: 0 }); return; } // preview loops
      if (direction === 'next') onClose();
      else { setSettling(true); setDragX(0); window.setTimeout(() => setSettling(false), ANIM_MS); }
      return;
    }
    setAnim(direction);
    window.clearTimeout(animTimer.current);
    animTimer.current = window.setTimeout(() => { setPos(target); setAnim(''); setDragX(0); }, ANIM_MS);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [anim, pos, list, onClose, preview]);
  useEffect(() => () => window.clearTimeout(animTimer.current), []);

  /* ---- progress (DOM-driven: no re-render per frame, smooth on low-end phones) ---- */
  const barRef = useRef<HTMLDivElement | null>(null);
  const barsRef = useRef<HTMLDivElement | null>(null);
  const elapsed = useRef(0);
  const setBar = (fraction: number) => { if (barRef.current) barRef.current.style.transform = `scaleX(${Math.min(1, Math.max(0, fraction))})`; };
  const [loaded, setLoaded] = useState<Set<string>>(() => new Set());
  const markLoaded = (key: string) => setLoaded(current => current.has(key) ? current : new Set(current).add(key));
  const ready = slide ? slide.kind !== 'image' || loaded.has(slide.key) : false;

  // Bars are painted directly (see setBar), so repaint them all when the slide changes (also when going back).
  useEffect(() => {
    elapsed.current = 0;
    Array.from(barsRef.current?.children || []).forEach((bar, index) => {
      const fill = bar.firstElementChild as HTMLElement | null;
      if (fill) fill.style.transform = `scaleX(${index < pos.s ? 1 : 0})`;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slide?.key]);
  useEffect(() => {
    if (!slide || slide.kind === 'media' || slide.kind === 'voice' || paused || !ready) return;
    const duration = slide.kind === 'text' ? TEXT_MS : PHOTO_MS;
    let last = performance.now();
    let frame = 0;
    const tick = (now: number) => {
      elapsed.current += now - last;
      last = now;
      const fraction = elapsed.current / duration;
      setBar(fraction);
      if (fraction >= 1) { go('next'); return; }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [slide?.key, paused, ready, go]);

  /* ---- seen / views (once per story per person) ---- */
  useEffect(() => {
    if (!story || preview) return;
    onSeen(story);
    if (story.source === 'firestore' && !isOwn) recordStoryView(story.id, { id: uid, name: user?.name || '', photo: user?.avatar || '' }, story.authorId, story.createdAt);
    if (story.source === 'legacy') onLegacyView?.(story);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [story?.key]);

  /* ---- preload the photo after next ---- */
  useEffect(() => {
    const after = next ? slideAt(nextPos(next)) : undefined;
    if (after?.kind === 'image') { const image = new Image(); image.decoding = 'async'; image.src = storyImageUrl(after.url); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slide?.key]);

  /* ---- music ---- */
  const [muted, setMuted] = useState(() => readNumber(MUTED_KEY, 0) === 1);
  const [volume, setVolume] = useState(() => Math.min(1, Math.max(0, readNumber(VOLUME_KEY, 0.8))));
  const [soundBlocked, setSoundBlocked] = useState(false);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const musicUrl = story?.carousel ? story.music?.url || '' : '';
  const toggleMute = () => { setMuted(value => { store(MUTED_KEY, value ? '0' : '1'); return !value; }); setSoundBlocked(false); };

  useEffect(() => {
    if (!audioRef.current) { audioRef.current = new Audio(); audioRef.current.loop = true; audioRef.current.preload = 'auto'; }
    const audio = audioRef.current;
    if (!musicUrl) { audio.pause(); return; }
    if (audio.dataset.src !== musicUrl) { audio.src = musicUrl; audio.dataset.src = musicUrl; }
  }, [musicUrl]);
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    audio.volume = volume;
    // Muted = paused (no data used); held / hidden pauses too.
    if (!musicUrl || muted || held || hidden) { audio.pause(); return; }
    audio.play().then(() => setSoundBlocked(false)).catch(() => setSoundBlocked(true));
  }, [musicUrl, muted, volume, held, hidden]);
  useEffect(() => () => { const audio = audioRef.current; if (audio) { audio.pause(); audio.removeAttribute('src'); audio.load(); } }, []);

  /* ---- likes / saves ---- */
  const [likedIds, setLikedIds] = useState<Set<string>>(new Set());
  const [savedIds, setSavedIds] = useState<Set<string>>(new Set());
  const [pending, setPending] = useState<Record<string, { liked?: boolean; saved?: boolean }>>({});
  useEffect(() => preview ? undefined : listenMyStoryLikes(uid, setLikedIds), [uid, preview]);
  useEffect(() => preview ? undefined : listenMyStorySaves(uid, setSavedIds), [uid, preview]);
  const liked = story ? pending[story.id]?.liked ?? likedIds.has(story.id) : false;
  const saved = story ? pending[story.id]?.saved ?? savedIds.has(story.id) : false;
  const serverLiked = story ? likedIds.has(story.id) : false;
  const serverSaved = story ? savedIds.has(story.id) : false;
  const likeCount = (story?.likesCount || 0) + (liked === serverLiked ? 0 : liked ? 1 : -1);
  const saveCount = (story?.savesCount || 0) + (saved === serverSaved ? 0 : saved ? 1 : -1);
  const [toast, setToast] = useState('');
  useEffect(() => { if (!toast) return; const timer = window.setTimeout(() => setToast(''), 2200); return () => window.clearTimeout(timer); }, [toast]);

  const setLike = (value: boolean) => {
    if (!story || !interactive || value === liked) return;
    const id = story.id;
    if (value) playSound('like_pop');
    setPending(current => ({ ...current, [id]: { ...current[id], liked: value } }));
    setStoryLike(id, uid, value, { name: user?.name, photo: user?.avatar }, story.authorId)
      .catch(() => setToast('Could not update like'))
      .finally(() => setPending(current => { const copy = { ...current }; if (copy[id]) delete copy[id].liked; return copy; }));
  };
  const setSave = (value: boolean) => {
    if (!story || !interactive) return;
    const id = story.id;
    setPending(current => ({ ...current, [id]: { ...current[id], saved: value } }));
    setStorySave(id, uid, value)
      .then(() => setToast(value ? 'Saved' : 'Removed from saved'))
      .catch(() => setToast('Could not save'))
      .finally(() => setPending(current => { const copy = { ...current }; if (copy[id]) delete copy[id].saved; return copy; }));
  };

  /* ---- gestures ---- */
  const areaRef = useRef<HTMLDivElement>(null);
  const press = useRef<{ x: number; y: number; at: number; axis: '' | 'x' | 'y'; holding: boolean } | null>(null);
  const holdTimer = useRef(0);
  const tapTimer = useRef(0);
  const lastTap = useRef<{ at: number; x: number; y: number } | null>(null);
  const [hearts, setHearts] = useState<{ id: number; x: number; y: number }[]>([]);

  const popHeart = (x: number, y: number) => {
    const id = Date.now() + Math.random();
    setHearts(current => [...current.slice(-3), { id, x, y }]);
    window.setTimeout(() => setHearts(current => current.filter(heart => heart.id !== id)), 900);
  };

  const onPointerDown = (event: React.PointerEvent) => {
    if (anim) return;
    (event.currentTarget as HTMLElement).setPointerCapture?.(event.pointerId);
    press.current = { x: event.clientX, y: event.clientY, at: Date.now(), axis: '', holding: false };
    window.clearTimeout(holdTimer.current);
    holdTimer.current = window.setTimeout(() => { if (press.current && !press.current.axis) { press.current.holding = true; setHeld(true); } }, 260);
  };
  const onPointerMove = (event: React.PointerEvent) => {
    const start = press.current;
    if (!start || start.holding) return;
    const dx = event.clientX - start.x;
    const dy = event.clientY - start.y;
    if (!start.axis && Math.hypot(dx, dy) > 10) { start.axis = Math.abs(dx) > Math.abs(dy) ? 'x' : 'y'; window.clearTimeout(holdTimer.current); }
    if (start.axis === 'x') {
      const blocked = (dx < 0 && !next && !preview) || (dx > 0 && !prev);
      setDragX(blocked ? dx * 0.25 : dx);
    } else if (start.axis === 'y') setDragY(Math.max(0, dy));
  };
  const endPress = (event: React.PointerEvent, cancelled = false) => {
    window.clearTimeout(holdTimer.current);
    const start = press.current;
    press.current = null;
    if (!start) return;
    if (start.holding) { setHeld(false); return; }
    const dx = event.clientX - start.x;
    const dy = event.clientY - start.y;
    const width = areaRef.current?.clientWidth || window.innerWidth;
    if (start.axis === 'x') {
      const fast = Math.abs(dx) / Math.max(1, Date.now() - start.at) > 0.45;
      if (!cancelled && (Math.abs(dx) > width * 0.18 || (fast && Math.abs(dx) > 30))) {
        if (dx < 0 && (next || !preview)) { go('next'); return; }
        if (dx > 0 && prev) { go('prev'); return; }
      }
      setSettling(true); setDragX(0); window.setTimeout(() => setSettling(false), ANIM_MS);
      return;
    }
    if (start.axis === 'y') {
      if (!cancelled && dy > 110) { onClose(); return; }
      setDragY(0);
      return;
    }
    if (cancelled) return;
    // Tap: wait briefly for a second tap (double-tap = like).
    const now = Date.now();
    const box = areaRef.current?.getBoundingClientRect();
    const x = event.clientX - (box?.left || 0);
    const y = event.clientY - (box?.top || 0);
    if (lastTap.current && now - lastTap.current.at < 300 && Math.hypot(x - lastTap.current.x, y - lastTap.current.y) < 60) {
      window.clearTimeout(tapTimer.current);
      lastTap.current = null;
      if (interactive) { popHeart(x, y); setLike(true); }
      return;
    }
    lastTap.current = { at: now, x, y };
    window.clearTimeout(tapTimer.current);
    const leftSide = x < (box?.width || width) / 3;
    tapTimer.current = window.setTimeout(() => { lastTap.current = null; go(leftSide ? 'prev' : 'next'); }, interactive ? 250 : 0);
  };
  useEffect(() => () => { window.clearTimeout(tapTimer.current); window.clearTimeout(holdTimer.current); }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (typing || sheet) { if (event.key === 'Escape') setSheet(''); return; }
      if (event.key === 'Escape') onClose();
      if (event.key === 'ArrowRight') go('next');
      if (event.key === 'ArrowLeft') go('prev');
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [typing, sheet, go, onClose]);

  useEffect(() => { if (!group && list.length > 0) onClose(); }, [group, list.length, onClose]);

  /* ---- story comment ("Reply to Story..."): saved on the story, never sent to DM ---- */
  const [commentOpen, setCommentOpen] = useState(false);
  const [commentText, setCommentText] = useState('');
  const commentMention = useMentions<HTMLInputElement>(commentText, setCommentText);
  // Tapping a #hashtag or @name opens another page: close the story so that page is visible.
  useEffect(() => {
    if (preview) return;
    const close = () => onClose();
    window.addEventListener('echat:navigate', close);
    window.addEventListener(OPEN_PROFILE_EVENT, close);
    return () => { window.removeEventListener('echat:navigate', close); window.removeEventListener(OPEN_PROFILE_EVENT, close); };
  }, [onClose, preview]);
  useEffect(() => { setCommentOpen(false); setCommentText(''); }, [story?.id]);
  const sendComment = async () => {
    const text = commentText.trim();
    if (!story || !text || !user) return;
    // Instant: close the box and say "Comment added" at once; the save finishes in the background.
    setCommentText(''); setCommentOpen(false); setTyping(false);
    setToast('Comment added');
    try {
      const commentId = await addStoryComment(story.id, { id: uid, name: user.name || 'Echat member', avatar: user.avatar || '' }, text);
      void api.notifyMentions('story_comment', commentId, text);
    } catch (err) {
      setCommentText(text); setCommentOpen(true);
      setToast(/permission/i.test(String((err as Error)?.message)) ? 'Verify your account to comment.' : 'Could not add your comment.');
    }
  };
  /** Question-sticker answer: saved as a comment on the story (never sent to DM / Messages). */
  const answerSticker = async (prompt: string, text: string) => {
    if (!story || story.source !== 'firestore' || !user) return;
    try {
      await addStoryComment(story.id, { id: uid, name: user.name || 'Echat member', avatar: user.avatar || '' }, `${prompt ? `${prompt} ` : ''}${text}`.trim());
      setToast('Answer added');
    } catch { setToast('Could not send your answer.'); }
  };
  const [deletingStory, setDeletingStory] = useState(false);
  const confirmDeleteStory = async () => {
    if (!story || deletingStory) return;
    setDeletingStory(true);
    try { await deleteStory(story.id); setSheet(''); setToast('Story deleted'); go('next'); }
    catch { setToast('Could not delete the story.'); }
    finally { setDeletingStory(false); }
  };

  if (!group || !slide || !story) {
    return list.length === 0 ? (
      <div className="fixed inset-0 z-[220] flex flex-col items-center justify-center gap-3 bg-black text-white" role="dialog" aria-modal="true">
        <p className="font-bold">No stories here yet</p>
        <button type="button" onClick={() => switchTab('community')} className="rounded-md px-4 py-2 text-sm font-semibold text-white" style={{ background: ECHAT_GREEN }}>Show all stories</button>
        <button type="button" onClick={onClose} className="text-sm text-white/70">Close</button>
      </div>
    ) : null;
  }

  /* ---- render helpers ---- */
  const renderSlide = (item: FlatSlide | undefined, role: 'prev' | 'current' | 'next') => {
    if (!item) return null;
    const offset = role === 'prev' ? '-100%' : role === 'next' ? '100%' : '0%';
    const isCurrent = role === 'current';
    let body: React.ReactNode;
    if (item.kind === 'text') {
      body = <div className="flex h-full w-full items-center justify-center p-8 text-center text-2xl font-bold text-white" style={{ background: item.story.background || ECHAT_GREEN }}>{item.story.text}</div>;
    } else if (item.kind === 'image') {
      body = (
        <>
          <img src={storyImageUrl(item.url)} alt={item.story.caption || `${item.story.authorName}'s story photo ${item.index + 1}`} decoding="async" draggable={false}
            onLoad={() => markLoaded(item.key)} onError={() => markLoaded(item.key)}
            className="h-full w-full select-none object-contain" style={{ filter: filterCss(item.story.edit.filter) }} />
          {isCurrent && !loaded.has(item.key) && <Loader2 size={34} className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 animate-spin text-white/70" />}
        </>
      );
    } else if (item.kind === 'voice' && item.story.voice) {
      const voice = item.story.voice;
      body = (
        <VoiceStoryPlayer key={item.key} storyKey={item.key} url={voice.url} duration={voice.duration} color={voice.color} waveform={voice.waveform}
          authorName={item.story.authorName} authorAvatar={item.story.authorAvatar}
          active={isCurrent && !anim} paused={paused} muted={muted} onProgress={setBar} onEnded={() => go('next')} />
      );
    } else if (isCurrent && !anim) {
      body = (
        <MediaPlayer
          key={item.key}
          mediaType={item.story.kind === 'video' ? 'video' : 'image'}
          mediaUrl={item.story.mediaUrl}
          coverUrl={item.story.coverUrl}
          edit={item.story.edit}
          active
          muted={muted}
          paused={paused}
          loop={false}
          maxSeconds={MAX_STORY_SECONDS}
          onProgress={setBar}
          onEnded={() => go('next')}
          onSoundBlocked={() => setSoundBlocked(true)}
          lowData={isLowDataMode()}
        />
      );
    } else {
      const still = item.story.coverUrl || (item.story.kind === 'image' ? item.story.mediaUrl : '');
      body = still ? <img src={storyImageUrl(still)} alt="" decoding="async" draggable={false} className="h-full w-full object-contain" /> : null;
    }
    return <div key={item.key} className="absolute inset-0 overflow-hidden bg-black" style={{ transform: `translateX(${offset})` }} aria-hidden={!isCurrent}>{body}</div>;
  };

  const trackTransform = anim === 'next' ? 'translateX(-100%)' : anim === 'prev' ? 'translateX(100%)' : `translateX(${dragX}px)`;
  const trackTransition = anim || settling ? `transform ${ANIM_MS}ms cubic-bezier(.2,.8,.2,1)` : 'none';
  const music = story.carousel ? story.music : (story.edit.soundUrl ? { id: story.edit.soundId, url: story.edit.soundUrl, title: story.edit.soundName, artist: story.edit.soundArtist } : null);
  const counter = slides.length > 1 ? `${pos.s + 1} / ${slides.length}` : '';
  const hasSound = Boolean(musicUrl) || slide.kind === 'media' || slide.kind === 'voice';

  return (
    <div className="fixed inset-0 z-[220] flex items-center justify-center bg-black" role="dialog" aria-modal="true" aria-label={`${group.authorName}'s story`}
      style={{ opacity: dragY ? Math.max(0.4, 1 - dragY / 600) : 1 }}>
      <div className="relative h-full w-full max-w-[480px] select-none overflow-hidden bg-black sm:h-[94vh] sm:rounded-lg"
        style={{ transform: dragY ? `translateY(${dragY}px) scale(${Math.max(0.85, 1 - dragY / 1500)})` : undefined, transition: dragY ? 'none' : 'transform 200ms ease' }}>

        {/* slides */}
        <div ref={areaRef} className="absolute inset-0 touch-none" onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={event => endPress(event)} onPointerCancel={event => endPress(event, true)} onContextMenu={event => event.preventDefault()}>
          <div className="absolute inset-0 will-change-transform" style={{ transform: trackTransform, transition: trackTransition }}>
            {renderSlide(slideAt(prev), 'prev')}
            {renderSlide(slide, 'current')}
            {renderSlide(slideAt(next), 'next')}
          </div>
        </div>

        {/* readability gradients */}
        <div className="pointer-events-none absolute inset-x-0 top-0 z-10 h-36 bg-gradient-to-b from-black/60 to-transparent" />
        <div className="pointer-events-none absolute inset-x-0 bottom-0 z-10 h-64 bg-gradient-to-t from-black/80 via-black/30 to-transparent" />

        {/* progress bars: one per photo */}
        <div ref={barsRef} className="absolute inset-x-2 top-[max(0.5rem,env(safe-area-inset-top))] z-30 flex gap-1">
          {slides.map((item, index) => (
            <div key={item.key} className="h-[3px] flex-1 overflow-hidden rounded-full bg-white/30">
              <div ref={index === pos.s ? barRef : undefined} className="h-full w-full origin-left bg-white" style={{ transform: `scaleX(${index < pos.s ? 1 : 0})` }} />
            </div>
          ))}
        </div>

        {/* top bar: Story ▾ · tabs · close */}
        <div className="absolute inset-x-2 top-[calc(max(0.5rem,env(safe-area-inset-top))+10px)] z-30 flex items-center gap-1 text-white">
          {preview ? <span className="rounded-full bg-black/40 px-3 py-1.5 text-xs font-bold">Preview</span> : (
            <div className="relative">
              <button type="button" onClick={() => setSheet(sheet === 'menu' ? '' : 'menu')} aria-expanded={sheet === 'menu'} className="flex min-h-9 items-center gap-0.5 rounded-full px-2 text-[15px] font-bold max-[359px]:px-1 max-[359px]:text-[14px]">Story<ChevronDown size={16} /></button>
              {sheet === 'menu' && (
                <div className="absolute left-0 top-10 w-40 overflow-hidden rounded-lg border border-[#DADDE1] bg-white py-1 text-sm font-semibold text-[#1A1A1A]">
                  <button type="button" onClick={() => setSheet('')} className="flex w-full items-center justify-between px-3 py-2.5 text-left hover:bg-slate-100">Stories<Check size={15} className="text-[#0B5C3F]" /></button>
                  <button type="button" onClick={() => { onClose(); window.history.pushState({ echatApp: true, tab: 'reels' }, '', '/reels'); window.dispatchEvent(new Event('echat:navigate')); }} className="w-full px-3 py-2.5 text-left hover:bg-slate-100">Reels</button>
                </div>
              )}
            </div>
          )}
          {!preview && (
            <div className="flex min-w-0 flex-1 justify-center gap-3 overflow-x-auto text-[13px] font-bold scrollbar-none max-[359px]:gap-2 max-[359px]:text-[12px] sm:gap-4" role="tablist" aria-label="Story feeds">
              {([['community', 'Community'], ['following', 'Following'], ['foryou', 'For You']] as [Tab, string][]).map(([id, label]) => (
                <button key={id} type="button" role="tab" aria-selected={tab === id} onClick={() => switchTab(id)} className={`relative min-h-9 shrink-0 ${tab === id ? 'text-white' : 'text-white/60'}`}>
                  {label}{tab === id && <span className="absolute inset-x-1 -bottom-0.5 h-[2px] rounded-full bg-white" />}
                </button>
              ))}
            </div>
          )}
          {preview && <span className="flex-1" />}
          <button type="button" onClick={onClose} aria-label="Close stories" className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-black/25"><X size={22} /></button>
        </div>

        {/* counter + sound controls */}
        <div className="absolute right-2 top-[calc(max(0.5rem,env(safe-area-inset-top))+56px)] z-30 flex items-center gap-1.5 text-white">
          {counter && <span className="rounded-full bg-black/45 px-2.5 py-1 text-xs font-bold tabular-nums">{counter}</span>}
          {hasSound && <button type="button" onClick={toggleMute} aria-label={muted ? 'Unmute' : 'Mute'} className="grid h-9 w-9 place-items-center rounded-full bg-black/45">{muted ? <VolumeX size={18} /> : <Volume2 size={18} />}</button>}
          {musicUrl && <button type="button" onClick={() => setSheet(sheet === 'volume' ? '' : 'volume')} aria-label="Volume" aria-expanded={sheet === 'volume'} className="grid h-9 w-9 place-items-center rounded-full bg-black/45"><SlidersHorizontal size={16} /></button>}
          {isOwn && !preview && story.source === 'firestore' && (
            <div className="relative shrink-0">
              <button type="button" onClick={() => setSheet(sheet === 'storyMenu' ? '' : 'storyMenu')} aria-label="Story options" aria-haspopup="menu" aria-expanded={sheet === 'storyMenu'} className="grid h-9 w-9 place-items-center rounded-full bg-black/45"><MoreVertical size={18} /></button>
              {sheet === 'storyMenu' && (
                <div role="menu" className="absolute right-0 top-11 w-44 overflow-hidden rounded-lg border border-[#DADDE1] bg-white py-1 text-sm font-semibold text-[#1A1A1A]">
                  <button type="button" role="menuitem" onClick={() => setSheet('deleteStory')} className="flex w-full items-center gap-2.5 px-3 py-2.5 text-left text-[#E41E3F] hover:bg-[#F0F2F5]"><Trash2 size={16} />Delete Story</button>
                </div>
              )}
            </div>
          )}
          {sheet === 'volume' && (
            <div className="absolute right-0 top-11 flex w-52 items-center gap-2 rounded-lg bg-black/80 px-3 py-2.5">
              <VolumeX size={15} className="shrink-0 opacity-70" />
              <input type="range" min={0} max={1} step={0.05} value={muted ? 0 : volume} aria-label="Music volume"
                onChange={event => { const value = Number(event.target.value); setVolume(value); store(VOLUME_KEY, String(value)); if (value > 0 && muted) toggleMute(); }}
                className="min-w-0 flex-1" style={{ accentColor: ECHAT_GREEN }} />
              <Volume2 size={15} className="shrink-0 opacity-70" />
            </div>
          )}
        </div>

        {soundBlocked && !muted && hasSound && (
          <button type="button" onClick={() => { setSoundBlocked(false); void audioRef.current?.play().catch(() => {}); }} className="absolute left-1/2 top-28 z-30 -translate-x-1/2 rounded-full bg-black/70 px-4 py-2 text-sm font-bold text-white">🔊 Tap for sound</button>
        )}

        {/* old-style stickers (polls, questions…) */}
        {slide.kind === 'media' && !anim && story.stickers.map((sticker, index) => (
          <div key={index} className="absolute z-20 w-[72%] -translate-x-1/2 -translate-y-1/2" style={{ left: `${sticker.x}%`, top: `${sticker.y}%` }}>
            <InteractiveSticker sticker={sticker} story={story} uid={uid} isOwn={isOwn} soundName={story.edit.soundName} onAnswer={text => void answerSticker(sticker.prompt || '', text)} onTyping={setTyping} />
          </div>
        ))}

        {hearts.map(heart => (
          <Heart key={heart.id} size={96} fill={LIKE_GREEN} color="white" strokeWidth={1.5} className="ec-heart-pop pointer-events-none absolute z-40" style={{ left: heart.x, top: heart.y }} />
        ))}
        {held && <span className="pointer-events-none absolute left-1/2 top-1/2 z-30 -translate-x-1/2 -translate-y-1/2 rounded-full bg-black/50 px-3 py-1 text-xs font-bold text-white">Paused</span>}
        {toast && <p role="status" className="absolute left-1/2 top-24 z-40 -translate-x-1/2 rounded-full bg-black/80 px-4 py-2 text-sm font-semibold text-white">{toast}</p>}

        {/* right rail */}
        {!preview && (
          <div className="absolute bottom-[calc(env(safe-area-inset-bottom)+7.5rem)] right-2 z-30 flex flex-col items-center gap-4 text-white">
            {story.source === 'firestore' && <>
              <RailButton label={liked ? 'Unlike' : 'Like'} count={likeCount} onClick={() => setLike(!liked)} active={liked}>
                <Heart size={30} fill={liked ? LIKE_GREEN : 'none'} color="white" strokeWidth={liked ? 1.5 : 2} className={liked ? 'ec-like-bump' : ''} />
              </RailButton>
              <RailButton label={isOwn ? 'Comments' : 'Comment'} count={story.commentsCount || 0} onClick={() => isOwn ? setSheet('viewers') : setCommentOpen(true)} active={commentOpen}><MessageCircle size={29} /></RailButton>
              {canShare && <RailButton label="Share" count={story.sharesCount || 0} onClick={() => setSheet('share')}><Share2 size={28} /></RailButton>}
              <RailButton label={saved ? 'Unsave' : 'Save'} count={saveCount} onClick={() => setSave(!saved)} active={saved}>
                <Bookmark size={28} fill={saved ? 'white' : 'none'} color="white" />
              </RailButton>
            </>}
            {story.source === 'legacy' && canShare && <RailButton label="Share" onClick={() => setSheet('share')}><Share2 size={28} /></RailButton>}
            {music && (
              <span className={`grid h-11 w-11 place-items-center rounded-full border-[6px] border-[#222] bg-[#111] ${muted || held ? '' : 'animate-[spin_4s_linear_infinite]'}`} aria-hidden="true">
                <UserAvatar src={group.authorAvatar} name={group.authorName} size={24} />
              </span>
            )}
          </div>
        )}

        {/* bottom: author, caption, hashtags, music */}
        <div className="absolute inset-x-0 bottom-0 z-30 space-y-2 px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] text-white">
          <div className="max-w-[calc(100%-4.5rem)] space-y-1.5">
            <div className="flex items-center gap-2">
              <button type="button" disabled={preview} onClick={() => { onClose(); openUserProfile(group.authorId); }} aria-label={`View ${group.authorName}'s profile`} className="flex min-w-0 items-center gap-2 text-left">
                <UserAvatar src={group.authorAvatar} name={group.authorName || 'Echat member'} size={36} className="border-2" />
                <span className="min-w-0 truncate text-[15px] font-bold hover:underline">{group.authorName}</span>
              </button>
              <span className="shrink-0 text-xs text-white/70">· {timeAgo(story.createdAt)}</span>
              {story.closeFriends && <span data-testid="viewer-close-friends" className="flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-bold" style={{ background: ECHAT_GREEN }}><Star size={11} fill="currentColor" />Close friends</span>}
            </div>
            {story.resharedFrom && <p data-testid="viewer-reshared" className="flex items-center gap-1 text-[12.5px] font-semibold text-white/85"><Repeat2 size={14} />Reshared from {story.resharedFrom.userName}</p>}
            {story.sharedPost && <a data-testid="viewer-shared-post" href={`/post/${encodeURIComponent(story.sharedPost.postId)}`} className="block text-[12.5px] font-semibold text-white/85 underline-offset-2 hover:underline">Shared from {story.sharedPost.authorName}'s post</a>}
            {story.caption && <p className="line-clamp-3 whitespace-pre-wrap break-words text-sm leading-snug"><RichText text={story.caption} dark /></p>}
            {Boolean(story.hashtags?.filter(tag => !(story.caption || '').toLowerCase().includes(tag)).length) && <p className="line-clamp-1 text-sm font-semibold">{story.hashtags!.filter(tag => !(story.caption || '').toLowerCase().includes(tag)).map(tag => <span key={tag} role="link" tabIndex={0} onClick={event => { event.stopPropagation(); openHashtag(tag); }} onKeyDown={event => { if (event.key === 'Enter') openHashtag(tag); }} className="mr-1.5 cursor-pointer ec-tag-dark hover:underline">{tag}</span>)}</p>}
            {music && (
              <div className="flex items-center gap-2">
                <p className="flex min-w-0 items-center gap-1.5 text-[13px] font-semibold">
                  <span className="truncate">♫ {music.title || 'Music'}{music.artist ? ` - ${music.artist}` : ''}</span>
                </p>
                {onUseSound && !preview && (
                  <button type="button" onClick={() => { onUseSound({ id: music.id, url: music.url, title: music.title, artist: music.artist }); }} className="shrink-0 rounded-md bg-white px-2.5 py-1 text-xs font-semibold text-[#1A1A1A]">Use this sound</button>
                )}
              </div>
            )}
            {isOwn && !preview && (
              <button type="button" onClick={() => setSheet('viewers')} aria-label={`Seen by ${story.views} ${story.views === 1 ? 'person' : 'people'}. Show viewers`}
                className="mx-auto flex min-h-11 items-center gap-2 rounded-full px-5 text-sm font-semibold text-white transition active:scale-95" style={{ background: ECHAT_GREEN }}>
                <ChevronUp size={18} /><Eye size={18} /><span>Seen by</span><span className="tabular-nums">{compact(story.views)} {story.views === 1 ? 'view' : 'views'}</span>
              </button>
            )}
          </div>

          {!isOwn && !preview && commentOpen && interactive && (
            <form onSubmit={event => { event.preventDefault(); void sendComment(); }} aria-label="Comment on this story" className="space-y-1.5">
              <div className="flex items-center justify-between text-xs font-semibold text-white/85">
                <span>Comment on story · stays on the story</span>
                <button type="button" onClick={() => setSheet('comments')} className="underline">See comments{story.commentsCount ? ` (${compact(story.commentsCount)})` : ''}</button>
              </div>
              <div className="flex gap-2">
                <button type="button" onClick={() => { setCommentOpen(false); setCommentText(''); setTyping(false); }} aria-label="Cancel comment" className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-black/40 text-white"><X size={18} /></button>
                {commentMention.popup}
                <input ref={commentMention.ref} onKeyDown={event => { commentMention.onKeyDown(event); }} autoFocus value={commentText} onChange={event => setCommentText(event.target.value)} onFocus={() => setTyping(true)} onBlur={() => setTyping(false)} maxLength={500} placeholder="Reply to Story..." aria-label="Reply to Story" className="min-h-11 min-w-0 flex-1 rounded-full border border-white bg-white px-4 text-sm text-[#1A1A1A] placeholder:text-[#65676B] focus:outline-none" />
                <button type="submit" disabled={!commentText.trim()} aria-label="Post comment" className="grid h-11 w-11 shrink-0 place-items-center rounded-full text-white disabled:opacity-40" style={{ background: ECHAT_GREEN }}><Send size={18} /></button>
              </div>
            </form>
          )}
          {!isOwn && !commentOpen && interactive && (
            <button type="button" onClick={() => setCommentOpen(true)} className="flex min-h-11 w-full items-center rounded-full border border-white/50 bg-black/30 px-4 text-left text-sm text-white/80">Reply to Story...</button>
          )}
        </div>

        {sheet === 'viewers' && isOwn && !preview && <OwnerActivitySheet story={story} ownerId={uid} onClose={() => setSheet('')} onOpenProfile={id => { onClose(); openUserProfile(id); }} />}
        {sheet === 'comments' && interactive && <CommentsSheet story={story} uid={uid} isOwnStory={isOwn} onClose={() => setSheet('')} onTyping={setTyping} />}
        {sheet === 'deleteStory' && isOwn && (
          <ConfirmDialog title="Delete this story?" text="Its likes and comments will be deleted too." confirmLabel="Delete" busy={deletingStory} onCancel={() => setSheet('')} onConfirm={() => void confirmDeleteStory()} />
        )}
        {sheet === 'share' && canShare && <ShareSheet story={story} isOwn={isOwn} surface={surface} links={interactive} onClose={() => setSheet('')} onDone={message => { setSheet(''); setToast(message); }} />}
      </div>
    </div>
  );
};

const RailButton: React.FC<{ label: string; count?: number; onClick: () => void; active?: boolean; children: React.ReactNode }> = ({ label, count, onClick, active, children }) => (
  <button type="button" onClick={onClick} aria-label={count !== undefined ? `${label} (${count})` : label} aria-pressed={active}
    className="flex flex-col items-center gap-0.5 drop-shadow-[0_1px_3px_rgba(0,0,0,.6)] transition active:scale-90">
    {children}
    {count !== undefined && <span className="text-xs font-bold tabular-nums">{compact(count)}</span>}
  </button>
);

/**
 * Owner-only story activity (WhatsApp Status style), in this order:
 *   1. "Liked by"  (green heart, photo, name; their comment too if they also commented)
 *   2. "Comments"  (photo, name, time, comment text)
 *   3. "Viewed by" (people who only viewed)
 * Each person appears in ONE list only: liked > commented > viewed.
 */
const plural = (count: number, word: string) => `${compact(count)} ${word}${count === 1 ? '' : 's'}`;
const OwnerActivitySheet: React.FC<{ story: ViewerStory; ownerId: string; onClose: () => void; onOpenProfile: (id: string) => void }> = ({ story, ownerId, onClose, onOpenProfile }) => {
  const firestore = story.source === 'firestore';
  const [firestoreViews, setFirestoreViews] = useState<StoryViewRecord[] | null>(firestore ? null : []);
  const [likes, setLikes] = useState<StoryLikeRecord[] | null>(firestore ? null : []);
  const [savedComments, setSavedComments] = useState<StoryComment[] | null>(firestore ? null : []);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!firestore) return;
    const stopViews = listenStoryViewers(story.id, ownerId, setFirestoreViews, () => { setFirestoreViews([]); setError('Could not load everything. Pull down and try again.'); });
    const stopLikes = listenStoryLikers(story.id, ownerId, setLikes, () => setLikes([]));
    const stopComments = listenStoryComments(story.id, items => setSavedComments(items.filter(item => item.authorId !== ownerId)), () => setSavedComments([]));
    return () => { stopViews(); stopLikes(); stopComments(); };
  }, [story.id, firestore, ownerId]);

  const savedViews = useMemo(() => story.source === 'legacy'
    ? [...(story.legacyViewers || [])].filter(view => view.userId !== ownerId).sort((a, b) => b.viewedAt - a.viewedAt).map(view => ({ userId: view.userId, viewedAt: view.viewedAt, name: view.name || '', avatar: view.avatar || '' }))
    : firestoreViews || [], [story, firestoreViews, ownerId]);
  const views = useLiveList(savedViews, 'userId', 'name', 'avatar');
  const liveLikes = useLiveList(likes || [], 'userId', 'name', 'avatar');
  const comments = useLiveList(savedComments || NO_COMMENTS, 'authorId', 'authorName', 'authorAvatar');
  const loading = firestoreViews === null || likes === null || savedComments === null;

  // Fill in a liker's name/photo from their view record when the like was saved without them.
  const viewById = useMemo(() => new Map(views.map(view => [view.userId, view])), [views]);
  const likedBy = useMemo(() => liveLikes.map(like => ({ ...like, name: like.name || viewById.get(like.userId)?.name || '', avatar: like.avatar || viewById.get(like.userId)?.avatar || '' })), [liveLikes, viewById]);
  const likedIds = useMemo(() => new Set(likedBy.map(like => like.userId)), [likedBy]);
  const commentsByUser = useMemo(() => {
    const map = new Map<string, StoryComment[]>();
    comments.forEach(comment => map.set(comment.authorId, [...(map.get(comment.authorId) || []), comment]));
    return map;
  }, [comments]);
  // Comments list: people who commented but did NOT like (one row per person, newest comment first).
  const commenters = useMemo(() => [...commentsByUser.entries()]
    .filter(([userId]) => !likedIds.has(userId))
    .map(([userId, items]) => ({ userId, name: items[0].authorName, avatar: items[0].authorAvatar, items, latest: Math.max(...items.map(item => item.createdAt)) }))
    .sort((a, b) => b.latest - a.latest), [commentsByUser, likedIds]);
  // Viewed by: people who only viewed (no like, no comment).
  const onlyViewed = useMemo(() => views.filter(view => !likedIds.has(view.userId) && !commentsByUser.has(view.userId)), [views, likedIds, commentsByUser]);

  const likeCount = likes === null ? story.likesCount || 0 : Math.max(likedBy.length, story.likesCount || 0);
  const commentCount = savedComments === null ? story.commentsCount || 0 : comments.length;
  const viewCount = firestoreViews === null ? story.views : views.length;

  const row = (key: string, userId: string, name: string, avatar: string, extra: React.ReactNode, badge?: React.ReactNode, trailing?: React.ReactNode) => (
    <li key={key} className="flex items-start gap-3 px-4 pt-2.5">
      <button type="button" onClick={() => onOpenProfile(userId)} aria-label={`Open ${name || 'Echat member'}'s profile`} className="relative shrink-0">
        <UserAvatar src={avatar} name={name || 'Echat member'} size={44} />
        {badge}
      </button>
      <div className="min-w-0 flex-1 border-b border-[#E4E6EB] pb-2.5">
        <button type="button" onClick={() => onOpenProfile(userId)} className="block max-w-full truncate text-left text-[15px] font-semibold text-[#1A1A1A] hover:underline">{name || 'Echat member'}</button>
        {extra}
      </div>
      {trailing && <span className="shrink-0 pt-2.5">{trailing}</span>}
    </li>
  );
  // Story owner: long-press any comment > Delete (owners can't edit other people's comments).
  const actions = useCommentActions(ownerId, true, setError);
  const commentChip = (comment: StoryComment) => (
    <PressableComment key={comment.id} canAct label={`Comment: ${comment.text}. Press and hold for options`} onMenu={() => actions.open(comment)} className="mt-1 rounded-md bg-[#F0F2F5] px-2.5 py-1.5">
      <span className="block whitespace-pre-wrap break-words text-sm text-[#1A1A1A]"><RichText text={comment.text} /></span>
      {comment.edited && <span className="block text-[11px] text-[#65676B]">(edited)</span>}
    </PressableComment>
  );
  const heading = (id: string, title: string, count: number) => (
    <h3 id={id} className="flex items-center justify-between bg-[#F0F2F5] px-4 py-2 text-[13px] font-semibold text-[#65676B]"><span>{title}</span><span className="tabular-nums">{compact(count)}</span></h3>
  );
  const empty = (text: string) => <p className="px-4 py-4 text-sm text-[#65676B]">{text}</p>;

  return (
    <div className="absolute inset-0 z-40 flex items-end bg-black/50" onClick={onClose}>
      <section role="dialog" aria-modal="true" aria-label="Story activity" onClick={event => event.stopPropagation()} className="flex max-h-[75%] w-full flex-col overflow-hidden rounded-t-lg bg-white text-[#1A1A1A]">
        <header className="shrink-0 border-b border-[#E4E6EB] px-4 pb-3 pt-2">
          <div className="mx-auto mb-2 h-1 w-10 rounded-full bg-[#DADDE1]" />
          <div className="flex items-center justify-between gap-2">
            <p className="text-[15px] font-bold" aria-live="polite">{plural(likeCount, 'Like')} • {plural(commentCount, 'Comment')} • {plural(viewCount, 'View')}</p>
            <button type="button" onClick={onClose} aria-label="Close" className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-[#E4E6EB] text-[#65676B] hover:bg-[#D8DADF]"><X size={18} /></button>
          </div>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto">
          {error && <p role="alert" className="px-4 pt-3 text-xs font-semibold text-[#E41E3F]">{error}</p>}
          {loading ? <p className="flex items-center justify-center gap-2 py-10 text-sm text-[#65676B]"><Loader2 size={16} className="animate-spin" />Loading…</p> : <>
            <section aria-labelledby="story-liked-by">
              {heading('story-liked-by', 'Liked by', likedBy.length)}
              {likedBy.length === 0 ? empty('No likes yet') : <ul>{likedBy.map(like => row(`like-${like.userId}`, like.userId, like.name, like.avatar, <>
                {like.likedAt > 0 && <time dateTime={new Date(like.likedAt).toISOString()} className="block text-xs text-[#65676B]">{viewedTime(like.likedAt)}</time>}
                {(commentsByUser.get(like.userId) || []).map(commentChip)}
              </>, <span className="absolute -bottom-0.5 -right-0.5 grid h-5 w-5 place-items-center rounded-full border-2 border-white" style={{ background: ECHAT_GREEN }}><Heart size={10} fill="white" color="white" /></span>,
                <Heart size={20} fill={ECHAT_GREEN} color={ECHAT_GREEN} aria-label="Liked" />))}</ul>}
            </section>
            <section aria-labelledby="story-comments">
              {heading('story-comments', 'Comments', commenters.length)}
              {commenters.length === 0 ? empty('No comments yet') : <ul>{commenters.map(person => row(`comment-${person.userId}`, person.userId, person.name, person.avatar, <>
                <time dateTime={new Date(person.latest).toISOString()} className="block text-xs text-[#65676B]">{viewedTime(person.latest)}</time>
                {person.items.map(commentChip)}
              </>))}</ul>}
            </section>
            <section aria-labelledby="story-viewed-by">
              {heading('story-viewed-by', 'Viewed by', onlyViewed.length)}
              {onlyViewed.length === 0 ? empty(views.length ? 'Everyone who viewed also liked or commented.' : 'No views yet') : <ul>{onlyViewed.map(view => row(`view-${view.userId}`, view.userId, view.name, view.avatar,
                <time dateTime={new Date(view.viewedAt).toISOString()} className="block text-xs text-[#65676B]">{viewedTime(view.viewedAt)}</time>))}</ul>}
            </section>
            {(likedBy.length > 0 || commenters.length > 0) && <p className="px-4 py-3 text-center text-xs text-[#65676B]">Press and hold a comment to delete it.</p>}
          </>}
        </div>
      </section>
      {actions.overlays}
    </div>
  );
};

/* ------------------------------------------------------------------ comments */

const CommentsSheet: React.FC<{ story: ViewerStory; uid: string; isOwnStory: boolean; onClose: () => void; onTyping: (typing: boolean) => void }> = ({ story, uid, isOwnStory, onClose, onTyping }) => {
  const { user } = useAuth();
  const [savedComments, setComments] = useState<StoryComment[] | null>(null);
  const liveComments = useLiveList(savedComments || NO_COMMENTS, 'authorId', 'authorName', 'authorAvatar');
  const comments = savedComments === null ? null : liveComments;
  const [error, setError] = useState('');
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<StoryComment | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const sheetMention = useMentions<HTMLInputElement>(text, setText, inputRef);
  const listRef = useRef<HTMLUListElement>(null);
  const actions = useCommentActions(uid, isOwnStory, setError, comment => { setEditing(comment); setText(comment.text); setError(''); window.setTimeout(() => inputRef.current?.focus(), 0); });
  const stopEditing = () => { setEditing(null); setText(''); };
  useEffect(() => listenStoryComments(story.id, items => { setComments(items); setError(''); }, err => setError(friendlyError(err))), [story.id]);
  useEffect(() => { listRef.current?.scrollTo({ top: listRef.current.scrollHeight }); }, [comments?.length]);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!text.trim() || busy || !user) return;
    setBusy(true);
    try {
      if (editing) { await editStoryComment(editing.id, text); stopEditing(); }
      else {
        const body = text;
        setText(''); setBusy(false); // instant: the comment shows in the list right away
        try { const commentId = await addStoryComment(story.id, { id: uid, name: user.name || 'Echat member', avatar: user.avatar || '' }, body); void api.notifyMentions('story_comment', commentId, body); }
        catch (err) { setText(current => current || body); throw err; }
      }
    }
    catch (err) { setError(editing ? 'Could not save your comment.' : /permission/i.test(String((err as Error)?.message)) ? 'Verify your account to comment.' : 'Could not post your comment.'); }
    finally { setBusy(false); }
  };

  return (
    <div className="absolute inset-0 z-50 flex flex-col justify-end bg-black/40" onClick={onClose}>
      <div className="flex max-h-[65%] flex-col rounded-t-lg bg-white text-[#1A1A1A]" onClick={event => event.stopPropagation()} role="dialog" aria-label="Comments">
        <div className="relative border-b border-slate-100 px-4 py-3 text-center">
          <span className="absolute left-1/2 top-1.5 h-1 w-10 -translate-x-1/2 rounded-full bg-slate-300" />
          <p className="text-sm font-bold">{(() => { const count = comments?.length ?? story.commentsCount ?? 0; return `${compact(count)} ${count === 1 ? 'comment' : 'comments'}`; })()}</p>
          <button type="button" onClick={onClose} aria-label="Close comments" className="absolute right-2 top-1.5 grid h-9 w-9 place-items-center rounded-full hover:bg-slate-100"><X size={18} /></button>
        </div>
        <ul ref={listRef} className="min-h-[120px] flex-1 space-y-3 overflow-y-auto px-4 py-3">
          {comments === null && <li className="py-6 text-center text-sm text-slate-400">Loading…</li>}
          {comments?.length === 0 && <li className="py-6 text-center text-sm text-[#65676B]">No comments yet.</li>}
          {comments?.map(comment => (
            <li key={comment.id}>
              <PressableComment canAct={actions.canAct(comment)} label={`${comment.authorName}: ${comment.text}. Press and hold for options`} onMenu={() => actions.open(comment)}
                className={`flex gap-2.5 rounded-md ${editing?.id === comment.id ? 'bg-[#E7F1EC]' : ''}`}>
                <UserAvatar src={comment.authorAvatar} name={comment.authorName} size={32} />
                <div className="min-w-0 flex-1">
                  <p className="text-xs text-[#65676B]"><span className="font-bold text-[#1A1A1A]">{comment.authorName}</span> · {timeAgo(comment.createdAt)}<EditedMark comment={comment} /></p>
                  <p className="whitespace-pre-wrap break-words text-sm"><RichText text={comment.text} /></p>
                </div>
              </PressableComment>
            </li>
          ))}
        </ul>
        {error && <p role="alert" className="px-4 pb-1 text-xs font-semibold text-[#65676B]">{error}</p>}
        {editing && (
          <div className="flex items-center justify-between border-t border-[#E4E6EB] bg-[#F0F2F5] px-4 py-1.5 text-xs font-semibold text-[#65676B]">
            <span>Editing your comment</span>
            <button type="button" onClick={stopEditing} className="text-[#0B5C3F]">Cancel</button>
          </div>
        )}
        <form onSubmit={submit} className="flex gap-2 border-t border-slate-100 p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
          {sheetMention.popup}
          <input ref={inputRef} onKeyDown={event => { sheetMention.onKeyDown(event); }} value={text} onChange={event => setText(event.target.value)} onFocus={() => onTyping(true)} onBlur={() => onTyping(false)} maxLength={500} placeholder={editing ? 'Edit your comment…' : 'Add a comment…'} aria-label={editing ? 'Edit your comment' : 'Add a comment'} className="min-h-11 min-w-0 flex-1 rounded-full border border-transparent bg-[#F0F2F5] px-4 text-sm outline-none focus:border-[#0B5C3F]" />
          {editing
            ? <button type="submit" disabled={!text.trim() || busy || text.trim() === editing.text} className="flex h-11 shrink-0 items-center gap-1.5 rounded-full px-4 text-sm font-semibold text-white disabled:opacity-40" style={{ background: ECHAT_GREEN }}>{busy && <Loader2 size={16} className="animate-spin" />}Save</button>
            : <button type="submit" disabled={!text.trim() || busy} aria-label="Post comment" className="grid h-11 w-11 place-items-center rounded-full text-white disabled:opacity-40" style={{ background: ECHAT_GREEN }}>{busy ? <Loader2 size={18} className="animate-spin" /> : <Send size={18} />}</button>}
        </form>
        {comments && comments.some(actions.canAct) && !editing && <p className="-mt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] text-center text-[11px] text-[#65676B]">Press and hold a comment to edit or delete it.</p>}
      </div>
      {actions.overlays}
    </div>
  );
};

/* ------------------------------------------------------------------ comment actions (long-press) */

const LONG_PRESS_MS = 500;
/** Long-press (phone), right-click (computer) or Enter (keyboard) on a comment opens its menu. */
function useLongPress(onLongPress: () => void) {
  const timer = useRef(0);
  const start = useRef<{ x: number; y: number } | null>(null);
  const cancel = () => { window.clearTimeout(timer.current); start.current = null; };
  useEffect(() => () => window.clearTimeout(timer.current), []);
  return {
    onPointerDown: (event: React.PointerEvent) => {
      if (event.pointerType === 'mouse' && event.button !== 0) return;
      start.current = { x: event.clientX, y: event.clientY };
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => {
        start.current = null;
        navigator.vibrate?.(15);
        // Lifting the finger right after the hold must not count as a tap on the menu's backdrop (that would close it).
        const swallow = (click: MouseEvent) => { click.preventDefault(); click.stopPropagation(); };
        window.addEventListener('click', swallow, { capture: true, once: true });
        window.setTimeout(() => window.removeEventListener('click', swallow, { capture: true }), 600);
        onLongPress();
      }, LONG_PRESS_MS);
    },
    onPointerMove: (event: React.PointerEvent) => {
      if (start.current && Math.hypot(event.clientX - start.current.x, event.clientY - start.current.y) > 10) cancel();
    },
    onPointerUp: cancel,
    onPointerLeave: cancel,
    onPointerCancel: cancel,
    onContextMenu: (event: React.MouseEvent) => { event.preventDefault(); cancel(); onLongPress(); },
    onKeyDown: (event: React.KeyboardEvent) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onLongPress(); } }
  };
}

/** One comment you can long-press. Only shows the menu when you may edit or delete it. */
const PressableComment: React.FC<{ canAct: boolean; label: string; onMenu: () => void; className?: string; children: React.ReactNode }> = ({ canAct, label, onMenu, className = '', children }) => {
  const press = useLongPress(onMenu);
  if (!canAct) return <div className={className}>{children}</div>;
  return <div role="button" tabIndex={0} aria-haspopup="menu" aria-label={label} {...press} className={`cursor-default select-none [-webkit-touch-callout:none] ${className}`}>{children}</div>;
};

/** "Edit" (my own comment) and "Delete" (my own, or any comment on my story). */
const CommentActionSheet: React.FC<{ comment: StoryComment; canEdit: boolean; onEdit: () => void; onDelete: () => void; onClose: () => void }> = ({ comment, canEdit, onEdit, onDelete, onClose }) => (
  <div className="absolute inset-0 z-[60] flex items-end bg-black/40" onClick={onClose}>
    <div role="menu" aria-label="Comment options" onClick={event => event.stopPropagation()} className="w-full rounded-t-lg bg-white pb-[max(0.5rem,env(safe-area-inset-bottom))] text-[#1A1A1A]">
      <p className="truncate border-b border-[#E4E6EB] px-4 py-3 text-[13px] text-[#65676B]">{comment.text}</p>
      {canEdit && <button type="button" role="menuitem" autoFocus onClick={onEdit} className="flex min-h-12 w-full items-center gap-3 px-4 text-left text-[15px] font-semibold hover:bg-[#F0F2F5]"><Pencil size={18} className="text-[#65676B]" />Edit</button>}
      <button type="button" role="menuitem" autoFocus={!canEdit} onClick={onDelete} className="flex min-h-12 w-full items-center gap-3 px-4 text-left text-[15px] font-semibold text-[#E41E3F] hover:bg-[#F0F2F5]"><Trash2 size={18} />Delete</button>
      <button type="button" onClick={onClose} className="flex min-h-12 w-full items-center px-4 text-left text-[15px] font-semibold text-[#65676B] hover:bg-[#F0F2F5]">Cancel</button>
    </div>
  </div>
);

/** Small confirm box: [Cancel] [Delete in red]. */
const ConfirmDialog: React.FC<{ title: string; text?: string; confirmLabel: string; busy?: boolean; onCancel: () => void; onConfirm: () => void }> = ({ title, text, confirmLabel, busy, onCancel, onConfirm }) => (
  <div className="absolute inset-0 z-[70] grid place-items-center bg-black/50 px-6" onClick={onCancel}>
    <div role="alertdialog" aria-modal="true" aria-label={title} onClick={event => event.stopPropagation()} className="w-full max-w-[300px] rounded-lg bg-white p-4 text-[#1A1A1A]">
      <p className="text-[17px] font-bold">{title}</p>
      {text && <p className="mt-1 text-sm text-[#65676B]">{text}</p>}
      <div className="mt-4 flex gap-2">
        <button type="button" autoFocus onClick={onCancel} className="h-10 flex-1 rounded-md bg-[#E4E6EB] text-sm font-semibold text-[#1A1A1A] hover:bg-[#D8DADF]">Cancel</button>
        <button type="button" disabled={busy} onClick={onConfirm} className="flex h-10 flex-1 items-center justify-center gap-1.5 rounded-md bg-[#E41E3F] text-sm font-semibold text-white hover:bg-[#C8102E] disabled:opacity-60">{busy && <Loader2 size={15} className="animate-spin" />}{confirmLabel}</button>
      </div>
    </div>
  </div>
);

/** Long-press menu + delete confirm for a comment list. */
function useCommentActions(uid: string, isOwnStory: boolean, onError: (text: string) => void, onEdit?: (comment: StoryComment) => void) {
  const [menuFor, setMenuFor] = useState<StoryComment | null>(null);
  const [confirmFor, setConfirmFor] = useState<StoryComment | null>(null);
  const [busy, setBusy] = useState(false);
  const canDelete = (comment: StoryComment) => comment.authorId === uid || isOwnStory;
  const canEdit = (comment: StoryComment) => Boolean(onEdit) && comment.authorId === uid;
  const remove = async () => {
    if (!confirmFor || busy) return;
    setBusy(true);
    try { await deleteStoryComment(confirmFor.id, confirmFor.storyId); setConfirmFor(null); }
    catch { onError('Could not delete the comment.'); setConfirmFor(null); }
    finally { setBusy(false); }
  };
  const overlays = <>
    {menuFor && <CommentActionSheet comment={menuFor} canEdit={canEdit(menuFor)} onClose={() => setMenuFor(null)}
      onEdit={() => { const target = menuFor; setMenuFor(null); onEdit?.(target); }}
      onDelete={() => { setConfirmFor(menuFor); setMenuFor(null); }} />}
    {confirmFor && <ConfirmDialog title="Delete this comment?" confirmLabel="Delete" busy={busy} onCancel={() => setConfirmFor(null)} onConfirm={() => void remove()} />}
  </>;
  return { open: (comment: StoryComment) => { if (canDelete(comment)) setMenuFor(comment); }, canAct: (comment: StoryComment) => canDelete(comment), overlays };
}

const EditedMark: React.FC<{ comment: StoryComment }> = ({ comment }) => comment.edited ? <span className="text-[#65676B]"> (edited)</span> : null;

/* ------------------------------------------------------------------ share */

const ShareSheet: React.FC<{ story: ViewerStory; isOwn: boolean; surface: 'chat' | 'eworld'; links: boolean; onClose: () => void; onDone: (message: string) => void }> = ({ story, isOwn, surface, links, onClose, onDone }) => {
  const { user } = useAuth();
  const [friends, setFriends] = useState<User[] | null>(null);
  const [sending, setSending] = useState('');
  const link = storyShareLink(story);
  const text = `${story.authorName}'s story on Echat${story.caption ? `: ${story.caption.slice(0, 80)}` : ''}`;

  useEffect(() => {
    const ids = new Set(user?.friends || []);
    if (!links) return;
    if (!ids.size) { setFriends([]); return; }
    api.getUsers().then(all => setFriends(all.filter(person => ids.has(person.id)).slice(0, 50))).catch(() => setFriends([]));
  }, [user?.friends, links]);

  const sendTo = async (friend: User) => {
    setSending(friend.id);
    try { await api.sendMessage({ receiverId: friend.id, text: `${text}\n${link}` }); countStoryShare(story.id); onDone(`Sent to ${friend.name}`); }
    catch { onDone('Could not send'); }
    finally { setSending(''); }
  };

  return (
    <div className="absolute inset-0 z-50 flex flex-col justify-end bg-black/40" onClick={onClose}>
      <div className="rounded-t-lg bg-white p-4 pb-[max(1rem,env(safe-area-inset-bottom))] text-[#1A1A1A]" onClick={event => event.stopPropagation()} role="dialog" aria-label="Share story">
        <div className="mb-3 flex items-center justify-between"><p className="font-bold">Share {surface === 'chat' ? 'status' : 'story'}</p><button type="button" onClick={onClose} aria-label="Close" className="grid h-9 w-9 place-items-center rounded-full hover:bg-slate-100"><X size={18} /></button></div>
        {/* Reshare to my status / forward the status itself to chats (checked by the server). */}
        <StatusShareActions source={story.source === 'legacy' ? 'server' : 'firestore'} id={story.id} isOwn={isOwn} onDone={onDone} />
        {links && <>
        <p className="mb-2 mt-4 text-sm font-semibold text-[#65676B]">Share a link</p>
        <ShareAppsRow url={link} text={text} subject="A story on Echat" onShared={() => countStoryShare(story.id)} onCopied={() => { countStoryShare(story.id); onDone('Link copied'); }} />
        <p className="mb-2 mt-4 text-sm font-semibold text-[#65676B]">Send link in Messages</p>
        {friends === null ? <p className="py-3 text-center text-sm text-slate-400">Loading friends…</p>
          : friends.length === 0 ? <p className="py-3 text-center text-sm text-slate-500">Add friends to share stories in chat.</p>
            : (
              <ul className="flex gap-3 overflow-x-auto pb-1">
                {friends.map(friend => (
                  <li key={friend.id} className="w-16 shrink-0 text-center">
                    <button type="button" onClick={() => void sendTo(friend)} disabled={Boolean(sending)} className="flex w-full flex-col items-center gap-1 disabled:opacity-60">
                      <span className="relative"><UserAvatar src={friend.avatar} name={friend.name} size={48} />{sending === friend.id && <Loader2 size={18} className="absolute inset-0 m-auto animate-spin text-white" />}</span>
                      <span className="w-full truncate text-[11px] font-semibold">{friend.name}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
        </>}
      </div>
    </div>
  );
};

/* ------------------------------------------------------------------ old stickers */

const InteractiveSticker: React.FC<{ sticker: StorySticker; story: ViewerStory; uid: string; isOwn: boolean; soundName: string; onAnswer: (text: string) => void; onTyping: (typing: boolean) => void }> = ({ sticker, story, uid, isOwn, soundName, onAnswer, onTyping }) => {
  const [votes, setVotes] = useState<{ userId: string; kind: string; value: number }[]>([]);
  const [slider, setSlider] = useState(50);
  const [answer, setAnswer] = useState('');
  const interactive = story.source === 'firestore' && (sticker.kind === 'poll' || sticker.kind === 'slider');
  useEffect(() => interactive ? listenStoryVotes(story.id, setVotes) : undefined, [interactive, story.id]);
  const mine = votes.find(vote => vote.userId === uid);
  const stop = (event: React.SyntheticEvent) => event.stopPropagation();

  if (sticker.kind === 'poll') {
    const options = sticker.options || [];
    const total = votes.filter(vote => vote.kind === 'poll').length;
    const showResults = Boolean(mine) || isOwn;
    return (
      <div onPointerDown={stop} onPointerUp={stop}>
        <StickerPreview sticker={sticker}>
          <div className="mt-2 grid grid-cols-2 gap-2">
            {options.map((option, index) => {
              const count = votes.filter(vote => vote.kind === 'poll' && vote.value === index).length;
              const percent = total ? Math.round((count / total) * 100) : 0;
              return (
                <button key={option} type="button" disabled={isOwn || !uid} onClick={() => void voteOnStory({ id: story.id, userId: story.authorId }, uid, 'poll', index)} className={`relative overflow-hidden rounded-md py-2 text-sm font-semibold ${mine?.value === index ? 'bg-[#E7F1EC] text-[#0B5C3F]' : 'bg-[#F0F2F5]'}`}>
                  {showResults && <span className="absolute inset-y-0 left-0 bg-[#0B5C3F]/15" style={{ width: `${percent}%` }} />}
                  <span className="relative">{option}{showResults ? ` · ${percent}%` : ''}</span>
                </button>
              );
            })}
          </div>
          {isOwn && <p className="mt-1 text-[11px] text-slate-500">{total} vote{total === 1 ? '' : 's'}</p>}
        </StickerPreview>
      </div>
    );
  }
  if (sticker.kind === 'slider') {
    const sliderVotes = votes.filter(vote => vote.kind === 'slider');
    const average = sliderVotes.length ? Math.round(sliderVotes.reduce((sum, vote) => sum + vote.value, 0) / sliderVotes.length) : 0;
    return (
      <div onPointerDown={stop} onPointerUp={stop}>
        <StickerPreview sticker={sticker}>
          <div className="mt-2 flex items-center gap-2">
            <input type="range" min={0} max={100} value={mine ? mine.value : slider} disabled={isOwn || Boolean(mine) || !uid} onChange={event => setSlider(Number(event.target.value))} onPointerUp={() => uid && !isOwn && void voteOnStory({ id: story.id, userId: story.authorId }, uid, 'slider', slider)} aria-label={sticker.prompt} className="flex-1 accent-[#0B5C3F]" />
            <span className="text-2xl">{sticker.emoji}</span>
          </div>
          {(mine || isOwn) && <p className="mt-1 text-[11px] text-slate-500">Average {average}% · {sliderVotes.length} response{sliderVotes.length === 1 ? '' : 's'}</p>}
        </StickerPreview>
      </div>
    );
  }
  if (sticker.kind === 'question') {
    return (
      <div onPointerDown={stop} onPointerUp={stop}>
        <StickerPreview sticker={sticker}>
          {isOwn ? <p className="mt-2 text-xs text-slate-500">Answers show in your story comments.</p> : (
            <form onSubmit={event => { event.preventDefault(); if (!answer.trim()) return; onAnswer(answer.trim()); setAnswer(''); onTyping(false); }} className="mt-2 flex gap-1.5">
              <input value={answer} onChange={event => setAnswer(event.target.value)} onFocus={() => onTyping(true)} onBlur={() => onTyping(false)} maxLength={200} placeholder="Type your answer…" className="min-w-0 flex-1 rounded-md bg-[#F0F2F5] px-3 py-2 text-sm" />
              <button type="submit" disabled={!answer.trim()} className="rounded-md bg-[#0B5C3F] px-3 text-sm font-semibold text-white disabled:opacity-50">Send</button>
            </form>
          )}
        </StickerPreview>
      </div>
    );
  }
  return <StickerPreview sticker={sticker} soundName={soundName} />;
};

export const legacyEdit = (): MediaEdit => ({ ...DEFAULT_EDIT });
