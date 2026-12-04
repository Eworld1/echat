import { MicIcon } from './ChatIcons';
import React, { useEffect, useMemo, useState } from 'react';
import { Loader2, Pause, Play, SendHorizontal, Square, Trash2 } from 'lucide-react';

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
        <span key={i} className="min-h-[3px] w-[3px] shrink-0 rounded-full transition-colors" style={{ height: `${Math.round(Math.max(0.14, height) * 100)}%`, backgroundColor: (i + 0.5) / bars.length <= progress ? played : rest }} />
      ))}
    </div>
  );
}

/*
 * One stable player per voice note, kept for the whole visit (not re-made on every render or refresh of
 * the chat). As soon as a chat shows a voice note it is prepared in the background: the recording is read
 * once into memory (a local file the phone can seek instantly), its real length and waveform are measured
 * from the sound itself. Tapping Play works at once, even before that finishes.
 */
interface VoiceEntry {
  audio: HTMLAudioElement;
  /** '' until the recording itself is here (e.g. the chat opened from the phone's saved copy). */
  src: string;
  duration: number;
  bars: number[] | null;
  objectUrl: string;
  listeners: Set<() => void>;
  /** Play was tapped before the sound arrived: start as soon as it does. */
  playWhenReady: boolean;
}
const voices = new Map<string, VoiceEntry>();
const MAX_VOICES = 80;
let running = 0;
const waiting: (() => void)[] = [];
/** At most two notes are prepared at the same time, so a long chat never freezes the phone. */
async function limited<T>(job: () => Promise<T>): Promise<T> {
  if (running >= 2) await new Promise<void>(resolve => waiting.push(resolve));
  running += 1;
  try { return await job(); }
  finally { running -= 1; waiting.shift()?.(); }
}
const notify = (entry: VoiceEntry) => entry.listeners.forEach(listener => listener());

async function measure(blob: Blob, entry: VoiceEntry) {
  const Offline = window.OfflineAudioContext || (window as unknown as { webkitOfflineAudioContext: typeof OfflineAudioContext }).webkitOfflineAudioContext;
  if (!Offline) return;
  const decoded = await new Offline(1, 1, 44100).decodeAudioData(await blob.arrayBuffer());
  if (Number.isFinite(decoded.duration) && decoded.duration > 0) entry.duration = decoded.duration;
  const data = decoded.getChannelData(0);
  const step = Math.max(1, Math.floor(data.length / BARS));
  const peaks = Array.from({ length: BARS }, (_, i) => {
    let max = 0;
    for (let j = i * step; j < Math.min(data.length, (i + 1) * step); j += 16) max = Math.max(max, Math.abs(data[j]));
    return max;
  });
  const top = Math.max(...peaks, 0.01);
  entry.bars = peaks.map(p => Math.max(0.12, p / top));
}

function attachSource(entry: VoiceEntry, src: string) {
  const audio = entry.audio;
  entry.src = src;
  audio.src = src; // playable right away; swapped for the in-memory copy when it is ready
  if (entry.playWhenReady) { entry.playWhenReady = false; startPlaying(audio); }
  void limited(async () => {
    const blob = await (await fetch(src)).blob();
    entry.objectUrl = URL.createObjectURL(blob);
    if (audio.paused && audio.currentTime === 0) { audio.src = entry.objectUrl; audio.load(); }
    await measure(blob, entry).catch(() => { /* keep the placeholder bars */ });
    notify(entry);
  }).catch(() => { /* network: the original address still plays */ });
  notify(entry);
}

function startPlaying(audio: HTMLAudioElement) {
  if (playingNow && playingNow !== audio) playingNow.pause();
  playingNow = audio;
  void audio.play().catch(() => { void audio.play().catch(() => audio.dispatchEvent(new Event('pause'))); });
}

function voiceFor(key: string, src: string, knownSeconds?: number): VoiceEntry {
  let entry = voices.get(key);
  if (entry) { voices.delete(key); voices.set(key, entry); } // most recently used last
  else {
    const audio = new Audio();
    audio.preload = 'auto';
    const created: VoiceEntry = { audio, src: '', duration: knownSeconds || 0, bars: null, objectUrl: '', listeners: new Set(), playWhenReady: false };
    entry = created;
    voices.set(key, created);
    if (voices.size > MAX_VOICES) {
      const [oldKey, old] = voices.entries().next().value as [string, VoiceEntry];
      if (old.audio.paused) { old.audio.removeAttribute('src'); old.audio.load(); if (old.objectUrl) URL.revokeObjectURL(old.objectUrl); voices.delete(oldKey); }
    }
    // The length straight from the file when the browser knows it (Chrome recordings: measure() does it).
    audio.addEventListener('loadedmetadata', () => { if (!created.duration && Number.isFinite(audio.duration) && audio.duration > 0) { created.duration = audio.duration; notify(created); } });
  }
  if (src && !entry.src) attachSource(entry, src);
  return entry;
}

/** Play / pause, position, length and "loading" for one voice note. */
function usePlayer(key: string, src: string, knownSeconds?: number) {
  const entry = useMemo(() => voiceFor(key, src, knownSeconds), [key, src, knownSeconds]);
  const audio = entry.audio;
  const [, redraw] = useState(0);
  const [loading, setLoading] = useState(false);
  const [position, setPosition] = useState(() => (audio.paused ? 0 : audio.currentTime));
  const [playing, setPlaying] = useState(() => !audio.paused);

  useEffect(() => {
    const update = () => redraw(value => value + 1);
    const onTime = () => setPosition(audio.currentTime);
    const onPlaying = () => { setPlaying(true); setLoading(false); };
    const onPause = () => { setPlaying(false); setLoading(false); };
    const onWaiting = () => { if (!audio.paused) setLoading(true); };
    const onEnd = () => { setPlaying(false); setLoading(false); setPosition(0); try { audio.currentTime = 0; } catch { /* not seekable yet */ } };
    const onError = () => { setPlaying(false); setLoading(false); };
    entry.listeners.add(update);
    audio.addEventListener('timeupdate', onTime);
    audio.addEventListener('playing', onPlaying);
    audio.addEventListener('pause', onPause);
    audio.addEventListener('waiting', onWaiting);
    audio.addEventListener('ended', onEnd);
    audio.addEventListener('error', onError);
    return () => {
      entry.listeners.delete(update);
      audio.removeEventListener('timeupdate', onTime);
      audio.removeEventListener('playing', onPlaying);
      audio.removeEventListener('pause', onPause);
      audio.removeEventListener('waiting', onWaiting);
      audio.removeEventListener('ended', onEnd);
      audio.removeEventListener('error', onError);
      if (!entry.listeners.size && !audio.paused) audio.pause(); // left the chat
    };
  }, [entry, audio]);

  const duration = entry.duration || (Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : 0) || knownSeconds || 0;
  const toggle = () => {
    if (!audio.paused) { audio.pause(); return; }
    if (!entry.src) { entry.playWhenReady = true; setLoading(true); return; } // sound still on its way
    if (audio.readyState < 3) setLoading(true); // spinner only while the sound is really loading
    startPlaying(audio);
  };
  const seek = (fraction: number) => {
    if (!duration) return;
    try { audio.currentTime = fraction * duration; setPosition(audio.currentTime); } catch { /* not seekable yet */ }
  };
  return { playing, loading: loading || (entry.playWhenReady && !entry.src), waiting: !entry.src, position, duration, toggle, seek, bars: entry.bars, progress: duration > 0 ? Math.min(1, position / duration) : 0 };
}

/** Bars for the recording preview (before sending). */
function useBars(key: string, source: Blob): number[] {
  const [bars, setBars] = useState<number[]>(() => placeholderBars(key));
  useEffect(() => {
    let alive = true;
    void waveformOf(source).then(result => { if (alive) setBars(result); }).catch(() => { /* keep the placeholder */ });
    return () => { alive = false; };
  }, [key, source]);
  return bars;
}

/** The voice note inside a chat. Mine: light green bubble; theirs: light grey. */
export const VoiceNoteBubble: React.FC<{ src: string; messageId?: string; isMine: boolean; quote?: React.ReactNode; tail?: boolean; meta?: React.ReactNode }> = ({ src, messageId, isMine, quote, tail = false, meta }) => {
  const key = useMemo(() => messageId || `${src.length}:${src.slice(-64)}`, [messageId, src]);
  const player = usePlayer(key, src);
  const bars = useMemo(() => player.bars || placeholderBars(key), [player.bars, key]);
  const shown = player.playing || player.position > 0 ? player.position : player.duration;
  return (
    <div className={`relative w-[260px] max-w-full rounded-lg px-2 pb-1.5 pt-1.5 shadow-[0_1px_0.5px_rgba(11,20,26,0.13)] ${isMine ? 'bg-[#D9FDD3]' : 'bg-white'} ${tail ? (isMine ? 'rounded-tr-none' : 'rounded-tl-none') : ''}`}>
      {quote}
      <div className="flex items-center gap-2" aria-label="Voice message">
        <button type="button" onClick={player.toggle} aria-busy={player.loading} aria-label={player.playing ? 'Pause voice message' : 'Play voice message'} className="grid h-9 w-9 shrink-0 place-items-center rounded-full text-[#54656F] hover:bg-black/5">
          {player.loading ? <Loader2 size={22} className="animate-spin" /> : player.playing ? <Pause size={24} fill="currentColor" /> : <Play size={24} fill="currentColor" className="ml-0.5" />}
        </button>
        <Waveform bars={bars} progress={player.progress} played={isMine ? '#0B5C3F' : '#00A884'} rest={isMine ? '#9CC5A8' : '#B5BDC2'} onSeek={player.seek} />
        <MicIcon size={16} className={`shrink-0 ${player.playing ? 'text-[#0B5C3F]' : 'text-[#8696A0]'}`} />
      </div>
      <div className="mt-0.5 flex items-center justify-between pl-11">
        <span className="text-[11px] tabular-nums text-[#667781]">{player.waiting && !shown ? 'Loading…' : fmtVoice(shown)}</span>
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
  const player = usePlayer(url, url, seconds);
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
