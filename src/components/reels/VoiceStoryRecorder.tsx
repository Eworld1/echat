import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Check, Loader2, Mic, Pause, Play, Send, Trash2, X } from 'lucide-react';
import {
  DEFAULT_VOICE_COLOR, ECHAT_GREEN, VOICE_COLORS, VOICE_MAX_SECONDS, VOICE_MIN_SECONDS, canRecordVoice, compressWaveform,
  extensionForMime, formatSeconds, pickRecorderMime
} from './voiceStory';
import { friendlyError } from '../../services/friendlyError';

export interface VoiceRecording { file: File; duration: number; backgroundColor: string; waveform: number[] }

type Phase = 'idle' | 'starting' | 'recording' | 'recorded';

/**
 * WhatsApp-style voice status recorder: hold the big mic to record (max 60 s), release to stop.
 * Live timer + waveform, then listen back, Delete to re-record, pick a background colour, Send.
 * MediaRecorder on Android, iPhone (Safari 14.5+) and desktop browsers. Space bar works on PC.
 */
export const VoiceStoryRecorder: React.FC<{ onCancel: () => void; onSend: (recording: VoiceRecording) => Promise<void> }> = ({ onCancel, onSend }) => {
  const [phase, setPhase] = useState<Phase>('idle');
  const [elapsed, setElapsed] = useState(0);
  const [bars, setBars] = useState<number[]>([]);
  const [recording, setRecording] = useState<{ file: File; url: string; duration: number; waveform: number[] } | null>(null);
  const [color, setColor] = useState<string>(DEFAULT_VOICE_COLOR);
  const [error, setError] = useState('');
  const [hint, setHint] = useState('');
  const [sending, setSending] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [playProgress, setPlayProgress] = useState(0);

  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const contextRef = useRef<AudioContext | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const samplesRef = useRef<number[]>([]);
  const startedAtRef = useRef(0);
  const frameRef = useRef(0);
  const holdingRef = useRef(false);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const supported = canRecordVoice();

  const releaseDevices = useCallback(() => {
    cancelAnimationFrame(frameRef.current);
    streamRef.current?.getTracks().forEach(track => track.stop());
    streamRef.current = null;
    void contextRef.current?.close().catch(() => {});
    contextRef.current = null;
  }, []);

  const stop = useCallback(() => {
    holdingRef.current = false;
    const recorder = recorderRef.current;
    if (recorder && recorder.state !== 'inactive') recorder.stop();
  }, []);

  const start = async () => {
    if (phase === 'recording' || phase === 'starting' || sending) return;
    setError(''); setHint('');
    if (!supported) { setError('This browser cannot record audio. Update your browser or use Chrome / Safari.'); return; }
    holdingRef.current = true;
    setPhase('starting');
    // iPhone: the AudioContext must be created inside the tap, before any await.
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const context = AudioCtx ? new AudioCtx() : null;
    contextRef.current = context;
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    } catch (err) {
      releaseDevices();
      setPhase('idle');
      const name = err instanceof DOMException ? err.name : '';
      setError(name === 'NotAllowedError' || name === 'SecurityError'
        ? 'Microphone blocked. Allow the microphone for eChat in your browser settings, then try again.'
        : name === 'NotFoundError' ? 'No microphone found on this device.' : 'Could not start the microphone. Please try again.');
      return;
    }
    streamRef.current = stream;
    // Permission popup: the finger may already be up. First time, ask them to hold again.
    if (!holdingRef.current) { releaseDevices(); setPhase('idle'); setHint('Microphone ready. Hold the mic button to record.'); return; }

    const mime = pickRecorderMime();
    let recorder: MediaRecorder;
    try { recorder = mime ? new MediaRecorder(stream, { mimeType: mime, audioBitsPerSecond: 48000 }) : new MediaRecorder(stream); }
    catch { recorder = new MediaRecorder(stream); }
    recorderRef.current = recorder;
    chunksRef.current = [];
    samplesRef.current = [];
    recorder.ondataavailable = event => { if (event.data.size > 0) chunksRef.current.push(event.data); };
    recorder.onstop = () => {
      const duration = Math.min(VOICE_MAX_SECONDS, (performance.now() - startedAtRef.current) / 1000);
      const type = recorder.mimeType || mime || 'audio/webm';
      const blob = new Blob(chunksRef.current, { type: type.split(';')[0] });
      releaseDevices();
      if (duration < VOICE_MIN_SECONDS || blob.size === 0) { setPhase('idle'); setElapsed(0); setBars([]); setHint('Too short. Hold the mic button while you talk.'); return; }
      const file = new File([blob], `voice-story.${extensionForMime(type)}`, { type: blob.type });
      setRecording({ file, url: URL.createObjectURL(blob), duration: Math.round(duration * 10) / 10, waveform: compressWaveform(samplesRef.current) });
      setPhase('recorded');
    };

    // Live loudness → waveform bars.
    let analyser: AnalyserNode | null = null;
    if (context) {
      try {
        void context.resume();
        analyser = context.createAnalyser();
        analyser.fftSize = 512;
        context.createMediaStreamSource(stream).connect(analyser);
      } catch { analyser = null; }
    }
    const data = new Uint8Array(analyser?.fftSize || 512);
    let lastSample = 0;
    const tick = (now: number) => {
      const seconds = (now - startedAtRef.current) / 1000;
      setElapsed(seconds);
      if (now - lastSample > 80) {
        lastSample = now;
        let level = 0.15 + Math.random() * 0.2; // no analyser (rare): gentle fake movement
        if (analyser) {
          analyser.getByteTimeDomainData(data);
          let sum = 0;
          for (const value of data) sum += ((value - 128) / 128) ** 2;
          level = Math.min(1, Math.sqrt(sum / data.length) * 4);
        }
        samplesRef.current.push(level);
        setBars(current => [...current.slice(-39), Math.max(0.08, level)]);
      }
      if (seconds >= VOICE_MAX_SECONDS) { stop(); return; }
      frameRef.current = requestAnimationFrame(tick);
    };

    recorder.start(250);
    startedAtRef.current = performance.now();
    setElapsed(0);
    setBars([]);
    setPhase('recording');
    if (navigator.vibrate) navigator.vibrate(30);
    frameRef.current = requestAnimationFrame(tick);
  };

  const discard = () => {
    audioRef.current?.pause();
    if (recording) URL.revokeObjectURL(recording.url);
    setRecording(null); setPlaying(false); setPlayProgress(0); setElapsed(0); setBars([]); setPhase('idle'); setError('');
  };

  // Free the mic and the preview when leaving.
  useEffect(() => () => {
    holdingRef.current = false;
    const recorder = recorderRef.current;
    if (recorder && recorder.state !== 'inactive') { recorder.onstop = null; recorder.stop(); }
    releaseDevices();
    audioRef.current?.pause();
  }, [releaseDevices]);
  useEffect(() => () => { if (recording) URL.revokeObjectURL(recording.url); }, [recording]);

  // PC: hold the space bar.
  useEffect(() => {
    const down = (event: KeyboardEvent) => { if (event.code === 'Space' && !event.repeat && phase === 'idle' && !(event.target instanceof HTMLInputElement)) { event.preventDefault(); void start(); } };
    const up = (event: KeyboardEvent) => { if (event.code === 'Space') { event.preventDefault(); if (holdingRef.current) stop(); } };
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    return () => { window.removeEventListener('keydown', down); window.removeEventListener('keyup', up); };
  });

  const togglePlay = () => {
    if (!recording) return;
    if (!audioRef.current) {
      const audio = new Audio(recording.url);
      audio.ontimeupdate = () => setPlayProgress(Math.min(1, audio.currentTime / (recording.duration || 1)));
      audio.onended = () => { setPlaying(false); setPlayProgress(0); };
      audioRef.current = audio;
    }
    if (playing) { audioRef.current.pause(); setPlaying(false); }
    else { void audioRef.current.play().then(() => setPlaying(true)).catch(() => setError('Could not play the recording.')); }
  };
  useEffect(() => { audioRef.current?.pause(); audioRef.current = null; setPlaying(false); setPlayProgress(0); }, [recording]);

  const send = async () => {
    if (!recording || sending) return;
    audioRef.current?.pause(); setPlaying(false);
    setSending(true); setError('');
    try { await onSend({ file: recording.file, duration: recording.duration, backgroundColor: color, waveform: recording.waveform }); }
    catch (err) { setError(friendlyError(err, 'Could not send. Please try again.')); }
    finally { setSending(false); }
  };

  const recordingNow = phase === 'recording';
  const shownBars = phase === 'recorded' ? recording?.waveform || [] : bars;

  return (
    <div className="flex min-h-0 flex-1 flex-col transition-colors duration-300" style={{ background: color }}>
      <div className="flex flex-1 flex-col items-center justify-center gap-6 px-6 text-center">
        <p className="text-sm font-semibold text-white/85">
          {phase === 'recorded' ? 'Listen, then send or delete' : recordingNow ? 'Recording… release to stop' : phase === 'starting' ? 'Starting microphone…' : `Hold the mic to record (max ${VOICE_MAX_SECONDS} s)`}
        </p>

        {/* timer + waveform */}
        <div className="w-full max-w-sm">
          <p className="text-5xl font-extrabold tabular-nums text-white" aria-live="polite">
            {formatSeconds(phase === 'recorded' ? recording?.duration || 0 : elapsed)}
            <span className="ml-2 align-middle text-base font-semibold text-white/60">/ {formatSeconds(VOICE_MAX_SECONDS)}</span>
          </p>
          <div className="mt-4 flex h-16 items-center justify-center gap-[3px]" aria-hidden="true">
            {(shownBars.length ? shownBars : Array.from({ length: 40 }, () => 0.08)).map((value, index, list) => (
              <span key={index} className="w-[4px] rounded-full transition-[height] duration-75"
                style={{ height: `${Math.round(value * 100)}%`, background: phase === 'recorded' && index / list.length > playProgress ? 'rgba(255,255,255,.45)' : '#fff' }} />
            ))}
          </div>
          {recordingNow && <div className="mt-3 h-1 overflow-hidden rounded-full bg-white/25"><div className="h-full rounded-full bg-white" style={{ width: `${(elapsed / VOICE_MAX_SECONDS) * 100}%` }} /></div>}
        </div>

        {phase !== 'recorded' ? (
          <button type="button" aria-label={recordingNow ? 'Release to stop recording' : 'Hold to record'}
            onPointerDown={event => { event.preventDefault(); (event.currentTarget as HTMLElement).setPointerCapture?.(event.pointerId); void start(); }}
            onPointerUp={() => { holdingRef.current = false; stop(); }}
            onPointerCancel={() => { holdingRef.current = false; stop(); }}
            onContextMenu={event => event.preventDefault()}
            className={`relative grid h-28 w-28 touch-none select-none place-items-center rounded-full bg-white transition-transform ${recordingNow ? 'scale-110' : 'active:scale-105'}`}
            style={{ color: recordingNow ? '#dc2626' : ECHAT_GREEN, WebkitTouchCallout: 'none', WebkitUserSelect: 'none' }}>
            {recordingNow && <span className="absolute -inset-2 rounded-full border-4 border-white/50" />}
            {phase === 'starting' ? <Loader2 size={44} className="animate-spin" /> : <Mic size={48} strokeWidth={2.4} />}
          </button>
        ) : (
          <div className="flex items-center gap-4">
            <button type="button" onClick={discard} disabled={sending} aria-label="Delete and record again" className="flex flex-col items-center gap-1 text-xs font-bold text-white disabled:opacity-50">
              <span className="grid h-14 w-14 place-items-center rounded-full bg-black/25"><Trash2 size={22} /></span>Delete
            </button>
            <button type="button" onClick={togglePlay} disabled={sending} aria-label={playing ? 'Pause' : 'Play recording'} className="grid h-24 w-24 place-items-center rounded-full bg-white disabled:opacity-50" style={{ color: ECHAT_GREEN }}>
              {playing ? <Pause size={40} fill="currentColor" /> : <Play size={40} fill="currentColor" className="ml-1" />}
            </button>
            <span className="w-14" aria-hidden="true" />
          </div>
        )}

        {hint && <p className="rounded-full bg-black/25 px-4 py-2 text-sm font-semibold text-white">{hint}</p>}
        {error && <p role="alert" className="max-w-sm rounded-xl bg-black/35 px-4 py-2 text-sm font-semibold text-white">{error}</p>}

        {/* background colour */}
        <div className="flex items-center gap-3" role="radiogroup" aria-label="Background colour">
          {VOICE_COLORS.map(option => (
            <button key={option.id} type="button" role="radio" aria-checked={color === option.value} aria-label={option.label} onClick={() => setColor(option.value)}
              className="grid h-10 w-10 place-items-center rounded-full ring-2 ring-white/70 transition active:scale-90" style={{ background: option.value, boxShadow: color === option.value ? '0 0 0 3px rgba(255,255,255,.9)' : undefined }}>
              {color === option.value && <Check size={18} className="text-white" />}
            </button>
          ))}
        </div>
      </div>

      {/* Cancel / Send */}
      <div className="flex items-center gap-3 border-t border-white/15 bg-black/20 px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
        <button type="button" onClick={onCancel} disabled={sending} className="flex min-h-12 flex-1 items-center justify-center gap-2 rounded-full bg-white/15 text-sm font-bold text-white disabled:opacity-50"><X size={18} />Cancel</button>
        <button type="button" onClick={() => void send()} disabled={phase !== 'recorded' || sending}
          className="flex min-h-12 flex-1 items-center justify-center gap-2 rounded-full bg-white text-sm font-extrabold disabled:opacity-50" style={{ color: ECHAT_GREEN }}>
          {sending ? <><Loader2 size={18} className="animate-spin" />Sending…</> : <><Send size={18} />Send</>}
        </button>
      </div>
    </div>
  );
};
