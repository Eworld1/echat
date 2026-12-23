import React, { useEffect, useRef, useState } from 'react';
import { onAuthStateChanged } from 'firebase/auth';
import { Clapperboard, Film, MoreHorizontal, Play, Volume2, VolumeX, X } from 'lucide-react';
import { useBackButton } from '../../hooks/useBackButton';
import { auth } from '../../services/firebase';
import { getHiddenReels, listenReels, type Reel } from '../../services/reels/reelsStore';
import { reelCardPoster, reelCardVideo, useLowDataMode } from '../../services/lowData';
import { useAuth } from '../../context/AuthContext';

const compact = (value: number) => value >= 1_000_000 ? `${(value / 1_000_000).toFixed(1)}M` : value >= 1000 ? `${(value / 1000).toFixed(1)}K` : String(value);
const SHOWN = 10;
/** "Hide" (the X) lasts for this visit only; nothing is deleted. */
const HIDE_REELS_KEY = 'echat_hide_feed_reels';

/** Open the full-screen Reels player at this reel (the Reels page reads ?r=). */
function openReel(id?: string) {
  window.history.pushState({ echatApp: true, tab: 'reels' }, '', id ? `/reels?r=${encodeURIComponent(id)}` : '/reels');
  window.dispatchEvent(new Event('echat:navigate'));
}

/**
 * Home feed "Reels" section (Facebook style): header (Reels icon, Reels, more, hide for this visit), 160 x 280
 * cards side by side with sharp, full-colour pictures and only a play sign + the view count. The first card on screen plays muted (not in Low Data Mode / with Reels autoplay off); the speaker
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

  const [hiddenForNow, setHiddenForNow] = useState(() => { try { return sessionStorage.getItem(HIDE_REELS_KEY) === '1'; } catch { return false; } });
  const [optionsOpen, setOptionsOpen] = useState(false);
  useBackButton(optionsOpen, () => setOptionsOpen(false));
  const hideForNow = () => { try { sessionStorage.setItem(HIDE_REELS_KEY, '1'); } catch { /* storage unavailable */ } setOptionsOpen(false); setHiddenForNow(true); };

  useEffect(() => listenReels(uid, items => {
    const hidden = getHiddenReels();
    setReels(items.filter(reel => !hidden.has(reel.id) && reel.mediaUrl && (reel.mediaType === 'video' || reel.mediaType === 'image')).slice(0, SHOWN));
  }, () => setReels([])), [uid]);

  if (!reels.length || hiddenForNow) return null;
  return (
    <section aria-label="Reels" data-testid="feed-reels" className="rounded-lg border border-[#E4E6EB] bg-white px-3 pb-3 pt-2.5 dark:border-white/10 dark:bg-[#242526]">
      {/* Facebook home feed: Reels icon, "Reels", more, hide (same header as Stories). */}
      <div className="mb-2 flex items-center gap-2" data-testid="reels-header">
        <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-[#1A1A1A] text-white" aria-hidden="true"><Clapperboard size={18} /></span>
        <h2 className="flex-1 text-[17px] font-bold text-[#1A1A1A] dark:text-white">Reels</h2>
        <button type="button" onClick={() => setOptionsOpen(true)} aria-label="Reels options" data-testid="feed-reels-more" className="grid h-9 w-9 place-items-center rounded-full text-[#65676B] hover:bg-[#F0F2F5] dark:text-slate-300 dark:hover:bg-white/10"><MoreHorizontal size={22} /></button>
        <button type="button" onClick={hideForNow} aria-label="Hide reels" data-testid="feed-reels-hide" className="grid h-9 w-9 place-items-center rounded-full text-[#65676B] hover:bg-[#F0F2F5] dark:text-slate-300 dark:hover:bg-white/10"><X size={22} /></button>
      </div>
      {optionsOpen && (
        <div className="fixed inset-0 z-[215] flex items-end justify-center bg-black/50 sm:items-center" role="dialog" aria-modal="true" aria-label="Reels options" onClick={() => setOptionsOpen(false)}>
          <div className="w-full max-w-sm space-y-1 rounded-t-lg bg-white p-3 pb-[max(1rem,env(safe-area-inset-bottom))] sm:rounded-lg dark:bg-[#242526]" onClick={event => event.stopPropagation()} data-testid="feed-reels-options">
            <div className="flex items-center justify-between"><h2 className="text-[17px] font-semibold text-[#1A1A1A] dark:text-white">Reels</h2><button type="button" onClick={() => setOptionsOpen(false)} aria-label="Close" className="grid h-9 w-9 place-items-center rounded-full hover:bg-slate-100"><X size={18} /></button></div>
            <button type="button" onClick={() => { setOptionsOpen(false); openReel(); }} data-testid="feed-reels-see-all" className="flex min-h-12 w-full items-center gap-3 rounded-lg px-2 text-left font-semibold text-[#1A1A1A] hover:bg-[#F0F2F5] dark:text-white dark:hover:bg-white/5"><span className="grid h-9 w-9 place-items-center rounded-full bg-[#E4E6EB] text-[#1A1A1A] dark:bg-white/10 dark:text-white"><Film size={18} /></span>See all reels</button>
            <button type="button" onClick={hideForNow} className="flex min-h-12 w-full items-center gap-3 rounded-lg px-2 text-left font-semibold text-[#1A1A1A] hover:bg-[#F0F2F5] dark:text-white dark:hover:bg-white/5"><span className="grid h-9 w-9 place-items-center rounded-full bg-[#E4E6EB] text-[#1A1A1A] dark:bg-white/10 dark:text-white"><X size={18} /></span>Hide reels for now<span className="ml-auto text-xs font-normal text-[#65676B]">until you reopen eChat</span></button>
          </div>
        </div>
      )}
      <div className="flex snap-x gap-2 overflow-x-auto overscroll-x-contain [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" data-testid="feed-reels-row">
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
      style={{ borderRadius: 12 }} className="relative aspect-[4/7] w-[clamp(132px,41vw,160px)] shrink-0 snap-start overflow-hidden bg-[#1A1A1A] text-left">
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
      {/* Facebook home feed: only a play sign and the real view count, bottom-left, on a light shade. */}
      <span className="pointer-events-none absolute inset-x-0 bottom-0 z-[5] flex items-center gap-1 bg-gradient-to-t from-black/55 to-transparent px-2.5 pb-2 pt-10 text-[14px] font-bold text-white [text-shadow:0_1px_2px_rgba(0,0,0,0.5)]" data-testid="feed-reel-views">
        <Play size={15} fill="currentColor" />{compact(reel.views || 0)}
      </span>
    </button>
  );
};
