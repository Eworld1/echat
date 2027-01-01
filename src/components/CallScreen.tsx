import React, { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
  Check,
  Grid3x3,
  Lock,
  MessageCircle,
  Mic,
  MicOff,
  Minimize2,
  MoreHorizontal,
  Phone,
  PhoneOff,
  Search,
  SwitchCamera,
  UserMinus,
  UserPlus,
  Video,
  VideoOff,
  Volume2,
  Wand2,
  X
} from 'lucide-react';
import { EFFECTS, cameraEffectsAllowed, supportedEffects, type CameraEffect } from '../services/cameraEffects';
import { useSocket, type GroupMemberState } from '../context/SocketContext';
import { useAuth } from '../context/AuthContext';
import { useBackButton } from '../hooks/useBackButton';
import { initialsAvatar } from '../utils/avatar';
import { api } from '../services/api';
import { callOutputVolume, listCallCameras } from '../services/calls';
import { callDiagnostics } from '../services/callDiagnostics';
import { CallDebugPanel } from './CallDebugPanel';
import type { User } from '../types';

const GREEN = '#0B5C3F';
const RED = '#E53935';
const MAX_PEOPLE = 8;

/** Quiet Echat pattern on the dark call background (flat outlines, no glow). */
const PATTERN = `url("data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="120" fill="none" stroke="#ffffff" stroke-opacity="0.04" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
  '<path d="M14 16h24a6 6 0 0 1 6 6v12a6 6 0 0 1-6 6H26l-8 7v-7h-4a6 6 0 0 1-6-6V22a6 6 0 0 1 6-6z"/>' +
  '<path d="M84 70c3 0 5 2 5 5v3a3 3 0 0 1-3 3c-12 0-22-10-22-22a3 3 0 0 1 3-3h3c3 0 5 2 5 5l-2 4a14 14 0 0 0 7 7z"/>' +
  '<circle cx="92" cy="22" r="8"/><path d="M20 84l8 8 14-16"/><path d="M60 104h20M70 94v20"/></svg>'
)}")`;

const avatarOf = (name: string, avatar?: string) => avatar || initialsAvatar(name || '');
/**
 * Echat Chat (the messaging app at /chat) has the newer call design, the same as its group calls
 * (Echat Conference): plain dark screen, one row of round buttons. The main Echat app keeps its own look.
 */
const inChatApp = () => typeof window !== 'undefined' && /^\/chat(\/|$)/.test(window.location.pathname);
const CHAT_DARK = '#0B141A';

/** Echat Chat call button: a plain round button (the name is for screen readers and the tooltip). */
const ChatButton: React.FC<{ label: string; onClick: () => void; active?: boolean; danger?: boolean; dim?: boolean; children: React.ReactNode }> = ({ label, onClick, active, danger, dim, children }) => (
  <button type="button" onClick={onClick} aria-label={label} aria-pressed={active} title={label}
    className={`grid h-14 w-14 shrink-0 place-items-center rounded-full transition-colors active:scale-95 ${danger ? 'bg-[#E5343A] text-white active:bg-[#C82A30]' : active ? 'bg-white text-[#0B141A]' : 'bg-[#2A3942] text-white active:bg-[#3B4A54]'} ${dim ? 'opacity-40' : ''}`}>
    {children}
  </button>
);
const formatTime = (secs: number) => {
  const h = Math.floor(secs / 3600);
  const m = Math.floor((secs % 3600) / 60);
  const s = secs % 60;
  return `${h ? `${h}:` : ''}${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
};
const liveVideo = (stream?: MediaStream | null) => Boolean(stream?.getVideoTracks().some(track => track.readyState === 'live' && !track.muted));

/** <video> that follows a stream. Sound always comes from separate <audio> elements. */
const StreamVideo: React.FC<{ stream: MediaStream | null; mirror?: boolean; className?: string; version?: number }> = ({ stream, mirror, className = '', version }) => {
  const ref = useRef<HTMLVideoElement | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (el.srcObject !== stream) el.srcObject = stream;
    el.muted = true;
    el.play().catch(() => {});
  }, [stream, version]);
  return <video ref={ref} autoPlay playsInline muted className={`h-full w-full bg-black object-cover ${mirror ? '-scale-x-100' : ''} ${className}`} />;
};

const RoundButton: React.FC<{ label: string; onClick: () => void; active?: boolean; green?: boolean; danger?: boolean; dim?: boolean; children: React.ReactNode }> = ({ label, onClick, active, green, danger, dim, children }) => (
  <button type="button" onClick={onClick} aria-label={label} aria-pressed={active} className={`flex flex-col items-center gap-2 ${dim ? 'opacity-50' : ''}`}>
    <span
      className={`grid h-14 w-14 place-items-center rounded-full transition-colors active:scale-95 ${danger || (active && green) ? 'text-white' : active ? 'bg-white text-[#1A1A1A]' : 'bg-[#2B2F2E] text-white hover:bg-[#363B3A]'}`}
      style={danger ? { backgroundColor: RED } : active && green ? { backgroundColor: GREEN } : undefined}
    >
      {children}
    </span>
    <span className="text-xs font-medium text-white/85">{label}</span>
  </button>
);

/** WhatsApp-style video call button: small, round, see-through (icon only; the label is for screen readers). */
const FloatButton: React.FC<{ label: string; onClick: () => void; active?: boolean; danger?: boolean; dim?: boolean; children: React.ReactNode }> = ({ label, onClick, active, danger, dim, children }) => (
  <button type="button" onClick={event => { event.stopPropagation(); onClick(); }} aria-label={label} aria-pressed={active} title={label}
    className={`grid h-12 w-12 shrink-0 place-items-center rounded-full backdrop-blur-sm transition active:scale-95 ${danger ? 'text-white' : active ? 'bg-white/90 text-[#1A1A1A]' : 'bg-black/35 text-white'} ${dim ? 'opacity-50' : ''}`}
    style={danger ? { backgroundColor: RED } : undefined}>
    {children}
  </button>
);

type PipCorner = 'tl' | 'tr' | 'bl' | 'br';

const Sheet: React.FC<{ title: string; onClose: () => void; children: React.ReactNode; tall?: boolean }> = ({ title, onClose, children, tall }) => (
  <div className="fixed inset-0 z-[10001] flex items-end justify-center bg-black/50" onClick={onClose}>
    <div
      className={`w-full max-w-md rounded-t-lg bg-[#1A1A1A] pb-[max(1rem,env(safe-area-inset-bottom))] text-white ${tall ? 'flex h-[85dvh] flex-col' : ''}`}
      onClick={event => event.stopPropagation()}
      role="dialog"
      aria-label={title}
    >
      <div className="flex items-center justify-between border-b border-white/10 px-4 py-3">
        <h3 className="text-base font-semibold">{title}</h3>
        <button type="button" onClick={onClose} aria-label="Close" className="grid h-9 w-9 place-items-center rounded-full hover:bg-white/10"><X size={20} /></button>
      </div>
      {children}
    </div>
  </div>
);

const SheetRow: React.FC<{ icon: React.ReactNode; label: string; hint?: string; onClick: () => void; testId?: string }> = ({ icon, label, hint, onClick, testId }) => (
  <button type="button" onClick={onClick} data-testid={testId} className="flex w-full items-center gap-4 px-4 py-3 text-left hover:bg-white/5">
    <span className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-[#2B2F2E]">{icon}</span>
    <span className="min-w-0">
      <span className="block text-sm font-medium">{label}</span>
      {hint && <span className="block text-xs text-white/60">{hint}</span>}
    </span>
  </button>
);

const DIGITS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '*', '0', '#'];
const DTMF: Record<string, [number, number]> = {
  '1': [697, 1209], '2': [697, 1336], '3': [697, 1477], '4': [770, 1209], '5': [770, 1336], '6': [770, 1477],
  '7': [852, 1209], '8': [852, 1336], '9': [852, 1477], '*': [941, 1209], '0': [941, 1336], '#': [941, 1477]
};
function beep(digit: string) {
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const context = new AudioCtx();
    const gain = context.createGain();
    gain.gain.value = 0.08;
    gain.connect(context.destination);
    for (const frequency of DTMF[digit] || []) {
      const osc = context.createOscillator();
      osc.frequency.value = frequency;
      osc.connect(gain);
      osc.start();
      osc.stop(context.currentTime + 0.15);
    }
    window.setTimeout(() => void context.close(), 400);
  } catch { /* no sound */ }
}

interface Tile { id: string; name: string; avatar: string; stream: MediaStream | null; muted: boolean; video: boolean; me?: boolean; ringing?: boolean; connecting?: boolean; mirror?: boolean; version?: number }

const CallTile: React.FC<{ tile: Tile; onPick?: () => void; compact?: boolean }> = ({ tile, onPick, compact }) => {
  const showVideo = tile.video && (tile.me ? Boolean(tile.stream?.getVideoTracks().length) : liveVideo(tile.stream));
  return (
    <button type="button" onClick={onPick} disabled={!onPick} className="relative h-full min-h-0 w-full overflow-hidden rounded-lg bg-[#202423] text-left">
      {showVideo ? (
        <StreamVideo stream={tile.stream} mirror={tile.mirror} version={tile.version} />
      ) : (
        <div className="flex h-full w-full items-center justify-center">
          <img src={avatarOf(tile.name, tile.avatar)} alt="" className={`${compact ? 'h-16 w-16' : 'h-24 w-24'} rounded-full object-cover ${tile.ringing ? 'opacity-60' : ''}`} />
        </div>
      )}
      <div className="absolute inset-x-0 bottom-0 flex items-center gap-1.5 bg-black/45 px-2.5 py-1.5 text-xs font-medium text-white">
        <span className="min-w-0 flex-1 truncate">{tile.me ? 'You' : tile.name}{tile.ringing ? ' · Ringing…' : tile.connecting ? ' · Connecting…' : ''}</span>
        {tile.muted && <MicOff size={14} aria-label="Muted" />}
        {!tile.video && !tile.ringing && <VideoOff size={14} aria-label="Video off" />}
      </div>
    </button>
  );
};

/** [+ Add person]: pick 1 or more people (friends and recent chats first, or search). */
const AddPeopleSheet: React.FC<{ exclude: string[]; spaceLeft: number; onClose: () => void; onAdd: (people: User[]) => void }> = ({ exclude, spaceLeft, onClose, onAdd }) => {
  const { user } = useAuth();
  const { onlineUserIds } = useSocket();
  const [people, setPeople] = useState<User[]>([]);
  const [everyone, setEveryone] = useState<User[]>([]);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState('');
  const [picked, setPicked] = useState<User[]>([]);

  useEffect(() => {
    let alive = true;
    void Promise.all([api.getDmConversations(user?.id).catch(() => []), api.getUsers().catch(() => [])]).then(([chats, users]) => {
      if (!alive) return;
      const friendIds = new Set(user?.friends || []);
      const seen = new Set<string>();
      const list: User[] = [];
      for (const candidate of [...chats.map(chat => chat.user), ...users.filter(item => friendIds.has(item.id))]) {
        if (!candidate?.id || candidate.id === user?.id || seen.has(candidate.id)) continue;
        seen.add(candidate.id);
        list.push(candidate);
      }
      setPeople(list);
      setEveryone(users.filter(item => item.id !== user?.id));
      setLoading(false);
    });
    return () => { alive = false; };
  }, [user?.id, user?.friends]);

  const online = new Set(onlineUserIds);
  const term = query.trim().toLowerCase();
  const shown = (term.length >= 2 ? everyone.filter(item => `${item.name} ${(item as User & { username?: string }).username || ''}`.toLowerCase().includes(term)) : people)
    .filter(item => !exclude.includes(item.id))
    .sort((a, b) => Number(online.has(b.id)) - Number(online.has(a.id)))
    .slice(0, 60);
  const toggle = (person: User) => setPicked(current => current.some(item => item.id === person.id)
    ? current.filter(item => item.id !== person.id)
    : current.length >= spaceLeft ? current : [...current, person]);

  return (
    <Sheet title="Add people to this call" onClose={onClose} tall>
      <div className="px-4 pt-3">
        <label className="flex items-center gap-2 rounded-lg bg-[#2B2F2E] px-3 py-2.5">
          <Search size={18} className="text-white/60" />
          <input value={query} onChange={event => setQuery(event.target.value)} placeholder="Search people" className="min-w-0 flex-1 bg-transparent text-sm text-white outline-none placeholder:text-white/50" />
        </label>
        <p className="mt-2 text-xs text-white/60">{spaceLeft > 0 ? `You can add ${spaceLeft} more (${MAX_PEOPLE} people max).` : `The call is full (${MAX_PEOPLE} people max).`}</p>
      </div>
      <div className="mt-2 min-h-0 flex-1 overflow-y-auto">
        {loading && <p className="px-4 py-6 text-sm text-white/60">Loading contacts…</p>}
        {!loading && shown.length === 0 && <p className="px-4 py-6 text-sm text-white/60">{term.length >= 2 ? 'No one found.' : 'No contacts yet. Search for someone.'}</p>}
        {shown.map(person => {
          const selected = picked.some(item => item.id === person.id);
          return (
            <button key={person.id} type="button" onClick={() => toggle(person)} className="flex w-full items-center gap-3 px-4 py-2.5 text-left hover:bg-white/5">
              <span className="relative shrink-0">
                <img src={avatarOf(person.name, person.avatar)} alt="" className="h-11 w-11 rounded-full object-cover" />
                {online.has(person.id) && <span className="absolute bottom-0 right-0 h-3 w-3 rounded-full border-2 border-[#1A1A1A] bg-[#31A24C]" />}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium">{person.name}</span>
                <span className="block text-xs text-white/60">{online.has(person.id) ? 'Online' : 'Offline'}</span>
              </span>
              <span className={`grid h-6 w-6 place-items-center rounded-full border-2 ${selected ? 'border-transparent text-white' : 'border-white/40'}`} style={selected ? { backgroundColor: GREEN } : undefined}>
                {selected && <Check size={14} />}
              </span>
            </button>
          );
        })}
      </div>
      <div className="border-t border-white/10 px-4 pt-3">
        <button type="button" disabled={picked.length === 0} onClick={() => onAdd(picked)} className="w-full rounded-lg py-3 text-sm font-semibold text-white disabled:opacity-40" style={{ backgroundColor: GREEN }}>
          {picked.length === 0 ? 'Choose people to add' : `Add ${picked.length === 1 ? picked[0].name : `${picked.length} people`}`}
        </button>
      </div>
    </Sheet>
  );
};

const CallScreenView: React.FC = () => {
  const { user } = useAuth();
  const {
    activeCall, incomingCall, acceptCall, rejectCall, endCall, localStreamRef, remoteStream, speakerEnabled, setSpeakerEnabled,
    micMuted, setMicMuted, cameraOn, facingMode, flipCamera, localVersion, partnerMedia, directGone, sendDtmf, cameraEffect, setCameraEffect,
    relayOn, videoRequest, toggleCallVideo, answerVideoRequest, cancelVideoRequest,
    group, groupPeers, groupInvite, inviteToCall, acceptGroupInvite, declineGroupInvite, groupKick, groupMute
  } = useSocket();
  const diagnostics = useSyncExternalStore(callDiagnostics.subscribe, callDiagnostics.get, callDiagnostics.get);
  const [minimized, setMinimized] = useState(false);
  const [now, setNow] = useState(Date.now());
  const [toast, setToast] = useState('');
  const [busy, setBusy] = useState(false);
  const [sheet, setSheet] = useState<'' | 'more' | 'keypad' | 'add' | 'cameras' | 'effects'>('');
  // Privacy > Allow camera effects: off = no effect is ever applied (one that is on stops at once).
  const effectsAllowed = cameraEffectsAllowed(user?.privacySettings);
  const [effectsHere, setEffectsHere] = useState<CameraEffect[] | null>(null);
  useEffect(() => { if (sheet === 'effects' && !effectsHere) void supportedEffects().then(setEffectsHere); }, [sheet, effectsHere]);
  useEffect(() => { if (!effectsAllowed && cameraEffect !== 'none') void setCameraEffect('none'); }, [effectsAllowed, cameraEffect, setCameraEffect]);
  const [cameras, setCameras] = useState<MediaDeviceInfo[]>([]);
  const [typed, setTyped] = useState('');
  const [picked, setPicked] = useState<GroupMemberState | null>(null);
  // Video call layout (WhatsApp style): who is full screen, where my small picture sits, controls shown.
  const [swapped, setSwapped] = useState(false);
  const [corner, setCorner] = useState<PipCorner>('tr');
  const [controlsShown, setControlsShown] = useState(true);
  const [poke, setPoke] = useState(0);
  const [dragAt, setDragAt] = useState<{ x: number; y: number } | null>(null);
  const dragRef = useRef<{ startX: number; startY: number; offX: number; offY: number; moved: boolean } | null>(null);

  useBackButton(Boolean(activeCall) && !minimized, () => { if (sheet) setSheet(''); else setMinimized(true); }, 'active-call');
  useBackButton(Boolean(incomingCall || groupInvite) && !activeCall, () => { if (incomingCall) void rejectCall(); else declineGroupInvite(); }, 'incoming-call');

  useEffect(() => {
    if (!activeCall) { setMinimized(false); setSheet(''); setTyped(''); setPicked(null); setSwapped(false); setCorner('tr'); setControlsShown(true); return; }
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [activeCall]);

  // Video call: controls hide after 3 s without a touch (tap the screen to show them again).
  useEffect(() => {
    if (!activeCall || !controlsShown || sheet) return;
    const timer = window.setTimeout(() => setControlsShown(false), 3000);
    return () => window.clearTimeout(timer);
  }, [activeCall, controlsShown, poke, sheet]);

  const showToast = (text: string) => {
    setToast(text);
    window.setTimeout(() => setToast(current => (current === text ? '' : current)), 2200);
  };

  // My camera preview (a fresh stream object when the track changes, so <video> picks it up).
  // The live camera track right now: the preview follows it even when the camera finishes starting after
  // this screen first drew (otherwise my small picture could stay missing for the whole call).
  const liveCameraId = localStreamRef.current?.getVideoTracks().find(item => item.readyState === 'live')?.id || '';
  const localPreview = useMemo(() => {
    const track = localStreamRef.current?.getVideoTracks().find(item => item.readyState === 'live');
    return cameraOn && track ? new MediaStream([track]) : null;
    // localVersion changes when the camera track is swapped (flip / on / off).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cameraOn, localVersion, localStreamRef, liveCameraId]);

  const me = user?.id || '';
  const isHost = Boolean(group && group.hostId === me);

  // Everyone in a group call, me first.
  const tiles = useMemo<Tile[]>(() => {
    if (!group || !activeCall) return [];
    const list: Tile[] = [{ id: me, name: user?.name || 'You', avatar: user?.avatar || '', stream: localPreview, muted: micMuted, video: cameraOn, me: true, mirror: facingMode === 'user', version: localVersion }];
    for (const member of group.members) {
      if (member.id === me) continue;
      const linked = !activeCall.group && !directGone && member.id === activeCall.partnerId;
      const peer = groupPeers.find(item => item.id === member.id);
      const stream = linked ? remoteStream : peer?.stream || null;
      list.push({ id: member.id, name: member.name, avatar: member.avatar, stream, muted: member.muted, video: member.video, connecting: !linked && (!peer || (peer.state !== 'connected' && peer.state !== 'new')) || Boolean(member.away) });
    }
    for (const pending of group.pending) list.push({ id: pending.id, name: pending.name, avatar: pending.avatar, stream: null, muted: false, video: false, ringing: true });
    return list;
  }, [group, activeCall, me, user?.name, user?.avatar, localPreview, micMuted, cameraOn, facingMode, localVersion, directGone, groupPeers, remoteStream]);

  const askToJoin = groupInvite && !activeCall;
  const chat = inChatApp();

  // 1. Someone is calling me (1-to-1 or group invite)
  if ((incomingCall || askToJoin) && !activeCall) {
    const name = incomingCall ? incomingCall.callerName : groupInvite!.fromName;
    const avatar = incomingCall ? incomingCall.callerAvatar : groupInvite!.fromAvatar;
    const line = incomingCall ? `Incoming ${incomingCall.callType === 'video' ? 'video' : 'voice'} call` : `invited you to a group call`;
    // Echat Chat: the same incoming screen as its group calls.
    if (inChatApp()) return (
      <div className="fixed inset-0 z-[9999] flex flex-col items-center px-6 pb-[max(28px,env(safe-area-inset-bottom))] pt-[max(48px,env(safe-area-inset-top))] text-white" style={{ backgroundColor: CHAT_DARK }} data-testid="incoming-call">
        <p className="text-[14px] text-white/70">{incomingCall ? `Echat ${incomingCall.callType === 'video' ? 'video' : 'voice'} call` : 'Echat group call'}</p>
        <img src={avatarOf(name, avatar)} alt="" className="mt-10 h-28 w-28 rounded-full object-cover" />
        <h2 className="mt-5 max-w-full truncate text-[24px] font-semibold">{name}</h2>
        <p className="mt-1 text-[15px] text-white/80">{line}</p>
        {groupInvite && !incomingCall && groupInvite.members.length > 1 && (
          <div className="mt-6 flex items-center gap-2">
            <div className="flex -space-x-2">
              {groupInvite.members.slice(0, 5).map(member => <img key={member.id} src={avatarOf(member.name, member.avatar)} alt="" className="h-8 w-8 rounded-full border-2 object-cover" style={{ borderColor: CHAT_DARK }} />)}
            </div>
            <span className="text-[13px] text-white/60">{groupInvite.members.length} people in the call</span>
          </div>
        )}
        <p className="mt-4 flex items-center gap-1.5 text-[12px] text-white/50"><Lock size={12} /> End-to-end encrypted</p>
        <div className="mt-auto flex w-full max-w-xs items-start justify-between">
          <div className="flex flex-col items-center gap-2">
            <button type="button" onClick={() => { if (incomingCall) void rejectCall(); else declineGroupInvite(); }} aria-label="Decline" className="grid h-16 w-16 place-items-center rounded-full bg-[#E5343A] text-white active:bg-[#C82A30]"><PhoneOff size={28} /></button>
            <span className="text-[13px] text-white/80">Decline</span>
          </div>
          <div className="flex flex-col items-center gap-2">
            <button type="button" onClick={() => { if (incomingCall) void acceptCall(); else void acceptGroupInvite(); }} aria-label="Accept call" className="grid h-16 w-16 place-items-center rounded-full bg-[#1FA855] text-white active:bg-[#178A45]">{incomingCall?.callType === 'video' ? <Video size={28} /> : <Phone size={28} />}</button>
            <span className="text-[13px] text-white/80">Accept</span>
          </div>
        </div>
      </div>
    );
    return (
      <div className="fixed inset-0 z-[9999] flex flex-col items-center bg-[#111614] px-6 pb-[max(2.5rem,env(safe-area-inset-bottom))] pt-[max(3.5rem,env(safe-area-inset-top))] text-white" style={{ backgroundImage: PATTERN }}>
        <p className="flex items-center gap-1.5 text-xs text-white/60"><Lock size={12} /> End-to-end encrypted</p>
        <h2 className="mt-3 max-w-full truncate text-2xl font-semibold">{name}</h2>
        <p className="mt-1 text-sm text-white/70">{line}</p>
        <img src={avatarOf(name, avatar)} alt="" className="mt-12 h-44 w-44 rounded-full object-cover" />
        {groupInvite && !incomingCall && groupInvite.members.length > 1 && (
          <div className="mt-6 flex items-center gap-2">
            <div className="flex -space-x-2">
              {groupInvite.members.slice(0, 5).map(member => <img key={member.id} src={avatarOf(member.name, member.avatar)} alt="" className="h-8 w-8 rounded-full border-2 border-[#111614] object-cover" />)}
            </div>
            <span className="text-sm text-white/70">{groupInvite.members.length} people in the call</span>
          </div>
        )}
        <div className="mt-auto flex w-full max-w-xs items-center justify-between">
          <RoundButton label="Decline" danger onClick={() => { if (incomingCall) void rejectCall(); else declineGroupInvite(); }}><PhoneOff size={24} /></RoundButton>
          <button type="button" onClick={() => { if (incomingCall) void acceptCall(); else void acceptGroupInvite(); }} aria-label="Accept call" className="flex flex-col items-center gap-2">
            <span className="grid h-14 w-14 place-items-center rounded-full text-white active:scale-95" style={{ backgroundColor: GREEN }}>
              {incomingCall?.callType === 'video' ? <Video size={24} /> : <Phone size={24} />}
            </span>
            <span className="text-xs font-medium text-white/85">Accept</span>
          </button>
        </div>
      </div>
    );
  }

  if (!activeCall) return null;

  const connected = activeCall.status === 'connected';
  const seconds = connected && activeCall.startedAt ? Math.max(0, Math.floor((now - activeCall.startedAt) / 1000)) : 0;
  const status = connected ? formatTime(seconds)
    : activeCall.status === 'ringing' ? 'Ringing…' : activeCall.status === 'connecting' ? 'Connecting…' : activeCall.isCaller ? 'Calling…' : 'Connecting…';
  const viaServer = relayOn || /Echat server relay/.test(diagnostics.route || '');
  const anyVideo = cameraOn || partnerMedia.video;
  const partnerFirst = (activeCall.partnerName || '').trim().split(/\s+/)[0] || 'They';
  const partnerVideo = !group && !directGone && partnerMedia.video && liveVideo(remoteStream);
  const title = group ? (group.members.length + group.pending.length > 2 || activeCall.group ? 'Group call' : activeCall.partnerName) : activeCall.partnerName;
  const inCallIds = group ? [...group.members.map(member => member.id), ...group.pending.map(item => item.id)] : [me, activeCall.partnerId];
  const spaceLeft = Math.max(0, MAX_PEOPLE - inCallIds.length);

  const toggleVideo = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await toggleCallVideo();
    } catch (error) {
      const name = (error as DOMException)?.name;
      showToast(name === 'NotAllowedError' ? 'Allow camera access in your browser to turn on video.' : 'Could not turn on the camera. Try again.');
    } finally {
      setBusy(false);
    }
  };
  const flip = async (deviceId?: string) => {
    if (!cameraOn) { showToast('Turn on video to flip the camera.'); return; }
    if (busy) return;
    setBusy(true);
    try {
      const facing = await flipCamera(deviceId);
      showToast(facing === 'environment' ? 'Back camera' : 'Front camera');
    } catch (error) {
      const name = (error as Error)?.name;
      showToast(name === 'OneCamera' ? 'This device has only one camera.' : name === 'NotAllowedError' ? 'Allow camera access in your browser.' : 'Could not switch camera. Try again.');
    } finally {
      setBusy(false);
    }
  };
  const openCameras = async () => {
    const list = await listCallCameras();
    if (list.length < 2) { setSheet(''); showToast('This device has only one camera.'); return; }
    setCameras(list);
    setSheet('cameras');
  };
  const openChat = () => {
    setSheet('');
    setMinimized(true);
    if (!activeCall.group) window.dispatchEvent(new CustomEvent('echat:open-chat', { detail: activeCall.partnerId }));
  };

  // 2. Minimized: the call keeps going in a small floating window.
  if (minimized) {
    const smallVideo = partnerVideo ? remoteStream : null;
    return (
      <div className="fixed bottom-[calc(5rem+env(safe-area-inset-bottom))] right-3 z-[9999] overflow-hidden rounded-lg bg-[#1A1A1A] text-white sm:bottom-6 sm:right-6">
        <button type="button" onClick={() => setMinimized(false)} aria-label="Open call" className="block text-left">
          {smallVideo ? (
            <div className="relative h-40 w-28">
              <StreamVideo stream={smallVideo} />
              <span className="absolute inset-x-0 bottom-0 truncate bg-black/50 px-2 py-1 text-[11px] font-medium">{title}</span>
            </div>
          ) : (
            <div className="flex items-center gap-2.5 py-2 pl-2 pr-3">
              <img src={avatarOf(activeCall.partnerName, activeCall.partnerAvatar)} alt="" className="h-10 w-10 rounded-full object-cover" />
              <span className="min-w-0">
                <span className="block max-w-[120px] truncate text-sm font-semibold">{title}</span>
                <span className="block text-xs tabular-nums text-white/70">{status}</span>
              </span>
            </div>
          )}
        </button>
        <div className="flex items-center justify-around border-t border-white/10 py-1.5">
          <button type="button" onClick={() => setMicMuted(!micMuted)} aria-label={micMuted ? 'Unmute' : 'Mute'} className="grid h-8 w-8 place-items-center rounded-full hover:bg-white/10">{micMuted ? <MicOff size={16} /> : <Mic size={16} />}</button>
          <button type="button" onClick={() => void endCall()} aria-label="End call" className="grid h-8 w-8 place-items-center rounded-full text-white" style={{ backgroundColor: RED }}><PhoneOff size={16} /></button>
        </div>
      </div>
    );
  }

  // Middle of the screen
  let middle: React.ReactNode;
  if (group) {
    const count = tiles.length;
    const layout = count <= 1 ? 'grid-cols-1 grid-rows-1' : count === 2 ? 'grid-cols-1 grid-rows-2' : count <= 4 ? 'grid-cols-2 grid-rows-2' : 'grid-cols-2 auto-rows-[calc((100%-1rem)/3)] overflow-y-auto';
    middle = (
      <div className={`grid h-full min-h-0 gap-2 px-2 ${layout}`}>
        {tiles.map(tile => {
          const member = group.members.find(item => item.id === tile.id);
          return <CallTile key={tile.id} tile={tile} compact={count > 4} onPick={isHost && !tile.me && member ? () => setPicked(member) : undefined} />;
        })}
      </div>
    );
  } else if (partnerVideo) {
    middle = (
      <div className="absolute inset-0">
        <StreamVideo stream={remoteStream} />
      </div>
    );
  } else if (cameraOn && localPreview) {
    middle = (
      <div className="absolute inset-0">
        <StreamVideo stream={localPreview} mirror={facingMode === 'user'} version={localVersion} />
      </div>
    );
  } else {
    middle = (
      <div className="flex h-full flex-col items-center justify-center px-6">
        <img src={avatarOf(activeCall.partnerName, activeCall.partnerAvatar)} alt="" className={chat ? 'h-32 w-32 rounded-full object-cover' : 'aspect-square w-[52vw] max-w-[220px] rounded-full object-cover'} />
        {partnerMedia.muted && connected && <p className="mt-4 flex items-center gap-1.5 text-sm text-white/75"><MicOff size={15} /> {activeCall.partnerName} muted their mic</p>}
        {partnerMedia.video && !liveVideo(remoteStream) && connected && !viaServer && <p className="mt-4 text-sm text-white/75">Video is starting…</p>}
      </div>
    );
  }
  const fullVideo = !group && (partnerVideo || (cameraOn && Boolean(localPreview)));
  // 1-to-1 video call: WhatsApp layout (small floating buttons that hide, swappable small picture).
  const videoLayout = fullVideo;
  const bothVideos = Boolean(!group && partnerVideo && cameraOn && localPreview);
  const meBig = bothVideos && swapped;
  const showControls = !videoLayout || controlsShown || Boolean(sheet) || Boolean(videoRequest);
  const wake = () => { setControlsShown(true); setPoke(value => value + 1); };
  /** Tap on the video: show / hide the controls, and restart any video the phone paused. */
  const tapScreen = () => {
    document.querySelectorAll<HTMLVideoElement>('[data-call-screen] video').forEach(video => { if (video.paused) void video.play().catch(() => {}); });
    if (controlsShown) setControlsShown(false); else wake();
  };
  const pipStyle: React.CSSProperties = dragAt
    ? { left: dragAt.x, top: dragAt.y, transition: 'none' }
    : {
        ...(corner[1] === 'l' ? { left: 12 } : { right: 12 }),
        ...(corner[0] === 't'
          ? { top: `calc(env(safe-area-inset-top) + ${showControls ? 92 : 12}px)` }
          : { bottom: `calc(env(safe-area-inset-bottom) + ${showControls ? 84 : 16}px)` }),
        transition: 'top 250ms ease, bottom 250ms ease'
      };
  const pipDown = (event: React.PointerEvent<HTMLDivElement>) => {
    event.stopPropagation();
    const box = event.currentTarget.getBoundingClientRect();
    dragRef.current = { startX: event.clientX, startY: event.clientY, offX: event.clientX - box.left, offY: event.clientY - box.top, moved: false };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const pipMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    if (!drag.moved && Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) < 8) return;
    drag.moved = true;
    const box = event.currentTarget.getBoundingClientRect();
    setDragAt({
      x: Math.min(Math.max(0, event.clientX - drag.offX), window.innerWidth - box.width),
      y: Math.min(Math.max(0, event.clientY - drag.offY), window.innerHeight - box.height)
    });
  };
  const pipUp = (event: React.PointerEvent<HTMLDivElement>) => {
    event.stopPropagation();
    const drag = dragRef.current;
    dragRef.current = null;
    if (!drag) return;
    if (!drag.moved) { setSwapped(value => !value); wake(); return; } // tap = swap who is full screen
    const box = event.currentTarget.getBoundingClientRect();
    const middleX = box.left + box.width / 2, middleY = box.top + box.height / 2;
    setCorner(`${middleY < window.innerHeight / 2 ? 't' : 'b'}${middleX < window.innerWidth / 2 ? 'l' : 'r'}` as PipCorner);
    setDragAt(null);
  };

  // 3. Call screen
  return (
    <div data-call-screen className="fixed inset-0 z-[9999] flex flex-col text-white" style={chat ? { backgroundColor: CHAT_DARK } : { backgroundColor: '#111614', backgroundImage: fullVideo ? undefined : PATTERN }}
      onClick={videoLayout ? tapScreen : undefined}>
      {/* Video fills the whole screen, behind the top bar and the buttons (my video when swapped) */}
      {fullVideo && <div className="absolute inset-0">{meBig ? <StreamVideo stream={localPreview} mirror={facingMode === 'user'} version={localVersion} /> : middle}</div>}
      <div className="relative min-h-0 flex-1">
        {/* Top: minimize · name + encrypted · add person */}
        <div onClick={event => { if (videoLayout) { event.stopPropagation(); wake(); } }}
          className={`relative z-20 flex items-start justify-between gap-2 px-3 pt-[max(0.75rem,env(safe-area-inset-top))] transition-opacity duration-300 ${fullVideo ? 'bg-gradient-to-b from-black/45 to-transparent pb-6' : ''} ${showControls ? 'opacity-100' : 'pointer-events-none opacity-0'}`}>
          <button type="button" onClick={() => setMinimized(true)} aria-label="Minimize call" className={`grid h-12 w-12 shrink-0 place-items-center rounded-full ${chat && !fullVideo ? 'hover:bg-white/10' : 'bg-white/10 hover:bg-white/15'}`}><Minimize2 size={20} /></button>
          <div className="min-w-0 flex-1 pt-1 text-center">
            <h2 className={`truncate font-semibold ${chat ? 'text-[19px]' : 'text-lg'}`}>{title}</h2>
            <p className="flex items-center justify-center gap-1 text-xs text-white/70">
              <Lock size={11} /> {viaServer ? `Secure ${anyVideo ? 'video' : 'voice'} connection` : 'End-to-end encrypted'}
            </p>
            <p className="mt-0.5 text-xs tabular-nums text-white/70">{status}{group ? ` · ${group.members.length} in call` : ''}</p>
          </div>
          <button type="button" onClick={() => setSheet('add')} aria-label="Add person" className={`grid h-12 w-12 shrink-0 place-items-center rounded-full ${chat && !fullVideo ? 'hover:bg-white/10' : 'bg-white/10 hover:bg-white/15'}`}><UserPlus size={20} /></button>
        </div>

        {!fullVideo && (
          <div className={group ? 'absolute inset-x-0 bottom-0 top-[calc(env(safe-area-inset-top)+5.5rem)] pb-2' : 'absolute inset-0'}>
            {middle}
          </div>
        )}

        {/* Small picture (me, or the other person when swapped): tap to swap, drag to any corner */}
        {bothVideos && (
          <div data-testid="call-pip" role="button" aria-label={meBig ? `Show ${partnerFirst} full screen` : 'Show me full screen'}
            onPointerDown={pipDown} onPointerMove={pipMove} onPointerUp={pipUp} onPointerCancel={() => { dragRef.current = null; setDragAt(null); }} onClick={event => event.stopPropagation()}
            className="fixed z-30 aspect-[3/4] w-[min(26vw,150px)] cursor-pointer touch-none select-none overflow-hidden rounded-xl bg-black shadow-[0_2px_10px_rgba(0,0,0,0.45)]"
            style={pipStyle}>
            {meBig ? <StreamVideo stream={remoteStream} /> : <StreamVideo stream={localPreview} mirror={facingMode === 'user'} version={localVersion} />}
          </div>
        )}

        {toast && <p role="status" className="absolute bottom-4 left-1/2 z-30 -translate-x-1/2 whitespace-nowrap rounded-lg bg-[#1A1A1A] px-3 py-2 text-sm">{toast}</p>}

        {/* I asked to switch to video: waiting, with Cancel */}
        {videoRequest?.direction === 'out' && (
          <div role="status" className="absolute inset-x-3 bottom-4 z-30 mx-auto flex max-w-md items-center gap-3 rounded-lg bg-[#1A1A1A] px-4 py-3">
            <Video size={18} className="shrink-0" />
            <p className="min-w-0 flex-1 text-sm">Waiting for {partnerFirst} to accept video…</p>
            <button type="button" onClick={cancelVideoRequest} className="shrink-0 rounded-md bg-[#2B2F2E] px-3 py-1.5 text-sm font-semibold hover:bg-[#363B3A]">Cancel</button>
          </div>
        )}

        {/* They are on video, I stayed on audio (one-way video, like WhatsApp) */}
        {!group && partnerVideo && !cameraOn && !videoRequest && (
          <p role="status" className="absolute inset-x-3 bottom-4 z-20 mx-auto max-w-md rounded-lg bg-black/55 px-4 py-2 text-center text-sm">You are on audio, {partnerFirst} is on video</p>
        )}
      </div>

      {/* Video call: one row of small floating buttons (no box), hidden after 3 s */}
      {videoLayout && (
        <div data-testid="call-controls" onClick={event => event.stopPropagation()}
          className={`absolute inset-x-0 bottom-0 z-30 flex items-center justify-center gap-3 px-3 pb-[max(1rem,env(safe-area-inset-bottom))] pt-6 transition-opacity duration-300 ${showControls ? 'opacity-100' : 'pointer-events-none opacity-0'}`}>
          <FloatButton label="More" onClick={() => { wake(); setSheet('more'); }}><MoreHorizontal size={20} /></FloatButton>
          <FloatButton label="Speaker" active={speakerEnabled} onClick={() => { wake(); setSpeakerEnabled(!speakerEnabled); }}><Volume2 size={20} /></FloatButton>
          <FloatButton label={cameraOn ? 'Turn video off' : 'Turn video on'} active={!cameraOn} onClick={() => { wake(); void toggleVideo(); }}>{cameraOn ? <Video size={20} /> : <VideoOff size={20} />}</FloatButton>
          <FloatButton label={micMuted ? 'Unmute' : 'Mute'} active={micMuted} onClick={() => { wake(); setMicMuted(!micMuted); }}>{micMuted ? <MicOff size={20} /> : <Mic size={20} />}</FloatButton>
          <FloatButton label="Flip" dim={!cameraOn} onClick={() => { wake(); void flip(); }}><SwitchCamera size={20} /></FloatButton>
          <FloatButton label="End" danger onClick={() => void endCall()}><PhoneOff size={22} /></FloatButton>
        </div>
      )}

      {/* Echat Chat voice and group calls: one row of round buttons, like its group calls (Flip is in More). */}
      {!videoLayout && chat && <div className="relative flex items-center justify-center gap-4 px-4 pb-[max(18px,env(safe-area-inset-bottom))] pt-4 sm:gap-6" data-testid="call-controls">
        <ChatButton label="Speaker" active={speakerEnabled} onClick={() => setSpeakerEnabled(!speakerEnabled)}><Volume2 size={24} /></ChatButton>
        <ChatButton label="Video" active={cameraOn} onClick={() => void toggleVideo()}>{cameraOn ? <Video size={24} /> : <VideoOff size={24} />}</ChatButton>
        <ChatButton label={micMuted ? 'Unmute' : 'Mute'} active={micMuted} onClick={() => setMicMuted(!micMuted)}>{micMuted ? <MicOff size={24} /> : <Mic size={24} />}</ChatButton>
        <ChatButton label="More" onClick={() => setSheet('more')}><MoreHorizontal size={24} /></ChatButton>
        <ChatButton label="End" danger onClick={() => void endCall()}><PhoneOff size={26} /></ChatButton>
      </div>}

      {/* Voice and group calls: 2 rows x 3 */}
      {!videoLayout && !chat && <div className="relative px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-2">
        <div className="mx-auto grid max-w-md grid-cols-3 gap-y-5 rounded-lg bg-[#1A1A1A] px-4 py-5">
          <RoundButton label="Speaker" active={speakerEnabled} onClick={() => setSpeakerEnabled(!speakerEnabled)}><Volume2 size={22} /></RoundButton>
          <RoundButton label="Video" active={cameraOn} green onClick={() => void toggleVideo()}>{cameraOn ? <Video size={22} /> : <VideoOff size={22} />}</RoundButton>
          <RoundButton label={micMuted ? 'Unmute' : 'Mute'} active={micMuted} onClick={() => setMicMuted(!micMuted)}>{micMuted ? <MicOff size={22} /> : <Mic size={22} />}</RoundButton>
          <RoundButton label="More" onClick={() => setSheet('more')}><MoreHorizontal size={22} /></RoundButton>
          <RoundButton label="Flip" dim={!cameraOn} onClick={() => void flip()}><SwitchCamera size={22} /></RoundButton>
          <RoundButton label="End" danger onClick={() => void endCall()}><PhoneOff size={24} /></RoundButton>
        </div>
      </div>}

      {/* They ask to switch to video: big popup, wait for my choice */}
      {videoRequest?.direction === 'in' && (
        <div className="fixed inset-0 z-[10001] flex items-center justify-center bg-black/60 px-5" role="dialog" aria-modal="true" aria-labelledby="video-request-title">
          <div className="w-full max-w-sm rounded-lg bg-[#1A1A1A] p-6 text-center text-white">
            <img src={avatarOf(activeCall.partnerName, activeCall.partnerAvatar)} alt="" className="mx-auto h-20 w-20 rounded-full object-cover" />
            <h3 id="video-request-title" className="mt-4 text-lg font-semibold">{partnerFirst} wants to switch to video call</h3>
            <p className="mt-1 text-sm text-white/70">Switch to video? You will both see each other.</p>
            <div className="mt-6 grid gap-2">
              <button type="button" onClick={() => void answerVideoRequest(true)} className="flex h-12 items-center justify-center gap-2 rounded-lg text-[15px] font-semibold text-white" style={{ backgroundColor: GREEN }}><Video size={18} />Switch to Video</button>
              <button type="button" onClick={() => void answerVideoRequest(false)} className="h-12 rounded-lg bg-[#2B2F2E] text-[15px] font-semibold text-white hover:bg-[#363B3A]">Stay on Audio</button>
            </div>
          </div>
        </div>
      )}

      {sheet === 'more' && (
        <Sheet title="More" onClose={() => setSheet('')}>
          <SheetRow icon={<SwitchCamera size={20} />} label="Flip camera" hint={cameraOn ? (facingMode === 'user' ? 'Now: front camera' : 'Now: back camera') : 'Turn on video first'} onClick={() => { setSheet(''); void flip(); }} />
          <SheetRow icon={<Video size={20} />} label="Switch camera" hint="Choose a camera" onClick={() => { if (!cameraOn) { setSheet(''); showToast('Turn on video to switch camera.'); } else void openCameras(); }} />
          <SheetRow icon={<Wand2 size={20} />} label="Camera effects" testId="call-effects-row"
            hint={!effectsAllowed ? 'Off in Settings > Privacy' : !cameraOn ? 'Turn on video first' : cameraEffect === 'none' ? 'None' : `On: ${EFFECTS.find(item => item.id === cameraEffect)?.label}`}
            onClick={() => { if (!effectsAllowed) { setSheet(''); showToast('Camera effects are off. Turn them on in Settings > Privacy > Allow camera effects.'); } else if (!cameraOn) { setSheet(''); showToast('Turn on video to use camera effects.'); } else setSheet('effects'); }} />
          <SheetRow icon={<Grid3x3 size={20} />} label="Keypad" onClick={() => setSheet('keypad')} />
          <SheetRow icon={<UserPlus size={20} />} label="Add person" hint={`Up to ${MAX_PEOPLE} people`} onClick={() => setSheet('add')} />
          {!activeCall.group && <SheetRow icon={<MessageCircle size={20} />} label="Chat" hint="The call keeps going" onClick={openChat} />}
        </Sheet>
      )}
      {sheet === 'effects' && (
        <Sheet title="Camera effects" onClose={() => setSheet('')}>
          <div className="px-4 pb-4 pt-1" data-testid="effects-sheet">
            {!effectsHere ? <p className="py-3 text-sm text-white/70">Checking what this phone can do…</p> : (['effects', 'filters'] as const).map(group => {
              const items = EFFECTS.filter(item => item.group === group && effectsHere.includes(item.id));
              if (!items.length) return null;
              return (
                <div key={group} className="mt-2">
                  <p className="pb-2 text-[12px] font-bold uppercase tracking-wide text-white/60">{group === 'effects' ? 'Effects' : 'Filters'}</p>
                  <div className="flex flex-wrap gap-2">
                    {items.map(item => (
                      <button key={item.id} type="button" aria-pressed={cameraEffect === item.id} data-testid={`effect-${item.id}`} onClick={() => void setCameraEffect(item.id)}
                        className={`h-10 rounded-full px-4 text-[14px] font-semibold ${cameraEffect === item.id ? 'bg-white text-[#0B5C3F]' : 'bg-[#2B2F2E] text-white hover:bg-[#363B3A]'}`}>{item.label}</button>
                    ))}
                  </div>
                </div>
              );
            })}
            {effectsHere && effectsHere.length === 1 && <p className="pt-2 text-sm text-white/70">This phone can't use camera effects in calls.</p>}
            <p className="pt-4 text-[12px] leading-snug text-white/55">Effects change your picture on this phone before it's sent. {effectsHere?.includes('blur') ? 'Background blur downloads a small model from Google the first time.' : ''}</p>
          </div>
        </Sheet>
      )}
      {sheet === 'cameras' && (
        <Sheet title="Switch camera" onClose={() => setSheet('')}>
          {cameras.map((camera, index) => (
            <SheetRow key={camera.deviceId || index} icon={<Video size={20} />} label={camera.label || `Camera ${index + 1}`} onClick={() => { setSheet(''); void flip(camera.deviceId); }} />
          ))}
        </Sheet>
      )}
      {sheet === 'keypad' && (
        <Sheet title="Keypad" onClose={() => setSheet('')}>
          <p className="h-10 px-4 pt-3 text-center text-2xl tabular-nums tracking-widest">{typed}</p>
          <div className="mx-auto grid max-w-[260px] grid-cols-3 gap-3 px-4 py-4">
            {DIGITS.map(digit => (
              <button key={digit} type="button" onClick={() => { beep(digit); sendDtmf(digit); setTyped(current => (current + digit).slice(-20)); }} className="grid h-16 w-16 place-items-center justify-self-center rounded-full bg-[#2B2F2E] text-2xl font-medium hover:bg-[#363B3A]">
                {digit}
              </button>
            ))}
          </div>
        </Sheet>
      )}
      {sheet === 'add' && (
        <AddPeopleSheet
          exclude={inCallIds}
          spaceLeft={spaceLeft}
          onClose={() => setSheet('')}
          onAdd={people => { setSheet(''); inviteToCall(people.map(person => ({ id: person.id, name: person.name }))); }}
        />
      )}
      {picked && (
        <Sheet title={picked.name} onClose={() => setPicked(null)}>
          <SheetRow icon={<MicOff size={20} />} label={`Mute ${picked.name}`} hint={picked.muted ? 'Already muted' : 'They can unmute themselves'} onClick={() => { groupMute(picked.id); setPicked(null); }} />
          <SheetRow icon={<UserMinus size={20} />} label="Remove from call" onClick={() => { groupKick(picked.id); setPicked(null); }} />
        </Sheet>
      )}
    </div>
  );
};

/**
 * Owns the always-mounted call sound (<audio> for the 1-to-1 partner + one per group member), so
 * sound never drops when the screen switches between ringing / call / minimized.
 */
export const CallScreen: React.FC = () => {
  const { remoteStream, activeCall, callNotice, clearCallNotice, registerCallAudioElement, speakerEnabled, groupPeers, group } = useSocket();
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [ended, setEnded] = useState<{ name: string; avatar: string; seconds: number; partnerId: string; group: boolean } | null>(null);
  const lastCallRef = useRef<{ name: string; avatar: string; startedAt?: number; partnerId: string; group: boolean; connected: boolean } | null>(null);
  const groupNowRef = useRef(group);
  groupNowRef.current = group;

  useEffect(() => {
    registerCallAudioElement(audioRef.current);
    return () => registerCallAudioElement(null);
  }, [registerCallAudioElement]);

  useEffect(() => {
    if (!callNotice) return;
    const t = setTimeout(clearCallNotice, 5000);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [callNotice]);

  useEffect(() => {
    const el = audioRef.current;
    if (!el) return;
    if (!remoteStream) {
      el.srcObject = null;
      return;
    }
    remoteStream.getAudioTracks().forEach((t: MediaStreamTrack) => { t.enabled = true; });
    if (el.srcObject !== remoteStream) el.srcObject = remoteStream;
    el.muted = false;
    el.volume = callOutputVolume(speakerEnabled);
    el.play().catch(() => {
      // Autoplay blocked: retry on the next user gesture (tap/click anywhere).
      const resume = () => { el.play().catch(() => {}); };
      window.addEventListener('pointerdown', resume, { once: true });
    });
  }, [remoteStream, activeCall?.status, speakerEnabled]);

  // "Call ended" screen, then back to the chat with that person.
  useEffect(() => {
    if (activeCall) {
      const room = groupNowRef.current;
      lastCallRef.current = { name: room && (activeCall.group || room.members.length > 2) ? 'Group call' : activeCall.partnerName, avatar: activeCall.partnerAvatar, startedAt: activeCall.startedAt, partnerId: activeCall.partnerId, group: Boolean(activeCall.group), connected: activeCall.status === 'connected' };
      setEnded(null);
      return;
    }
    const last = lastCallRef.current;
    if (!last) return;
    lastCallRef.current = null;
    setEnded({ name: last.name, avatar: last.avatar, seconds: last.connected && last.startedAt ? Math.round((Date.now() - last.startedAt) / 1000) : 0, partnerId: last.partnerId, group: last.group });
    const timer = window.setTimeout(() => {
      setEnded(null);
      if (!last.group) window.dispatchEvent(new CustomEvent('echat:open-chat', { detail: last.partnerId }));
    }, 1600);
    return () => window.clearTimeout(timer);
  }, [activeCall]);

  return (
    <>
      <audio ref={audioRef} autoPlay playsInline />
      {groupPeers.map(peer => <GroupAudio key={peer.id} stream={peer.stream} speakerOn={speakerEnabled} />)}
      <CallScreenView />
      {ended && !activeCall && (
        <div className="fixed inset-0 z-[9998] flex flex-col items-center justify-center text-white" style={inChatApp() ? { backgroundColor: CHAT_DARK } : { backgroundColor: '#111614', backgroundImage: PATTERN }} onClick={() => setEnded(null)}>
          <img src={avatarOf(ended.name, ended.avatar)} alt="" className="h-28 w-28 rounded-full object-cover" />
          <h2 className="mt-5 text-xl font-semibold">{ended.name}</h2>
          <p className="mt-1 text-sm text-white/70">Call ended{ended.seconds ? ` · ${formatTime(ended.seconds)}` : ''}</p>
        </div>
      )}
      <CallDebugPanel active={Boolean(activeCall)} />
      {callNotice && (
        <div className="fixed left-1/2 top-4 z-[10002] flex w-[calc(100%-2rem)] max-w-sm -translate-x-1/2 items-start gap-3 rounded-lg bg-[#1A1A1A] px-4 py-3 text-sm text-white" role="status">
          <span className="flex-1 leading-snug">{callNotice}</span>
          <button onClick={clearCallNotice} className="text-lg leading-none text-white/70 hover:text-white" aria-label="Dismiss">×</button>
        </div>
      )}
    </>
  );
};

const GroupAudio: React.FC<{ stream: MediaStream; speakerOn: boolean }> = ({ stream, speakerOn }) => {
  const ref = useRef<HTMLAudioElement | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (el.srcObject !== stream) el.srcObject = stream;
    el.muted = false;
    el.volume = callOutputVolume(speakerOn);
    el.play().catch(() => window.addEventListener('pointerdown', () => { el.play().catch(() => {}); }, { once: true }));
  }, [stream, speakerOn]);
  return <audio ref={ref} autoPlay playsInline data-group-call-audio="" />;
};
