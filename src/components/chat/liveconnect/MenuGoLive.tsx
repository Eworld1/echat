import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link2, Lock, Mic, MicOff, Radio, SwitchCamera, Users, Video, VideoOff, X } from 'lucide-react';
import { closeLiveSession, startLive, type LiveAudience } from '../../../services/liveConnect';
import { useAuth } from '../../../context/AuthContext';
import { useBackButton } from '../../../hooks/useBackButton';

const GREEN = '#0B5C3F';
const LIVE_RED = '#E41E3F';

const AUDIENCES: { id: LiveAudience; label: string; line: string; icon: React.ReactNode }[] = [
  { id: 'friends', label: 'Friends', line: 'Only your accepted Echat Chat friends can watch.', icon: <Users size={19} /> },
  { id: 'link', label: 'Link access', line: 'Your friends, and anyone on Echat you send the link to.', icon: <Link2 size={19} /> },
  { id: 'private', label: 'Private', line: 'Only you see this preview. Nothing is broadcast.', icon: <Lock size={19} /> }
];

/**
 * Chats ⋮ > Go live: the camera preview first (front / back, microphone, camera), a title, and who can watch.
 * Private stays on this phone: the preview only, nothing is sent anywhere. The preview's camera is let go
 * before the live starts (the live opens its own), and whenever this screen closes.
 */
export const MenuGoLive: React.FC = () => {
  const { user } = useAuth();
  const friendCount = (user?.friends || []).length;
  const [facing, setFacing] = useState<'user' | 'environment'>('user');
  const [mic, setMic] = useState(true);
  const [cam, setCam] = useState(true);
  const [title, setTitle] = useState('');
  const [audience, setAudience] = useState<LiveAudience>('friends');
  // Link access only: people without an Echat account may watch too (off unless turned on here).
  const [guests, setGuests] = useState(false);
  const [problem, setProblem] = useState('');
  const [ready, setReady] = useState(false);
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);

  const stopPreview = useCallback(() => {
    streamRef.current?.getTracks().forEach(track => track.stop());
    streamRef.current = null;
    if (videoRef.current) videoRef.current.srcObject = null;
  }, []);
  const close = useCallback(() => { stopPreview(); closeLiveSession(); }, [stopPreview]);
  useBackButton(true, close, 'menu-go-live');

  // The preview: this side's camera (and the microphone, to ask for it now rather than mid-live).
  useEffect(() => {
    let cancelled = false;
    setReady(false);
    stopPreview();
    if (!navigator.mediaDevices?.getUserMedia) { setProblem('This browser can\'t use the camera. Open Echat Chat in Chrome or Safari.'); return; }
    navigator.mediaDevices.getUserMedia({ video: { facingMode: facing }, audio: true }).then(stream => {
      if (cancelled) { stream.getTracks().forEach(track => track.stop()); return; }
      streamRef.current = stream;
      stream.getAudioTracks().forEach(track => { track.enabled = mic; });
      stream.getVideoTracks().forEach(track => { track.enabled = cam; });
      if (videoRef.current) videoRef.current.srcObject = stream;
      setProblem('');
      setReady(true);
    }).catch(() => { if (!cancelled) setProblem('Allow the camera and microphone for Echat Chat, then try again.'); });
    return () => { cancelled = true; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [facing]);
  useEffect(() => stopPreview, [stopPreview]);
  useEffect(() => { streamRef.current?.getAudioTracks().forEach(track => { track.enabled = mic; }); }, [mic]);
  useEffect(() => { streamRef.current?.getVideoTracks().forEach(track => { track.enabled = cam; }); }, [cam]);

  const noFriends = audience === 'friends' && friendCount === 0;
  const canGo = !noFriends && audience !== 'private';
  const note = audience === 'private' ? 'Private: this is a preview only. Nobody can watch.'
    : noFriends ? 'You have no friends on Echat Chat yet. Add friends, or choose Link access.'
    : audience === 'friends' ? `Your ${friendCount} ${friendCount === 1 ? 'friend' : 'friends'} can watch. They get a notification.`
    : guests ? 'Your friends get a notification. Anyone with the link can watch, even without Echat (they can\'t comment).'
    : 'Your friends get a notification. Share the link with anyone else on Echat.';
  const go = () => {
    if (!canGo) return; // Private never goes live
    stopPreview();
    startLive({ source: { kind: 'menu', id: '' }, chatName: title.trim() || 'Live', title: title.trim(), includeChat: false, friendIds: [], audience, guests: audience === 'link' && guests, start: { facing, mic, cam } });
  };

  return (
    <div className="fixed inset-0 z-[300] flex flex-col bg-black text-white" role="dialog" aria-modal="true" aria-label="Go live" data-testid="menu-live-setup">
      {/* The preview, edge to edge (mirrored for the front camera, like a mirror). */}
      <div className="relative min-h-0 flex-1">
        <video ref={videoRef} autoPlay playsInline muted data-testid="menu-live-preview" data-ready={ready ? 'true' : 'false'} className={`h-full w-full object-cover ${cam ? '' : 'invisible'}`} style={facing === 'user' ? { transform: 'scaleX(-1)' } : undefined} />
        {(!cam || problem || !ready) && (
          <div className="absolute inset-0 grid place-items-center px-8 text-center">
            <p className="text-[15px] text-white/80" data-testid="menu-live-camera-note">{problem || (!cam ? 'Your camera is off' : 'Starting your camera…')}</p>
          </div>
        )}
        <header className="absolute inset-x-0 top-0 flex items-center gap-2 px-3 pt-[max(12px,env(safe-area-inset-top))]">
          <span className="flex h-7 items-center gap-1.5 rounded-md bg-black/55 px-2 text-[12px] font-bold tracking-wide"><Radio size={14} style={{ color: LIVE_RED }} />Preview</span>
          <button type="button" onClick={close} aria-label="Close" data-testid="menu-live-close" className="ml-auto grid h-9 w-9 place-items-center rounded-full bg-black/55"><X size={20} /></button>
        </header>
        <div className="absolute inset-x-0 bottom-3 flex items-center justify-center gap-3">
          <PreviewButton label="Switch camera" testId="menu-live-flip" onClick={() => setFacing(side => (side === 'user' ? 'environment' : 'user'))} disabled={!ready || !cam}><SwitchCamera size={22} /></PreviewButton>
          <PreviewButton label={mic ? 'Mute microphone' : 'Unmute microphone'} testId="menu-live-mic" off={!mic} onClick={() => setMic(on => !on)} disabled={!ready}>{mic ? <Mic size={22} /> : <MicOff size={22} />}</PreviewButton>
          <PreviewButton label={cam ? 'Turn camera off' : 'Turn camera on'} testId="menu-live-camera" off={!cam} onClick={() => setCam(on => !on)} disabled={!ready}>{cam ? <Video size={22} /> : <VideoOff size={22} />}</PreviewButton>
        </div>
      </div>

      {/* Title and who can watch. */}
      <div className="max-h-[52dvh] shrink-0 overflow-y-auto rounded-t-xl bg-white px-4 pb-[max(14px,env(safe-area-inset-bottom))] pt-3 text-[#1A1A1A] sm:mx-auto sm:mb-4 sm:w-full sm:max-w-md sm:rounded-xl">
        <label className="block text-[13px] font-semibold text-[#65676B]" htmlFor="menu-live-title">Title</label>
        <input id="menu-live-title" data-testid="menu-live-title" value={title} onChange={event => setTitle(event.target.value.slice(0, 80))} placeholder="What's happening?" className="mt-1 h-11 w-full rounded-lg border border-[#DADDE1] px-3 text-[15px] outline-none focus:border-[#0B5C3F]" />
        <p className="mt-4 text-[13px] font-semibold text-[#65676B]">Who can watch</p>
        <div role="radiogroup" aria-label="Who can watch" className="mt-1">
          {AUDIENCES.map(option => (
            <button key={option.id} type="button" role="radio" aria-checked={audience === option.id} onClick={() => setAudience(option.id)} data-testid={`menu-live-audience-${option.id}`} className="flex min-h-14 w-full items-center gap-3 rounded-lg px-1 text-left hover:bg-[#F0F2F5]">
              <span className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-[#E7F1EC] text-[#0B5C3F]">{option.icon}</span>
              <span className="min-w-0 flex-1"><span className="block text-[15px] font-medium">{option.label}</span><span className="block text-[13px] text-[#65676B]">{option.line}</span></span>
              <span className={`grid h-5 w-5 shrink-0 place-items-center rounded-full border-2 ${audience === option.id ? 'border-[#0B5C3F]' : 'border-[#BCC0C4]'}`}>{audience === option.id && <span className="h-2.5 w-2.5 rounded-full" style={{ background: GREEN }} />}</span>
            </button>
          ))}
        </div>
        {audience === 'link' && <GuestSwitch on={guests} onChange={setGuests} />}
        <p className="mt-3 text-[13px] text-[#65676B]" data-testid="menu-live-note">{note}</p>
        <button type="button" onClick={go} disabled={!canGo || !ready} data-testid="menu-live-go" className="mt-2 flex h-12 w-full items-center justify-center gap-2 rounded-lg text-[16px] font-semibold text-white disabled:opacity-50" style={{ background: GREEN }}>
          <Radio size={19} />{audience === 'private' ? 'Preview only' : 'Go live'}
        </button>
      </div>
    </div>
  );
};

/** Link access: "Let people without Echat watch" (watch and read comments only; up to 50 at a time). */
export const GuestSwitch: React.FC<{ on: boolean; onChange: (on: boolean) => void; disabled?: boolean }> = ({ on, onChange, disabled }) => (
  <button type="button" role="switch" aria-checked={on} disabled={disabled} onClick={() => onChange(!on)} data-testid="live-guests-switch" className="mt-2 flex min-h-14 w-full items-center gap-3 rounded-lg px-1 text-left hover:bg-[#F0F7F3] disabled:opacity-60">
    <span className="min-w-0 flex-1"><span className="block text-[15px] font-medium text-[#1A1A1A]">Let people without Echat watch</span><span className="block text-[13px] text-[#65676B]">They watch and read comments, but can't comment. Up to 50 at a time.</span></span>
    <span className={`flex h-6 w-11 shrink-0 items-center rounded-full p-0.5 transition-colors ${on ? 'justify-end' : 'justify-start bg-[#CED0D4]'}`} style={on ? { background: GREEN } : undefined}><span className="h-5 w-5 rounded-full bg-white" /></span>
  </button>
);

const PreviewButton: React.FC<{ label: string; testId: string; onClick: () => void; disabled?: boolean; off?: boolean; children: React.ReactNode }> = ({ label, testId, onClick, disabled, off, children }) => (
  <button type="button" onClick={onClick} disabled={disabled} aria-label={label} aria-pressed={off} data-testid={testId} title={label}
    className={`grid h-12 w-12 place-items-center rounded-full disabled:opacity-40 ${off ? 'bg-white text-black' : 'bg-black/55 text-white active:bg-black/70'}`}>{children}</button>
);
