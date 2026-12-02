import { UserAvatar } from './UserAvatar';
import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { Story, User } from '../types';
import { api } from '../services/api';
import { auth } from '../services/firebase';
import { useAuth } from '../context/AuthContext';
import { useSocket } from '../context/SocketContext';
import { Images, Mic, Plus, Shapes, Type, X, Play } from 'lucide-react';
import { CreateStoryModal } from './CreateStoryModal';
import { CreateStudio } from './reels/CreateStudio';
import { StoryViewer, type StoryGroup, type StoryMusic, type ViewerStory } from './reels/StoryViewer';
import { StoryComposer, type StoryComposerMode } from './reels/StoryComposer';
import { DEFAULT_EDIT, listenStories, type Story as FireStory } from '../services/reels/reelsStore';
import { useLiveProfiles } from '../services/liveProfiles';

interface StoriesBarProps {
  /** Not used any more: story replies stay on the story (kept so callers still compile). */
  onOpenChatWithUser?: (user: User) => void;
}

const SEEN_KEY = 'echat_seen_stories';
function readSeen(): Set<string> {
  try { return new Set(JSON.parse(localStorage.getItem(SEEN_KEY) || '[]') as string[]); } catch { return new Set(); }
}
function writeSeen(seen: Set<string>) {
  try { localStorage.setItem(SEEN_KEY, JSON.stringify([...seen].slice(-500))); } catch { /* storage unavailable */ }
}

function fromFirestore(story: FireStory): ViewerStory {
  if (story.type === 'voice' && story.audioUrl) {
    return {
      key: `fs_${story.id}`, source: 'firestore', id: story.id, authorId: story.userId, authorName: story.userName, authorAvatar: story.userAvatar,
      createdAt: story.createdAt, kind: 'voice', mediaUrl: story.audioUrl, coverUrl: '', edit: story, stickers: [], views: story.views,
      voice: { url: story.audioUrl, duration: story.duration || 0, color: story.backgroundColor || '#0B5C3F', waveform: story.waveform || [] },
      caption: '', hashtags: [], music: null,
      likesCount: story.likesCount || 0, commentsCount: story.commentsCount || 0, savesCount: story.savesCount || 0, sharesCount: story.sharesCount || 0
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
    sharesCount: story.sharesCount || 0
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
    key: `legacy_${story.id}`, source: 'legacy', id: story.id, authorId: story.authorId, authorName: story.author?.name || 'eChat member', authorAvatar: story.author?.avatar || '',
    createdAt: story.createdAt, kind: story.type, mediaUrl: story.mediaUrl || '', coverUrl: '', text: story.text, background: story.backgroundGradient,
    edit: { ...DEFAULT_EDIT }, stickers: [], views: story.viewers?.length || 0, legacyAuthor: story.author, legacyViewers: (story.viewers || []).map(view => ({ userId: view.userId, viewedAt: view.viewedAt, name: view.user?.name, avatar: view.user?.avatar }))
  };
}

/** Stories row (Feed + Reels): new Firebase stories and older stories, one bubble per person. */
export const StoriesBar: React.FC<StoriesBarProps> = () => {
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
  const [linkedStory, setLinkedStory] = useState(takeStoryParam);
  // A notification or link inside the app can ask for another story later (?story=…).
  useEffect(() => {
    const check = () => { const id = takeStoryParam(); if (id) setLinkedStory(id); };
    window.addEventListener('echat:navigate', check);
    window.addEventListener('popstate', check);
    return () => { window.removeEventListener('echat:navigate', check); window.removeEventListener('popstate', check); };
  }, []);
  const [menuOpen, setMenuOpen] = useState(false);
  const [studioOpen, setStudioOpen] = useState(false);
  const [textOpen, setTextOpen] = useState(false);
  const [storyToast, setStoryToast] = useState('');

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

  useEffect(() => listenStories(uid, setFireStories, error => console.warn('[Stories] Could not load stories:', error.message)), [uid]);

  useEffect(() => {
    if (!storyToast) return;
    const timeout = window.setTimeout(() => setStoryToast(''), 3500);
    return () => window.clearTimeout(timeout);
  }, [storyToast]);

  const rawGroups = useMemo<StoryGroup[]>(() => {
    const now = Date.now();
    const all = [
      ...fireStories.filter(story => story.expiresAt > now).map(fromFirestore),
      ...legacyStories.map(fromLegacy)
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
  }, [fireStories, legacyStories, seen, uid, user]);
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

  const ownGroupIndex = groups.findIndex(group => group.authorId === uid);
  const otherGroups = groups.filter(group => group.authorId !== uid);

  const markSeen = useCallback((story: ViewerStory) => {
    setSeen(current => {
      if (current.has(story.key)) return current;
      const next = new Set(current); next.add(story.key); writeSeen(next); return next;
    });
  }, []);

  const ring = (group: StoryGroup) => group.stories.some(story => !seen.has(story.key))
    ? 'bg-[#0B5C3F]'
    : 'bg-[#CED0D4] dark:bg-white/20';

  if (!user) return null;
  const ownGroup = ownGroupIndex >= 0 ? groups[ownGroupIndex] : null;

  return (
    <>
      {storyToast && <div role="status" aria-live="polite" className="fixed left-1/2 top-[max(1rem,env(safe-area-inset-top))] z-[210] -translate-x-1/2 rounded-md bg-[#1A1A1A] px-4 py-2.5 text-sm font-medium text-white">{storyToast}</div>}
      <div className="flex items-start justify-start gap-4 overflow-x-auto pb-3 scrollbar-none select-none ">
        {/* Your Story */}
        <div className="relative flex w-[68px] shrink-0 flex-col items-center gap-1.5 text-center sm:w-[76px]">
          <button
            type="button"
            onClick={() => ownGroup ? setViewerGroup(ownGroupIndex) : setMenuOpen(true)}
            aria-label={ownGroup ? 'View your story' : 'Add to your story'}
            className={`h-[68px] w-[68px] rounded-full p-[3px] sm:h-[76px] sm:w-[76px] ${ownGroup ? ring(ownGroup) : 'bg-[#E4E6EB] dark:bg-white/10'}`}
          >
            <UserAvatar src={user.avatar} name={user.name || ''} fill className="border-2 border-white" />
          </button>
          <button type="button" onClick={() => setMenuOpen(true)} aria-label="Add to story" className="absolute right-0 top-[48px] grid h-7 w-7 place-items-center rounded-full border-2 border-white bg-[#0B5C3F] text-white sm:top-[54px] dark:border-[#242526]"><Plus size={17} /></button>
          <span className="w-full truncate text-xs font-medium text-[#1A1A1A] dark:text-slate-200">Your story</span>
        </div>

        {otherGroups.map(group => {
          const index = groups.indexOf(group);
          return (
            <button key={group.authorId} type="button" onClick={() => setViewerGroup(index)} aria-label={`${group.authorName}'s story`} className="flex w-[68px] shrink-0 flex-col items-center gap-1.5 text-center sm:w-[76px]">
              <span className={`relative block h-[68px] w-[68px] rounded-full p-[3px] sm:h-[76px] sm:w-[76px] ${ring(group)}`}>
                <UserAvatar src={group.authorAvatar} name={group.authorName} fill className="border-2 border-white" />
                {group.stories[group.stories.length - 1]?.kind === 'video' && <span aria-label="Video story" className="absolute bottom-0 right-0 grid h-6 w-6 place-items-center rounded-full border-2 border-white bg-[#1A1A1A] text-white"><Play size={11} fill="currentColor" className="ml-px" /></span>}
              </span>
              <span className="w-full truncate text-xs font-medium text-[#1A1A1A] dark:text-slate-200" aria-hidden="true">{(group.authorName || 'eChat member').trim().split(/\s+/)[0]}</span>
            </button>
          );
        })}
      </div>

      {menuOpen && (
        <div className="fixed inset-0 z-[215] flex items-end justify-center bg-black/50 sm:items-center" role="dialog" aria-modal="true" aria-label="Add to story" onClick={() => setMenuOpen(false)}>
          <div className="w-full max-w-sm space-y-1 rounded-t-lg bg-white p-3 pb-[max(1rem,env(safe-area-inset-bottom))] sm:rounded-lg dark:bg-[#242526]" onClick={event => event.stopPropagation()}>
            <div className="flex items-center justify-between"><h2 className="text-[17px] font-semibold text-[#1A1A1A] dark:text-white">Add to story</h2><button type="button" onClick={() => setMenuOpen(false)} aria-label="Close" className="grid h-9 w-9 place-items-center rounded-full hover:bg-slate-100"><X size={18} /></button></div>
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
          startGroup={viewerGroup}
          startStoryId={viewerStoryId || undefined}
          onClose={() => { setViewerGroup(null); setViewerStoryId(''); }}
          onUseSound={music => { setViewerGroup(null); setViewerStoryId(''); setComposerSound(music); setComposerOpen(true); }}
          onSeen={markSeen}
          onLegacyView={story => { void api.viewStory(story.id).catch(() => {}); }}
        />
      )}

      {composerOpen && <StoryComposer presetSound={composerSound} initialMode={composerMode} onClose={() => setComposerOpen(false)} onCreated={message => { setComposerOpen(false); setStoryToast(message); }} />}
      {studioOpen && <CreateStudio mode="story" onClose={() => setStudioOpen(false)} onCreated={message => { setStudioOpen(false); setStoryToast(message); }} />}

      <CreateStoryModal
        isOpen={textOpen}
        onClose={() => setTextOpen(false)}
        onStoryCreated={() => { setStoryToast('Story shared successfully'); void loadLegacy(); }}
      />
    </>
  );
};
