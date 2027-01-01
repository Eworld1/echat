import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ConnectionQuality, DisconnectReason, Room, RoomEvent, Track, type LocalVideoTrack, type Participant, type RemoteTrack, type TrackProcessor } from 'livekit-client';
import { ArrowLeft, Mic, MicOff, Phone, PhoneOff, SwitchCamera, Users, Video, VideoOff, Volume2, Wand2, X } from 'lucide-react';
import { useAuth } from '../../../context/AuthContext';
import { EFFECTS, cameraEffectsAllowed, effectProcessor, rememberEffect, supportedEffects, type CameraEffect } from '../../../services/cameraEffects';
import { conferenceApi, CONFERENCE_EVENT, type ConferenceEntry, type ConferenceNews } from '../../../services/conference';
import { friendlyError } from '../../../services/friendlyError';
import { useBackButton } from '../../../hooks/useBackButton';
import { UserAvatar } from '../../UserAvatar';

/**
 * Echat Conference call screen (Echat Chat group calls, LiveKit). A dark full-screen call like the
 * big messaging apps: everyone as a tile (video, or their photo when the camera is off), the person
 * talking marked with a green ring, a mic-off badge and the connection bars on each tile, and the
 * controls at the bottom: speaker, camera, flip, microphone and the red end button.
 */
export interface ConferenceScreenProps {
  groupId: string;
  groupName: string;
  entry: ConferenceEntry;
  /** Started the call or is a group admin: may end it for everyone. */
  canEndForAll: boolean;
  /** People in the group (names / photos for the participants list). */
  members: { id: string; name: string; avatar?: string }[];
  onClose: (note?: string) => void;
}

type CallState = 'connecting' | 'connected' | 'reconnecting';
const DARK = '#0B141A';
const TILE = '#1F2C34';
const TALKING = '#25A36B';

const avatarOf = (participant: Participant) => { try { return String(JSON.parse(participant.metadata || '{}').avatar || ''); } catch { return ''; } };
const clock = (ms: number) => { const s = Math.max(0, Math.floor(ms / 1000)); const h = Math.floor(s / 3600); const m = Math.floor((s % 3600) / 60); const r = s % 60; return `${h ? `${h}:${String(m).padStart(2, '0')}` : m}:${String(r).padStart(2, '0')}`; };

export const ConferenceScreen: React.FC<ConferenceScreenProps> = ({ groupId, groupName, entry, canEndForAll, members, onClose }) => {
  const roomRef = useRef<Room | null>(null);
  const audioBox = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<CallState>('connecting');
  const [, setTick] = useState(0);
  const refresh = useCallback(() => setTick(value => value + 1), []);
  const [problem, setProblem] = useState('');
  const [needsSound, setNeedsSound] = useState(false);
  const [peopleOpen, setPeopleOpen] = useState(false);
  const [endChoice, setEndChoice] = useState(false);
  const [facing, setFacing] = useState<'user' | 'environment'>('user');
  // Camera effects (Privacy > Allow camera effects): a LiveKit processor on my camera track.
  const { user } = useAuth();
  const effectsAllowed = cameraEffectsAllowed(user?.privacySettings);
  const [effect, setEffect] = useState<CameraEffect>('none');
  const [effectsOpen, setEffectsOpen] = useState(false);
  const [effectsHere, setEffectsHere] = useState<CameraEffect[] | null>(null);
  const appliedEffect = useRef<{ track: LocalVideoTrack; effect: CameraEffect; processor: ReturnType<typeof effectProcessor> | null } | null>(null);
  const [outputs, setOutputs] = useState<MediaDeviceInfo[]>([]);
  const [output, setOutput] = useState('');
  const [now, setNow] = useState(Date.now());
  const closedRef = useRef(false);

  const close = useCallback((note?: string, tellServer = true) => {
    if (closedRef.current) return;
    closedRef.current = true;
    void roomRef.current?.disconnect();
    if (tellServer) void conferenceApi.leave(groupId).catch(() => {});
    onClose(note);
  }, [groupId, onClose]);
  useBackButton(true, () => setEndChoice(true), `conference-${entry.conference.id}`);

  // Join the call room.
  useEffect(() => {
    const room = new Room({ adaptiveStream: { pauseVideoInBackground: true }, dynacast: true });
    roomRef.current = room;
    let cancelled = false;
    room
      .on(RoomEvent.ParticipantConnected, refresh).on(RoomEvent.ParticipantDisconnected, refresh)
      .on(RoomEvent.TrackSubscribed, (track: RemoteTrack) => { if (track.kind === Track.Kind.Audio && audioBox.current) audioBox.current.appendChild(track.attach()); refresh(); })
      .on(RoomEvent.TrackUnsubscribed, (track: RemoteTrack) => { track.detach().forEach(element => element.remove()); refresh(); })
      .on(RoomEvent.TrackMuted, refresh).on(RoomEvent.TrackUnmuted, refresh).on(RoomEvent.LocalTrackPublished, refresh).on(RoomEvent.LocalTrackUnpublished, refresh)
      .on(RoomEvent.ActiveSpeakersChanged, refresh).on(RoomEvent.ConnectionQualityChanged, refresh)
      .on(RoomEvent.AudioPlaybackStatusChanged, () => setNeedsSound(!room.canPlaybackAudio))
      .on(RoomEvent.Reconnecting, () => setState('reconnecting')).on(RoomEvent.Reconnected, () => setState('connected'))
      .on(RoomEvent.Disconnected, reason => {
        if (cancelled || closedRef.current) return;
        // The room was closed for everyone (End call), or this device could not get back in.
        close(reason === DisconnectReason.ROOM_DELETED ? 'The call ended' : 'You left the call (connection lost)', reason !== DisconnectReason.ROOM_DELETED);
      });
    void (async () => {
      try {
        await room.connect(entry.url, entry.ticket);
        if (cancelled) { void room.disconnect(); return; }
        setState('connected');
        setNeedsSound(!room.canPlaybackAudio);
        const problems: string[] = [];
        await room.localParticipant.setMicrophoneEnabled(true).catch(() => problems.push('microphone'));
        if (entry.conference.kind === 'video') await room.localParticipant.setCameraEnabled(true, { facingMode: 'user' }).catch(() => problems.push('camera'));
        if (problems.length) setProblem(`Allow your ${problems.join(' and ')} to be heard and seen.`);
        refresh();
        const list = await Room.getLocalDevices('audiooutput', false).catch(() => [] as MediaDeviceInfo[]);
        setOutputs(list.filter(device => device.deviceId));
      } catch (error) {
        if (!cancelled) close(friendlyError(error, 'Could not connect to the call. Please try again.'));
      }
    })();
    return () => { cancelled = true; void room.disconnect(); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entry.url, entry.ticket]);

  // The call ended for everyone (someone with the right ended it, or nobody was left).
  useEffect(() => {
    const onNews = (event: Event) => {
      const news = (event as CustomEvent<ConferenceNews>).detail;
      if (news?.type === 'conference_ended' && news.groupId === groupId && news.conference.id === entry.conference.id) close('The call ended', false);
    };
    window.addEventListener(CONFERENCE_EVENT, onNews);
    return () => window.removeEventListener(CONFERENCE_EVENT, onNews);
  }, [groupId, entry.conference.id, close]);
  useEffect(() => { const timer = window.setInterval(() => setNow(Date.now()), 1000); return () => window.clearInterval(timer); }, []);

  const room = roomRef.current;
  const local = room?.localParticipant;
  const people: Participant[] = room ? [room.localParticipant, ...Array.from(room.remoteParticipants.values())] : [];
  const micOn = Boolean(local?.isMicrophoneEnabled);
  const camOn = Boolean(local?.isCameraEnabled);
  const run = async (work: () => Promise<unknown>, fail: string) => { try { await work(); setProblem(''); } catch { setProblem(fail); } refresh(); };
  // Keep the chosen effect on my camera: after choosing, after the camera is turned back on (a new track), and
  // off at once when Allow camera effects is turned off.
  const cameraTrack = local?.getTrackPublication(Track.Source.Camera)?.track as LocalVideoTrack | undefined;
  const wanted: CameraEffect = effectsAllowed && camOn ? effect : 'none';
  // Applied 250 ms after the last tap. The same processor stays on the camera: another effect only changes its
  // setting; None takes it off; a new camera track (turned off / on) gets one again.
  useEffect(() => {
    const timer = window.setTimeout(() => {
      if (!cameraTrack) { appliedEffect.current = null; return; }
      const now = appliedEffect.current;
      if (now && now.track === cameraTrack && now.effect === wanted) return;
      if (now && now.track === cameraTrack && now.processor && wanted !== 'none' && now.effect !== 'none') {
        now.processor.setEffect(wanted);
        appliedEffect.current = { ...now, effect: wanted };
        return;
      }
      const fallBack = (message: string) => { appliedEffect.current = null; setEffect('none'); setProblem(message); };
      const processor = wanted === 'none' ? null : effectProcessor(wanted, fallBack);
      appliedEffect.current = { track: cameraTrack, effect: wanted, processor };
      const job = processor ? cameraTrack.setProcessor(processor as unknown as TrackProcessor<Track.Kind.Video>) : (cameraTrack.getProcessor() ? cameraTrack.stopProcessor() : Promise.resolve());
      void job.catch(error => { console.warn('[Effects] group call effect failed', error); fallBack('This effect can\'t be used on this phone. Your normal camera is shown.'); });
    }, 250);
    return () => window.clearTimeout(timer);
  }, [cameraTrack, wanted]);
  useEffect(() => { if (effectsOpen && !effectsHere) void supportedEffects().then(setEffectsHere); }, [effectsOpen, effectsHere]);
  const chooseEffect = (next: CameraEffect) => { setEffect(next); if (next !== 'none') rememberEffect(next); };

  const flip = async () => {
    const track = local?.getTrackPublication(Track.Source.Camera)?.track as LocalVideoTrack | undefined;
    if (!track) return;
    const next = facing === 'user' ? 'environment' : 'user';
    await run(() => track.restartTrack({ facingMode: next }), 'This phone has only one camera.');
    setFacing(next);
  };
  const nextOutput = async () => {
    if (!room || outputs.length < 2) return;
    const index = outputs.findIndex(device => device.deviceId === output);
    const chosen = outputs[(index + 1) % outputs.length];
    await run(() => room.switchActiveDevice('audiooutput', chosen.deviceId), 'Could not change the speaker.');
    setOutput(chosen.deviceId);
  };
  const outputName = outputs.find(device => device.deviceId === output)?.label || 'Speaker';

  const cols = people.length <= 1 ? 1 : people.length <= 4 ? 2 : 3;
  const stateLine = state === 'connecting' ? 'Connecting…' : state === 'reconnecting' ? 'Reconnecting…' : `${clock(now - entry.conference.startedAt)} · ${people.length} ${people.length === 1 ? 'person' : 'people'}`;
  const alone = state === 'connected' && people.length === 1;
  // Ring members who are not in the call (each at most every 20 seconds, like the server).
  const [rung, setRung] = useState<Set<string>>(new Set());
  const ringPeople = async (ids: string[]) => {
    const fresh = ids.filter(id => !rung.has(id));
    if (!fresh.length) return;
    setRung(current => new Set([...current, ...fresh]));
    window.setTimeout(() => setRung(current => { const next = new Set(current); fresh.forEach(id => next.delete(id)); return next; }), 20_000);
    try { await conferenceApi.ring(groupId, fresh); } catch (error) { setProblem(friendlyError(error, 'Could not ring.')); }
  };
  const notInCall = members.filter(member => !people.some(person => person.identity === member.id));

  return (
    <div className="fixed inset-0 z-[300] flex flex-col text-white" style={{ background: DARK }} role="dialog" aria-modal="true" aria-label={`${groupName} call`} data-testid="conference-screen" data-state={state}>
      <header className="flex items-center gap-2 px-2 pb-2 pt-[max(10px,env(safe-area-inset-top))]">
        <button type="button" onClick={() => setEndChoice(true)} aria-label="Leave call" className="grid h-10 w-10 place-items-center rounded-full hover:bg-white/10"><ArrowLeft size={22} /></button>
        <div className="min-w-0 flex-1">
          <p className="truncate text-[17px] font-semibold">{groupName}</p>
          <p className="text-[13px] text-white/70" data-testid="conference-status">{entry.conference.kind === 'video' ? 'Video call' : 'Voice call'} · {stateLine}</p>
        </div>
        {camOn && <button type="button" onClick={() => (effectsAllowed ? setEffectsOpen(true) : setProblem('Camera effects are off. Turn them on in Settings > Privacy > Allow camera effects.'))} aria-label="Camera effects" data-testid="conference-effects" className="grid h-10 w-10 place-items-center rounded-full hover:bg-white/10"><Wand2 size={20} /></button>}
        <button type="button" onClick={() => setPeopleOpen(true)} aria-label="Participants" data-testid="conference-people" className="flex h-10 items-center gap-1.5 rounded-full px-3 text-[14px] font-semibold hover:bg-white/10"><Users size={19} />{people.length}</button>
      </header>

      {(problem || needsSound) && (
        <div className="mx-3 mb-2 flex items-center gap-2 rounded-lg bg-[#2A3942] px-3 py-2 text-[13px]" role="status">
          <span className="min-w-0 flex-1">{needsSound ? 'Tap to hear the call.' : problem}</span>
          {needsSound && <button type="button" onClick={() => void room?.startAudio().then(() => setNeedsSound(false))} className="rounded-md bg-[#0B5C3F] px-3 py-1.5 font-semibold">Turn on sound</button>}
        </div>
      )}

      <main className="min-h-0 flex-1 overflow-y-auto px-2" data-testid="conference-tiles">
        {alone && <p className="px-4 pb-3 pt-1 text-center text-[14px] text-white/70" data-testid="conference-waiting">Waiting for others to join…</p>}
        <div className="grid h-full min-h-[260px] gap-2" style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`, gridAutoRows: people.length <= 2 ? '1fr' : 'minmax(160px, 1fr)' }}>
          {people.map(person => <Tile key={person.identity} person={person} me={person === local} mirror={person === local && facing === 'user'} />)}
        </div>
      </main>
      <div ref={audioBox} className="hidden" aria-hidden="true" />

      <footer className="flex items-center justify-center gap-4 px-4 pb-[max(18px,env(safe-area-inset-bottom))] pt-4 sm:gap-6">
        <Control label={outputs.length > 1 ? `Speaker: ${outputName}` : 'Speaker'} onClick={() => void nextOutput()} disabled={outputs.length < 2} testId="conference-speaker"><Volume2 size={24} /></Control>
        <Control label={camOn ? 'Turn camera off' : 'Turn camera on'} onClick={() => void run(() => local!.setCameraEnabled(!camOn, { facingMode: facing }), 'Your camera couldn\'t be turned on.')} disabled={!local} off={!camOn} testId="conference-camera">{camOn ? <Video size={24} /> : <VideoOff size={24} />}</Control>
        <Control label="Switch camera" onClick={() => void flip()} disabled={!camOn} testId="conference-flip"><SwitchCamera size={24} /></Control>
        <Control label={micOn ? 'Mute' : 'Unmute'} onClick={() => void run(() => local!.setMicrophoneEnabled(!micOn), 'Your microphone couldn\'t be turned on.')} disabled={!local} off={!micOn} testId="conference-mic">{micOn ? <Mic size={24} /> : <MicOff size={24} />}</Control>
        <button type="button" onClick={() => (canEndForAll ? setEndChoice(true) : close())} aria-label="End call" data-testid="conference-end" className="grid h-14 w-14 place-items-center rounded-full bg-[#E5343A] active:bg-[#C82A30]"><PhoneOff size={26} /></button>
      </footer>

      {effectsOpen && (
        <Sheet title="Camera effects" onClose={() => setEffectsOpen(false)}>
          <div className="px-2 pb-2" data-testid="conference-effects-sheet">
            {!effectsHere ? <p className="py-3 text-sm text-[#65676B]">Checking what this phone can do…</p> : (['effects', 'filters'] as const).map(group => {
              const items = EFFECTS.filter(item => item.group === group && effectsHere.includes(item.id));
              if (!items.length) return null;
              return (
                <div key={group} className="mt-2">
                  <p className="pb-2 text-[12px] font-bold uppercase tracking-wide text-[#65676B]">{group === 'effects' ? 'Effects' : 'Filters'}</p>
                  <div className="flex flex-wrap gap-2">
                    {items.map(item => <button key={item.id} type="button" aria-pressed={effect === item.id} data-testid={`effect-${item.id}`} onClick={() => chooseEffect(item.id)} className={`h-10 rounded-full px-4 text-[14px] font-semibold ${effect === item.id ? 'bg-[#0B5C3F] text-white' : 'bg-[#F0F2F5] text-[#1A1A1A]'}`}>{item.label}</button>)}
                  </div>
                </div>
              );
            })}
            {effectsHere && effectsHere.length === 1 && <p className="pt-2 text-sm text-[#65676B]">This phone can't use camera effects in calls.</p>}
          </div>
        </Sheet>
      )}
      {endChoice && (
        <Sheet title="Leave this call?" onClose={() => setEndChoice(false)}>
          <button type="button" onClick={() => close()} data-testid="conference-leave" className="flex min-h-12 w-full items-center rounded-lg px-3 text-left text-[15px] font-semibold text-[#1A1A1A] hover:bg-[#F0F2F5]">Leave call</button>
          {canEndForAll && <button type="button" onClick={() => { void conferenceApi.end(groupId).catch(() => {}); close('You ended the call for everyone', false); }} data-testid="conference-end-all" className="flex min-h-12 w-full items-center rounded-lg px-3 text-left text-[15px] font-semibold text-[#C62828] hover:bg-[#FDECEA]">End call for everyone</button>}
          <button type="button" onClick={() => setEndChoice(false)} className="flex min-h-12 w-full items-center rounded-lg px-3 text-left text-[15px] font-semibold text-[#65676B] hover:bg-[#F0F2F5]">Stay in call</button>
        </Sheet>
      )}
      {peopleOpen && (
        <Sheet title={`In this call (${people.length})`} onClose={() => setPeopleOpen(false)}>
          <ul data-testid="conference-people-list">
            {people.map(person => (
              <li key={person.identity} className="flex min-h-14 items-center gap-3 px-2">
                <UserAvatar src={avatarOf(person)} name={person.name || 'Echat member'} size={40} />
                <span className="min-w-0 flex-1 truncate text-[15px] font-semibold text-[#1A1A1A]">{person === local ? 'You' : person.name || 'Echat member'}</span>
                {!person.isMicrophoneEnabled && <MicOff size={18} className="text-[#65676B]" aria-label="Muted" />}
                <Quality quality={person.connectionQuality} dark={false} />
              </li>
            ))}
          </ul>
          {notInCall.length > 0 && <>
            <div className="flex items-center justify-between px-2 pb-1 pt-4">
              <p className="text-[13px] font-semibold text-[#65676B]">Not in the call</p>
              {notInCall.length > 1 && <button type="button" onClick={() => void ringPeople(notInCall.map(member => member.id))} disabled={notInCall.every(member => rung.has(member.id))} data-testid="conference-ring-all" className="rounded-full px-3 py-1 text-[13px] font-semibold text-[#0B5C3F] hover:bg-[#E7F1EC] disabled:text-[#8A8D91]">Ring everyone</button>}
            </div>
            <ul>{notInCall.map(member => (
              <li key={member.id} className="flex min-h-12 items-center gap-3 px-2">
                <UserAvatar src={member.avatar} name={member.name} size={36} />
                <span className="min-w-0 flex-1 truncate text-[15px] text-[#1A1A1A]">{member.name}</span>
                <button type="button" onClick={() => void ringPeople([member.id])} disabled={rung.has(member.id)} data-testid="conference-ring" aria-label={`Ring ${member.name}`} className="flex h-8 items-center gap-1.5 rounded-full bg-[#E7F1EC] px-3 text-[13px] font-semibold text-[#0B5C3F] disabled:bg-[#F0F2F5] disabled:text-[#8A8D91]"><Phone size={14} />{rung.has(member.id) ? 'Ringing' : 'Ring'}</button>
              </li>
            ))}</ul>
          </>}
        </Sheet>
      )}
    </div>
  );
};

const Control: React.FC<{ label: string; onClick: () => void; disabled?: boolean; off?: boolean; testId: string; children: React.ReactNode }> = ({ label, onClick, disabled, off, testId, children }) => (
  <button type="button" onClick={onClick} disabled={disabled} aria-label={label} aria-pressed={off} data-testid={testId} title={label}
    className={`grid h-14 w-14 place-items-center rounded-full disabled:opacity-40 ${off ? 'bg-white text-[#0B141A]' : 'bg-[#2A3942] text-white active:bg-[#3B4A54]'}`}>{children}</button>
);

const Tile: React.FC<{ person: Participant; me: boolean; mirror: boolean }> = ({ person, me, mirror }) => {
  const camera = person.getTrackPublication(Track.Source.Camera);
  const video = camera?.track && !camera.isMuted ? camera.track : null;
  const name = me ? 'You' : person.name || 'Echat member';
  return (
    <div className="relative min-h-0 overflow-hidden rounded-lg" style={{ background: TILE, boxShadow: person.isSpeaking ? `inset 0 0 0 3px ${TALKING}` : undefined }} data-testid="conference-tile" data-speaking={person.isSpeaking ? 'true' : 'false'} data-name={name}>
      {video
        ? <VideoView track={video} mirror={mirror} />
        : <div className="grid h-full place-items-center"><UserAvatar src={avatarOf(person)} name={person.name || 'Echat member'} size={72} /></div>}
      <div className="absolute inset-x-0 bottom-0 flex items-center gap-1.5 bg-black/45 px-2.5 py-1.5 text-[13px]">
        {!person.isMicrophoneEnabled && <MicOff size={14} aria-label="Muted" />}
        <span className="min-w-0 flex-1 truncate font-medium">{name}</span>
        <Quality quality={person.connectionQuality} dark />
      </div>
    </div>
  );
};

const VideoView: React.FC<{ track: NonNullable<ReturnType<Participant['getTrackPublication']>>['track']; mirror: boolean }> = ({ track, mirror }) => {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => { const element = ref.current; if (!element || !track) return; track.attach(element); return () => { track.detach(element); }; }, [track]);
  return <video ref={ref} autoPlay playsInline muted className="h-full w-full object-cover" style={mirror ? { transform: 'scaleX(-1)' } : undefined} />;
};

/** Connection bars: 3 = excellent, 2 = good, 1 = poor, red = lost. */
const Quality: React.FC<{ quality: ConnectionQuality; dark: boolean }> = ({ quality, dark }) => {
  const level = quality === ConnectionQuality.Excellent ? 3 : quality === ConnectionQuality.Good ? 2 : quality === ConnectionQuality.Poor ? 1 : quality === ConnectionQuality.Lost ? 0 : -1;
  if (level < 0) return null;
  const label = ['Connection lost', 'Poor connection', 'Good connection', 'Excellent connection'][level];
  const on = level === 0 ? '#E5343A' : dark ? '#FFFFFF' : '#1A1A1A';
  const offColor = dark ? 'rgba(255,255,255,0.3)' : '#BCC0C4';
  return (
    <span className="flex h-3.5 items-end gap-[2px]" role="img" aria-label={label} title={label} data-testid="conference-quality" data-level={level}>
      {[1, 2, 3].map(bar => <span key={bar} className="w-[3px] rounded-sm" style={{ height: `${bar * 4 + 2}px`, background: level === 0 ? on : bar <= level ? on : offColor }} />)}
    </span>
  );
};

const Sheet: React.FC<{ title: string; onClose: () => void; children: React.ReactNode }> = ({ title, onClose, children }) => (
  <div className="fixed inset-0 z-[310] flex items-end justify-center bg-black/50 sm:items-center" onClick={onClose}>
    <div role="dialog" aria-modal="true" aria-label={title} onClick={event => event.stopPropagation()} className="max-h-[80vh] w-full max-w-md overflow-y-auto rounded-t-xl bg-white p-3 pb-[max(1rem,env(safe-area-inset-bottom))] sm:rounded-xl">
      <div className="mb-1 flex items-center justify-between px-2"><h2 className="text-[17px] font-semibold text-[#1A1A1A]">{title}</h2><button type="button" onClick={onClose} aria-label="Close" className="grid h-9 w-9 place-items-center rounded-full text-[#1A1A1A] hover:bg-[#F0F2F5]"><X size={18} /></button></div>
      {children}
    </div>
  </div>
);
