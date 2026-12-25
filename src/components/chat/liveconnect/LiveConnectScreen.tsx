import React, { useCallback, useEffect, useRef, useState } from 'react';
import { DisconnectReason, Room, RoomEvent, Track, type LocalVideoTrack, type Participant, type RemoteTrack } from 'livekit-client';
import { Eye, Mic, MicOff, SwitchCamera, Video, VideoOff, Volume2, X } from 'lucide-react';
import { liveConnectApi, LIVE_CONNECT_EVENT, type LiveConnectNews, type LiveEntry, type LiveInfo, type LiveSummary } from '../../../services/liveConnect';
import { friendlyError } from '../../../services/friendlyError';
import { useBackButton } from '../../../hooks/useBackButton';
import { UserAvatar } from '../../UserAvatar';

/**
 * Echat Live Connect screen (LiveKit). A live broadcast, not a call: the broadcaster's camera fills the
 * screen, with LIVE + time, who is live and how many are watching on top. The broadcaster has the
 * controls (flip, microphone, camera, End live); viewers only watch. Dark video surface, white sheets.
 */
export interface LiveConnectScreenProps {
  entry: LiveEntry;
  chatName: string;
  /** Broadcaster ended: the summary. Viewer: closed (note = why). */
  onEnded: (result: { summary?: LiveSummary; live: LiveInfo; note?: string }) => void;
}

type LinkState = 'connecting' | 'connected' | 'reconnecting';
const LIVE_RED = '#E41E3F';
const HEARTBEAT_MS = 20_000;

const avatarOf = (participant: Participant) => { try { return String(JSON.parse(participant.metadata || '{}').avatar || ''); } catch { return ''; } };
export const liveClock = (ms: number) => { const s = Math.max(0, Math.floor(ms / 1000)); const h = Math.floor(s / 3600); const m = Math.floor((s % 3600) / 60); const r = s % 60; return `${h ? `${h}:${String(m).padStart(2, '0')}` : m}:${String(r).padStart(2, '0')}`; };

export const LiveConnectScreen: React.FC<LiveConnectScreenProps> = ({ entry, chatName, onEnded }) => {
  const { live } = entry;
  const host = entry.role === 'host';
  const roomRef = useRef<Room | null>(null);
  const audioBox = useRef<HTMLDivElement>(null);
  const [link, setLink] = useState<LinkState>('connecting');
  const [, setTick] = useState(0);
  const refresh = useCallback(() => setTick(value => value + 1), []);
  const [problem, setProblem] = useState('');
  const [needsSound, setNeedsSound] = useState(false);
  const [audienceOpen, setAudienceOpen] = useState(false);
  const [confirmEnd, setConfirmEnd] = useState(false);
  const [ending, setEnding] = useState(false);
  const [facing, setFacing] = useState<'user' | 'environment'>('user');
  const [now, setNow] = useState(Date.now());
  const peakRef = useRef(0);
  const doneRef = useRef(false);

  const finish = useCallback((result: { summary?: LiveSummary; live: LiveInfo; note?: string }) => {
    if (doneRef.current) return;
    doneRef.current = true;
    void roomRef.current?.disconnect();
    onEnded(result);
  }, [onEnded]);
  const leaveAsViewer = useCallback((note?: string) => {
    void liveConnectApi.leave(live.id).catch(() => {});
    finish({ live, note });
  }, [finish, live]);
  const endLive = useCallback(async () => {
    setEnding(true);
    try {
      const result = await liveConnectApi.end(live.id, peakRef.current);
      finish({ live: result.live, summary: result.summary });
    } catch (error) {
      setEnding(false);
      setConfirmEnd(false);
      setProblem(friendlyError(error, 'Could not end the live. Please try again.'));
    }
  }, [finish, live.id]);
  useBackButton(true, () => (host ? setConfirmEnd(true) : leaveAsViewer()), `live-${live.id}`);

  // Into the live's room: the broadcaster sends camera + microphone; viewers only receive.
  useEffect(() => {
    const room = new Room({ adaptiveStream: { pauseVideoInBackground: true }, dynacast: true });
    roomRef.current = room;
    let cancelled = false;
    const count = () => { if (host) peakRef.current = Math.max(peakRef.current, room.remoteParticipants.size); refresh(); };
    room
      .on(RoomEvent.ParticipantConnected, count).on(RoomEvent.ParticipantDisconnected, count)
      .on(RoomEvent.TrackSubscribed, (track: RemoteTrack) => { if (track.kind === Track.Kind.Audio && audioBox.current) audioBox.current.appendChild(track.attach()); refresh(); })
      .on(RoomEvent.TrackUnsubscribed, (track: RemoteTrack) => { track.detach().forEach(element => element.remove()); refresh(); })
      .on(RoomEvent.TrackMuted, refresh).on(RoomEvent.TrackUnmuted, refresh).on(RoomEvent.TrackPublished, refresh).on(RoomEvent.TrackUnpublished, refresh)
      .on(RoomEvent.LocalTrackPublished, refresh).on(RoomEvent.LocalTrackUnpublished, refresh)
      .on(RoomEvent.AudioPlaybackStatusChanged, () => setNeedsSound(!room.canPlaybackAudio))
      .on(RoomEvent.Reconnecting, () => setLink('reconnecting')).on(RoomEvent.Reconnected, () => setLink('connected'))
      .on(RoomEvent.Disconnected, reason => {
        if (cancelled || doneRef.current) return;
        if (reason === DisconnectReason.ROOM_DELETED) { finish({ live, note: host ? 'Your live ended.' : 'This live has ended.' }); return; }
        if (host) setProblem('Connection lost. Your viewers can\'t see you. End the live and go live again.');
        else leaveAsViewer('You left the live (connection lost).');
      });
    void (async () => {
      try {
        await room.connect(entry.url, entry.ticket);
        if (cancelled) { void room.disconnect(); return; }
        setLink('connected');
        setNeedsSound(!room.canPlaybackAudio);
        if (host) {
          const missing: string[] = [];
          await room.localParticipant.setCameraEnabled(true, { facingMode: 'user' }).catch(() => missing.push('camera'));
          await room.localParticipant.setMicrophoneEnabled(true).catch(() => missing.push('microphone'));
          if (missing.length) setProblem(`Allow your ${missing.join(' and ')} so people can ${missing.includes('camera') ? 'see' : 'hear'} you.`);
        }
        count();
      } catch (error) {
        if (cancelled) return;
        if (host) setProblem(friendlyError(error, 'Could not connect. Check your internet, then end and go live again.'));
        else leaveAsViewer(friendlyError(error, 'Could not open the live. Please try again.'));
      }
    })();
    return () => { cancelled = true; void room.disconnect(); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entry.url, entry.ticket]);

  // The broadcaster's app checks in (the live ends by itself if it goes quiet).
  useEffect(() => {
    if (!host) return;
    const beat = () => void liveConnectApi.alive(live.id, peakRef.current).catch(error => {
      if ((error as { code?: string })?.code === 'ended') finish({ live, note: 'Your live ended.' });
    });
    const timer = window.setInterval(beat, entry.aliveEveryMs || HEARTBEAT_MS);
    return () => window.clearInterval(timer);
  }, [host, live, finish, entry.aliveEveryMs]);

  // Ended elsewhere (the broadcaster ended it, the broadcaster's phone went quiet, removed from the group).
  useEffect(() => {
    const onNews = (event: Event) => {
      const news = (event as CustomEvent<LiveConnectNews>).detail;
      if (news?.type !== 'live_connect_ended' || news.live.id !== live.id || doneRef.current) return;
      if (host) finish({ live: news.live, summary: news.summary });
      else finish({ live: news.live, note: news.removed ? 'You can no longer watch this live.' : news.live.endReason === 'host-lost' ? `${live.host.name.split(' ')[0]} lost connection. The live has ended.` : 'This live has ended.' });
    };
    window.addEventListener(LIVE_CONNECT_EVENT, onNews);
    return () => window.removeEventListener(LIVE_CONNECT_EVENT, onNews);
  }, [host, live, finish]);
  useEffect(() => { const timer = window.setInterval(() => setNow(Date.now()), 1000); return () => window.clearInterval(timer); }, []);

  const room = roomRef.current;
  const local = room?.localParticipant;
  const broadcaster: Participant | undefined = host ? local : room?.remoteParticipants.get(live.host.id);
  const camera = broadcaster?.getTrackPublication(Track.Source.Camera);
  const video = camera?.track && !camera.isMuted ? camera.track : null;
  // Everyone in the room except the broadcaster (viewers; the viewer counts themself).
  const audience: Participant[] = room ? [...(host ? [] : [room.localParticipant]), ...Array.from(room.remoteParticipants.values()).filter(person => person.identity !== live.host.id)] : [];
  const micOn = Boolean(local?.isMicrophoneEnabled);
  const camOn = Boolean(local?.isCameraEnabled);
  const run = async (work: () => Promise<unknown>, fail: string) => { try { await work(); setProblem(''); } catch { setProblem(fail); } refresh(); };
  const flip = async () => {
    const track = local?.getTrackPublication(Track.Source.Camera)?.track as LocalVideoTrack | undefined;
    if (!track) return;
    const next = facing === 'user' ? 'environment' : 'user';
    await run(() => track.restartTrack({ facingMode: next }), 'This phone has only one camera.');
    setFacing(next);
  };
  const firstName = live.host.name.split(' ')[0] || 'They';

  return (
    <div className="fixed inset-0 z-[300] bg-black text-white" role="dialog" aria-modal="true" aria-label={`${live.host.name} is live`} data-testid="live-screen" data-role={entry.role} data-state={link}>
      {/* The live video, edge to edge. */}
      <div className="absolute inset-0" data-testid="live-video-area">
        {video
          ? <LiveVideo track={video} mirror={host && facing === 'user'} />
          : <div className="grid h-full place-items-center px-8 text-center">
            <div>
              <div className="mx-auto w-fit"><UserAvatar src={live.host.avatar} name={live.host.name} size={96} /></div>
              <p className="mt-4 text-[15px] text-white/80" data-testid="live-waiting">{link !== 'connected' ? 'Connecting…' : host ? (camOn ? 'Starting your camera…' : 'Your camera is off') : camera?.isMuted ? `${firstName} turned the camera off` : `Waiting for ${firstName}'s camera…`}</p>
            </div>
          </div>}
      </div>

      {/* Top: who is live, LIVE + time, viewers, close. Solid dark chips keep the text readable on any video. */}
      <header className="absolute inset-x-0 top-0 z-10 flex items-start gap-2 px-3 pt-[max(12px,env(safe-area-inset-top))]">
        <div className="flex min-w-0 items-center gap-2 rounded-full bg-black/55 py-1 pl-1 pr-3">
          <UserAvatar src={live.host.avatar} name={live.host.name} size={34} />
          <div className="min-w-0">
            <p className="truncate text-[14px] font-semibold leading-tight" data-testid="live-host-name">{host ? 'You' : live.host.name}</p>
            <p className="truncate text-[12px] leading-tight text-white/75">{live.title || chatName}</p>
          </div>
        </div>
        <div className="ml-auto flex shrink-0 items-center gap-1.5">
          <span className="flex h-7 items-center gap-1.5 rounded-md px-2 text-[12px] font-bold tracking-wide" style={{ background: LIVE_RED }} data-testid="live-badge">LIVE<span className="font-semibold tabular-nums">{liveClock(now - live.startedAt)}</span></span>
          <button type="button" onClick={() => setAudienceOpen(true)} aria-label={`${audience.length} watching`} data-testid="live-viewers" className="flex h-7 items-center gap-1 rounded-md bg-black/55 px-2 text-[12px] font-semibold"><Eye size={14} />{audience.length}</button>
          <button type="button" onClick={() => (host ? setConfirmEnd(true) : leaveAsViewer())} aria-label={host ? 'End live' : 'Leave live'} data-testid="live-close" className="grid h-9 w-9 place-items-center rounded-full bg-black/55"><X size={20} /></button>
        </div>
      </header>

      {(link === 'reconnecting' || problem || needsSound) && (
        <div className="absolute inset-x-3 top-[calc(max(12px,env(safe-area-inset-top))+52px)] z-10 flex items-center gap-2 rounded-lg bg-[#1F2C34] px-3 py-2 text-[13px]" role="status" data-testid="live-notice">
          <span className="min-w-0 flex-1">{needsSound ? 'Tap to hear the live.' : link === 'reconnecting' ? 'Reconnecting…' : problem}</span>
          {needsSound && <button type="button" onClick={() => void room?.startAudio().then(() => setNeedsSound(false))} className="flex items-center gap-1.5 rounded-md bg-[#0B5C3F] px-3 py-1.5 font-semibold"><Volume2 size={15} />Turn on sound</button>}
        </div>
      )}
      <div ref={audioBox} className="hidden" aria-hidden="true" />

      {/* Broadcaster controls. Viewers have none in this stage (comments and reactions come next). */}
      {host && (
        <footer className="absolute inset-x-0 bottom-0 z-10 flex items-center justify-center gap-4 px-4 pb-[max(20px,env(safe-area-inset-bottom))] pt-3">
          <RoundButton label="Switch camera" onClick={() => void flip()} disabled={!camOn} testId="live-flip"><SwitchCamera size={22} /></RoundButton>
          <RoundButton label={micOn ? 'Mute microphone' : 'Unmute microphone'} onClick={() => void run(() => local!.setMicrophoneEnabled(!micOn), 'Your microphone couldn\'t be turned on.')} disabled={!local} off={!micOn} testId="live-mic">{micOn ? <Mic size={22} /> : <MicOff size={22} />}</RoundButton>
          <RoundButton label={camOn ? 'Turn camera off' : 'Turn camera on'} onClick={() => void run(() => local!.setCameraEnabled(!camOn, { facingMode: facing }), 'Your camera couldn\'t be turned on.')} disabled={!local} off={!camOn} testId="live-camera">{camOn ? <Video size={22} /> : <VideoOff size={22} />}</RoundButton>
          <button type="button" onClick={() => setConfirmEnd(true)} data-testid="live-end" className="h-12 rounded-full px-6 text-[15px] font-semibold" style={{ background: LIVE_RED }}>End live</button>
        </footer>
      )}

      {confirmEnd && (
        <Sheet title="End your live?" onClose={() => setConfirmEnd(false)}>
          <p className="px-2 pb-3 text-[14px] text-[#65676B]">Everyone watching will see that your live has ended.</p>
          <button type="button" onClick={() => void endLive()} disabled={ending} data-testid="live-end-confirm" className="flex min-h-12 w-full items-center rounded-lg px-3 text-left text-[15px] font-semibold text-[#C62828] hover:bg-[#FDECEA] disabled:opacity-60">{ending ? 'Ending…' : 'End live'}</button>
          <button type="button" onClick={() => setConfirmEnd(false)} className="flex min-h-12 w-full items-center rounded-lg px-3 text-left text-[15px] font-semibold text-[#1A1A1A] hover:bg-[#F0F2F5]">Keep going</button>
        </Sheet>
      )}
      {audienceOpen && (
        <Sheet title={`Watching (${audience.length})`} onClose={() => setAudienceOpen(false)}>
          {audience.length === 0
            ? <p className="px-2 py-4 text-[14px] text-[#65676B]" data-testid="live-audience-empty">Nobody is watching yet.</p>
            : <ul data-testid="live-audience">{audience.map(person => (
              <li key={person.identity} className="flex min-h-14 items-center gap-3 px-2">
                <UserAvatar src={avatarOf(person)} name={person.name || 'Echat member'} size={40} />
                <span className="min-w-0 flex-1 truncate text-[15px] font-semibold text-[#1A1A1A]">{person === local ? 'You' : person.name || 'Echat member'}</span>
              </li>
            ))}</ul>}
        </Sheet>
      )}
    </div>
  );
};

const RoundButton: React.FC<{ label: string; onClick: () => void; disabled?: boolean; off?: boolean; testId: string; children: React.ReactNode }> = ({ label, onClick, disabled, off, testId, children }) => (
  <button type="button" onClick={onClick} disabled={disabled} aria-label={label} aria-pressed={off} data-testid={testId} title={label}
    className={`grid h-12 w-12 place-items-center rounded-full disabled:opacity-40 ${off ? 'bg-white text-black' : 'bg-black/55 text-white active:bg-black/70'}`}>{children}</button>
);

const LiveVideo: React.FC<{ track: NonNullable<ReturnType<Participant['getTrackPublication']>>['track']; mirror: boolean }> = ({ track, mirror }) => {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => { const element = ref.current; if (!element || !track) return; track.attach(element); return () => { track.detach(element); }; }, [track]);
  return <video ref={ref} autoPlay playsInline muted data-testid="live-video" className="h-full w-full object-cover" style={mirror ? { transform: 'scaleX(-1)' } : undefined} />;
};

export const Sheet: React.FC<{ title: string; onClose: () => void; children: React.ReactNode }> = ({ title, onClose, children }) => (
  <div className="fixed inset-0 z-[310] flex items-end justify-center bg-black/50 sm:items-center" onClick={onClose}>
    <div role="dialog" aria-modal="true" aria-label={title} onClick={event => event.stopPropagation()} className="max-h-[80vh] w-full max-w-md overflow-y-auto rounded-t-xl bg-white p-3 pb-[max(1rem,env(safe-area-inset-bottom))] sm:rounded-xl">
      <div className="mb-1 flex items-center justify-between px-2"><h2 className="text-[17px] font-semibold text-[#1A1A1A]">{title}</h2><button type="button" onClick={onClose} aria-label="Close" className="grid h-9 w-9 place-items-center rounded-full text-[#1A1A1A] hover:bg-[#F0F2F5]"><X size={18} /></button></div>
      {children}
    </div>
  </div>
);
