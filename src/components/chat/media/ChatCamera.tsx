/**
 * Echat Chat camera: take a photo or record a video without leaving the chat.
 *
 * - Front and back camera: the switch shows only when the device really has more than one camera.
 * - Photo: tap the big button. Video: choose Video, tap to start, tap again to stop (3 minutes / 28 MB max).
 * - Flash: the torch, only on cameras that have one.
 * - Permissions: the camera is asked when this opens; the microphone only when a video starts.
 *   Refused or missing camera: a clear message and the phone's own camera app instead.
 * - Battery: every camera and microphone stream stops on close, when the app goes to the background,
 *   and when the screen unmounts.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Camera, RefreshCcw, X, Zap, ZapOff } from 'lucide-react';
import { useBackButton } from '../../../hooks/useBackButton';
import { durationLabel } from '../../../services/mediaSend';

type Mode = 'photo' | 'video';
type Problem = 'denied' | 'missing' | 'unsupported' | 'busy' | null;
const MAX_RECORD_SECONDS = 180;
const MAX_RECORD_BYTES = 28 * 1024 * 1024;

/** The best recording format this browser has (MP4 plays everywhere; WebM where MP4 can't be recorded). */
export function recordingType(): string {
  if (typeof MediaRecorder === 'undefined') return '';
  const options = ['video/mp4;codecs=avc1,mp4a', 'video/mp4', 'video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'];
  return options.find(type => { try { return MediaRecorder.isTypeSupported(type); } catch { return false; } }) || '';
}
const stamp = () => new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);

export const ChatCamera: React.FC<{
  onCapture: (files: File[], meta?: { duration?: number }) => void;
  onClose: () => void;
  allowVideo?: boolean;
}> = ({ onCapture, onClose, allowVideo = true }) => {
  useBackButton(true, onClose);
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const micRef = useRef<MediaStream | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const bytesRef = useRef(0);
  const startedRef = useRef(0);
  const fallbackRef = useRef<HTMLInputElement>(null);
  const [facing, setFacing] = useState<'environment' | 'user'>('environment');
  const [deviceIndex, setDeviceIndex] = useState(0);
  const [cameras, setCameras] = useState<MediaDeviceInfo[]>([]);
  const [mode, setMode] = useState<Mode>('photo');
  const [ready, setReady] = useState(false);
  const [problem, setProblem] = useState<Problem>(null);
  const [torchOk, setTorchOk] = useState(false);
  const [torch, setTorch] = useState(false);
  const [recording, setRecording] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const [flashOverlay, setFlashOverlay] = useState(false);
  const [note, setNote] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [front, setFront] = useState(false);
  const [visible, setVisible] = useState(() => typeof document === 'undefined' || document.visibilityState === 'visible');
  const supported = typeof navigator !== 'undefined' && Boolean(navigator.mediaDevices?.getUserMedia);

  const stopAll = useCallback(() => {
    streamRef.current?.getTracks().forEach(track => track.stop());
    streamRef.current = null;
    micRef.current?.getTracks().forEach(track => track.stop());
    micRef.current = null;
    if (videoRef.current) videoRef.current.srcObject = null;
  }, []);

  // Pause the camera while the app is in the background (and start it again when back).
  useEffect(() => {
    const onVisibility = () => setVisible(document.visibilityState === 'visible');
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, []);

  // Open the chosen camera.
  useEffect(() => {
    if (!supported) { setProblem('unsupported'); return; }
    if (!visible || recording) return;
    let alive = true;
    setReady(false);
    setTorch(false);
    const chosen = cameras.length > 1 && !cameras.some(camera => /front|back|rear|environment|user/i.test(camera.label)) ? cameras[deviceIndex % cameras.length] : null;
    const video: MediaTrackConstraints = chosen?.deviceId
      ? { deviceId: { exact: chosen.deviceId }, width: { ideal: 1920 }, height: { ideal: 1080 } }
      : { facingMode: { ideal: facing }, width: { ideal: 1920 }, height: { ideal: 1080 } };
    void navigator.mediaDevices.getUserMedia({ video, audio: false }).then(async stream => {
      if (!alive) { stream.getTracks().forEach(track => track.stop()); return; }
      streamRef.current?.getTracks().forEach(track => track.stop());
      streamRef.current = stream;
      setProblem(null);
      if (videoRef.current) { videoRef.current.srcObject = stream; await videoRef.current.play().catch(() => undefined); }
      const track = stream.getVideoTracks()[0];
      const caps = (track?.getCapabilities?.() || {}) as MediaTrackCapabilities & { torch?: boolean };
      setTorchOk(Boolean(caps.torch));
      const settings = track?.getSettings?.() || {};
      setFront(settings.facingMode ? settings.facingMode === 'user' : facing === 'user' && !chosen);
      // Labels (and so the real list of cameras) are only known after the first permission.
      const list = (await navigator.mediaDevices.enumerateDevices().catch(() => [] as MediaDeviceInfo[])).filter(device => device.kind === 'videoinput');
      if (alive) { setCameras(list); setReady(true); }
    }).catch((error: { name?: string }) => {
      if (!alive) return;
      const name = error?.name || '';
      setProblem(name === 'NotAllowedError' || name === 'SecurityError' ? 'denied' : name === 'NotFoundError' || name === 'OverconstrainedError' ? 'missing' : name === 'NotReadableError' ? 'busy' : 'unsupported');
    });
    return () => { alive = false; };
    // cameras is read for the desktop "next camera" choice only; it must not reopen the stream by itself.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [facing, deviceIndex, visible, supported, attempt]);

  useEffect(() => { if (!visible && !recording) stopAll(); }, [visible, recording, stopAll]);
  useEffect(() => () => { try { if (recorderRef.current?.state === 'recording') recorderRef.current.stop(); } catch { /* already stopped */ } stopAll(); }, [stopAll]);

  // Recording timer, with the length and size limits.
  useEffect(() => {
    if (!recording) return;
    const timer = window.setInterval(() => {
      const s = Math.floor((Date.now() - startedRef.current) / 1000);
      setSeconds(s);
      if (s >= MAX_RECORD_SECONDS || bytesRef.current >= MAX_RECORD_BYTES) stopRecording();
    }, 250);
    return () => window.clearInterval(timer);
  }, [recording]);

  const switchCamera = () => {
    if (recording) return;
    if (cameras.length > 1 && !cameras.some(camera => /front|back|rear|environment|user/i.test(camera.label))) setDeviceIndex(index => index + 1);
    else setFacing(current => (current === 'environment' ? 'user' : 'environment'));
  };
  const toggleTorch = async () => {
    const track = streamRef.current?.getVideoTracks()[0];
    if (!track) return;
    try { await track.applyConstraints({ advanced: [{ torch: !torch } as MediaTrackConstraintSet] }); setTorch(!torch); }
    catch { setTorchOk(false); setNote('Flash is not available on this camera.'); }
  };
  const mirrored = front;

  const takePhoto = () => {
    const video = videoRef.current;
    if (!video || !video.videoWidth) { setNote('The camera is still starting. Try again in a moment.'); return; }
    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    // The saved photo is never mirrored (like WhatsApp), even though the selfie preview is.
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    setFlashOverlay(true);
    window.setTimeout(() => setFlashOverlay(false), 160);
    canvas.toBlob(blob => {
      if (!blob) { setNote('Could not take the photo. Please try again.'); return; }
      stopAll();
      onCapture([new File([blob], `echat-photo-${stamp()}.jpg`, { type: 'image/jpeg' })]);
    }, 'image/jpeg', 0.92);
  };

  const startRecording = async () => {
    const stream = streamRef.current;
    const type = recordingType();
    if (!stream || !type) { setNote('Video recording is not available in this browser. Use Photo, or your phone\'s camera app.'); return; }
    let mic: MediaStream | null = null;
    try { mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } }); }
    catch { setNote('No microphone: the video will have no sound.'); }
    micRef.current = mic;
    const combined = new MediaStream([...stream.getVideoTracks(), ...(mic ? mic.getAudioTracks() : [])]);
    let recorder: MediaRecorder;
    try { recorder = new MediaRecorder(combined, { mimeType: type, videoBitsPerSecond: 2_500_000 }); }
    catch { recorder = new MediaRecorder(combined); }
    chunksRef.current = [];
    bytesRef.current = 0;
    recorder.ondataavailable = event => { if (event.data.size) { chunksRef.current.push(event.data); bytesRef.current += event.data.size; } };
    recorder.onstop = () => {
      const kind = (recorder.mimeType || type).split(';')[0] || 'video/webm';
      const blob = new Blob(chunksRef.current, { type: kind });
      const length = (Date.now() - startedRef.current) / 1000;
      micRef.current?.getTracks().forEach(track => track.stop());
      micRef.current = null;
      setRecording(false);
      if (blob.size < 2000 || length < 0.5) { setNote('That video was too short. Tap to start, then tap again to stop.'); return; }
      stopAll();
      onCapture([new File([blob], `echat-video-${stamp()}.${kind.includes('mp4') ? 'mp4' : 'webm'}`, { type: kind })], { duration: length });
    };
    recorderRef.current = recorder;
    startedRef.current = Date.now();
    setSeconds(0);
    recorder.start(500);
    setRecording(true);
    setNote('');
  };
  function stopRecording() { try { if (recorderRef.current?.state === 'recording') recorderRef.current.stop(); } catch { setRecording(false); } }

  const shutter = () => { if (mode === 'photo') takePhoto(); else if (recording) stopRecording(); else void startRecording(); };
  const fromPhoneCamera = (event: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.currentTarget.files || []);
    event.currentTarget.value = '';
    if (files.length) { stopAll(); onCapture(files); }
  };

  const help: Record<Exclude<Problem, null>, { title: string; text: string }> = {
    denied: { title: 'Camera permission is off', text: 'Allow the camera for Echat in your browser settings (the lock or camera icon next to the address), then try again. You can also use your phone\'s camera app below.' },
    missing: { title: 'No camera found', text: 'This device has no camera Echat can use. You can still pick a photo or video from your files.' },
    busy: { title: 'The camera is busy', text: 'Another app or tab is using the camera. Close it and try again.' },
    unsupported: { title: 'Camera not available here', text: 'This browser can\'t open the camera inside Echat. Use your phone\'s camera app instead.' }
  };

  return createPortal(<div role="dialog" aria-modal="true" aria-label="Camera" data-testid="chat-camera" className="fixed inset-0 z-[120] flex flex-col bg-black text-white">
    <div className="flex items-center justify-between px-3 pt-[calc(env(safe-area-inset-top)+0.5rem)] pb-2">
      <button type="button" onClick={onClose} aria-label="Close camera" data-testid="camera-close" className="grid h-11 w-11 place-items-center rounded-full hover:bg-white/10"><X size={26} /></button>
      {recording ? <span data-testid="camera-timer" className="flex items-center gap-2 rounded-full bg-red-600 px-3 py-1 text-sm font-semibold"><span className="h-2 w-2 animate-pulse rounded-full bg-white" />{durationLabel(seconds) || '0:00'}</span> : <span />}
      {torchOk && !problem ? <button type="button" onClick={() => void toggleTorch()} aria-label={torch ? 'Turn flash off' : 'Turn flash on'} aria-pressed={torch} data-testid="camera-flash" className="grid h-11 w-11 place-items-center rounded-full hover:bg-white/10">{torch ? <Zap size={24} fill="currentColor" /> : <ZapOff size={24} />}</button> : <span className="w-11" />}
    </div>
    <div className="relative min-h-0 flex-1 overflow-hidden">
      {problem ? <div data-testid="camera-problem" className="flex h-full flex-col items-center justify-center gap-3 px-8 text-center">
        <Camera size={44} className="text-white/70" />
        <p className="text-lg font-semibold">{help[problem].title}</p>
        <p className="max-w-sm text-sm text-white/75">{help[problem].text}</p>
        <button type="button" onClick={() => fallbackRef.current?.click()} data-testid="camera-fallback" className="mt-2 rounded-full bg-[#0B5C3F] px-5 py-2.5 text-[15px] font-semibold hover:bg-[#094A33]">Use phone camera</button>
        {problem !== 'unsupported' && problem !== 'missing' && <button type="button" onClick={() => { setProblem(null); setAttempt(n => n + 1); }} className="text-sm font-semibold text-white/85 underline">Try again</button>}
      </div>
        : <>
          <video ref={videoRef} autoPlay playsInline muted data-testid="camera-preview" className={`h-full w-full object-cover ${mirrored ? '-scale-x-100' : ''}`} />
          {!ready && <p className="absolute inset-0 grid place-items-center text-sm text-white/70">Starting camera…</p>}
          {flashOverlay && <div className="absolute inset-0 bg-white/80" />}
        </>}
      {note && <p role="status" className="absolute inset-x-4 bottom-3 rounded-lg bg-black/70 px-3 py-2 text-center text-sm">{note}</p>}
    </div>
    <input ref={fallbackRef} type="file" accept={allowVideo ? 'image/*,video/*' : 'image/*'} capture="environment" className="hidden" onChange={fromPhoneCamera} />
    {!problem && <div className="px-4 pb-[calc(env(safe-area-inset-bottom)+1rem)] pt-3">
      <div className="flex items-center justify-between">
        <span className="w-12" />
        <button type="button" onClick={shutter} disabled={!ready} aria-label={mode === 'photo' ? 'Take photo' : recording ? 'Stop recording' : 'Start recording'} data-testid="camera-shutter"
          className={`grid h-[74px] w-[74px] place-items-center rounded-full border-4 border-white transition disabled:opacity-50 ${recording ? 'bg-transparent' : ''}`}>
          <span className={`block transition-all ${mode === 'video' ? (recording ? 'h-7 w-7 rounded-md bg-red-600' : 'h-14 w-14 rounded-full bg-red-600') : 'h-14 w-14 rounded-full bg-white'}`} />
        </button>
        {cameras.length > 1 && !recording
          ? <button type="button" onClick={switchCamera} aria-label="Switch camera" data-testid="camera-switch" className="grid h-12 w-12 place-items-center rounded-full bg-white/15 hover:bg-white/25"><RefreshCcw size={22} /></button>
          : <span className="w-12" />}
      </div>
      {allowVideo && !recording && <div className="mt-3 flex justify-center gap-2 text-[14px] font-semibold" role="tablist" aria-label="Camera mode">
        {(['video', 'photo'] as const).map(value => <button key={value} type="button" role="tab" aria-selected={mode === value} data-testid={`camera-mode-${value}`} onClick={() => setMode(value)} className={`rounded-full px-4 py-1.5 ${mode === value ? 'bg-[#0B5C3F] text-white' : 'text-white/80 hover:bg-white/10'}`}>{value === 'photo' ? 'Photo' : 'Video'}</button>)}
      </div>}
    </div>}
  </div>, document.body);
};

export default ChatCamera;
