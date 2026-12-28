import React, { useEffect, useRef, useState } from 'react';
import { UserAvatar } from '../UserAvatar';
import { Forward, MessageCircle, MoreHorizontal, Music2, ThumbsUp } from 'lucide-react';
import { PauseBars } from './PauseBars';
import { followCreator, listenFollowingState, unfollowCreator } from '../../services/liveDiscovery';
import { MediaPlayer, type MediaPlayerHandle } from './MediaPlayer';
import { LowDataVideoCover } from '../LowData';
import { isUnlocked, useLowDataMode } from '../../services/lowData';
import { reelSound, recordReelView, type Reel } from '../../services/reels/reelsStore';
import type { Viewer } from './ReelSheets';
import { useAuthor } from '../../services/liveProfiles';
import { RichText } from '../RichText';
import { openHashtag } from '../../utils/mentions';

const MARQUEE_CSS = '@keyframes echatMarquee { from { transform: translateX(0); } to { transform: translateX(-50%); } } @keyframes echatSoundFlash { 0% { opacity: 0; transform: translate(-50%,-50%) scale(.7); } 20% { opacity: 1; transform: translate(-50%,-50%) scale(1); } 75% { opacity: 1; } 100% { opacity: 0; } } @keyframes echatHeartPop { 0% { transform: translate(-50%,-50%) scale(0.3); opacity: 0; } 15% { transform: translate(-50%,-50%) scale(1.2); opacity: 1; } 30% { transform: translate(-50%,-50%) scale(0.95); } 80% { opacity: 1; } 100% { transform: translate(-50%,-70%) scale(1); opacity: 0; } }';
let cssInjected = false;
function injectCss() {
  if (cssInjected || typeof document === 'undefined') return;
  const style = document.createElement('style');
  style.textContent = MARQUEE_CSS;
  document.head.appendChild(style);
  cssInjected = true;
}

const compact = (value: number) => value >= 1_000_000 ? `${(value / 1_000_000).toFixed(1)}M` : value >= 1000 ? `${(value / 1000).toFixed(1)}K` : String(value);

interface ReelViewProps {
  reel: Reel;
  active: boolean;
  /** When false the reel starts paused; tap to play. */
  autoplay?: boolean;
  nearby: boolean;
  muted: boolean;
  viewer: Viewer | null;
  liked: boolean;
  saved: boolean;
  /** Set the shared Reels sound setting (called inside the tap so phones allow sound). */
  onSetMuted: (muted: boolean) => void;
  onLike: (liked: boolean) => void;
  onSave: (saved: boolean) => void;
  onComments: () => void;
  onShare: () => void;
  onSound: () => void;
  onMore: () => void;
  onViewProfile?: (userId: string) => void;
  onSoundBlocked: () => void;
  /** Gives the page the active reel's player so the header sound button can apply instantly. */
  onActivePlayer?: (player: MediaPlayerHandle | null) => void;
  /** A sheet (comments, share, more) is open over this reel: keep it paused behind it. */
  hold?: boolean;
}

/** Echat green for a liked reel (was Facebook blue); the white outline keeps it readable on any video. */
const LIKE_GREEN = '#0B5C3F';

/** One full-screen Reel (TikTok-style): double-tap like, right action bar, creator + caption + sound marquee. */
export const ReelView: React.FC<ReelViewProps> = ({ reel, active, autoplay: autoplayPref = true, nearby, muted, viewer, liked, onLike, onComments, onShare, onSound, onMore, onViewProfile, onSoundBlocked, onActivePlayer, hold = false }) => {
  const creator = useAuthor(reel.creatorId, { name: reel.creatorName, avatar: reel.creatorAvatar });
  // Low Data Mode: never autoplay; each video shows a cover (thumbnail + Play + size) until tapped.
  const [lowData] = useLowDataMode();
  const autoplay = autoplayPref && !lowData;
  const [unlocked, setUnlocked] = useState(() => isUnlocked(reel.mediaUrl));
  const gated = lowData && reel.mediaType === 'video' && !unlocked;
  const [paused, setPaused] = useState(false);
  const player = useRef<MediaPlayerHandle>(null);
  const [hearts, setHearts] = useState<{ id: number; x: number; y: number }[]>([]);
  // Caption: two lines first, "more" shows the rest (Facebook Reels).
  const [captionOpen, setCaptionOpen] = useState(false);
  const [captionLong, setCaptionLong] = useState(false);
  const captionRef = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    const el = captionRef.current;
    if (!el || captionOpen) return;
    // Measured again whenever the caption box changes size (fonts loading, the slide getting its height).
    const measure = () => setCaptionLong(el.scrollHeight > el.clientHeight + 2);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [reel.caption, reel.hashtags, captionOpen]);
  const [following, setFollowing] = useState(false);
  const [followBusy, setFollowBusy] = useState(false);
  const lastTap = useRef(0);
  const singleTapTimer = useRef<number | null>(null);
  const sound = reelSound(reel);
  const isOwn = viewer?.uid === reel.creatorId;

  useEffect(() => { injectCss(); }, []);
  useEffect(() => { if (active) { setPaused(!autoplay); if (!reel.pending) recordReelView(reel.id); } }, [active, reel.id, reel.pending, autoplay]);
  useEffect(() => {
    if (!active) return;
    onActivePlayer?.(player.current);
    return () => onActivePlayer?.(null);
  }, [active, nearby, onActivePlayer]);
  useEffect(() => (viewer && !isOwn ? listenFollowingState(viewer.uid, reel.creatorId, setFollowing) : undefined), [viewer?.uid, reel.creatorId, isOwn]);

  /**
   * Tap the video = Pause / Play (a big white pause sign shows while paused). Double-tap = like.
   * Tapping NEVER changes the sound: sound is only the speaker button at the top.
   */
  const onTap = (event: React.MouseEvent<HTMLDivElement>) => {
    const now = Date.now();
    const box = event.currentTarget.getBoundingClientRect();
    if (now - lastTap.current < 280) {
      if (singleTapTimer.current) window.clearTimeout(singleTapTimer.current);
      singleTapTimer.current = null;
      lastTap.current = 0;
      const id = now;
      setHearts(current => [...current, { id, x: ((event.clientX - box.left) / box.width) * 100, y: ((event.clientY - box.top) / box.height) * 100 }]);
      window.setTimeout(() => setHearts(current => current.filter(heart => heart.id !== id)), 1000);
      if (!liked) onLike(true);
      return;
    }
    lastTap.current = now;
    singleTapTimer.current = window.setTimeout(() => { singleTapTimer.current = null; setPaused(current => !current); }, 250);
  };

  const toggleFollow = async () => {
    if (!viewer) return;
    setFollowBusy(true);
    try { if (following) await unfollowCreator(viewer.uid, reel.creatorId); else await followCreator(viewer.uid, reel.creatorId); }
    catch { /* following state listener stays authoritative */ }
    finally { setFollowBusy(false); }
  };

  // Facebook Reels: plain white icons (with a soft shadow so they show on any video), label / count under each.
  const actionButton = (label: string, icon: React.ReactNode, onClick: () => void, count?: number | string, pressed?: boolean) => (
    <button type="button" onClick={onClick} aria-label={label} aria-pressed={pressed} className="flex min-w-12 flex-col items-center gap-1 text-white drop-shadow-[0_1px_3px_rgba(0,0,0,0.6)]">
      <span className="grid h-11 w-11 place-items-center">{icon}</span>
      {count !== undefined && <span className="text-[13px] font-bold leading-none">{count}</span>}
    </button>
  );

  return (
    <div className="relative h-full w-full overflow-hidden bg-black">
      {nearby && gated ? (
        <div className="absolute inset-0 z-[15]"><LowDataVideoCover url={reel.mediaUrl} poster={reel.coverUrl} label="Play Reel" className="h-full" onPlay={() => { setUnlocked(true); setPaused(false); }} /></div>
      ) : nearby ? (
        <MediaPlayer
          mediaType={reel.mediaType}
          mediaUrl={reel.mediaUrl}
          coverUrl={reel.coverUrl}
          edit={reel}
          duet={reel.duetOf}
          ref={player}
          active={active}
          muted={muted}
          paused={paused || hold}
          preload={active ? 'auto' : lowData ? 'none' : 'metadata'}
          lowData={lowData}
          onSoundBlocked={onSoundBlocked}
        />
      ) : reel.coverUrl ? <img src={reel.coverUrl} alt="" loading="lazy" className="h-full w-full object-cover opacity-80" /> : null}

      <div className="absolute inset-0 z-10 select-none" onClick={onTap} onContextMenu={event => event.preventDefault()} data-testid="reel-tap-area" aria-hidden="true" />
      {paused && active && !gated && <PauseBars className="absolute left-1/2 top-1/2 z-20 -translate-x-1/2 -translate-y-1/2" />}

      {hearts.map(heart => <ThumbsUp key={heart.id} size={96} className="pointer-events-none absolute z-30" style={{ color: '#FFFFFF', fill: LIKE_GREEN, left: `${heart.x}%`, top: `${heart.y}%`, animation: 'echatHeartPop 1s ease-out forwards' }} />)}

      {/* right action bar */}
      <div className="absolute bottom-5 right-1.5 z-30 flex flex-col items-center gap-4" data-testid="reel-actions">
        {/* Facebook Reels rail: Like · Comment · Share · More. Save is in More (unchanged). */}
        {actionButton(liked ? 'Unlike' : 'Like', <ThumbsUp size={31} strokeWidth={2.2} style={liked ? { color: '#FFFFFF', fill: LIKE_GREEN } : { fill: 'white' }} />, () => onLike(!liked), compact(reel.likesCount), liked)}
        {actionButton('Comments', <MessageCircle size={31} strokeWidth={2.2} />, onComments, compact(reel.commentsCount))}
        {actionButton('Share', <Forward size={32} strokeWidth={2.2} />, onShare, 'Share')}
        {actionButton('More', <MoreHorizontal size={30} strokeWidth={2.4} />, onMore)}
      </div>

      {/* bottom info: photo, name + Follow, caption, sound */}
      <div className="pointer-events-none absolute inset-x-0 bottom-0 z-20 bg-gradient-to-t from-black/60 via-black/20 to-transparent px-3 pb-5 pr-[72px] pt-28 text-white [&_a]:pointer-events-auto [&_button]:pointer-events-auto [&_p]:pointer-events-auto" data-testid="reel-info">
        <div className="flex items-center gap-2.5">
          <button type="button" onClick={() => onViewProfile?.(reel.creatorId)} className="flex min-w-0 items-center gap-2.5">
            <UserAvatar src={creator.avatar} name={creator.name || 'Echat user'} size={42} />
            <span className="truncate text-[16px] font-bold drop-shadow-[0_1px_2px_rgba(0,0,0,0.6)]">{creator.name}</span>
          </button>
          {viewer && !isOwn && <button type="button" disabled={followBusy} onClick={() => void toggleFollow()} className="min-h-8 shrink-0 rounded-md border-2 border-white px-3 text-[14px] font-bold text-white">{following ? 'Following' : 'Follow'}</button>}
        </div>
        {(reel.caption || reel.hashtags.length > 0) && (
          <p ref={captionRef} data-testid="reel-caption" className={`mt-2.5 whitespace-pre-wrap break-words text-[15px] font-medium leading-snug drop-shadow-[0_1px_2px_rgba(0,0,0,0.6)] ${captionOpen ? 'max-h-[40vh] overflow-y-auto' : 'line-clamp-2'}`}>
            <RichText text={reel.caption} dark />
            {reel.hashtags.filter(tag => !reel.caption.toLowerCase().includes(tag)).map(tag => <span key={tag} role="link" tabIndex={0} onClick={event => { event.stopPropagation(); openHashtag(tag); }} onKeyDown={event => { if (event.key === 'Enter') openHashtag(tag); }} className="cursor-pointer font-semibold ec-tag-dark hover:underline"> {tag}</span>)}
          </p>
        )}
        {(captionLong || captionOpen) && <button type="button" onClick={() => setCaptionOpen(open => !open)} data-testid="reel-caption-more" className="mt-0.5 text-[14px] font-semibold text-white/90 drop-shadow-[0_1px_2px_rgba(0,0,0,0.6)]">{captionOpen ? 'less' : '... more'}</button>}
        {/* Music line only when the reel really has audio (a chosen sound, or a video's own sound). */}
        {sound && <button type="button" onClick={onSound} className="mt-2 flex max-w-[90%] items-center gap-1.5 overflow-hidden text-[13px] font-medium text-white/90 disabled:cursor-default" aria-label={`Sound: ${sound.kind === 'original' ? 'Original audio' : sound.name}. Open sound options`}>
          <Music2 size={15} className="shrink-0" />
          <span className="relative min-w-0 flex-1 overflow-hidden whitespace-nowrap">
            {sound && sound.kind !== 'original'
              ? <span className="inline-block" style={{ animation: active ? 'echatMarquee 8s linear infinite' : 'none' }}>{sound.name} · {sound.artist}&nbsp;&nbsp;&nbsp;&nbsp;{sound.name} · {sound.artist}&nbsp;&nbsp;&nbsp;&nbsp;</span>
              : <span className="block truncate">Original audio</span>}
          </span>
        </button>}
      </div>
    </div>
  );
};
