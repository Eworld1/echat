import React, { useEffect, useRef, useState } from 'react';
import { collection, getDocs, limit, query, where } from 'firebase/firestore';
import {
  Calendar, Camera, Check, ChevronLeft, ChevronRight, Copy, Eye, EyeOff, Flashlight, Globe, Image as ImageIcon, Laptop, Link2, MapPin, Mic, MicOff, Monitor, Pencil, Radio,
  RefreshCw, Settings, Smartphone, SwitchCamera, Upload, Wifi, X
} from 'lucide-react';
import { db } from '../../services/firebase';
import { uploadToCloudinary } from '../../services/upload';
import { api, type LiveSetupPayload } from '../../services/api';
import { LIVE_CATEGORIES, LIVE_LOCATIONS } from '../../services/liveDiscovery';
import { friendlyError } from '../../services/friendlyError';
import { fitFor, useBoxSize, useCameraReport, useVideoAspect } from './videoShape';
import { BlurFill } from './BlurFill';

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

interface StreamKeyInfo { key: string; serverUrl: string; loading: boolean; error: string; notice: string; visible: boolean; onToggleVisible: () => void; onCopy: (value: string, label: string) => void; onRegenerate: () => void; onRetry: () => void;
  /** No key yet (opening this page never makes one): show "Create my stream key". */
  missing?: boolean; onCreate?: () => void }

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
  const [panel, setPanel] = useState<null | 'settings' | 'laptop'>(null);
  const [collapsed, setCollapsed] = useState(false);
  const [privacyOpen, setPrivacyOpen] = useState(false);
  const laptopFromRef = useRef<LiveSetupPayload['streamType']>('camera');
  const [data, setData] = useState<LiveSetupData>(() => defaultLiveSetup(userName, defaultLocation));
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [thumbBusy, setThumbBusy] = useState('');
  const [net, setNet] = useState<{ kbps: number; level: 'good' | 'ok' | 'poor' } | null>(null);
  const [netBusy, setNetBusy] = useState(false);
  const [torchOn, setTorchOn] = useState(false);
  const [products, setProducts] = useState<{ id: string; title: string; price: number; currency: string; photo: string }[] | null>(null);
  const previewRef = useRef<HTMLVideoElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const previewAspect = useVideoAspect(previewRef, 0);
  const stageSize = useBoxSize(stageRef);
  const previewFit = fitFor(previewAspect, stageSize.width, stageSize.height);
  const cameraReport = useCameraReport();
  const fileRef = useRef<HTMLInputElement | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);

  const update = <K extends keyof LiveSetupData>(key: K, value: LiveSetupData[K]) => setData(current => ({ ...current, [key]: value }));
  useEffect(() => {
    try { const draft: Partial<LiveSetupData> = { ...data }; delete draft.schedule; delete draft.scheduledAt; localStorage.setItem(DRAFT_KEY, JSON.stringify(draft)); } catch { /* storage full / private */ }
  }, [data]);
  // Tell Go Live the source from the start too (a saved draft may already say OBS), so the
  // Server URL and Stream Key are loaded before Step 2 opens.
  useEffect(() => { props.onStreamType(data.streamType); }, [data.streamType]); // eslint-disable-line react-hooks/exhaustive-deps

  // Camera preview
  useEffect(() => {
    const el = previewRef.current;
    if (!el) return;
    if (el.srcObject !== stream) el.srcObject = stream;
    el.play().catch(() => {});
  }, [stream, streamVersion, panel, data.streamType]);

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
    if (!video || !video.videoWidth) { setError('Turn on your camera first (choose Phone camera).'); return; }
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

  const validate = (): string => {
    if (!data.title.trim()) return 'Add a title for your live.';
    if (!data.location) return 'Choose your location.';
    if (data.schedule) {
      const when = new Date(data.scheduledAt).getTime();
      if (!Number.isFinite(when) || when < Date.now() + 60_000) return 'Choose a date and time in the future.';
    }
    return '';
  };

  const finish = async () => {
    const problem = validate();
    if (problem) { setError(problem); setCollapsed(false); return; }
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

  const isSoftware = data.streamType === 'software';
  const visibilityInfo = { public: ['Public', 'Anyone can watch'], unlisted: ['Unlisted', 'Only people with the link'], private: ['Private', 'Not shown in Live lists'] } as const;
  const goLabel = busy ? (data.schedule ? 'Scheduling…' : 'Starting…') : data.schedule ? 'Schedule Live' : isSoftware ? 'Go Live from Laptop' : 'Go Live';
  /** Opens "Stream from Laptop": the key is loaded for this account only (the camera is paused meanwhile). */
  const openLaptop = () => { laptopFromRef.current = data.streamType; update('streamType', 'software'); setPanel('laptop'); };
  const closeLaptop = () => { if (laptopFromRef.current !== 'software') update('streamType', laptopFromRef.current); setPanel(null); };
  const railButton = (label: string, icon: React.ReactNode, onClick: () => void, pressed?: boolean) => (
    <button type="button" onClick={onClick} aria-pressed={pressed} aria-label={label} className="flex w-14 flex-col items-center gap-1 text-[11px] font-semibold text-white">
      <span className={`grid h-11 w-11 place-items-center rounded-full ${pressed ? 'bg-[#0B5C3F]' : 'bg-black/45'}`}>{icon}</span>
      <span className="drop-shadow">{label}</span>
    </button>
  );

  const settings = (
    <div className="absolute inset-0 z-40 flex flex-col bg-white text-[#1A1A1A]" role="dialog" aria-label="Live settings" data-testid="live-setup-settings">
      <header className="flex items-center gap-2 border-b border-[#E4E6EB] px-3 pb-3 pt-[max(0.75rem,env(safe-area-inset-top))]">
        <button type="button" onClick={() => setPanel(null)} aria-label="Back" className="grid h-10 w-10 place-items-center rounded-full hover:bg-[#F0F2F5]"><ChevronLeft size={22} /></button>
        <h2 className="min-w-0 flex-1 text-lg font-bold">Live settings</h2>
        <button type="button" onClick={() => setPanel(null)} className="h-10 rounded-lg bg-[#0B5C3F] px-4 text-sm font-semibold text-white">Done</button>
      </header>
      <div ref={bodyRef} className="min-h-0 flex-1 overflow-y-auto px-4 pb-6 sm:px-6">
        <Section title="Description">
          <textarea value={data.description} onChange={event => update('description', event.target.value.slice(0, 2000))} rows={3} placeholder="What will you talk about? Add links or times." aria-label="Description"
            className="w-full resize-none rounded-lg border border-[#DADDE1] p-3 text-[15px] outline-none focus:border-[#0B5C3F]" />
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
        <Section title="Schedule">
          <label className="flex items-center justify-between gap-3">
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
        <Section title="How will you go live?">
          <div className="grid gap-2 sm:grid-cols-3">
            {([
              ['camera', 'Phone camera', 'Live from this phone or webcam.', <Smartphone key="i" size={18} />],
              ['screen', 'Screen share', 'Show your screen (computer browsers).', <Monitor key="i" size={18} />],
              ['software', 'Laptop (OBS)', 'Use your stream key in OBS or Streamlabs.', <Laptop key="i" size={18} />]
            ] as const).map(([value, label, hint, icon]) => (
              <Choice key={value} selected={data.streamType === value} onClick={() => update('streamType', value)} className="text-left">
                <span className="flex items-center gap-2">{icon}{label}</span><span className="mt-0.5 block text-xs font-normal text-[#65676B]">{hint}</span>
              </Choice>
            ))}
          </div>
          {data.streamType === 'screen' && typeof navigator.mediaDevices?.getDisplayMedia !== 'function' && (
            <p className="mt-2 rounded-lg bg-[#F0F2F5] px-3 py-2 text-xs text-[#1A1A1A]">This browser can't share the screen (most phones can't). Use a computer, or choose Phone camera.</p>
          )}
          {isSoftware && <button type="button" onClick={() => setPanel('laptop')} className="mt-2 inline-flex h-10 items-center gap-2 rounded-lg bg-[#E4E6EB] px-3 text-sm font-semibold"><Laptop size={16} />Server URL and Stream Key</button>}
        </Section>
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
        <Section title="Camera check" hint="What your camera really sends (send a screenshot of this to Echat support if the picture looks wrong).">
          {cameraReport ? (
            <dl data-testid="live-camera-check" className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
              <dt className="font-semibold">Result</dt><dd className={cameraReport.ok ? 'font-semibold text-[#0B5C3F]' : 'font-semibold text-[#E41E3F]'}>{cameraReport.ok ? 'Matches how the phone is held' : 'The camera did not turn to match the phone'}</dd>
              <dt className="font-semibold">Phone</dt><dd>{cameraReport.upright ? 'Upright' : 'Sideways'} ({cameraReport.orientation})</dd>
              <dt className="font-semibold">Frames</dt><dd>{cameraReport.frames}</dd>
              <dt className="font-semibold">Camera says</dt><dd>{cameraReport.settings}</dd>
              <dt className="font-semibold">Steps</dt><dd className="break-words">{cameraReport.steps.join(' · ')}</dd>
            </dl>
          ) : <p className="text-xs text-[#65676B]">Checking your camera…</p>}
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
      </div>
    </div>
  );

  const keyShown = streamKey.key ? (streamKey.visible ? streamKey.key : '•'.repeat(Math.min(20, streamKey.key.length))) : (streamKey.error ? 'Not loaded' : streamKey.missing && !streamKey.loading ? 'No key yet' : 'Loading…');
  const laptop = (
    <div className="absolute inset-0 z-40 flex flex-col bg-white text-[#1A1A1A]" role="dialog" aria-label="Stream from Laptop" data-testid="live-laptop">
      <header className="flex items-center gap-2 border-b border-[#E4E6EB] px-3 pb-3 pt-[max(0.75rem,env(safe-area-inset-top))]">
        <button type="button" onClick={closeLaptop} aria-label="Back" className="grid h-10 w-10 place-items-center rounded-full hover:bg-[#F0F2F5]"><ChevronLeft size={22} /></button>
        <h2 className="min-w-0 flex-1 text-lg font-bold">Stream from Laptop</h2>
        <span className="rounded-md bg-[#E7F1EC] px-2 py-1 text-xs font-bold text-[#0B5C3F]">OBS</span>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4 sm:px-6">
        <div className="flex flex-col items-center text-center">
          <span className="grid h-16 w-16 place-items-center rounded-full bg-[#E7F1EC] text-[#0B5C3F]"><Laptop size={30} /></span>
          <p className="mt-2 text-sm text-[#65676B]">Stream to Echat using OBS or any RTMP software. Your live shows to viewers like a phone live, with comments, likes and gifts.</p>
        </div>
        <div className="mt-4 space-y-4">
          <div>
            <p className="text-sm font-semibold">Server URL</p>
            <div className="mt-1 flex gap-2">
              <code data-testid="live-laptop-server" className="flex min-w-0 flex-1 items-center gap-2 truncate rounded-lg border border-[#DADDE1] bg-[#F7F8FA] px-3 py-2.5 text-sm"><Link2 size={15} className="shrink-0 text-[#65676B]" /><span className="truncate">{streamKey.serverUrl || (streamKey.error ? 'Not loaded' : streamKey.missing && !streamKey.loading ? 'Shown after you create a key' : 'Loading…')}</span></code>
              <button type="button" onClick={() => streamKey.onCopy(streamKey.serverUrl, 'Server URL')} disabled={!streamKey.serverUrl} className="inline-flex h-11 shrink-0 items-center gap-1.5 rounded-lg bg-[#0B5C3F] px-3 text-sm font-semibold text-white disabled:opacity-50"><Copy size={15} />Copy</button>
            </div>
          </div>
          <div>
            <p className="text-sm font-semibold">Stream Key</p>
            <div className="mt-1 flex gap-2">
              <code aria-label="Stream key value" data-testid="live-laptop-key" className="min-w-0 flex-1 truncate rounded-lg border border-[#DADDE1] bg-[#F7F8FA] px-3 py-2.5 text-sm">{keyShown}</code>
              <button type="button" onClick={streamKey.onToggleVisible} disabled={!streamKey.key} aria-label={streamKey.visible ? 'Hide stream key' : 'Show stream key'} className="grid h-11 w-11 shrink-0 place-items-center rounded-lg bg-[#E4E6EB] disabled:opacity-50">{streamKey.visible ? <EyeOff size={17} /> : <Eye size={17} />}</button>
              <button type="button" onClick={() => streamKey.onCopy(streamKey.key, 'Stream key')} disabled={!streamKey.key} className="inline-flex h-11 shrink-0 items-center gap-1.5 rounded-lg bg-[#0B5C3F] px-3 text-sm font-semibold text-white disabled:opacity-50"><Copy size={15} />Copy</button>
            </div>
            <p className="mt-1 text-xs text-[#65676B]">Keep your stream key private. Only you can see it. Anyone who has it can stream as you.</p>
          </div>
          {streamKey.missing && !streamKey.key
            ? <button type="button" data-testid="live-laptop-create" onClick={streamKey.onCreate} disabled={streamKey.loading} className="flex h-11 w-full items-center justify-center gap-2 rounded-lg bg-[#0B5C3F] text-sm font-semibold text-white disabled:opacity-50"><Link2 size={15} />Create my stream key</button>
            : <button type="button" onClick={streamKey.onRegenerate} disabled={streamKey.loading || !streamKey.key} className="flex h-11 w-full items-center justify-center gap-2 rounded-lg border border-[#E41E3F] text-sm font-semibold text-[#E41E3F] disabled:opacity-50"><RefreshCw size={15} />Reset Key</button>}
          {streamKey.notice && <p role="status" className="text-sm font-semibold text-[#0B5C3F]">{streamKey.notice}</p>}
          {streamKey.error && <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-[#FFF4E5] px-3 py-2 text-sm">
            <span className="min-w-0 flex-1">{streamKey.error}</span>
            <button type="button" onClick={streamKey.onRetry} disabled={streamKey.loading} className="h-9 shrink-0 rounded-lg bg-white px-3 text-sm font-semibold disabled:opacity-50">Try again</button>
          </div>}
          <section className="rounded-lg bg-[#F0F2F5] p-3 text-sm">
            <p className="font-semibold">Use this key in OBS</p>
            <p className="mt-1 text-[#65676B]">Settings → Stream → Service: <b>Custom</b> → paste the Server URL and Stream Key → OK.</p>
            <ol className="mt-3 grid grid-cols-3 gap-2 text-center text-xs">
              {['Copy URL & Key', 'Paste in OBS', 'Start Streaming'].map((label, index) => (
                <li key={label} className="flex flex-col items-center gap-1"><span className="grid h-7 w-7 place-items-center rounded-full bg-[#0B5C3F] text-xs font-bold text-white">{index + 1}</span>{label}</li>
              ))}
            </ol>
          </section>
          <details className="rounded-lg border border-[#DADDE1] p-3 text-xs text-[#1A1A1A]">
            <summary className="cursor-pointer text-sm font-semibold">Best OBS settings</summary>
            <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
              <dt className="font-semibold">Bitrate</dt><dd>CBR, 4500–6000 kbps (2500 on slow internet)</dd>
              <dt className="font-semibold">Keyframe</dt><dd>2 s</dd>
              <dt className="font-semibold">Video</dt><dd>1920×1080 or 1280×720, 30 fps (1080×1920 for an upright live)</dd>
              <dt className="font-semibold">Audio</dt><dd>AAC, 48 kHz, stereo, 160 kbps</dd>
            </dl>
          </details>
        </div>
      </div>
      <footer className="border-t border-[#E4E6EB] px-4 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-3">
        {error && <p role="alert" className="mb-2 rounded-lg bg-[#FFF4E5] px-3 py-2 text-sm">{error}</p>}
        <p className="mb-2 truncate text-xs text-[#65676B]">{data.title.trim() || 'Add a title first'} · {data.category} · {data.location || 'Choose a location'}</p>
        <button type="button" data-testid="live-laptop-go" onClick={() => { if (!data.title.trim() || !data.location) { setPanel(null); setError(validate()); return; } void finish(); }} disabled={busy || !streamKey.key}
          className="flex h-12 w-full items-center justify-center gap-2 rounded-full bg-[#0B5C3F] text-[15px] font-bold text-white disabled:opacity-60"><Radio size={18} />{busy ? 'Starting…' : 'Go Live from Laptop'}</button>
        <p className="mt-1.5 text-center text-[11px] text-[#65676B]">Then press Start Streaming in OBS. You go live within a few seconds.</p>
      </footer>
    </div>
  );

  return (
    <div className="ec-human relative h-[100dvh] w-full overflow-hidden bg-black text-white sm:h-[92dvh] sm:max-w-3xl sm:rounded-lg" role="dialog" aria-modal="true" aria-label="Go Live setup" data-testid="main-live-setup">
      {/* The camera fills the screen (upright 9:16, sideways 16:9): whole face and body, never cropped or stretched */}
      <div ref={stageRef} className="absolute inset-0" data-testid="live-setup-video-box" data-fit={previewFit}>
        {isSoftware ? (
          <div className="flex h-full w-full flex-col items-center justify-center gap-2 px-8 text-center text-white/80"><Laptop size={40} /><p className="text-sm">Live from your laptop with OBS. Your camera is off on this phone.</p>
            <div className="mt-1 flex gap-2"><button type="button" onClick={() => setPanel('laptop')} className="h-9 rounded-full bg-white/15 px-4 text-sm font-semibold">Server URL and Key</button><button type="button" onClick={() => update('streamType', 'camera')} className="h-9 rounded-full bg-white px-4 text-sm font-semibold text-[#1A1A1A]">Use phone camera</button></div></div>
        ) : data.streamType === 'screen' ? (
          <div className="flex h-full w-full flex-col items-center justify-center gap-2 px-8 text-center text-white/80"><Monitor size={40} /><p className="text-sm">You choose the screen to share when you press Go Live.</p></div>
        ) : (
          <>
            <BlurFill source={previewRef} active={previewFit === 'contain' && Boolean(videoTrack)} />
            <video ref={previewRef} muted playsInline autoPlay data-testid="live-setup-video" className={`absolute inset-0 h-full w-full ${previewFit === 'cover' ? 'object-cover' : 'object-contain'} ${facingMode === 'user' ? '-scale-x-100' : ''}`} />
            {!videoTrack && <p className="absolute inset-0 grid place-items-center px-8 text-center text-sm text-white/80">Allow camera and microphone in your browser to see the preview.</p>}
          </>
        )}
      </div>

      <header className="absolute inset-x-0 top-0 z-20 flex items-center gap-2 px-3 pt-[max(0.75rem,env(safe-area-inset-top))]">
        <span className="flex h-9 items-center gap-1.5 rounded-full bg-black/45 px-3 text-sm font-bold"><Radio size={16} className="text-[#FF4D67]" />Go Live</span>
        <span className="ml-auto" />
        <button type="button" onClick={openLaptop} aria-label="Stream from Laptop" data-testid="live-setup-laptop" className="flex h-9 items-center gap-1.5 rounded-full bg-black/45 px-3 text-xs font-semibold"><Laptop size={16} />Laptop</button>
        <button type="button" onClick={() => setPanel('settings')} aria-label="Live settings" data-testid="live-setup-settings-open" className="grid h-9 w-9 place-items-center rounded-full bg-black/45"><Settings size={18} /></button>
        <button type="button" onClick={props.onClose} aria-label="Close" className="grid h-9 w-9 place-items-center rounded-full bg-black/45"><X size={18} /></button>
      </header>

      {data.streamType === 'camera' && (
        <nav aria-label="Camera controls" className="absolute right-2 top-[calc(max(0.75rem,env(safe-area-inset-top))+56px)] z-20 flex flex-col items-center gap-3">
          {railButton('Flip', <SwitchCamera size={20} />, () => void props.onFlip())}
          {railButton(micOn ? 'Mic on' : 'Mic off', micOn ? <Mic size={20} /> : <MicOff size={20} />, props.onToggleMic, !micOn)}
          {torchSupported && railButton('Flash', <Flashlight size={20} />, () => void toggleTorch(), torchOn)}
        </nav>
      )}

      {/* Bottom sheet: title, privacy, category, location, Go Live (tap the handle to see the whole camera) */}
      <section aria-label="Live details" className="absolute inset-x-0 bottom-0 z-20 rounded-t-2xl bg-white px-4 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-1.5 text-[#1A1A1A]">
        <button type="button" onClick={() => setCollapsed(value => !value)} aria-label={collapsed ? 'Show live details' : 'Hide live details'} aria-expanded={!collapsed} className="mx-auto mb-1 flex h-5 w-full items-center justify-center"><span className="h-1 w-10 rounded-full bg-[#BCC0C4]" /></button>
        {!collapsed && <div className="space-y-2.5">
          <label className="flex items-center gap-2 rounded-lg border border-[#DADDE1] px-3 focus-within:border-[#0B5C3F]">
            <Pencil size={16} className="shrink-0 text-[#65676B]" />
            <input value={data.title} onChange={event => update('title', event.target.value.slice(0, 120))} placeholder="Add a title…" aria-label="Live title" className="h-11 min-w-0 flex-1 bg-transparent text-[15px] outline-none" />
          </label>
          <div className="relative">
            <button type="button" onClick={() => setPrivacyOpen(open => !open)} aria-expanded={privacyOpen} aria-label="Who can watch" className="flex w-full items-center gap-3 rounded-lg px-1 py-1 text-left hover:bg-[#F0F2F5]">
              <Globe size={20} className="shrink-0 text-[#65676B]" />
              <span className="min-w-0 flex-1"><span className="block text-sm font-semibold">{visibilityInfo[data.visibility][0]}</span><span className="block text-xs text-[#65676B]">{visibilityInfo[data.visibility][1]}</span></span>
              <ChevronRight size={18} className={`shrink-0 text-[#65676B] transition-transform ${privacyOpen ? 'rotate-90' : ''}`} />
            </button>
            {privacyOpen && <div className="mt-1 grid grid-cols-3 gap-1.5">
              {(['public', 'unlisted', 'private'] as const).map(value => <Choice key={value} selected={data.visibility === value} onClick={() => { update('visibility', value); setPrivacyOpen(false); }}>{visibilityInfo[value][0]}</Choice>)}
            </div>}
          </div>
          <div className="-mx-4 flex gap-1.5 overflow-x-auto px-4 [scrollbar-width:none]" role="group" aria-label="Category">
            {LIVE_CATEGORIES.map(item => <button key={item} type="button" aria-pressed={data.category === item} onClick={() => update('category', item)} className={`h-8 shrink-0 rounded-full px-3 text-[13px] font-semibold ${data.category === item ? 'bg-[#0B5C3F] text-white' : 'bg-[#F0F2F5] text-[#1A1A1A]'}`}>{item}</button>)}
          </div>
          <div className="-mx-4 flex items-center gap-1.5 overflow-x-auto px-4 [scrollbar-width:none]" role="group" aria-label="Location">
            <MapPin size={16} className="shrink-0 text-[#65676B]" />
            {LIVE_LOCATIONS.map(item => <button key={item} type="button" aria-pressed={data.location === item} onClick={() => update('location', item)} className={`h-8 shrink-0 rounded-full border px-3 text-[13px] font-semibold ${data.location === item ? 'border-[#0B5C3F] bg-[#E7F1EC] text-[#0B5C3F]' : 'border-[#DADDE1] bg-white text-[#1A1A1A]'}`}>{item}</button>)}
          </div>
          {data.schedule && <p className="flex items-center gap-1.5 text-xs font-semibold text-[#0B5C3F]"><Calendar size={14} />Scheduled: {new Date(data.scheduledAt).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</p>}
        </div>}
        {error && <p role="alert" className="mt-2 rounded-lg bg-[#FFF4E5] px-3 py-2 text-sm">{error}</p>}
        <button type="button" data-testid="live-setup-go" onClick={() => void finish()} disabled={busy} className="mt-3 flex h-12 w-full items-center justify-center gap-2 rounded-full bg-[#0B5C3F] text-base font-bold text-white hover:bg-[#094A33] disabled:opacity-60">
          {data.schedule ? <Calendar size={18} /> : <Radio size={18} />}{goLabel}
        </button>
        <p className="mt-1.5 text-center text-[11px] text-[#65676B]">By going live you agree to the Echat Community Guidelines.</p>
      </section>

      {panel === 'settings' && settings}
      {panel === 'laptop' && laptop}
    </div>
  );
};
