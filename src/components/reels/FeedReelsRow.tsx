import React, { useEffect, useRef, useState } from 'react';
import { onAuthStateChanged } from 'firebase/auth';
import { Play, Volume2, VolumeX } from 'lucide-react';
import { auth } from '../../services/firebase';
import { getHiddenReels, listenReels, type Reel } from '../../services/reels/reelsStore';
import { reelCardPoster, reelCardVideo, useLowDataMode } from '../../services/lowData';
import { useAuth } from '../../context/AuthContext';

const compact = (value: number) => value >= 1_000_000 ? `${(value / 1_000_000).toFixed(1)}M` : value >= 1000 ? `${(value / 1000).toFixed(1)}K` : String(value);
const SHOWN = 10;

/** Open the full-screen Reels player at this reel (the Reels page reads ?r=). */
function openReel(id?: string) {
  window.history.pushState({ echatApp: true, tab: 'reels' }, '', id ? `/reels?r=${encodeURIComponent(id)}` : '/reels');
  window.dispatchEvent(new Event('echat:navigate'));
}

/**
 * Home feed "Reels" row (Facebook style): "Reels" + "See all", tall cards side by side with sharp, full-colour
 * pictures. The first card on screen plays muted (not in Low Data Mode / with Reels autoplay off); the speaker
 * turns sound on for that card; tapping a card opens the full-screen player. Counts are the real view counts.
 */
export const FeedReelsRow: React.FC = () => {
  const { user } = useAuth();
  const [uid, setUid] = useState(auth.currentUser?.uid || '');
  useEffect(() => onAuthStateChanged(auth, current => setUid(current?.uid || '')), []);
  const [reels, setReels] = useState<Reel[]>([]);
  const [soundOn, setSoundOn] = useState<string | null>(null);
  // Which cards are on screen (in row order): only the first of them plays (smooth on phones, like Facebook).
  const [visibleIds, setVisibleIds] = useState<string[]>([]);
  const setVisible = (id: string, on: boolean) => setVisibleIds(current => (on ? (current.includes(id) ? current : [...current, id]) : current.filter(item => item !== id)));
  const [lowData] = useLowDataMode();
  const autoplay = !lowData && user?.reelsAutoplay !== false && localStorage.getItem('reels_autoplay') !== 'false';

  useEffect(() => listenReels(uid, items => {
    const hidden = getHiddenReels();
    setReels(items.filter(reel => !hidden.has(reel.id) && reel.mediaUrl && (reel.mediaType === 'video' || reel.mediaType === 'image')).slice(0, SHOWN));
  }, () => setReels([])), [uid]);

  if (!reels.length) return null;
  return (
    <section aria-label="Reels" data-testid="feed-reels" className="rounded-lg border border-[#DADDE1] bg-white p-3 dark:border-white/10 dark:bg-[#242526]">
      <div className="mb-2.5 flex items-center justify-between">
        <h2 className="text-[20px] font-bold text-[#1A1A1A] dark:text-white">Reels</h2>
        <button type="button" onClick={() => openReel()} className="rounded-md px-1 text-[17px] font-semibold hover:underline" style={{ color: '#1877F2' }}>See all</button>
      </div>
      <div className="-mx-1 flex snap-x gap-2 overflow-x-auto px-1 pb-1 [scrollbar-width:none]">
        {reels.map(reel => {
          const firstOnScreen = reels.find(item => visibleIds.includes(item.id))?.id;
          // The card with sound on keeps playing; otherwise the first card on screen plays muted.
          const plays = soundOn ? soundOn === reel.id && visibleIds.includes(reel.id) : firstOnScreen === reel.id;
          return <ReelCard key={reel.id} reel={reel} autoplay={autoplay} plays={plays} soundOn={soundOn === reel.id} onVisible={on => setVisible(reel.id, on)} onSound={on => setSoundOn(on ? reel.id : null)} />;
        })}
      </div>
    </section>
  );
};

const ReelCard: React.FC<{ reel: Reel; autoplay: boolean; plays: boolean; soundOn: boolean; onVisible: (on: boolean) => void; onSound: (on: boolean) => void }> = ({ reel, autoplay, plays, soundOn, onVisible, onSound }) => {
  const box = useRef<HTMLButtonElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const [lightFailed, setLightFailed] = useState(false);
  const [posterFailed, setPosterFailed] = useState(false);
  const isVideo = reel.mediaType === 'video';
  // Sharp frame from inside the video; the saved cover / the photo itself when that isn't available.
  const frame = isVideo && !posterFailed ? reelCardPoster(reel.mediaUrl) : '';
  const poster = frame || reel.coverUrl || (isVideo ? '' : reel.mediaUrl);
  const small = reelCardVideo(reel.mediaUrl);
  const src = isVideo ? (lightFailed || small === reel.mediaUrl ? reel.mediaUrl : small) : '';
  const title = (reel.caption || '').split('\n')[0].trim() || reel.creatorName || 'Reel';

  // Plays (muted) only while most of the card is on screen; stops when scrolled away.
  useEffect(() => {
    const element = box.current;
    if (!element || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(([entry]) => onVisible(entry.isIntersecting && entry.intersectionRatio >= 0.6), { threshold: [0, 0.6, 1] });
    observer.observe(element);
    return () => { observer.disconnect(); onVisible(false); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const playing = isVideo && (autoplay || soundOn) && plays;
  useEffect(() => {
    const element = video.current;
    if (!element) return;
    if (playing) { element.muted = !soundOn; void element.play().catch(() => { /* the browser refused: the cover stays */ }); }
    else element.pause();
  }, [playing, soundOn]);
  useEffect(() => { if (video.current) video.current.muted = !soundOn; }, [soundOn]);

  return (
    <button ref={box} type="button" onClick={() => openReel(reel.id)} aria-label={`Open reel: ${title}`} data-testid="feed-reel-card" data-playing={playing ? 'true' : 'false'}
      className="relative aspect-[9/16] w-[calc((100%-1rem)/3)] min-w-[104px] shrink-0 snap-start overflow-hidden rounded-lg bg-black text-left">
      {/* Sharp picture always underneath; the playing card's video fades in over it (never a black box). */}
      {poster
        ? <img src={poster} alt="" loading="lazy" onError={() => { if (frame) setPosterFailed(true); }} className="absolute inset-0 h-full w-full object-cover" />
        : isVideo ? <video src={`${reel.mediaUrl}#t=0.5`} muted playsInline preload="metadata" aria-hidden="true" className="absolute inset-0 h-full w-full object-cover" /> : null}
      {playing && <video ref={video} src={src} muted={!soundOn} loop playsInline autoPlay preload="auto" onError={() => { if (!lightFailed && src !== reel.mediaUrl) setLightFailed(true); }} className="absolute inset-0 h-full w-full object-cover" />}
      {isVideo && (
        <span role="button" tabIndex={0} aria-label={soundOn ? 'Mute this reel' : 'Turn on sound for this reel'} aria-pressed={soundOn} data-testid="feed-reel-sound"
          onClick={event => { event.stopPropagation(); const next = !soundOn; if (video.current) { video.current.muted = !next; if (next) void video.current.play().catch(() => {}); } onSound(next); }}
          onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); event.stopPropagation(); onSound(!soundOn); } }}
          className="absolute right-1.5 top-1.5 z-10 grid h-8 w-8 place-items-center rounded-full bg-black/55 text-white">
          {soundOn ? <Volume2 size={17} /> : <VolumeX size={17} />}
        </span>
      )}
      <span className="pointer-events-none absolute inset-x-0 bottom-0 z-[5] bg-gradient-to-t from-black/55 via-black/20 to-transparent px-2 pb-2 pt-8 text-white [text-shadow:0_1px_2px_rgba(0,0,0,0.6)]">
        <span className="flex w-fit items-center gap-1 rounded bg-black/45 px-1.5 py-0.5 text-[13px] font-bold"><Play size={12} fill="currentColor" />{compact(reel.views || 0)}</span>
        <span className="mt-1 line-clamp-2 text-[13px] font-semibold leading-tight">{title}</span>
      </span>
    </button>
  );
};
