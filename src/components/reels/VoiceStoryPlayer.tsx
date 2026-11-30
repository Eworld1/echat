import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Mic, Pause, Play } from 'lucide-react';
import { UserAvatar } from '../UserAvatar';
import { ECHAT_GREEN, VOICE_MAX_SECONDS, fallbackWaveform, formatSeconds, playableVoiceUrl } from './voiceStory';

interface VoiceStoryPlayerProps {
  url: string;
  duration: number;
  color: string;
  waveform?: number[];
  authorName: string;
  authorAvatar: string;
  storyKey: string;
  /** Not the current slide (neighbour preview): draw only. */
  active: boolean;
  /** Story viewer pause (hold, sheets open, tab hidden…). */
  paused?: boolean;
  muted?: boolean;
  onProgress?: (fraction: number) => void;
  onEnded?: () => void;
}

/** Keeps taps on the player from also moving to the next / previous story. */
const stopNav = { onPointerDown: (event: React.PointerEvent) => event.stopPropagation(), onPointerUp: (event: React.PointerEvent) => event.stopPropagation() };

/**
 * Voice story on a coloured background with a WhatsApp-style voice bubble: avatar + mic,
 * play / pause, waveform (fills as it plays, tap to seek), progress and duration. Auto-plays.
 */
const MAX_BARS = 28;

export const VoiceStoryPlayer: React.FC<VoiceStoryPlayerProps> = ({ url, duration, color, waveform, authorName, authorAvatar, storyKey, active, paused = false, muted = false, onProgress, onEnded }) => {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [userPaused, setUserPaused] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const [failed, setFailed] = useState(false);
  const [position, setPosition] = useState(0);
  const total = Math.min(VOICE_MAX_SECONDS, Math.max(1, duration || 1));
  // At most 28 bars (averaged), so the waveform always fits inside the bubble on small phones.
  const bars = useMemo(() => {
    const source = waveform && waveform.length >= 8 ? waveform : fallbackWaveform(storyKey);
    if (source.length <= MAX_BARS) return source;
    return Array.from({ length: MAX_BARS }, (_, i) => {
      const from = Math.floor((i * source.length) / MAX_BARS), to = Math.max(from + 1, Math.floor(((i + 1) * source.length) / MAX_BARS));
      const part = source.slice(from, to);
      return part.reduce((sum, value) => sum + value, 0) / part.length;
    });
  }, [waveform, storyKey]);
  const src = useMemo(() => playableVoiceUrl(url), [url]);
  const fraction = Math.min(1, position / total);

  // Play / pause follows the viewer and the user's own button.
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio || !active) return;
    if (paused || userPaused || failed) { audio.pause(); return; }
    audio.play().then(() => setBlocked(false)).catch(error => {
      if ((error as DOMException)?.name === 'NotAllowedError') setBlocked(true); // browser wants a tap first
    });
  }, [active, paused, userPaused, failed, src]);
  useEffect(() => { if (audioRef.current) audioRef.current.muted = muted; }, [muted]);
  // Broken audio: move on after a few seconds instead of getting stuck.
  useEffect(() => {
    if (!failed || !active || paused) return;
    const timer = window.setTimeout(() => onEnded?.(), 4000);
    return () => window.clearTimeout(timer);
  }, [failed, active, paused, onEnded]);

  // Smooth progress bar for the story (DOM-driven in the viewer).
  useEffect(() => {
    if (!active) return;
    let frame = 0;
    const tick = () => {
      const audio = audioRef.current;
      if (audio) {
        const now = audio.currentTime || 0;
        setPosition(now);
        onProgress?.(Math.min(1, now / total));
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [active, total, onProgress]);

  const toggle = () => {
    const audio = audioRef.current;
    if (!audio) return;
    if (blocked) { setUserPaused(false); void audio.play().then(() => setBlocked(false)).catch(() => {}); return; }
    setUserPaused(value => !value);
  };
  const seek = (event: React.MouseEvent<HTMLDivElement>) => {
    const audio = audioRef.current;
    if (!audio) return;
    const box = event.currentTarget.getBoundingClientRect();
    audio.currentTime = Math.max(0, Math.min(total - 0.05, ((event.clientX - box.left) / box.width) * total));
    setPosition(audio.currentTime);
  };

  const showPause = playing && !blocked;
  return (
    <div className="flex h-full w-full flex-col items-center justify-center pl-4 pr-16 sm:px-5" style={{ background: color }}>
      {active && (
        <audio ref={audioRef} src={src} preload="auto" playsInline
          onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)}
          onEnded={() => { setPlaying(false); onProgress?.(1); onEnded?.(); }}
          onError={() => setFailed(true)} />
      )}
      <Mic size={64} className="mb-8 text-white/25" aria-hidden="true" />

      {/* WhatsApp-style voice bubble */}
      <div {...stopNav} className="relative w-full max-w-[340px] rounded-lg rounded-tl-none bg-white px-3 py-3 text-[#1A1A1A]">
        <span className="absolute -left-2 top-0 h-4 w-4 bg-white [clip-path:polygon(100%_0,0_0,100%_100%)]" aria-hidden="true" />
        <div className="flex items-center gap-3">
          <div className="relative shrink-0">
            <UserAvatar src={authorAvatar} name={authorName} size={48} />
            <span className="absolute -bottom-0.5 -right-1 grid h-5 w-5 place-items-center rounded-full text-white ring-2 ring-white" style={{ background: ECHAT_GREEN }}><Mic size={11} /></span>
          </div>
          <button type="button" onClick={toggle} disabled={!active || failed} aria-label={showPause ? 'Pause voice story' : 'Play voice story'}
            className="grid h-11 w-11 shrink-0 place-items-center rounded-full text-white transition active:scale-90 disabled:opacity-50" style={{ background: ECHAT_GREEN }}>
            {showPause ? <Pause size={20} fill="currentColor" /> : <Play size={20} fill="currentColor" className="ml-0.5" />}
          </button>
          <div className="min-w-0 flex-1">
            <div onClick={seek} role="slider" aria-label="Voice story position" aria-valuemin={0} aria-valuemax={Math.round(total)} aria-valuenow={Math.round(position)} tabIndex={-1}
              className="relative flex h-9 cursor-pointer items-center gap-[2px] overflow-hidden">
              {bars.map((value, index) => (
                <span key={index} className="min-w-0 flex-1 rounded-full" style={{ height: `${Math.round(Math.max(0.12, value) * 100)}%`, background: (index + 0.5) / bars.length <= fraction ? ECHAT_GREEN : '#c3cdc8' }} />
              ))}
              <span className="pointer-events-none absolute top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full shadow" style={{ left: `${fraction * 100}%`, background: ECHAT_GREEN }} />
            </div>
            <div className="mt-0.5 flex justify-between text-[11px] font-semibold tabular-nums text-slate-500">
              <span>{formatSeconds(position)}</span><span>{formatSeconds(total)}</span>
            </div>
          </div>
        </div>
      </div>

      {blocked && active && <button type="button" {...stopNav} onClick={toggle} className="mt-5 rounded-full bg-black/35 px-4 py-2 text-sm font-bold text-white">▶ Tap to play</button>}
      {failed && <p className="mt-5 rounded-full bg-black/35 px-4 py-2 text-sm font-semibold text-white">This voice story could not be played.</p>}
    </div>
  );
};
