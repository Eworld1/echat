/**
 * Trim the start and end of a video before sending. The cut is made on the phone (the parts cut away are
 * never uploaded): the chosen part plays once while it is recorded again, so trimming takes about as
 * long as the part kept. Browsers that can't do this (iPhone Safari) say so, and the full video is sent.
 */
import { friendlyError } from '../../../services/friendlyError';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Pause, Play, X } from 'lucide-react';
import { durationLabel } from '../../../services/mediaSend';
import { recordingType } from './ChatCamera';
import { useBackButton } from '../../../hooks/useBackButton';

type CaptureVideo = HTMLVideoElement & { captureStream?: () => MediaStream; mozCaptureStream?: () => MediaStream };
export const canTrimVideos = () => typeof document !== 'undefined' && typeof MediaRecorder !== 'undefined' && Boolean(recordingType())
  && ('captureStream' in HTMLMediaElement.prototype || 'mozCaptureStream' in HTMLMediaElement.prototype);

/** Record [start, end] seconds of this video into a new file. onProgress: 0-100. */
export async function trimVideo(file: File, start: number, end: number, onProgress: (percent: number) => void, signal: AbortSignal): Promise<File> {
  const type = recordingType();
  if (!type) throw new Error('Trimming is not available in this browser.');
  const url = URL.createObjectURL(file);
  const video = document.createElement('video') as CaptureVideo;
  video.src = url;
  video.playsInline = true;
  video.preload = 'auto';
  let audio: AudioContext | null = null;
  try {
    await new Promise<void>((resolve, reject) => { video.onloadedmetadata = () => resolve(); video.onerror = () => reject(new Error('This video could not be opened.')); });
    // Sound goes into the recording through Web Audio, not out of the speaker.
    let audioTracks: MediaStreamTrack[] = [];
    try {
      audio = new AudioContext();
      const source = audio.createMediaElementSource(video);
      const destination = audio.createMediaStreamDestination();
      source.connect(destination);
      audioTracks = destination.stream.getAudioTracks();
    } catch { video.muted = true; }
    video.currentTime = start;
    await new Promise<void>(resolve => { video.onseeked = () => resolve(); });
    const captured = (video.captureStream || video.mozCaptureStream)?.call(video);
    if (!captured) throw new Error('Trimming is not available in this browser.');
    const stream = new MediaStream([...captured.getVideoTracks(), ...audioTracks]);
    const recorder = new MediaRecorder(stream, { mimeType: type, videoBitsPerSecond: 2_500_000 });
    const chunks: Blob[] = [];
    recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
    const stopped = new Promise<void>(resolve => { recorder.onstop = () => resolve(); });
    recorder.start(500);
    await video.play();
    await new Promise<void>((resolve, reject) => {
      const tick = () => {
        if (signal.aborted) { reject(new DOMException('cancelled', 'AbortError')); return; }
        onProgress(Math.min(99, Math.round(((video.currentTime - start) / Math.max(0.1, end - start)) * 100)));
        if (video.currentTime >= end || video.ended) resolve(); else window.setTimeout(tick, 100);
      };
      tick();
    });
    video.pause();
    recorder.stop();
    await stopped;
    const kind = (recorder.mimeType || type).split(';')[0];
    const base = file.name.replace(/\.[^.]+$/, '') || 'video';
    onProgress(100);
    return new File([new Blob(chunks, { type: kind })], `${base}-trimmed.${kind.includes('mp4') ? 'mp4' : 'webm'}`, { type: kind });
  } finally {
    video.pause();
    video.removeAttribute('src');
    video.load();
    URL.revokeObjectURL(url);
    void audio?.close().catch(() => undefined);
  }
}

export const VideoTrimmer: React.FC<{ file: File; duration?: number; onDone: (file: File, duration: number) => void; onCancel: () => void }> = ({ file, duration: known, onDone, onCancel }) => {
  useBackButton(true, onCancel);
  const url = useMemo(() => URL.createObjectURL(file), [file]);
  useEffect(() => () => URL.revokeObjectURL(url), [url]);
  const videoRef = useRef<HTMLVideoElement>(null);
  const [duration, setDuration] = useState(known || 0);
  const [start, setStart] = useState(0);
  const [end, setEnd] = useState(known || 0);
  const [playing, setPlaying] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState('');
  const abortRef = useRef<AbortController | null>(null);
  const supported = canTrimVideos();
  useEffect(() => () => abortRef.current?.abort(), []);

  // The preview plays only the chosen part, again and again.
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    const onTime = () => { if (video.currentTime >= end) { video.currentTime = start; if (!playing) video.pause(); } if (video.currentTime < start - 0.2) video.currentTime = start; };
    video.addEventListener('timeupdate', onTime);
    return () => video.removeEventListener('timeupdate', onTime);
  }, [start, end, playing]);

  const togglePlay = () => {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) { if (video.currentTime < start || video.currentTime >= end) video.currentTime = start; void video.play(); setPlaying(true); }
    else { video.pause(); setPlaying(false); }
  };
  const run = async () => {
    if (start <= 0.05 && end >= duration - 0.05) { onDone(file, duration); return; }
    const controller = new AbortController();
    abortRef.current = controller;
    setError(''); setProgress(0);
    videoRef.current?.pause(); setPlaying(false);
    try { const out = await trimVideo(file, start, end, setProgress, controller.signal); onDone(out, end - start); }
    catch (err) { if ((err as { name?: string })?.name !== 'AbortError') setError(friendlyError(err, 'Could not trim this video.')); setProgress(null); }
  };

  return <div role="dialog" aria-modal="true" aria-label="Trim video" data-testid="video-trimmer" className="fixed inset-0 z-[130] flex flex-col bg-[#111] text-white">
    <div className="flex items-center justify-between px-2 pt-[calc(env(safe-area-inset-top)+0.25rem)] pb-1">
      <button type="button" onClick={() => { abortRef.current?.abort(); onCancel(); }} aria-label="Cancel trimming" className="grid h-11 w-11 place-items-center rounded-full hover:bg-white/10"><X size={24} /></button>
      <span className="text-[15px] font-semibold">Trim video</span>
      <button type="button" onClick={() => void run()} disabled={!supported || !duration || progress !== null || end - start < 0.5} aria-label="Done trimming" data-testid="trim-done" className="grid h-11 w-11 place-items-center rounded-full bg-[#0B5C3F] hover:bg-[#094A33] disabled:opacity-50"><Check size={22} /></button>
    </div>
    <div className="relative flex min-h-0 flex-1 items-center justify-center p-3">
      <video ref={videoRef} src={url} playsInline preload="metadata" onLoadedMetadata={event => { const d = event.currentTarget.duration; if (Number.isFinite(d) && d > 0) { setDuration(d); setEnd(current => (current > 0 && current <= d ? current : d)); } }} onClick={togglePlay} className="max-h-full max-w-full rounded-md bg-black" />
      {progress === null && <button type="button" onClick={togglePlay} aria-label={playing ? 'Pause' : 'Play'} className="absolute grid h-14 w-14 place-items-center rounded-full bg-black/55">{playing ? <Pause size={26} /> : <Play size={26} className="ml-1" />}</button>}
      {progress !== null && <div role="status" className="absolute inset-x-6 bottom-6 rounded-lg bg-black/75 p-3 text-center text-sm">Trimming… {progress}%<div className="mt-2 h-1.5 overflow-hidden rounded-full bg-white/20"><div className="h-full bg-[#25A36F]" style={{ width: `${progress}%` }} /></div></div>}
    </div>
    <div className="space-y-2 px-4 pb-[calc(env(safe-area-inset-bottom)+0.75rem)] text-[13px]">
      {!supported && <p data-testid="trim-unsupported" className="rounded-md bg-white/10 px-3 py-2 text-white/85">Trimming isn't available in this browser. The full video will be sent; you can still preview it here.</p>}
      {error && <p role="alert" className="rounded-md bg-red-600/80 px-3 py-2">{error}</p>}
      <p className="text-center text-white/85" data-testid="trim-length">Keeping {durationLabel(end - start) || '0:00'} of {durationLabel(duration) || '0:00'}</p>
      <label className="flex items-center gap-3"><span className="w-12 shrink-0 text-white/80">Start</span>
        <input type="range" min={0} max={duration || 0} step={0.1} value={start} disabled={!supported || progress !== null} onChange={event => { const v = Math.min(Number(event.target.value), end - 0.5); setStart(Math.max(0, v)); if (videoRef.current) videoRef.current.currentTime = Math.max(0, v); }} data-testid="trim-start" aria-label="Start" className="h-6 min-w-0 flex-1 accent-[#25A36F]" />
        <span className="w-12 shrink-0 text-right tabular-nums">{durationLabel(start) || '0:00'}</span></label>
      <label className="flex items-center gap-3"><span className="w-12 shrink-0 text-white/80">End</span>
        <input type="range" min={0} max={duration || 0} step={0.1} value={end} disabled={!supported || progress !== null} onChange={event => { const v = Math.max(Number(event.target.value), start + 0.5); setEnd(Math.min(duration, v)); if (videoRef.current) videoRef.current.currentTime = Math.max(start, Math.min(duration, v) - 0.3); }} data-testid="trim-end" aria-label="End" className="h-6 min-w-0 flex-1 accent-[#25A36F]" />
        <span className="w-12 shrink-0 text-right tabular-nums">{durationLabel(end) || '0:00'}</span></label>
    </div>
  </div>;
};
