import React, { useEffect, useRef, useState } from 'react';
import { onAuthStateChanged } from 'firebase/auth';
import { Play, Volume2, VolumeX } from 'lucide-react';
import { auth } from '../../services/firebase';
import { getHiddenReels, listenReels, type Reel } from '../../services/reels/reelsStore';
import { lightVideoPoster, lightVideoUrl, useLowDataMode } from '../../services/lowData';
import { useAuth } from '../../context/AuthContext';

const compact = (value: number) => value >= 1_000_000 ? `${(value / 1_000_000).toFixed(1)}M` : value >= 1000 ? `${(value / 1000).toFixed(1)}K` : String(value);
const SHOWN = 10;

/** Open the full-screen Reels player at this reel (the Reels page reads ?r=). */
function openReel(id?: string) {
  window.history.pushState({ echatApp: true, tab: 'reels' }, '', id ? `/reels?r=${encodeURIComponent(id)}` : '/reels');
  window.dispatchEvent(new Event('echat:navigate'));
}

/**
 * Home feed "Reels" row (Facebook style): "Reels" + "See all", tall cards side by side. Each card plays
 * muted while it is on screen (not in Low Data Mode / with Reels autoplay off); the speaker turns sound on
 * for that card only; tapping the card opens the full-screen player. Counts are the real view counts.
 */
export const FeedReelsRow: React.FC = () => {
  const { user } = useAuth();
  const [uid, setUid] = useState(auth.currentUser?.uid || '');
  useEffect(() => onAuthStateChanged(auth, current => setUid(current?.uid || '')), []);
  const [reels, setReels] = useState<Reel[]>([]);
  const [soundOn, setSoundOn] = useState<string | null>(null);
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
        {reels.map(reel => <ReelCard key={reel.id} reel={reel} autoplay={autoplay} soundOn={soundOn === reel.id} onSound={on => setSoundOn(on ? reel.id : null)} />)}
      </div>
    </section>
  );
};

const ReelCard: React.FC<{ reel: Reel; autoplay: boolean; soundOn: boolean; onSound: (on: boolean) => void }> = ({ reel, autoplay, soundOn, onSound }) => {
  const box = useRef<HTMLButtonElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const [visible, setVisible] = useState(false);
  const [lightFailed, setLightFailed] = useState(false);
  const isVideo = reel.mediaType === 'video';
  const poster = reel.coverUrl || (isVideo ? lightVideoPoster(reel.mediaUrl) : reel.mediaUrl);
  const src = isVideo ? (lightFailed ? reel.mediaUrl : lightVideoUrl(reel.mediaUrl)) : '';
  const title = (reel.caption || '').split('\n')[0].trim() || reel.creatorName || 'Reel';

  // Plays (muted) only while most of the card is on screen; stops when scrolled away.
  useEffect(() => {
    const element = box.current;
    if (!element || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting && entry.intersectionRatio >= 0.6), { threshold: [0, 0.6, 1] });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const playing = isVideo && autoplay && visible;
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
      {isVideo && (autoplay || soundOn)
        ? <video ref={video} src={src} poster={poster || undefined} muted={!soundOn} loop playsInline preload={playing ? 'auto' : 'none'} onError={() => { if (!lightFailed && src !== reel.mediaUrl) setLightFailed(true); }} className="absolute inset-0 h-full w-full object-cover" />
        : poster ? <img src={poster} alt="" loading="lazy" className="absolute inset-0 h-full w-full object-cover" /> : null}
      {isVideo && (
        <span role="button" tabIndex={0} aria-label={soundOn ? 'Mute this reel' : 'Turn on sound for this reel'} aria-pressed={soundOn} data-testid="feed-reel-sound"
          onClick={event => { event.stopPropagation(); const next = !soundOn; if (video.current) { video.current.muted = !next; if (next) void video.current.play().catch(() => {}); } onSound(next); }}
          onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); event.stopPropagation(); onSound(!soundOn); } }}
          className="absolute right-1.5 top-1.5 z-10 grid h-8 w-8 place-items-center rounded-full bg-black/55 text-white">
          {soundOn ? <Volume2 size={17} /> : <VolumeX size={17} />}
        </span>
      )}
      <span className="pointer-events-none absolute inset-x-0 bottom-0 z-[5] bg-gradient-to-t from-black/75 to-transparent px-2 pb-2 pt-10 text-white">
        <span className="flex w-fit items-center gap-1 rounded bg-black/45 px-1.5 py-0.5 text-[13px] font-bold"><Play size={12} fill="currentColor" />{compact(reel.views || 0)}</span>
        <span className="mt-1 line-clamp-2 text-[13px] font-semibold leading-tight">{title}</span>
      </span>
    </button>
  );
};
