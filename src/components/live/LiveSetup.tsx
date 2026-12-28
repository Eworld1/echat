import React, { useEffect, useRef, useState } from 'react';
import { collection, getDocs, limit, query, where } from 'firebase/firestore';
import {
  Calendar, Camera, Check, ChevronLeft, Copy, Eye, EyeOff, Flashlight, Image as ImageIcon, Mic, MicOff, Monitor, Radio,
  RefreshCw, Smartphone, SwitchCamera, Upload, Wifi, X
} from 'lucide-react';
import { db } from '../../services/firebase';
import { uploadToCloudinary } from '../../services/upload';
import { api, type LiveSetupPayload } from '../../services/api';
import { LIVE_CATEGORIES, LIVE_LOCATIONS } from '../../services/liveDiscovery';
import { friendlyError } from '../../services/friendlyError';
import { useVideoAspect, videoBoxStyle } from './videoShape';

/** Everything the host chooses before going live (saved as a draft on this device). */
export interface LiveSetupData extends LiveSetupPayload {
  title: string;
  category: string;
  location: string;
  schedule: boolean;
  /** datetime-local value, e.g. 2026-12-01T19:30 */
  scheduledAt: string;
}

const DRAFT_KEY = 'echat_live_setup_draft';
const QUALITIES: LiveSetupPayload['quality'][] = ['auto', '1080p', '720p', '480p', '360p'];
const QUALITY_LABEL: Record<LiveSetupPayload['quality'], string> = { auto: 'Auto', '1080p': '1080p', '720p': '720p', '480p': '480p', '360p': '360p' };
const LATENCY: { value: LiveSetupPayload['latency']; label: string; hint: string }[] = [
  { value: 'ultra-low', label: 'Ultra low latency', hint: 'About 1 second. Best for chatting with viewers.' },
  { value: 'low', label: 'Low latency', hint: 'A little smoother on weak networks.' },
  { value: 'normal', label: 'Normal latency', hint: 'Smoothest picture, a few seconds behind.' }
];
const FEATURES: { key: keyof LiveSetupPayload['features']; label: string; hint: string }[] = [
  { key: 'superChat', label: 'Super Chat', hint: 'Viewers pay to highlight their message.' },
  { key: 'superStickers', label: 'Super Stickers', hint: 'Paid stickers that show big in chat.' },
  { key: 'gifts', label: 'Gifts', hint: 'Roses, stars and diamonds sent in Leones.' },
  { key: 'membersOnlyChat', label: 'Members-only chat', hint: 'Only your members can write in chat.' },
  { key: 'pollsQa', label: 'Polls and Q&A', hint: 'Ask your viewers and take their questions.' },
  { key: 'shopping', label: 'Live Shopping', hint: 'Show your Marketplace items during the live.' }
];

const pad = (value: number) => String(value).padStart(2, '0');
const toLocalInput = (date: Date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;

export function defaultLiveSetup(name: string, location: string): LiveSetupData {
  const base: LiveSetupData = {
    title: '', description: '', category: 'Other', location, thumbnailUrl: '', visibility: 'public', madeForKids: false, ageRestricted: false,
    schedule: false, scheduledAt: toLocalInput(new Date(Date.now() + 60 * 60 * 1000)),
    streamType: 'camera', quality: 'auto', latency: 'ultra-low',
    features: { superChat: true, superStickers: true, gifts: true, membersOnlyChat: false, pollsQa: true, shopping: false },
    productIds: []
  };
  try {
    const saved = JSON.parse(localStorage.getItem(DRAFT_KEY) || 'null') as Partial<LiveSetupData> | null;
    if (saved && typeof saved === 'object') return { ...base, ...saved, features: { ...base.features, ...(saved.features || {}) }, schedule: false, scheduledAt: base.scheduledAt, title: saved.title || '' };
  } catch { /* no draft */ }
  return { ...base, title: name ? `${name} Live` : '' };
}

export const setupPayload = (data: LiveSetupData): LiveSetupPayload => ({
  description: data.description, thumbnailUrl: data.thumbnailUrl, visibility: data.visibility, madeForKids: data.madeForKids, ageRestricted: data.ageRestricted,
  streamType: data.streamType, quality: data.quality, latency: data.latency, features: data.features, productIds: data.features.shopping ? data.productIds : []
});

interface StreamKeyInfo { key: string; serverUrl: string; loading: boolean; error: string; notice: string; visible: boolean; onToggleVisible: () => void; onCopy: (value: string, label: string) => void; onRegenerate: () => void; onRetry: () => void }

interface Props {
  userId: string;
  userName: string;
  defaultLocation: string;
  /** The camera / mic stream shown in the preview (null before permission). */
  stream: MediaStream | null;
  streamVersion: number;
  facingMode: 'user' | 'environment';
  micOn: boolean;
  onFlip: () => Promise<void>;
  onToggleMic: () => void;
  onQuality: (quality: LiveSetupPayload['quality']) => void;
  onStreamType: (type: LiveSetupPayload['streamType']) => void;
  streamKey: StreamKeyInfo;
  onClose: () => void;
  onGoLive: (data: LiveSetupData) => Promise<void>;
  onScheduled: (data: LiveSetupData, when: number) => void;
}

const Toggle: React.FC<{ checked: boolean; onChange: (value: boolean) => void; label: string }> = ({ checked, onChange, label }) => (
  <button type="button" role="switch" aria-checked={checked} aria-label={label} onClick={() => onChange(!checked)}
    className={`relative h-6 w-11 shrink-0 rounded-full transition-colors ${checked ? 'bg-[#0B5C3F]' : 'bg-[#BCC0C4]'}`}>
    <span className={`absolute top-0.5 h-5 w-5 rounded-full bg-white transition-all ${checked ? 'left-[22px]' : 'left-0.5'}`} />
  </button>
);

const Choice: React.FC<{ selected: boolean; onClick: () => void; children: React.ReactNode; className?: string }> = ({ selected, onClick, children, className = '' }) => (
  <button type="button" onClick={onClick} aria-pressed={selected}
    className={`rounded-lg border px-3 py-2 text-sm font-semibold transition-colors ${selected ? 'border-[#0B5C3F] bg-[#E7F1EC] text-[#0B5C3F]' : 'border-[#DADDE1] bg-white text-[#1A1A1A] hover:bg-[#F0F2F5]'} ${className}`}>
    {children}
  </button>
);

const Section: React.FC<{ title: string; hint?: string; children: React.ReactNode }> = ({ title, hint, children }) => (
  <section className="border-b border-[#E4E6EB] py-4 last:border-b-0">
    <h3 className="text-[15px] font-semibold text-[#1A1A1A]">{title}</h3>
    {hint && <p className="mt-0.5 text-xs text-[#65676B]">{hint}</p>}
    <div className="mt-3">{children}</div>
  </section>
);

/** YouTube-style Go Live setup: 1 Details, 2 Stream setup, 3 Engagement, then Go Live now or Schedule. */
export const LiveSetup: React.FC<Props> = props => {
  const { userId, userName, defaultLocation, stream, streamVersion, facingMode, micOn, streamKey } = props;
  const [step, setStep] = useState(1);
  const [data, setData] = useState<LiveSetupData>(() => defaultLiveSetup(userName, defaultLocation));
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [thumbBusy, setThumbBusy] = useState('');
  const [net, setNet] = useState<{ kbps: number; level: 'good' | 'ok' | 'poor' } | null>(null);
  const [netBusy, setNetBusy] = useState(false);
  const [torchOn, setTorchOn] = useState(false);
  const [products, setProducts] = useState<{ id: string; title: string; price: number; currency: string; photo: string }[] | null>(null);
  const previewRef = useRef<HTMLVideoElement | null>(null);
  const previewAspect = useVideoAspect(previewRef); // the camera's real shape: the preview box takes it
  const fileRef = useRef<HTMLInputElement | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);

  const update = <K extends keyof LiveSetupData>(key: K, value: LiveSetupData[K]) => setData(current => ({ ...current, [key]: value }));
  useEffect(() => {
    try { const draft: Partial<LiveSetupData> = { ...data }; delete draft.schedule; delete draft.scheduledAt; localStorage.setItem(DRAFT_KEY, JSON.stringify(draft)); } catch { /* storage full / private */ }
  }, [data]);
  useEffect(() => { bodyRef.current?.scrollTo({ top: 0 }); }, [step]);
  // Tell Go Live the source from the start too (a saved draft may already say OBS), so the
  // Server URL and Stream Key are loaded before Step 2 opens.
  useEffect(() => { props.onStreamType(data.streamType); }, [data.streamType]); // eslint-disable-line react-hooks/exhaustive-deps

  // Camera preview
  useEffect(() => {
    const el = previewRef.current;
    if (!el) return;
    if (el.srcObject !== stream) el.srcObject = stream;
    el.play().catch(() => {});
  }, [stream, streamVersion, step, data.streamType]);

  // Live Shopping: my Marketplace items
  useEffect(() => {
    if (!data.features.shopping || products !== null || !userId) return;
    void getDocs(query(collection(db, 'echat_v2_market_listings'), where('sellerId', '==', userId), limit(50)))
      .then(snapshot => setProducts(snapshot.docs.map(item => {
        const value = item.data();
        return { id: item.id, title: String(value.title || 'Item'), price: Number(value.price || 0), currency: String(value.currency || 'SLE'), photo: Array.isArray(value.photos) ? String(value.photos[0] || '') : '', status: String(value.status || '') };
      }).filter(item => item.status !== 'sold')))
      .catch(() => setProducts([]));
  }, [data.features.shopping, products, userId]);

  const videoTrack = stream?.getVideoTracks().find(track => track.readyState === 'live');
  const torchSupported = Boolean(videoTrack && (videoTrack.getCapabilities?.() as MediaTrackCapabilities & { torch?: boolean })?.torch);
  const toggleTorch = async () => {
    if (!videoTrack) return;
    try {
      await videoTrack.applyConstraints({ advanced: [{ torch: !torchOn } as MediaTrackConstraintSet] });
      setTorchOn(!torchOn);
    } catch { setError('This camera has no flash.'); }
  };

  const uploadThumb = async (file: Blob, label: string) => {
    setThumbBusy(label);
    setError('');
    try {
      const url = await uploadToCloudinary(file, { folder: 'echat/live-thumbnails' }).promise;
      update('thumbnailUrl', url);
    } catch (err) {
      setError(friendlyError(err, 'Could not upload the thumbnail.'));
    } finally {
      setThumbBusy('');
    }
  };
  /** 16:9 picture from the camera preview. */
  const thumbFromCamera = async () => {
    const video = previewRef.current;
    if (!video || !video.videoWidth) { setError('Turn on your camera first (Step 2 shows the preview).'); return; }
    const canvas = document.createElement('canvas');
    canvas.width = 1280;
    canvas.height = 720;
    const context = canvas.getContext('2d');
    if (!context) return;
    const scale = Math.max(canvas.width / video.videoWidth, canvas.height / video.videoHeight);
    const width = video.videoWidth * scale;
    const height = video.videoHeight * scale;
    context.drawImage(video, (canvas.width - width) / 2, (canvas.height - height) / 2, width, height);
    const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.85));
    if (blob) await uploadThumb(blob, 'Taking picture…');
  };

  const testConnection = async () => {
    setNetBusy(true);
    try {
      const kbps = await api.testUploadSpeed();
      setNet({ kbps, level: kbps >= 3000 ? 'good' : kbps >= 1200 ? 'ok' : 'poor' });
    } catch {
      setNet({ kbps: 0, level: 'poor' });
    } finally {
      setNetBusy(false);
    }
  };

  const validate = (target: number): string => {
    if (target >= 2) {
      if (!data.title.trim()) return 'Add a title for your live.';
      if (!data.location) return 'Choose your location.';
      if (data.schedule) {
        const when = new Date(data.scheduledAt).getTime();
        if (!Number.isFinite(when) || when < Date.now() + 60_000) return 'Choose a date and time in the future.';
      }
    }
    return '';
  };
  const goTo = (target: number) => {
    const problem = target > step ? validate(target) : '';
    setError(problem);
    if (!problem) setStep(target);
  };

  const finish = async () => {
    const problem = validate(3);
    if (problem) { setError(problem); setStep(1); return; }
    setBusy(true);
    setError('');
    try {
      if (data.schedule) {
        const when = new Date(data.scheduledAt).getTime();
        await api.scheduleLive({ ...setupPayload(data), title: data.title.trim(), category: data.category, location: data.location, scheduledFor: when });
        props.onScheduled(data, when);
      } else {
        await props.onGoLive(data);
      }
    } catch (err) {
      setError(friendlyError(err, 'Something went wrong. Try again.'));
    } finally {
      setBusy(false);
    }
  };

  const steps = ['Details', 'Stream setup', 'Engagement'];

  return (
    <div className="ec-human flex h-[100dvh] w-full flex-col bg-white text-[#1A1A1A] sm:h-[92dvh] sm:max-w-3xl sm:rounded-lg" role="dialog" aria-modal="true" aria-label="Go Live setup">
      {/* Header */}
      <header className="flex items-center gap-2 border-b border-[#E4E6EB] px-3 pb-3 pt-[max(0.75rem,env(safe-area-inset-top))] sm:px-5">
        {step > 1 ? (
          <button type="button" onClick={() => goTo(step - 1)} aria-label="Back" className="grid h-10 w-10 place-items-center rounded-full hover:bg-[#F0F2F5]"><ChevronLeft size={22} /></button>
        ) : <span className="grid h-10 w-10 place-items-center rounded-full bg-[#FDECEE] text-[#E41E3F]"><Radio size={20} /></span>}
        <div className="min-w-0 flex-1">
          <h2 className="text-lg font-bold leading-tight">Go Live</h2>
          <p className="text-xs text-[#65676B]">Step {step} of 3 · {steps[step - 1]}</p>
        </div>
        <button type="button" onClick={props.onClose} aria-label="Close" className="grid h-10 w-10 place-items-center rounded-full bg-[#F0F2F5] hover:bg-[#E4E6EB]"><X size={20} /></button>
      </header>
      <nav aria-label="Setup steps" className="grid grid-cols-3 gap-1 px-3 pt-2 sm:px-5">
        {steps.map((label, index) => (
          <button key={label} type="button" onClick={() => goTo(index + 1)} className="text-left">
            <span className={`block h-1 rounded-full ${index + 1 <= step ? 'bg-[#0B5C3F]' : 'bg-[#E4E6EB]'}`} />
            <span className={`mt-1 block truncate text-[11px] font-semibold ${index + 1 === step ? 'text-[#0B5C3F]' : 'text-[#65676B]'}`}>{index + 1}. {label}</span>
          </button>
        ))}
      </nav>

      <div ref={bodyRef} className="min-h-0 flex-1 overflow-y-auto px-4 sm:px-6">
        {step === 1 && (
          <>
            <Section title="Title" hint="Required. Tell people what your live is about.">
              <input value={data.title} onChange={event => update('title', event.target.value.slice(0, 120))} placeholder="Eworld Live - Talking About Salone Music" aria-label="Live title"
                className="h-11 w-full rounded-lg border border-[#DADDE1] px-3 text-[15px] outline-none focus:border-[#0B5C3F]" />
              <p className="mt-1 text-right text-[11px] text-[#65676B]">{data.title.length}/120</p>
            </Section>
            <Section title="Description">
              <textarea value={data.description} onChange={event => update('description', event.target.value.slice(0, 2000))} rows={3} placeholder="What will you talk about? Add links or times." aria-label="Description"
                className="w-full resize-none rounded-lg border border-[#DADDE1] p-3 text-[15px] outline-none focus:border-[#0B5C3F]" />
            </Section>
            <Section title="Category">
              <div className="flex flex-wrap gap-2">
                {LIVE_CATEGORIES.map(item => <Choice key={item} selected={data.category === item} onClick={() => update('category', item)}>{item}</Choice>)}
              </div>
            </Section>
            <Section title="Location" hint="Required. Viewers can find lives near them.">
              <div className="flex flex-wrap gap-2">
                {LIVE_LOCATIONS.map(item => <Choice key={item} selected={data.location === item} onClick={() => update('location', item)}>{item}</Choice>)}
              </div>
            </Section>
            <Section title="Thumbnail" hint="16:9 picture shown before people tap your live.">
              <div className="flex flex-col gap-3 sm:flex-row">
                <div className="relative aspect-video w-full overflow-hidden rounded-lg border border-[#DADDE1] bg-[#F0F2F5] sm:w-64">
                  {data.thumbnailUrl ? <img src={data.thumbnailUrl} alt="Thumbnail preview" className="h-full w-full object-cover" /> : (
                    <div className="flex h-full w-full flex-col items-center justify-center text-[#65676B]"><ImageIcon size={28} /><span className="mt-1 text-xs">No thumbnail yet</span></div>
                  )}
                  {thumbBusy && <div className="absolute inset-0 grid place-items-center bg-white/80 text-sm font-semibold">{thumbBusy}</div>}
                </div>
                <div className="flex flex-col gap-2">
                  <input ref={fileRef} type="file" accept="image/*" className="hidden" onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; if (file) void uploadThumb(file, 'Uploading…'); }} />
                  <button type="button" onClick={() => fileRef.current?.click()} disabled={Boolean(thumbBusy)} className="inline-flex h-10 items-center gap-2 rounded-lg bg-[#E4E6EB] px-3 text-sm font-semibold hover:bg-[#D8DADF] disabled:opacity-50"><Upload size={16} />Upload picture</button>
                  <button type="button" onClick={() => void thumbFromCamera()} disabled={Boolean(thumbBusy) || !videoTrack} className="inline-flex h-10 items-center gap-2 rounded-lg bg-[#E4E6EB] px-3 text-sm font-semibold hover:bg-[#D8DADF] disabled:opacity-50"><Camera size={16} />Take from camera</button>
                  {data.thumbnailUrl && <button type="button" onClick={() => update('thumbnailUrl', '')} className="h-10 rounded-lg px-3 text-left text-sm font-semibold text-[#65676B] hover:bg-[#F0F2F5]">Remove</button>}
                </div>
              </div>
              {/* Hidden camera preview so "Take from camera" works on this step too */}
              {step === 1 && <video ref={previewRef} muted playsInline autoPlay className="hidden" />}
            </Section>
            <Section title="Audience">
              <p className="text-sm font-semibold">Is this live made for kids?</p>
              <div className="mt-2 flex gap-2">
                <Choice selected={data.madeForKids} onClick={() => setData(current => ({ ...current, madeForKids: true, ageRestricted: false }))}>Yes, it's made for kids</Choice>
                <Choice selected={!data.madeForKids} onClick={() => update('madeForKids', false)}>No</Choice>
              </div>
              <label className={`mt-3 flex items-center justify-between gap-3 ${data.madeForKids ? 'opacity-50' : ''}`}>
                <span><span className="block text-sm font-semibold">18+ only</span><span className="block text-xs text-[#65676B]">Viewers must confirm they are 18 or older.</span></span>
                <Toggle checked={data.ageRestricted} onChange={value => !data.madeForKids && update('ageRestricted', value)} label="18+ only" />
              </label>
            </Section>
            <Section title="Visibility">
              <div className="grid gap-2 sm:grid-cols-3">
                {([['public', 'Public', 'Everyone can find and watch.'], ['unlisted', 'Unlisted', 'Only people with the link.'], ['private', 'Private', 'Not shown in Live lists.']] as const).map(([value, label, hint]) => (
                  <Choice key={value} selected={data.visibility === value} onClick={() => update('visibility', value)} className="text-left">
                    <span className="block">{label}</span><span className="block text-xs font-normal text-[#65676B]">{hint}</span>
                  </Choice>
                ))}
              </div>
              <label className="mt-4 flex items-center justify-between gap-3">
                <span><span className="block text-sm font-semibold">Schedule for later</span><span className="block text-xs text-[#65676B]">Your profile shows a countdown until you go live.</span></span>
                <Toggle checked={data.schedule} onChange={value => update('schedule', value)} label="Schedule for later" />
              </label>
              {data.schedule && (
                <label className="mt-3 block">
                  <span className="mb-1 flex items-center gap-1.5 text-sm font-semibold"><Calendar size={15} />Date and time</span>
                  <input type="datetime-local" value={data.scheduledAt} min={toLocalInput(new Date(Date.now() + 2 * 60_000))} onChange={event => update('scheduledAt', event.target.value)}
                    className="h-11 w-full rounded-lg border border-[#DADDE1] px-3 text-[15px] outline-none focus:border-[#0B5C3F] sm:w-72" />
                </label>
              )}
            </Section>
          </>
        )}

        {step === 2 && (
          <>
            <Section title="How will you go live?">
              <div className="grid gap-2 sm:grid-cols-3">
                {([
                  ['camera', 'Phone camera', 'Live from this phone or webcam.', <Smartphone key="i" size={18} />],
                  ['screen', 'Screen share', 'Show your screen (computer browsers).', <Monitor key="i" size={18} />],
                  ['software', 'OBS / Streamlabs', 'Use a stream key in your streaming app.', <Radio key="i" size={18} />]
                ] as const).map(([value, label, hint, icon]) => (
                  <Choice key={value} selected={data.streamType === value} onClick={() => { update('streamType', value); props.onStreamType(value); }} className="text-left">
                    <span className="flex items-center gap-2">{icon}{label}</span><span className="mt-0.5 block text-xs font-normal text-[#65676B]">{hint}</span>
                  </Choice>
                ))}
              </div>
              {data.streamType === 'screen' && typeof navigator.mediaDevices?.getDisplayMedia !== 'function' && (
                <p className="mt-2 rounded-lg bg-[#F0F2F5] px-3 py-2 text-xs text-[#1A1A1A]">This browser can't share the screen (most phones can't). Use a computer, or choose Phone camera.</p>
              )}
            </Section>

            {data.streamType === 'software' ? (
              <Section title="Stream key" hint="Paste these into OBS / Streamlabs (Settings → Stream → Custom). Never show your stream key to anyone.">
                <div className="space-y-3">
                  <div>
                    <p className="text-xs font-semibold text-[#65676B]">Server URL</p>
                    <div className="mt-1 flex gap-2">
                      <code className="min-w-0 flex-1 truncate rounded-lg bg-[#F0F2F5] px-3 py-2.5 text-sm">{streamKey.serverUrl || (streamKey.error ? 'Not loaded' : 'Loading…')}</code>
                      <button type="button" onClick={() => streamKey.onCopy(streamKey.serverUrl, 'Server URL')} disabled={!streamKey.serverUrl} className="inline-flex h-10 shrink-0 items-center gap-1.5 rounded-lg bg-[#E4E6EB] px-3 text-sm font-semibold hover:bg-[#D8DADF] disabled:opacity-50"><Copy size={15} />Copy URL</button>
                    </div>
                  </div>
                  <div>
                    <p className="text-xs font-semibold text-[#65676B]">Stream key</p>
                    <div className="mt-1 flex gap-2">
                      <code aria-label="Stream key value" className="min-w-0 flex-1 truncate rounded-lg bg-[#F0F2F5] px-3 py-2.5 text-sm">{streamKey.key ? (streamKey.visible ? streamKey.key : '•'.repeat(Math.min(24, streamKey.key.length))) : (streamKey.error ? 'Not loaded' : 'Loading…')}</code>
                      <button type="button" onClick={streamKey.onToggleVisible} disabled={!streamKey.key} aria-label={streamKey.visible ? 'Hide stream key' : 'Show stream key'} className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-[#E4E6EB] hover:bg-[#D8DADF] disabled:opacity-50">{streamKey.visible ? <EyeOff size={16} /> : <Eye size={16} />}</button>
                      <button type="button" onClick={() => streamKey.onCopy(streamKey.key, 'Stream key')} disabled={!streamKey.key} className="inline-flex h-10 shrink-0 items-center gap-1.5 rounded-lg bg-[#E4E6EB] px-3 text-sm font-semibold hover:bg-[#D8DADF] disabled:opacity-50"><Copy size={15} />Copy Key</button>
                    </div>
                  </div>
                  <button type="button" onClick={streamKey.onRegenerate} disabled={streamKey.loading || !streamKey.key} className="inline-flex h-10 items-center gap-2 rounded-lg bg-[#E4E6EB] px-3 text-sm font-semibold hover:bg-[#D8DADF] disabled:opacity-50"><RefreshCw size={15} />Reset Key</button>
                  <p className="text-xs text-[#65676B]">This key stays the same every time you go live, until you press Reset Key.</p>
                  {streamKey.notice && <p role="status" className="text-sm font-semibold text-[#0B5C3F]">{streamKey.notice}</p>}
                  {streamKey.error && <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-[#FFF4E5] px-3 py-2 text-sm text-[#1A1A1A]">
                    <span className="min-w-0 flex-1">{streamKey.error}</span>
                    <button type="button" onClick={streamKey.onRetry} disabled={streamKey.loading} className="h-9 shrink-0 rounded-lg bg-white px-3 text-sm font-semibold disabled:opacity-50">Try again</button>
                  </div>}
                </div>
              </Section>
            ) : (
              <Section title="Camera and microphone">
                <div className="relative overflow-hidden rounded-lg bg-[#1A1A1A]" style={videoBoxStyle(previewAspect, '60dvh')} data-testid="live-setup-video-box">
                  <video ref={previewRef} muted playsInline autoPlay className={`h-full w-full object-contain ${facingMode === 'user' ? '-scale-x-100' : ''}`} />
                  {!videoTrack && <p className="absolute inset-0 grid place-items-center px-6 text-center text-sm text-white/80">Allow camera and microphone in your browser to see the preview.</p>}
                </div>
                <div className="mt-3 flex flex-wrap gap-2">
                  <button type="button" onClick={() => void props.onFlip()} className="inline-flex h-10 items-center gap-2 rounded-lg bg-[#E4E6EB] px-3 text-sm font-semibold hover:bg-[#D8DADF]"><SwitchCamera size={16} />{facingMode === 'user' ? 'Front camera' : 'Back camera'}</button>
                  <button type="button" onClick={props.onToggleMic} aria-pressed={!micOn} className="inline-flex h-10 items-center gap-2 rounded-lg bg-[#E4E6EB] px-3 text-sm font-semibold hover:bg-[#D8DADF]">{micOn ? <Mic size={16} /> : <MicOff size={16} />}{micOn ? 'Mic on' : 'Mic off'}</button>
                  {torchSupported && <button type="button" onClick={() => void toggleTorch()} aria-pressed={torchOn} className={`inline-flex h-10 items-center gap-2 rounded-lg px-3 text-sm font-semibold ${torchOn ? 'bg-[#0B5C3F] text-white' : 'bg-[#E4E6EB] hover:bg-[#D8DADF]'}`}><Flashlight size={16} />Flash</button>}
                </div>
              </Section>
            )}

            <Section title="Video quality" hint="Auto picks the best quality your internet can send.">
              <div className="flex flex-wrap gap-2">
                {QUALITIES.map(item => <Choice key={item} selected={data.quality === item} onClick={() => { update('quality', item); props.onQuality(item); }}>{QUALITY_LABEL[item]}</Choice>)}
              </div>
            </Section>
            <Section title="Latency">
              <div className="grid gap-2">
                {LATENCY.map(item => (
                  <Choice key={item.value} selected={data.latency === item.value} onClick={() => update('latency', item.value)} className="text-left">
                    <span className="block">{item.label}</span><span className="block text-xs font-normal text-[#65676B]">{item.hint}</span>
                  </Choice>
                ))}
              </div>
            </Section>
            <Section title="Test connection" hint="Checks how fast this device can send video.">
              <div className="flex flex-wrap items-center gap-3">
                <button type="button" onClick={() => void testConnection()} disabled={netBusy} className="inline-flex h-10 items-center gap-2 rounded-lg bg-[#E4E6EB] px-3 text-sm font-semibold hover:bg-[#D8DADF] disabled:opacity-50"><Wifi size={16} />{netBusy ? 'Testing…' : net ? 'Test again' : 'Test connection'}</button>
                {net && (
                  <p role="status" className="flex items-center gap-2 text-sm font-semibold">
                    <span className={`h-3 w-3 rounded-full ${net.level === 'good' ? 'bg-[#31A24C]' : net.level === 'ok' ? 'bg-[#F7B928]' : 'bg-[#E41E3F]'}`} />
                    {net.level === 'good' ? 'Excellent connection' : net.level === 'ok' ? 'OK connection — 720p or lower is best' : net.kbps ? 'Weak connection — try Wi-Fi or 480p' : 'Could not test. Check your internet.'}
                    {net.kbps > 0 && <span className="font-normal text-[#65676B]">· {net.kbps >= 1000 ? `${(net.kbps / 1000).toFixed(1)} Mbps` : `${net.kbps} kbps`}</span>}
                  </p>
                )}
              </div>
            </Section>
          </>
        )}

        {step === 3 && (
          <>
            <Section title="Engagement" hint="Choose what viewers can do during your live.">
              <div className="divide-y divide-[#F0F2F5]">
                {FEATURES.map(item => (
                  <label key={item.key} className="flex items-center justify-between gap-3 py-3">
                    <span><span className="block text-sm font-semibold">{item.label}</span><span className="block text-xs text-[#65676B]">{item.hint}</span></span>
                    <Toggle checked={data.features[item.key]} onChange={value => setData(current => ({ ...current, features: { ...current.features, [item.key]: value } }))} label={item.label} />
                  </label>
                ))}
              </div>
            </Section>
            {data.features.shopping && (
              <Section title="Products to show" hint="Pick up to 10 of your Marketplace items.">
                {products === null ? <p className="text-sm text-[#65676B]">Loading your items…</p> : products.length === 0 ? (
                  <p className="text-sm text-[#65676B]">You have no Marketplace items yet. Add items in Marketplace first.</p>
                ) : (
                  <ul className="grid gap-2">
                    {products.map(item => {
                      const picked = data.productIds.includes(item.id);
                      return (
                        <li key={item.id}>
                          <button type="button" onClick={() => setData(current => ({ ...current, productIds: picked ? current.productIds.filter(id => id !== item.id) : current.productIds.length >= 10 ? current.productIds : [...current.productIds, item.id] }))}
                            aria-pressed={picked} className={`flex w-full items-center gap-3 rounded-lg border p-2 text-left ${picked ? 'border-[#0B5C3F] bg-[#E7F1EC]' : 'border-[#DADDE1] hover:bg-[#F0F2F5]'}`}>
                            {item.photo ? <img src={item.photo} alt="" className="h-12 w-12 shrink-0 rounded-md object-cover" /> : <span className="h-12 w-12 shrink-0 rounded-md bg-[#F0F2F5]" />}
                            <span className="min-w-0 flex-1"><span className="block truncate text-sm font-semibold">{item.title}</span><span className="block text-xs text-[#65676B]">{item.currency === 'SLE' || item.currency === 'Le' ? 'Le' : item.currency} {item.price.toLocaleString()}</span></span>
                            {picked && <Check size={18} className="shrink-0 text-[#0B5C3F]" />}
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </Section>
            )}
            <Section title="Summary">
              <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
                <dt className="text-[#65676B]">Title</dt><dd className="min-w-0 break-words font-semibold">{data.title || '—'}</dd>
                <dt className="text-[#65676B]">Category</dt><dd>{data.category} · {data.location || 'No location'}</dd>
                <dt className="text-[#65676B]">Visibility</dt><dd className="capitalize">{data.visibility}{data.ageRestricted ? ' · 18+' : ''}{data.madeForKids ? ' · Made for kids' : ''}</dd>
                <dt className="text-[#65676B]">Source</dt><dd>{data.streamType === 'camera' ? 'Phone camera' : data.streamType === 'screen' ? 'Screen share' : 'OBS / Streamlabs'} · {QUALITY_LABEL[data.quality]}</dd>
                <dt className="text-[#65676B]">When</dt><dd>{data.schedule ? new Date(data.scheduledAt).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : 'Now'}</dd>
              </dl>
            </Section>
          </>
        )}
      </div>

      {/* Footer */}
      <footer className="border-t border-[#E4E6EB] px-4 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-3 sm:px-6">
        {error && <p role="alert" className="mb-2 rounded-lg bg-[#FFF4E5] px-3 py-2 text-sm text-[#1A1A1A]">{error}</p>}
        {step < 3 ? (
          <button type="button" onClick={() => goTo(step + 1)} className="h-12 w-full rounded-lg bg-[#0B5C3F] text-[15px] font-semibold text-white hover:bg-[#094A33]">Next</button>
        ) : (
          <button type="button" onClick={() => void finish()} disabled={busy} className="flex h-12 w-full items-center justify-center gap-2 rounded-lg bg-[#0B5C3F] text-[15px] font-bold text-white hover:bg-[#094A33] disabled:opacity-60">
            {data.schedule ? <Calendar size={18} /> : <Radio size={18} />}
            {busy ? (data.schedule ? 'Scheduling…' : 'Starting…') : data.schedule ? 'SCHEDULE LIVE' : data.streamType === 'software' ? 'GO LIVE WITH OBS' : 'GO LIVE NOW'}
          </button>
        )}
      </footer>
    </div>
  );
};
