import { UserAvatar } from './UserAvatar';
import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { Story, User } from '../types';
import { api } from '../services/api';
import { auth } from '../services/firebase';
import { useAuth } from '../context/AuthContext';
import { useSocket } from '../context/SocketContext';
import { ChevronLeft, ChevronRight, Images, Mic, MoreHorizontal, Plus, Shapes, Star, Type, X, Play } from 'lucide-react';
import { CreateStoryModal } from './CreateStoryModal';
import { CreateStudio } from './reels/CreateStudio';
import { StoryViewer, type StoryGroup, type StoryMusic, type ViewerStory } from './reels/StoryViewer';
import { StoryComposer, type StoryComposerMode } from './reels/StoryComposer';
import { DEFAULT_EDIT, listenStories, toStory, type Story as FireStory } from '../services/reels/reelsStore';
import { keepListening } from '../services/firestoreQuota';
import { MEDIA_REFUSED_EVENT, usePendingStories } from '../services/mediaOutbox';
import { STORY_ADDED_EVENT, recentShares, type NewStatusResult } from '../services/statusPrivacy';
import { useLiveProfiles } from '../services/liveProfiles';
import { useBackButton } from '../hooks/useBackButton';

interface StoriesBarProps {
  /** Not used any more: story replies stay on the story (kept so callers still compile). */
  onOpenChatWithUser?: (user: User) => void;
  /** Echat Chat Updates ('chat') or the EWorld stories row (default). Each shows the statuses meant for it. */
  surface?: 'chat' | 'eworld';
  /** Echat Chat New chat > New status: each new number opens the "Create story" choices once. */
  createRequest?: number;
  /**
   * Echat Chat only: draw the statuses yourself (Chats status row, Updates list). The data, viewer, "seen"
   * rings and creation flows stay the ones here, so there is still only one status system.
   */
  renderChat?: (api: ChatStatusApi) => React.ReactNode;
  /** Open a shared ?story= link (default on). Off for a second copy on the same screen. */
  linkStories?: boolean;
}
/** What the Echat Chat status screens get from StoriesBar. */
export interface ChatStatusApi {
  me: User;
  ownGroup: StoryGroup | null;
  /** Friends with active statuses: not-seen first, then newest. */
  otherGroups: StoryGroup[];
  isSeen: (story: ViewerStory) => boolean;
  /** Open this person's statuses in the status viewer. */
  open: (authorId: string) => void;
  /** The "Create story" choices (photo/video, voice, stickers, text). */
  createMenu: () => void;
  /** Straight to the photo / video status. */
  camera: () => void;
  /** Straight to the text status. */
  text: () => void;
  now: number;
}
export type { StoryGroup, ViewerStory };
let handledCreateRequest = 0;
/** "Seen" rings changed (another copy of the stories on this screen viewed a status). */
const SEEN_EVENT = 'echat:stories-seen';
/** A status shows where it was shared (none saved = both places, like every older story). */
const showsOn = (placements: string[] | undefined, surface: 'chat' | 'eworld') => !placements || placements.length === 0 || placements.includes(surface);
const statusExtras = (story: { closeFriends?: boolean; allowSharing?: boolean; resharedFrom?: ViewerStory['resharedFrom']; sharedPost?: ViewerStory['sharedPost'] }) => ({
  ...(story.closeFriends ? { closeFriends: true } : {}),
  ...(story.allowSharing === false ? { allowSharing: false } : {}),
  ...(story.resharedFrom ? { resharedFrom: story.resharedFrom } : {}),
  ...(story.sharedPost ? { sharedPost: story.sharedPost } : {})
});

// Facebook blue (set inline: the Echat theme turns blue Tailwind classes green).
/** The one Echat brand colour: the Create story + and the unseen-story ring. */
const BRAND_GREEN = '#0B5C3F';
const SEEN_GREY = '#BCC0C4';
/** Card size: about 90 x 157 on phones, growing to 160 x 280 on bigger screens. */
const CARD = 'relative h-auto w-[clamp(80px,23vw,160px)] shrink-0 snap-start overflow-hidden aspect-[4/7]';
/** 16px corners, set inline: the flat Echat theme rounds big corners down to 8px. */
const CARD_STYLE: React.CSSProperties = { borderRadius: 16 };

/**
 * Echat Home (Facebook Stories): flat white section, ~110 x 200 cards (a bit narrower on small phones so part
 * of the 4th card shows), 12px corners, Facebook-blue ring and +. Echat Chat Updates keeps its own cards.
 */
const FB_BLUE = '#1877F2';
const FB_CARD = 'relative w-[clamp(96px,27vw,110px)] shrink-0 snap-start overflow-hidden aspect-[11/20]';
const FB_CARD_STYLE: React.CSSProperties = { borderRadius: 12 };
/** "Hide" (the X) lasts for this visit only; nothing is deleted. */
const HIDE_STORIES_KEY = 'echat_hide_feed_stories';

/** What a story card shows as its background: the person's latest story. */
const StoryCardBackground: React.FC<{ story: ViewerStory | undefined }> = ({ story }) => {
  if (!story) return <div className="absolute inset-0 bg-[#3A3B3C]" />;
  const image = story.kind === 'image' ? (story.slides?.[0]?.url || story.mediaUrl || story.coverUrl) : story.kind === 'video' ? story.coverUrl : '';
  if (image) return <img src={image} alt="" loading="lazy" draggable={false} className="absolute inset-0 h-full w-full object-cover" />;
  if (story.kind === 'video' && story.mediaUrl) return <video src={`${story.mediaUrl}#t=0.1`} muted playsInline preload="metadata" className="pointer-events-none absolute inset-0 h-full w-full object-cover" />;
  if (story.kind === 'voice') return <div className="absolute inset-0 grid place-items-center" style={{ background: story.voice?.color || '#0B5C3F' }}><Mic size={34} className="text-white/90" /></div>;
  // Text story: its own background with the first words.
  return <div className="absolute inset-0 flex items-center justify-center p-3 text-center text-[13px] font-bold leading-snug text-white" style={{ background: story.background || '#0B5C3F' }}><span className="line-clamp-5 break-words">{story.text}</span></div>;
};

const SEEN_KEY = 'echat_seen_stories';
function readSeen(): Set<string> {
  try { return new Set(JSON.parse(localStorage.getItem(SEEN_KEY) || '[]') as string[]); } catch { return new Set(); }
}
function writeSeen(seen: Set<string>) {
  try { localStorage.setItem(SEEN_KEY, JSON.stringify([...seen].slice(-500))); } catch { /* storage unavailable */ }
  window.dispatchEvent(new Event(SEEN_EVENT));
}

function fromFirestore(story: FireStory): ViewerStory {
  if (story.type === 'voice' && story.audioUrl) {
    return {
      key: `fs_${story.id}`, source: 'firestore', id: story.id, authorId: story.userId, authorName: story.userName, authorAvatar: story.userAvatar,
      createdAt: story.createdAt, kind: 'voice', mediaUrl: story.audioUrl, coverUrl: '', edit: story, stickers: [], views: story.views,
      voice: { url: story.audioUrl, duration: story.duration || 0, color: story.backgroundColor || '#0B5C3F', waveform: story.waveform || [] },
      caption: '', hashtags: [], music: null,
      likesCount: story.likesCount || 0, commentsCount: story.commentsCount || 0, savesCount: story.savesCount || 0, sharesCount: story.sharesCount || 0,
      ...statusExtras(story)
    };
  }
  // New TikTok-style photo stories (mediaUrls) play as a carousel with background music.
  const photos = story.mediaType === 'image' && story.mediaUrls?.length ? story.mediaUrls : [];
  const carousel = photos.length > 0 && story.mediaTypes?.length === photos.length;
  return {
    key: `fs_${story.id}`, source: 'firestore', id: story.id, authorId: story.userId, authorName: story.userName, authorAvatar: story.userAvatar,
    createdAt: story.createdAt, kind: story.mediaType, mediaUrl: story.mediaUrl, coverUrl: story.coverUrl,
    edit: story, stickers: story.stickers, views: story.views,
    carousel,
    slides: carousel ? photos.map(url => ({ url, kind: 'image' as const })) : undefined,
    caption: story.caption || '',
    hashtags: story.hashtags || [],
    music: story.musicUrl ? { id: story.soundId, url: story.musicUrl, title: story.musicTitle || 'Music', artist: story.musicArtist || '' } : null,
    likesCount: story.likesCount || 0,
    commentsCount: story.commentsCount || 0,
    savesCount: story.savesCount || 0,
    sharesCount: story.sharesCount || 0,
    ...statusExtras(story)
  };
}

/** ?story=<id> from a shared link (opened once, then removed from the address bar). */
function takeStoryParam(): string {
  try { return (new URL(window.location.href).searchParams.get('story') || '').slice(0, 200); } catch { return ''; }
}
function clearStoryParam() {
  try {
    const url = new URL(window.location.href);
    if (!url.searchParams.has('story')) return;
    url.searchParams.delete('story');
    window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}`);
  } catch { /* ignore */ }
}
function fromLegacy(story: Story): ViewerStory {
  return {
    key: `legacy_${story.id}`, source: 'legacy', id: story.id, authorId: story.authorId, authorName: story.author?.name || 'Echat member', authorAvatar: story.author?.avatar || '',
    createdAt: story.createdAt, kind: story.type, mediaUrl: story.mediaUrl || '', coverUrl: '', text: story.text, background: story.backgroundGradient,
    edit: { ...DEFAULT_EDIT }, stickers: [], views: story.viewers?.length || 0, legacyAuthor: story.author, legacyViewers: (story.viewers || []).map(view => ({ userId: view.userId, viewedAt: view.viewedAt, name: view.user?.name, avatar: view.user?.avatar })),
    ...statusExtras(story)
  };
}

/** Stories row (Feed + Reels): new Firebase stories and older stories, one bubble per person. */
export const StoriesBar: React.FC<StoriesBarProps> = ({ surface = 'eworld', createRequest = 0, renderChat, linkStories = true }) => {
  const { user } = useAuth();
  const { onStoryCreated } = useSocket();
  const uid = auth.currentUser?.uid || user?.id || '';
  const [legacyStories, setLegacyStories] = useState<Story[]>([]);
  const [fireStories, setFireStories] = useState<FireStory[]>([]);
  const [seen, setSeen] = useState<Set<string>>(() => readSeen());
  const [viewerGroup, setViewerGroup] = useState<number | null>(null);
  const [viewerStoryId, setViewerStoryId] = useState('');
  const [composerOpen, setComposerOpen] = useState(false);
  const [composerSound, setComposerSound] = useState<StoryMusic | null>(null);
  const [composerMode, setComposerMode] = useState<StoryComposerMode>('photo');
  const [linkedStory, setLinkedStory] = useState(() => (linkStories ? takeStoryParam() : ''));
  // Echat Chat: statuses leave by themselves when their 24 hours end (checked every minute), and the rings
  // follow statuses viewed from the other copy (Chats row / Updates list).
  const [clock, setClock] = useState(() => Date.now());
  useEffect(() => {
    if (surface !== 'chat') return;
    const timer = window.setInterval(() => setClock(Date.now()), 60_000);
    // Back to the app after a while (phone was locked): expired statuses leave at once.
    const onVisible = () => { if (!document.hidden) setClock(Date.now()); };
    const onSeen = () => setSeen(current => { const fresh = readSeen(); return fresh.size === current.size && [...fresh].every(key => current.has(key)) ? current : fresh; });
    window.addEventListener(SEEN_EVENT, onSeen);
    document.addEventListener('visibilitychange', onVisible);
    return () => { window.clearInterval(timer); window.removeEventListener(SEEN_EVENT, onSeen); document.removeEventListener('visibilitychange', onVisible); };
  }, [surface]);
  // A notification or link inside the app can ask for another story later (?story=…).
  useEffect(() => {
    if (!linkStories) return;
    const check = () => { const id = takeStoryParam(); if (id) setLinkedStory(id); };
    window.addEventListener('echat:navigate', check);
    window.addEventListener('popstate', check);
    return () => { window.removeEventListener('echat:navigate', check); window.removeEventListener('popstate', check); };
  }, [linkStories]);
  const [menuOpen, setMenuOpen] = useState(false);
  useBackButton(menuOpen, () => setMenuOpen(false));
  useEffect(() => { if (createRequest > handledCreateRequest) { handledCreateRequest = createRequest; setMenuOpen(true); } }, [createRequest]);
  const fb = surface === 'eworld';
  const [hiddenForNow, setHiddenForNow] = useState(() => { try { return sessionStorage.getItem(HIDE_STORIES_KEY) === '1'; } catch { return false; } });
  const [optionsOpen, setOptionsOpen] = useState(false);
  useBackButton(optionsOpen, () => setOptionsOpen(false));
  const hideForNow = () => { try { sessionStorage.setItem(HIDE_STORIES_KEY, '1'); } catch { /* storage unavailable */ } setOptionsOpen(false); setHiddenForNow(true); };
  const [studioOpen, setStudioOpen] = useState(false);
  const [textOpen, setTextOpen] = useState(false);
  const [storyToast, setStoryToast] = useState('');
  const rowRef = useRef<HTMLDivElement | null>(null);
  const [canLeft, setCanLeft] = useState(false);
  const [canRight, setCanRight] = useState(false);
  const updateArrows = useCallback(() => {
    const row = rowRef.current;
    if (!row) return;
    setCanLeft(row.scrollLeft > 8);
    setCanRight(row.scrollLeft + row.clientWidth < row.scrollWidth - 8);
  }, []);
  const scrollRow = (direction: 1 | -1) => rowRef.current?.scrollBy({ left: direction * rowRef.current.clientWidth * 0.8, behavior: 'smooth' });

  const loadLegacy = useCallback(async () => {
    try {
      const list = await api.getStories();
      const allowedAuthors = new Set([user?.id, ...(user?.friends || [])].filter(Boolean));
      const now = Date.now();
      setLegacyStories(list.filter(story => story.expiresAt > now && allowedAuthors.has(story.authorId)));
    } catch (err) {
      console.error('Failed to load stories:', err);
    }
  }, [user?.id, user?.friends]);

  useEffect(() => {
    void loadLegacy();
    const unsub = onStoryCreated(newStory => setLegacyStories(prev => [newStory, ...prev.filter(s => s.id !== newStory.id)]));
    return () => unsub();
  }, [loadLegacy, onStoryCreated]);

  // Daily read limit used up: stories already shown stay (server stories keep loading) and the listener
  // starts again after the reset, never in a loop. Main Echat only; Echat Chat statuses keep their own behaviour.
  useEffect(() => {
    const warn = (error: Error) => console.warn('[Stories] Could not load stories:', error.message);
    if (surface !== 'eworld') return listenStories(uid, setFireStories, warn);
    return keepListening((onFail, onLive) => listenStories(uid, setFireStories, error => { warn(error); onFail(error); }, onLive));
  }, [uid, surface]);
  // Echat (main app): my stories still uploading (services/mediaOutbox) show at once from the phone;
  // the saved copy (same id) replaces each one. Echat Chat statuses are not part of this.
  const pendingStories = usePendingStories(uid);
  useEffect(() => {
    if (surface !== 'eworld') return;
    const refused = (event: Event) => setStoryToast(String((event as CustomEvent<string>).detail || ''));
    window.addEventListener(MEDIA_REFUSED_EVENT, refused);
    return () => window.removeEventListener(MEDIA_REFUSED_EVENT, refused);
  }, [surface]);
  // A status I just shared through the server (feed post, reshare): shown now. Firestore's live update
  // can take a while on a weak connection; when it arrives it simply replaces this copy.
  const [justAdded, setJustAdded] = useState<FireStory[]>(() => recentShares().map(item => toStory(item.id, item.story!)).filter(story => story.userId === uid));
  useEffect(() => {
    const onAdded = (event: Event) => {
      const result = (event as CustomEvent<NewStatusResult>).detail;
      if (!result?.story) return;
      if (result.source === 'firestore') {
        const story = toStory(result.id, result.story);
        setJustAdded(current => [...current.filter(item => item.id !== story.id), story]);
      } else {
        const story = result.story as unknown as Story;
        setLegacyStories(current => [story, ...current.filter(item => item.id !== story.id)]);
      }
    };
    window.addEventListener(STORY_ADDED_EVENT, onAdded);
    return () => window.removeEventListener(STORY_ADDED_EVENT, onAdded);
  }, []);

  useEffect(() => {
    if (!storyToast) return;
    const timeout = window.setTimeout(() => setStoryToast(''), 3500);
    return () => window.clearTimeout(timeout);
  }, [storyToast]);

  const rawGroups = useMemo<StoryGroup[]>(() => {
    const now = surface === 'chat' ? clock : Date.now();
    const all = [
      ...[...fireStories, ...[...justAdded, ...(surface === 'eworld' ? pendingStories : [])].filter(extra => !fireStories.some(story => story.id === extra.id))]
        .filter(story => story.expiresAt > now && showsOn(story.placements, surface)).map(fromFirestore),
      ...legacyStories.filter(story => showsOn(story.placements, surface) && (surface !== 'chat' || !story.expiresAt || story.expiresAt > now)).map(fromLegacy)
    ];
    // Older stories the server already marked as viewed by me count as seen.
    const seenNow = new Set(seen);
    for (const story of legacyStories) if (user && story.viewers?.some(viewer => viewer.userId === user.id)) seenNow.add(`legacy_${story.id}`);
    const byAuthor = new Map<string, StoryGroup>();
    for (const story of all.sort((a, b) => a.createdAt - b.createdAt)) {
      const group = byAuthor.get(story.authorId) || { authorId: story.authorId, authorName: story.authorName, authorAvatar: story.authorAvatar, stories: [] };
      group.stories.push(story);
      if (!group.authorAvatar && story.authorAvatar) group.authorAvatar = story.authorAvatar;
      byAuthor.set(story.authorId, group);
    }
    const isUnseen = (group: StoryGroup) => group.stories.some(story => !seenNow.has(story.key));
    return [...byAuthor.values()].sort((a, b) => {
      const ownA = a.authorId === uid ? 0 : 1; const ownB = b.authorId === uid ? 0 : 1;
      if (ownA !== ownB) return ownA - ownB;
      const unseenA = isUnseen(a) ? 0 : 1; const unseenB = isUnseen(b) ? 0 : 1;
      if (unseenA !== unseenB) return unseenA - unseenB;
      return (b.stories[b.stories.length - 1]?.createdAt || 0) - (a.stories[a.stories.length - 1]?.createdAt || 0);
    });
  }, [fireStories, justAdded, pendingStories, legacyStories, seen, uid, user, surface, clock]);
  // Live names/photos on the story rings and in the viewer (not the copies saved with each story).
  const liveAuthors = useLiveProfiles(rawGroups.map(group => group.authorId));
  const groups = useMemo(() => rawGroups.map(group => {
    const live = liveAuthors[group.authorId];
    return live ? { ...group, authorName: live.name || group.authorName, authorAvatar: live.avatar || group.authorAvatar } : group;
  }), [rawGroups, liveAuthors]);

  // Shared link (?story=…): open that story once it has loaded (only people allowed to see it can).
  useEffect(() => {
    if (!linkedStory || viewerGroup !== null) return;
    const index = groups.findIndex(group => group.stories.some(story => story.id === linkedStory));
    if (index >= 0) { setViewerStoryId(linkedStory); setViewerGroup(index); clearStoryParam(); }
  }, [groups, linkedStory, viewerGroup]);
  useEffect(() => {
    if (!linkedStory) return;
    const timer = window.setTimeout(() => {
      if (new URL(window.location.href).searchParams.has('story')) { clearStoryParam(); setStoryToast('This story has expired or is only visible to friends.'); }
    }, 10000);
    return () => window.clearTimeout(timer);
  }, [linkedStory]);

  // Desktop scroll arrows: refresh when stories load and when the window changes size.
  useEffect(() => {
    updateArrows();
    window.addEventListener('resize', updateArrows);
    return () => window.removeEventListener('resize', updateArrows);
  }, [groups.length, updateArrows]);

  const ownGroupIndex = groups.findIndex(group => group.authorId === uid);
  const otherGroups = groups.filter(group => group.authorId !== uid);

  const markSeen = useCallback((story: ViewerStory) => {
    setSeen(current => {
      if (current.has(story.key)) return current;
      const next = new Set(current); next.add(story.key); writeSeen(next); return next;
    });
  }, []);


  if (!user) return null;
  const ownGroup = ownGroupIndex >= 0 ? groups[ownGroupIndex] : null;
  const card = fb ? FB_CARD : CARD;
  const cardStyle = fb ? FB_CARD_STYLE : CARD_STYLE;
  const plusColor = fb ? FB_BLUE : BRAND_GREEN;
  const ringColor = fb ? FB_BLUE : BRAND_GREEN;
  const chatApi: ChatStatusApi | null = renderChat ? {
    me: user, ownGroup, otherGroups,
    isSeen: story => seen.has(story.key) || Boolean(story.source === 'legacy' && story.legacyViewers?.some(view => view.userId === user.id)),
    open: authorId => { const index = groups.findIndex(group => group.authorId === authorId); if (index >= 0) { setViewerStoryId(''); setViewerGroup(index); } },
    createMenu: () => setMenuOpen(true),
    camera: () => { setComposerSound(null); setComposerMode('photo'); setComposerOpen(true); },
    text: () => setTextOpen(true),
    now: clock
  } : null;

  return (
    <>
      {storyToast && <div role="status" aria-live="polite" className="fixed left-1/2 top-[max(1rem,env(safe-area-inset-top))] z-[210] -translate-x-1/2 rounded-md bg-[#1A1A1A] px-4 py-2.5 text-sm font-medium text-white">{storyToast}</div>}
      {chatApi && renderChat ? renderChat(chatApi) : !(fb && hiddenForNow) && <StoriesSection fb={fb} onCreate={() => setMenuOpen(true)} onOptions={() => setOptionsOpen(true)} onHide={hideForNow}>
        <div className="relative">
          <div ref={rowRef} onScroll={updateArrows} data-testid="story-cards" className="flex snap-x snap-mandatory gap-2 overflow-x-auto overscroll-x-contain scroll-smooth pb-3 scrollbar-none select-none [scrollbar-width:none] [-webkit-overflow-scrolling:touch]">
            {/* Create story: my photo fills the whole card, dark at the bottom, big green +, "Create story" */}
            <button type="button" onClick={() => setMenuOpen(true)} aria-label="Create story" data-testid="create-story-card" style={cardStyle} className={`${card} bg-[#242526] text-left`}>
              <span data-testid="create-story-photo" className="absolute inset-0 overflow-hidden">
                <UserAvatar src={user.avatar} name={user.name || ''} fill shape="square" className="!rounded-none" imgClassName="h-full w-full object-cover" />
              </span>
              <span className="absolute inset-x-0 bottom-0 h-1/2 bg-gradient-to-t from-black/80 via-black/45 to-transparent" />
              <span className="absolute inset-x-0 bottom-0 flex flex-col items-center gap-1 px-1 pb-2 text-white sm:gap-1.5 sm:pb-2.5">
                <span className="grid h-8 w-8 place-items-center rounded-full border-[3px] border-white text-white sm:h-10 sm:w-10" style={{ background: plusColor }}><Plus size={18} strokeWidth={3} className="sm:h-[22px] sm:w-[22px]" /></span>
                <span data-testid="create-story-label" className={`text-center font-bold leading-tight text-white ${fb ? 'text-[13px]' : 'text-[11px] sm:text-[12px]'}`}>Create story</span>
              </span>
            </button>

            {[...(ownGroup ? [ownGroup] : []), ...otherGroups].map(group => {
              const index = groups.indexOf(group);
              const latest = group.stories[group.stories.length - 1];
              const unseen = group.stories.some(story => !seen.has(story.key));
              const own = group.authorId === uid;
              return (
                <button key={group.authorId} type="button" onClick={() => setViewerGroup(index)} aria-label={`${own ? 'Your' : `${group.authorName}'s`} story${unseen ? ', not seen' : ', seen'}`} data-testid="story-card" data-seen={unseen ? 'false' : 'true'} style={cardStyle} className={`${card} bg-[#3A3B3C] text-left`}>
                  <StoryCardBackground story={latest} />
                  {latest?.closeFriends
                    ? <span title="Close friends" aria-label="Close friends" data-testid="story-close-friends" className="absolute right-1.5 top-2 grid h-5 w-5 place-items-center rounded-full text-white sm:right-2 sm:top-2.5 sm:h-6 sm:w-6" style={{ background: BRAND_GREEN }}><Star size={11} fill="currentColor" /></span>
                    : latest?.kind === 'video' && <span aria-hidden="true" className="absolute right-1.5 top-2 grid h-5 w-5 sm:right-2 sm:top-2.5 sm:h-6 sm:w-6 place-items-center rounded-full bg-black/45 text-white"><Play size={11} fill="currentColor" className="ml-px" /></span>}
                  {/* Profile photo with a ring: blue = not seen yet, grey = seen */}
                  {fb
                    ? <span data-testid="story-ring" className="absolute left-2 top-2 block h-10 w-10 rounded-full p-[3px]" style={{ background: unseen ? ringColor : SEEN_GREY }}>
                        <UserAvatar src={group.authorAvatar} name={group.authorName} fill className="border-2 border-white" />
                      </span>
                    : <span data-testid="story-ring" className="absolute left-1.5 top-1.5 block h-8 w-8 rounded-full p-[2.5px] sm:left-2 sm:top-2 sm:h-10 sm:w-10 sm:p-[3px]" style={{ background: unseen ? ringColor : SEEN_GREY }}>
                        <UserAvatar src={group.authorAvatar} name={group.authorName} fill className="border-2 border-[#242526]" />
                      </span>}
                  <span className={`absolute inset-x-0 bottom-0 bg-gradient-to-t to-transparent ${fb ? 'h-2/5 from-black/60' : 'h-1/3 from-black/75'}`} />
                  <span data-testid="story-name" className={`absolute inset-x-0 bottom-0 line-clamp-2 break-words font-bold leading-tight text-white ${fb ? 'px-2 pb-2 text-left text-[13px]' : 'px-1.5 pb-1.5 text-[11px] sm:px-2 sm:pb-2 sm:text-[12px]'}`}>{own ? 'Your story' : (group.authorName || 'Echat member')}</span>
                </button>
              );
            })}
          </div>
          {/* Computers: round arrows to scroll the row, like Facebook */}
          {canLeft && <button type="button" onClick={() => scrollRow(-1)} aria-label="Previous stories" className="absolute left-2 top-[calc(50%-6px)] hidden h-10 w-10 -translate-y-1/2 place-items-center rounded-full bg-white text-[#1A1A1A] shadow-[0_1px_4px_rgba(0,0,0,0.3)] md:grid"><ChevronLeft size={22} /></button>}
          {canRight && <button type="button" onClick={() => scrollRow(1)} aria-label="More stories" className="absolute right-2 top-[calc(50%-6px)] hidden h-10 w-10 -translate-y-1/2 place-items-center rounded-full bg-white text-[#1A1A1A] shadow-[0_1px_4px_rgba(0,0,0,0.3)] md:grid"><ChevronRight size={22} /></button>}
        </div>
      </StoriesSection>}

      {optionsOpen && (
        <div className="fixed inset-0 z-[215] flex items-end justify-center bg-black/50 sm:items-center" role="dialog" aria-modal="true" aria-label="Stories options" onClick={() => setOptionsOpen(false)}>
          <div className="w-full max-w-sm space-y-1 rounded-t-lg bg-white p-3 pb-[max(1rem,env(safe-area-inset-bottom))] sm:rounded-lg dark:bg-[#242526]" onClick={event => event.stopPropagation()} data-testid="stories-options">
            <div className="flex items-center justify-between"><h2 className="text-[17px] font-semibold text-[#1A1A1A] dark:text-white">Stories</h2><button type="button" onClick={() => setOptionsOpen(false)} aria-label="Close" className="grid h-9 w-9 place-items-center rounded-full hover:bg-slate-100"><X size={18} /></button></div>
            <button type="button" onClick={() => { setOptionsOpen(false); setMenuOpen(true); }} className="flex min-h-12 w-full items-center gap-3 rounded-lg px-2 text-left font-semibold text-[#1A1A1A] hover:bg-[#F0F2F5] dark:text-white dark:hover:bg-white/5"><span className="grid h-9 w-9 place-items-center rounded-full bg-[#E4E6EB] text-[#1A1A1A] dark:bg-white/10 dark:text-white"><Plus size={18} /></span>Create story</button>
            {ownGroup && <button type="button" onClick={() => { setOptionsOpen(false); setViewerGroup(ownGroupIndex); }} className="flex min-h-12 w-full items-center gap-3 rounded-lg px-2 text-left font-semibold text-[#1A1A1A] hover:bg-[#F0F2F5] dark:text-white dark:hover:bg-white/5"><span className="grid h-9 w-9 place-items-center rounded-full bg-[#E4E6EB] text-[#1A1A1A] dark:bg-white/10 dark:text-white"><Play size={18} /></span>View your story</button>}
            <button type="button" onClick={hideForNow} className="flex min-h-12 w-full items-center gap-3 rounded-lg px-2 text-left font-semibold text-[#1A1A1A] hover:bg-[#F0F2F5] dark:text-white dark:hover:bg-white/5"><span className="grid h-9 w-9 place-items-center rounded-full bg-[#E4E6EB] text-[#1A1A1A] dark:bg-white/10 dark:text-white"><X size={18} /></span>Hide stories for now<span className="ml-auto text-xs font-normal text-[#65676B]">until you reopen Echat</span></button>
          </div>
        </div>
      )}

      {menuOpen && (
        <div className="fixed inset-0 z-[215] flex items-end justify-center bg-black/50 sm:items-center" role="dialog" aria-modal="true" aria-label="Add to story" onClick={() => setMenuOpen(false)}>
          <div className="w-full max-w-sm space-y-1 rounded-t-lg bg-white p-3 pb-[max(1rem,env(safe-area-inset-bottom))] sm:rounded-lg dark:bg-[#242526]" onClick={event => event.stopPropagation()}>
            <div className="flex items-center justify-between"><h2 className="text-[17px] font-semibold text-[#1A1A1A] dark:text-white">Create story</h2><button type="button" onClick={() => setMenuOpen(false)} aria-label="Close" className="grid h-9 w-9 place-items-center rounded-full hover:bg-slate-100"><X size={18} /></button></div>
            <button type="button" onClick={() => { setMenuOpen(false); setComposerSound(null); setComposerMode('photo'); setComposerOpen(true); }} className="flex min-h-12 w-full items-center gap-3 rounded-lg px-2 text-left font-semibold text-[#1A1A1A] hover:bg-[#F0F2F5] dark:text-white dark:hover:bg-white/5"><span className="grid h-9 w-9 place-items-center rounded-full bg-[#E4E6EB] text-[#1A1A1A] dark:bg-white/10 dark:text-white"><Images size={18} /></span>Photos and video<span className="ml-auto text-xs font-normal text-[#65676B]">up to 10 photos</span></button>
            <button type="button" onClick={() => { setMenuOpen(false); setComposerSound(null); setComposerMode('voice'); setComposerOpen(true); }} className="flex min-h-12 w-full items-center gap-3 rounded-lg px-2 text-left font-semibold text-[#1A1A1A] hover:bg-[#F0F2F5] dark:text-white dark:hover:bg-white/5"><span className="grid h-9 w-9 place-items-center rounded-full bg-[#E4E6EB] text-[#1A1A1A] dark:bg-white/10 dark:text-white"><Mic size={18} /></span>Voice story<span className="ml-auto text-xs font-normal text-[#65676B]">up to 60 seconds</span></button>
            <button type="button" onClick={() => { setMenuOpen(false); setStudioOpen(true); }} className="flex min-h-12 w-full items-center gap-3 rounded-lg px-2 text-left font-semibold text-[#1A1A1A] hover:bg-[#F0F2F5] dark:text-white dark:hover:bg-white/5"><span className="grid h-9 w-9 place-items-center rounded-full bg-[#E4E6EB] text-[#1A1A1A] dark:bg-white/10 dark:text-white"><Shapes size={18} /></span>Stickers and polls</button>
            <button type="button" onClick={() => { setMenuOpen(false); setTextOpen(true); }} className="flex min-h-12 w-full items-center gap-3 rounded-lg px-2 text-left font-semibold text-[#1A1A1A] hover:bg-[#F0F2F5] dark:text-white dark:hover:bg-white/5"><span className="grid h-9 w-9 place-items-center rounded-full bg-[#E4E6EB] text-[#1A1A1A] dark:bg-white/10 dark:text-white"><Type size={18} /></span>Text story</button>
          </div>
        </div>
      )}

      {viewerGroup !== null && groups[viewerGroup] && (
        <StoryViewer
          groups={groups}
          surface={surface}
          startGroup={viewerGroup}
          startStoryId={viewerStoryId || undefined}
          onClose={() => { setViewerGroup(null); setViewerStoryId(''); }}
          onUseSound={music => { setViewerGroup(null); setViewerStoryId(''); setComposerSound(music); setComposerOpen(true); }}
          onSeen={markSeen}
          onLegacyView={story => { void api.viewStory(story.id).catch(() => {}); }}
        />
      )}

      {composerOpen && <StoryComposer surface={surface} presetSound={composerSound} initialMode={composerMode} onClose={() => setComposerOpen(false)} onCreated={message => { setComposerOpen(false); setStoryToast(message); }} />}
      {studioOpen && <CreateStudio mode="story" surface={surface} onClose={() => setStudioOpen(false)} onCreated={message => { setStudioOpen(false); setStoryToast(message); }} />}

      <CreateStoryModal
        surface={surface}
        isOpen={textOpen}
        onClose={() => setTextOpen(false)}
        onStoryCreated={() => { setStoryToast('Story shared successfully'); void loadLegacy(); }}
      />
    </>
  );
};

/**
 * Echat Home only: the flat white "Stories" section with its header (blue +, Stories, more, hide), like the
 * Facebook home feed. Echat Chat Updates (fb = false) gets the row exactly as before, without a header.
 */
const StoriesSection: React.FC<{ fb: boolean; onCreate: () => void; onOptions: () => void; onHide: () => void; children: React.ReactNode }> = ({ fb, onCreate, onOptions, onHide, children }) => {
  if (!fb) return <>{children}</>;
  return (
    <section aria-label="Stories" data-testid="feed-stories" className="rounded-lg border border-[#E4E6EB] bg-white px-3 pt-2.5 dark:border-white/10 dark:bg-[#242526]">
      <div className="mb-2 flex items-center gap-2" data-testid="stories-header">
        <button type="button" onClick={onCreate} aria-label="Create story" data-testid="stories-header-create" className="grid h-8 w-8 shrink-0 place-items-center rounded-full text-white" style={{ background: FB_BLUE }}><Plus size={20} strokeWidth={2.8} /></button>
        <h2 className="flex-1 text-[17px] font-bold text-[#1A1A1A] dark:text-white">Stories</h2>
        <button type="button" onClick={onOptions} aria-label="Stories options" data-testid="stories-more" className="grid h-9 w-9 place-items-center rounded-full text-[#65676B] hover:bg-[#F0F2F5] dark:text-slate-300 dark:hover:bg-white/10"><MoreHorizontal size={22} /></button>
        <button type="button" onClick={onHide} aria-label="Hide stories" data-testid="stories-hide" className="grid h-9 w-9 place-items-center rounded-full text-[#65676B] hover:bg-[#F0F2F5] dark:text-slate-300 dark:hover:bg-white/10"><X size={22} /></button>
      </div>
      {children}
    </section>
  );
};
