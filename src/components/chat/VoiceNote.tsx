import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Loader2, Pause, Play, SendHorizontal, Square, Trash2, Volume2 } from 'lucide-react';

/**
 * Voice notes, WhatsApp style: a slim chat bubble with Play, a waveform that fills green while it
 * plays (tap the waveform to jump), and the length on the right. Recording shows a bar with
 * delete, a red dot + timer and a live waveform; stopping shows a preview to listen before sending.
 * Same size on phone and computer.
 */

const BARS = 30;
export const fmtVoice = (seconds: number) => {
  const s = Math.max(0, Math.round(Number.isFinite(seconds) ? seconds : 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

/** Gentle placeholder shape (same for the same note) while the real waveform is read. */
function placeholderBars(seed: string, bars = BARS): number[] {
  let h = 0;
  for (let i = 0; i < Math.min(seed.length, 400); i += 7) h = (h * 31 + seed.charCodeAt(i)) >>> 0;
  return Array.from({ length: bars }, (_, i) => 0.25 + 0.55 * Math.abs(Math.sin((h % 97) + i * 1.3)));
}

/** Bar heights (0..1) from the recording itself. Never opens the speaker or the microphone. */
export async function waveformOf(source: Blob | string, bars = BARS): Promise<number[]> {
  const blob = typeof source === 'string' ? await (await fetch(source)).blob() : source;
  const Offline = window.OfflineAudioContext || (window as unknown as { webkitOfflineAudioContext: typeof OfflineAudioContext }).webkitOfflineAudioContext;
  const audio = await new Offline(1, 1, 44100).decodeAudioData(await blob.arrayBuffer());
  const data = audio.getChannelData(0);
  const step = Math.max(1, Math.floor(data.length / bars));
  const peaks = Array.from({ length: bars }, (_, i) => {
    let max = 0;
    for (let j = i * step; j < Math.min(data.length, (i + 1) * step); j += 16) max = Math.max(max, Math.abs(data[j]));
    return max;
  });
  const top = Math.max(...peaks, 0.01);
  return peaks.map(p => Math.max(0.12, p / top));
}

const waveformCache = new Map<string, number[]>();

/** Only one voice note plays at a time (like WhatsApp). */
let playingNow: HTMLAudioElement | null = null;

function Waveform({ bars, progress, played, rest, onSeek }: { bars: number[]; progress: number; played: string; rest: string; onSeek?: (fraction: number) => void }) {
  const seek = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!onSeek) return;
    const box = event.currentTarget.getBoundingClientRect();
    onSeek(Math.min(1, Math.max(0, (event.clientX - box.left) / box.width)));
  };
  return (
    <div onPointerDown={seek} className={`flex h-7 min-w-0 flex-1 items-center justify-between gap-[2px] overflow-hidden ${onSeek ? 'cursor-pointer' : ''}`} aria-hidden="true">
      {bars.map((height, i) => (
        <span key={i} className="min-w-[1.5px] max-w-[3px] flex-1 rounded-full transition-colors" style={{ height: `${Math.round(height * 100)}%`, backgroundColor: (i + 0.5) / bars.length <= progress ? played : rest }} />
      ))}
    </div>
  );
}

/** A player for one recording: play / pause, position, length (works around webm files with no length). */
function usePlayer(src: string, knownSeconds?: number) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const [position, setPosition] = useState(0);
  const [duration, setDuration] = useState(knownSeconds || 0);

  useEffect(() => {
    const audio = new Audio();
    audio.preload = 'metadata';
    audio.src = src;
    audioRef.current = audio;
    const fixLength = () => {
      if (Number.isFinite(audio.duration) && audio.duration > 0) { setDuration(audio.duration); return; }
      // Chrome's recordings have no length until the end is read: jump far, read it, come back.
      const back = () => { audio.removeEventListener('timeupdate', back); if (Number.isFinite(audio.duration)) setDuration(audio.duration); audio.currentTime = 0; };
      audio.addEventListener('timeupdate', back);
      audio.currentTime = 1e7;
    };
    const onTime = () => { if (!audio.paused || audio.currentTime < 1e6) setPosition(Math.min(audio.currentTime, Number.isFinite(audio.duration) ? audio.duration : audio.currentTime)); };
    const onPlay = () => setPlaying(true);
    const onPause = () => setPlaying(false);
    const onEnd = () => { setPlaying(false); setPosition(0); audio.currentTime = 0; };
    audio.addEventListener('loadedmetadata', fixLength);
    audio.addEventListener('timeupdate', onTime);
    audio.addEventListener('play', onPlay);
    audio.addEventListener('pause', onPause);
    audio.addEventListener('ended', onEnd);
    return () => {
      audio.pause();
      if (playingNow === audio) playingNow = null;
      audio.removeEventListener('loadedmetadata', fixLength);
      audio.removeEventListener('timeupdate', onTime);
      audio.removeEventListener('play', onPlay);
      audio.removeEventListener('pause', onPause);
      audio.removeEventListener('ended', onEnd);
      audio.src = '';
    };
  }, [src]);

  const toggle = () => {
    const audio = audioRef.current;
    if (!audio) return;
    if (audio.paused) {
      if (playingNow && playingNow !== audio) playingNow.pause();
      playingNow = audio;
      void audio.play().catch(() => setPlaying(false));
    } else audio.pause();
  };
  const seek = (fraction: number) => {
    const audio = audioRef.current;
    if (!audio || !duration) return;
    audio.currentTime = fraction * duration;
    setPosition(audio.currentTime);
  };
  return { playing, position, duration, toggle, seek, progress: duration > 0 ? Math.min(1, position / duration) : 0 };
}

function useBars(key: string, source: Blob | string): number[] {
  const [bars, setBars] = useState<number[]>(() => waveformCache.get(key) || placeholderBars(key));
  useEffect(() => {
    const cached = waveformCache.get(key);
    if (cached) { setBars(cached); return; }
    let alive = true;
    void waveformOf(source).then(result => { waveformCache.set(key, result); if (alive) setBars(result); }).catch(() => { /* keep the placeholder */ });
    return () => { alive = false; };
  }, [key, source]);
  return bars;
}

/** The voice note inside a chat. Mine: light green bubble; theirs: light grey. */
export const VoiceNoteBubble: React.FC<{ src: string; isMine: boolean; quote?: React.ReactNode; tail?: boolean; meta?: React.ReactNode }> = ({ src, isMine, quote, tail = false, meta }) => {
  const key = useMemo(() => `${src.length}:${src.slice(-64)}`, [src]);
  const bars = useBars(key, src);
  const player = usePlayer(src);
  const shown = player.playing || player.position > 0 ? player.position : player.duration;
  return (
    <div className={`relative w-[260px] max-w-full rounded-lg px-2 pb-1.5 pt-1.5 shadow-[0_1px_0.5px_rgba(11,20,26,0.13)] ${isMine ? 'bg-[#D9FDD3]' : 'bg-white'} ${tail ? (isMine ? 'rounded-tr-none' : 'rounded-tl-none') : ''}`}>
      {quote}
      <div className="flex items-center gap-2" aria-label="Voice message">
        <button type="button" onClick={player.toggle} aria-label={player.playing ? 'Pause voice message' : 'Play voice message'} className="grid h-9 w-9 shrink-0 place-items-center rounded-full text-[#54656F] hover:bg-black/5">
          {player.playing ? <Pause size={24} fill="currentColor" /> : <Play size={24} fill="currentColor" className="ml-0.5" />}
        </button>
        <Waveform bars={bars} progress={player.progress} played={isMine ? '#0B5C3F' : '#00A884'} rest={isMine ? '#9CC5A8' : '#B5BDC2'} onSeek={player.seek} />
        <Volume2 size={14} aria-hidden="true" className={`shrink-0 ${player.playing ? 'text-[#0B5C3F]' : 'text-[#8696A0]'}`} />
      </div>
      <div className="mt-0.5 flex items-center justify-between pl-11">
        <span className="text-[11px] tabular-nums text-[#667781]">{fmtVoice(shown)}</span>
        {meta}
      </div>
    </div>
  );
};

/** While recording: delete, red dot + timer, live waveform from the microphone, stop and send. */
export const VoiceRecordingBar: React.FC<{ seconds: number; stream: MediaStream | null; onCancel: () => void; onStop: () => void; onSend: () => void }> = ({ seconds, stream, onCancel, onStop, onSend }) => {
  const [levels, setLevels] = useState<number[]>(() => Array.from({ length: BARS }, () => 0.1));
  useEffect(() => {
    if (!stream) return;
    const Context = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const context = new Context();
    const analyser = context.createAnalyser();
    analyser.fftSize = 512;
    context.createMediaStreamSource(stream).connect(analyser);
    const data = new Uint8Array(analyser.fftSize);
    const timer = window.setInterval(() => {
      analyser.getByteTimeDomainData(data);
      let sum = 0;
      for (const value of data) sum += ((value - 128) / 128) ** 2;
      const level = Math.min(1, Math.max(0.1, Math.sqrt(sum / data.length) * 4));
      setLevels(current => [...current.slice(1), level]);
    }, 90);
    return () => { window.clearInterval(timer); void context.close().catch(() => {}); };
  }, [stream]);

  return (
    <div className="flex w-full min-w-0 items-center gap-1.5" aria-label="Recording a voice message">
      <button type="button" onClick={onCancel} aria-label="Delete recording" className="grid h-10 w-10 shrink-0 place-items-center rounded-full text-[#54656F] hover:bg-red-50 hover:text-[#C62828]"><Trash2 size={21} /></button>
      <div className="flex h-10 min-w-0 flex-1 items-center gap-2 rounded-full bg-[#F0F2F5] px-3">
        <span className="h-2.5 w-2.5 shrink-0 animate-pulse rounded-full bg-[#E53935]" aria-hidden="true" />
        <span role="timer" className="w-9 shrink-0 text-sm tabular-nums text-[#1A1A1A]">{fmtVoice(seconds)}</span>
        <Waveform bars={levels} progress={0} played="#54656F" rest="#54656F" />
      </div>
      <button type="button" onClick={onStop} aria-label="Stop recording and listen" className="grid h-10 w-10 shrink-0 place-items-center rounded-full text-[#C62828] hover:bg-red-50"><Square size={18} fill="currentColor" /></button>
      <button type="button" onClick={onSend} aria-label="Send voice message" className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-[#0B5C3F] text-white hover:bg-[#094A33]"><SendHorizontal size={19} /></button>
    </div>
  );
};

/** After stopping: listen first, then Send, or Delete and record again. Nothing is sent by itself. */
export const VoiceNotePreview: React.FC<{ blob: Blob; seconds: number; sending: boolean; onSend: () => void; onDelete: () => void }> = ({ blob, seconds, sending, onSend, onDelete }) => {
  const [url] = useState(() => URL.createObjectURL(blob));
  useEffect(() => () => URL.revokeObjectURL(url), [url]);
  const bars = useBars(url, blob);
  const player = usePlayer(url, seconds);
  const shown = player.playing || player.position > 0 ? player.position : player.duration;
  return (
    <div className="flex w-full min-w-0 items-center gap-1.5" aria-label="Voice message preview">
      <button type="button" onClick={onDelete} disabled={sending} aria-label="Delete voice message" className="grid h-10 w-10 shrink-0 place-items-center rounded-full text-[#54656F] hover:bg-red-50 hover:text-[#C62828] disabled:opacity-50"><Trash2 size={21} /></button>
      <div className="flex h-10 min-w-0 flex-1 items-center gap-2 rounded-full bg-[#F0F2F5] pl-1 pr-3">
        <button type="button" onClick={player.toggle} aria-label={player.playing ? 'Pause' : 'Play'} className="grid h-8 w-8 shrink-0 place-items-center rounded-full text-[#54656F] hover:bg-black/5">
          {player.playing ? <Pause size={19} fill="currentColor" /> : <Play size={19} fill="currentColor" className="ml-0.5" />}
        </button>
        <Waveform bars={bars} progress={player.progress} played="#0B5C3F" rest="#AEB6BB" onSeek={player.seek} />
        <span className="w-9 shrink-0 text-right text-xs tabular-nums text-[#54656F]">{fmtVoice(shown)}</span>
      </div>
      <button type="button" onClick={onSend} disabled={sending} aria-label="Send voice message" className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-[#0B5C3F] text-white hover:bg-[#094A33] disabled:opacity-60">{sending ? <Loader2 size={18} className="animate-spin" /> : <SendHorizontal size={19} />}</button>
    </div>
  );
};
