import React, { useCallback, useEffect, useRef, useState } from 'react';
import { DisconnectReason, Room, RoomEvent, Track, type LocalVideoTrack, type Participant, type RemoteTrack } from 'livekit-client';
import { Eye, Flag, Mic, MicOff, MoreVertical, Pause, Play, Share2, SwitchCamera, UserMinus, UserPlus, Video, VideoOff, Volume2, X } from 'lucide-react';
import { liveConnectApi, LIVE_CONNECT_EVENT, type LiveConnectNews, type LiveEntry, type LiveGuestNews, type LiveInfo, type LivePerson, type LiveStartChoice, type LiveSummary } from '../../../services/liveConnect';
import { friendlyError } from '../../../services/friendlyError';
import { useBackButton } from '../../../hooks/useBackButton';
import { UserAvatar } from '../../UserAvatar';
import { useAuth } from '../../../context/AuthContext';
import { LiveCommentActions, LiveCommentList, LiveComposer, LiveFloaters, LivePinned, LiveReportSheet, Sheet, useLiveComments } from './LiveChat';
import { LiveShareSheet } from './LiveShare';
import type { LiveComment } from '../../../services/liveConnect';

/**
 * Echat Live Connect screen (LiveKit). A live broadcast, not a call: the broadcaster's camera fills the
 * screen, with LIVE + time, who is live and how many are watching on top. The broadcaster has the
 * controls (flip, microphone, camera, pause, End live). Everyone can comment and react (LiveChat); the
 * broadcaster moderates: pin, delete, remove or block a viewer, and can ask one viewer on camera (the
 * screen splits in two). A dropped connection reconnects by itself (a new ticket if LiveKit gave up).
 */
export interface LiveConnectScreenProps {
  entry: LiveEntry;
  chatName: string;
  /** Broadcaster ended: the summary. Viewer: closed (note = why). */
  onEnded: (result: { summary?: LiveSummary; live: LiveInfo; note?: string }) => void;
  /** Broadcaster from the ⋮ menu preview: camera side and microphone / camera as chosen there. */
  start?: LiveStartChoice;
}

type LinkState = 'connecting' | 'connected' | 'reconnecting';
const LIVE_RED = '#E41E3F';
const HEARTBEAT_MS = 20_000;
/** How long the app keeps trying to get back into a live after the connection dropped. */
const REJOIN_FOR_MS = 90_000;

const avatarOf = (participant: Participant) => { try { return String(JSON.parse(participant.metadata || '{}').avatar || ''); } catch { return ''; } };
const firstOf = (name?: string) => (name || '').split(' ')[0] || 'They';
export const liveClock = (ms: number) => { const s = Math.max(0, Math.floor(ms / 1000)); const h = Math.floor(s / 3600); const m = Math.floor((s % 3600) / 60); const r = s % 60; return `${h ? `${h}:${String(m).padStart(2, '0')}` : m}:${String(r).padStart(2, '0')}`; };
const cameraOf = (participant?: Participant) => {
  const camera = participant?.getTrackPublication(Track.Source.Camera);
  return { publication: camera, track: camera?.track && !camera.isMuted ? camera.track : null };
};

export const LiveConnectScreen: React.FC<LiveConnectScreenProps> = ({ entry, chatName, onEnded, start }) => {
  const host = entry.role === 'host';
  const [info, setInfo] = useState<LiveInfo>(entry.live);
  const live = info;
  const infoRef = useRef(info);
  infoRef.current = info;
  const [conn, setConn] = useState({ url: entry.url, ticket: entry.ticket, attempt: 0 });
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
  const [facing, setFacing] = useState<'user' | 'environment'>(start?.facing || 'user');
  const facingRef = useRef(facing);
  facingRef.current = facing;
  const [now, setNow] = useState(Date.now());
  const peakRef = useRef(0);
  const doneRef = useRef(false);
  const { user: me } = useAuth();
  const myId = me?.id || '';
  const chat = useLiveComments(live.id, entry, myId);
  const chatRef = useRef(chat);
  chatRef.current = chat;
  const [actionFor, setActionFor] = useState<LiveComment | null>(null);
  const [reportFor, setReportFor] = useState<{ title: string; commentId?: string; userId?: string } | null>(null);
  const [removeFor, setRemoveFor] = useState<{ id: string; name: string } | null>(null);
  const [moreOpen, setMoreOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  // Share live: the broadcaster; viewers when allowed to invite, or for a Link access live (the link is for sharing).
  const canInvite = host || live.allowShare === true;
  const canShare = canInvite || live.audience === 'link';
  const [toast, setToast] = useState('');
  useEffect(() => { if (!toast) return; const timer = window.setTimeout(() => setToast(''), 3500); return () => window.clearTimeout(timer); }, [toast]);
  // Guest on camera: asked by the broadcaster (viewer side), and what I want on when I am on camera.
  const [guestAsk, setGuestAsk] = useState<LivePerson | null>(null);
  const [answering, setAnswering] = useState(false);
  const amGuest = !host && Boolean(myId) && info.guest?.id === myId;
  const onCameraRef = useRef(host);
  const wantRef = useRef({ cam: start?.cam ?? true, mic: start?.mic ?? true });
  const [pausing, setPausing] = useState(false);

  const finish = useCallback((result: { summary?: LiveSummary; live: LiveInfo; note?: string }) => {
    if (doneRef.current) return;
    doneRef.current = true;
    void roomRef.current?.disconnect();
    onEnded(result);
  }, [onEnded]);
  const leaveAsViewer = useCallback((note?: string) => {
    void liveConnectApi.leave(live.id).catch(() => {});
    finish({ live: infoRef.current, note });
  }, [finish, live.id]);
  // While I end it myself, the room closing first is expected: wait for the summary instead.
  const endingRef = useRef(false);
  const endLive = useCallback(async () => {
    setEnding(true);
    endingRef.current = true;
    try {
      const result = await liveConnectApi.end(live.id, peakRef.current);
      finish({ live: result.live, summary: result.summary });
    } catch (error) {
      endingRef.current = false;
      setEnding(false);
      setConfirmEnd(false);
      setProblem(friendlyError(error, 'Could not end the live. Please try again.'));
    }
  }, [finish, live.id]);
  useBackButton(true, () => (host ? setConfirmEnd(true) : leaveAsViewer()), `live-${live.id}`);

  /** My camera + microphone on (the broadcaster, or a guest): as I last chose them, and never while paused. */
  const sendingRef = useRef<Promise<void> | null>(null);
  const sendMine = useCallback((): Promise<void> => {
    // One at a time: several triggers (said yes, LiveKit let me in, continue) never start two microphones.
    if (sendingRef.current) return sendingRef.current.then(() => sendMine());
    const work = sendMineNow().finally(() => { sendingRef.current = null; });
    sendingRef.current = work;
    return work;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const sendMineNow = async () => {
    const room = roomRef.current;
    if (!room || !onCameraRef.current || infoRef.current.paused) return;
    if (!host && !room.localParticipant.permissions?.canPublish) return; // a guest: not yet let in by LiveKit
    const missing: string[] = [];
    await room.localParticipant.setCameraEnabled(wantRef.current.cam, { facingMode: facingRef.current }).catch(() => missing.push('camera'));
    await room.localParticipant.setMicrophoneEnabled(wantRef.current.mic).catch(() => missing.push('microphone'));
    if (missing.length) setProblem(`Allow your ${missing.join(' and ')} so people can ${missing.includes('camera') ? 'see' : 'hear'} you.`);
    refresh();
  };
  /** Guest back to watching: stop sending (the tracks are taken away, not just muted). */
  const stopMine = useCallback(async () => {
    const local = roomRef.current?.localParticipant;
    if (!local) return;
    for (const publication of [...local.trackPublications.values()]) if (publication.track) await local.unpublishTrack(publication.track).catch(() => {});
    refresh();
  }, [refresh]);

  // The connection dropped and LiveKit gave up: get a new ticket and go back in (the live goes on meanwhile).
  const rejoinSince = useRef(0);
  const rejoin = useCallback(() => {
    if (doneRef.current) return;
    setLink('reconnecting');
    if (!rejoinSince.current) rejoinSince.current = Date.now();
    const attempt = async () => {
      if (doneRef.current) return;
      try {
        const next = await liveConnectApi.join(live.id);
        if (doneRef.current) return;
        setInfo(next.live);
        setConn(current => ({ url: next.url, ticket: next.ticket, attempt: current.attempt + 1 }));
      } catch (error) {
        if ((error as { code?: string })?.code === 'ended') { finish({ live: infoRef.current, note: host ? 'Your live ended.' : 'This live has ended.' }); return; }
        if (Date.now() - rejoinSince.current > REJOIN_FOR_MS) {
          if (host) setProblem('Connection lost. Your viewers can\'t see you. End the live and go live again.');
          else leaveAsViewer('You left the live (connection lost).');
          return;
        }
        window.setTimeout(() => void attempt(), 3000);
      }
    };
    void attempt();
  }, [finish, host, leaveAsViewer, live.id]);

  // Into the live's room: the broadcaster (and a guest) sends camera + microphone; viewers only receive.
  useEffect(() => {
    const room = new Room({ adaptiveStream: { pauseVideoInBackground: true }, dynacast: true });
    roomRef.current = room;
    let cancelled = false;
    const count = () => { if (host) peakRef.current = Math.max(peakRef.current, room.remoteParticipants.size); refresh(); };
    // The broadcaster sees people come and go ("Ama joined", "Ama left").
    const cameAndWent = (verb: 'joined' | 'left') => (person: Participant) => { if (host && person.identity !== myId) setToast(`${person.name || 'Someone'} ${verb}`); };
    // Only sound that is really still coming in keeps playing (a guest off camera, someone gone: their sound goes).
    const tidySound = () => {
      const current = new Set<string>();
      for (const person of room.remoteParticipants.values()) for (const publication of person.audioTrackPublications.values()) if (publication.track && publication.isSubscribed) current.add(publication.track.mediaStreamTrack.id);
      audioBox.current?.querySelectorAll('audio').forEach(element => {
        const track = (element.srcObject as MediaStream | null)?.getAudioTracks()[0];
        if (!track || !current.has(track.id)) element.remove();
      });
    };
    room
      .on(RoomEvent.ParticipantConnected, person => { cameAndWent('joined')(person); count(); }).on(RoomEvent.ParticipantDisconnected, person => { cameAndWent('left')(person); tidySound(); count(); })
      .on(RoomEvent.TrackSubscribed, (track: RemoteTrack) => {
        if (track.kind === Track.Kind.Audio && audioBox.current) { const element = track.attach(); element.muted = Boolean(infoRef.current.paused); audioBox.current.appendChild(element); }
        refresh();
      })
      .on(RoomEvent.TrackUnsubscribed, (track: RemoteTrack) => { track.detach().forEach(element => element.remove()); tidySound(); refresh(); })
      .on(RoomEvent.TrackMuted, refresh).on(RoomEvent.TrackUnmuted, refresh).on(RoomEvent.TrackPublished, refresh).on(RoomEvent.TrackUnpublished, () => { tidySound(); refresh(); })
      .on(RoomEvent.LocalTrackPublished, refresh).on(RoomEvent.LocalTrackUnpublished, refresh)
      .on(RoomEvent.AudioPlaybackStatusChanged, () => setNeedsSound(!room.canPlaybackAudio))
      // A guest: LiveKit let me send (I said yes), or took it back (back to watching / taken off).
      .on(RoomEvent.ParticipantPermissionsChanged, (_before, participant) => {
        if (host || participant !== room.localParticipant) return;
        if (room.localParticipant.permissions?.canPublish) { if (onCameraRef.current) void sendMine(); }
        else void stopMine();
      })
      .on(RoomEvent.Reconnecting, () => setLink('reconnecting')).on(RoomEvent.Reconnected, () => { setLink('connected'); void chatRef.current.catchUp(); })
      .on(RoomEvent.Disconnected, reason => {
        if (cancelled || doneRef.current || endingRef.current) return;
        if (reason === DisconnectReason.ROOM_DELETED) {
          // The server's "ended" message (with the broadcaster's summary) usually comes right after: give it a moment.
          window.setTimeout(() => finish({ live: infoRef.current, note: host ? 'Your live ended.' : 'This live has ended.' }), host ? 4000 : 1500);
          return;
        }
        if (reason === DisconnectReason.PARTICIPANT_REMOVED && !host) { finish({ live: infoRef.current, note: 'You can no longer watch this live.' }); return; }
        if (reason === DisconnectReason.DUPLICATE_IDENTITY) {
          if (host) setProblem('Your live opened on another device.');
          else leaveAsViewer('You opened this live on another device.');
          return;
        }
        if (reason === DisconnectReason.CLIENT_INITIATED) return;
        rejoin();
      });
    void (async () => {
      try {
        await room.connect(conn.url, conn.ticket);
        if (cancelled) { void room.disconnect(); return; }
        rejoinSince.current = 0;
        setLink('connected');
        setNeedsSound(!room.canPlaybackAudio);
        if (host) await sendMine();
        else if (onCameraRef.current && infoRef.current.guest?.id === myId) {
          // Back in after a drop while on camera: a new connection starts watch-only, so ask for it again.
          await liveConnectApi.restoreGuest(live.id).then(result => setInfo(result.live)).catch(() => { onCameraRef.current = false; });
        }
        if (conn.attempt > 0) void chatRef.current.catchUp();
        count();
      } catch (error) {
        if (cancelled) return;
        if (conn.attempt > 0) { rejoin(); return; }
        if (host) setProblem(friendlyError(error, 'Could not connect. Check your internet, then end and go live again.'));
        else leaveAsViewer(friendlyError(error, 'Could not open the live. Please try again.'));
      }
    })();
    return () => { cancelled = true; void room.disconnect(); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conn]);

  // The broadcaster's app checks in (the live ends by itself if it goes quiet).
  useEffect(() => {
    if (!host) return;
    const beat = () => void liveConnectApi.alive(live.id, peakRef.current).then(result => setInfo(result.live)).catch(error => {
      if ((error as { code?: string })?.code === 'ended') finish({ live: infoRef.current, note: 'Your live ended.' });
    });
    const timer = window.setInterval(beat, entry.aliveEveryMs || HEARTBEAT_MS);
    return () => window.clearInterval(timer);
  }, [host, live.id, finish, entry.aliveEveryMs]);

  // News from the server: changed (guest, paused, count), ended elsewhere, guest invitations and answers.
  useEffect(() => {
    const onNews = (event: Event) => {
      const news = (event as CustomEvent<LiveConnectNews | LiveGuestNews>).detail;
      if (!news || doneRef.current) return;
      if (news.type === 'live_connect_guest') {
        if (news.liveId !== live.id) return;
        const who = firstOf(news.guest?.name);
        if (news.status === 'asked' && !host && news.host) setGuestAsk(news.host);
        else if (news.status === 'declined') setToast(`${who} said no.`);
        else if (news.status === 'joined') setToast(`${who} is on your live.`);
        else if (news.status === 'left') setToast(`${who} is off camera.`);
        else if (news.status === 'removed' || news.status === 'off') {
          onCameraRef.current = false;
          void stopMine();
          if (news.status === 'removed') setToast(`${firstOf(infoRef.current.host.name)} took you off camera. You're still watching.`);
        }
        return;
      }
      if (!news.live || news.live.id !== live.id) return;
      if (news.type === 'live_connect_updated') { setInfo(news.live); return; }
      if (news.type !== 'live_connect_ended') return;
      if (host) finish({ live: news.live, summary: news.summary });
      else finish({ live: news.live, note: news.removed ? 'You can no longer watch this live.' : news.live.endReason === 'host-lost' ? `${firstOf(news.live.host.name)} lost connection. The live has ended.` : 'This live has ended.' });
    };
    window.addEventListener(LIVE_CONNECT_EVENT, onNews);
    return () => window.removeEventListener(LIVE_CONNECT_EVENT, onNews);
  }, [host, live.id, finish, stopMine]);
  useEffect(() => { const timer = window.setInterval(() => setNow(Date.now()), 1000); return () => window.clearInterval(timer); }, []);

  // No longer the guest (however it happened): stop sending.
  useEffect(() => {
    if (!host && !amGuest && onCameraRef.current) { onCameraRef.current = false; void stopMine(); }
  }, [host, amGuest, stopMine]);
  // Paused: nobody hears anything (viewers mute the sound; a guest's camera + microphone go off too).
  useEffect(() => {
    audioBox.current?.querySelectorAll('audio').forEach(element => { element.muted = Boolean(info.paused); });
    if (!amGuest) return;
    const local = roomRef.current?.localParticipant;
    if (info.paused) { void local?.setCameraEnabled(false).catch(() => {}); void local?.setMicrophoneEnabled(false).catch(() => {}); }
    else void sendMine();
  }, [info.paused, amGuest, sendMine]);

  const room = roomRef.current;
  const local = room?.localParticipant;
  const broadcaster: Participant | undefined = host ? local : room?.remoteParticipants.get(live.host.id);
  const hostCam = cameraOf(broadcaster);
  const guestParticipant: Participant | undefined = info.guest ? (info.guest.id === myId ? local : room?.remoteParticipants.get(info.guest.id)) : undefined;
  const guestCam = cameraOf(guestParticipant);
  // Everyone in the room except the broadcaster (viewers; the viewer counts themself).
  const audience: Participant[] = room ? [...(host ? [] : [room.localParticipant]), ...Array.from(room.remoteParticipants.values()).filter(person => person.identity !== live.host.id)] : [];
  const micOn = Boolean(local?.isMicrophoneEnabled);
  const camOn = Boolean(local?.isCameraEnabled);
  const sending = host || amGuest;
  const paused = Boolean(info.paused);
  const run = async (work: () => Promise<unknown>, fail: string) => { try { await work(); setProblem(''); } catch { setProblem(fail); } refresh(); };
  const flip = async () => {
    const track = local?.getTrackPublication(Track.Source.Camera)?.track as LocalVideoTrack | undefined;
    if (!track) return;
    const next = facing === 'user' ? 'environment' : 'user';
    await run(() => track.restartTrack({ facingMode: next }), 'This phone has only one camera.');
    setFacing(next);
  };
  const toggleMic = () => { wantRef.current.mic = !micOn; void run(() => local!.setMicrophoneEnabled(!micOn), 'Your microphone couldn\'t be turned on.'); };
  const toggleCam = () => { wantRef.current.cam = !camOn; void run(() => local!.setCameraEnabled(!camOn, { facingMode: facing }), 'Your camera couldn\'t be turned on.'); };
  const firstName = firstOf(live.host.name);
  const pinComment = async (commentId: string | null) => {
    try { chat.setPinned((await liveConnectApi.pin(live.id, commentId)).pinned); }
    catch (error) { setToast(friendlyError(error, 'Could not pin the comment.')); }
  };
  const removeViewer = async (userId: string, name: string, block: boolean) => {
    try {
      await liveConnectApi.removeViewer(live.id, userId, block);
      setToast(block ? `${firstOf(name)} was removed and blocked.` : `${firstOf(name)} was removed from this live.`);
      refresh();
    } catch (error) { setToast(friendlyError(error, 'Could not remove this person.')); }
  };
  // Pause: camera + microphone off first (nothing leaks), then everyone is told. Continue: told first, then on.
  const togglePause = async () => {
    if (!local || pausing) return;
    setPausing(true);
    try {
      if (!paused) {
        await local.setCameraEnabled(false).catch(() => {});
        await local.setMicrophoneEnabled(false).catch(() => {});
        setInfo((await liveConnectApi.pause(live.id, true)).live);
      } else {
        const result = await liveConnectApi.pause(live.id, false);
        infoRef.current = result.live;
        setInfo(result.live);
        await sendMine();
      }
    } catch (error) {
      setToast(friendlyError(error, paused ? 'Could not continue. Please try again.' : 'Could not pause. Please try again.'));
      if (!paused) await sendMine();
    }
    setPausing(false);
    refresh();
  };
  const askOnCamera = async (person: Participant) => {
    setAudienceOpen(false);
    try {
      setInfo((await liveConnectApi.askGuest(live.id, person.identity)).live);
      setToast(`Asked ${firstOf(person.name)}. Waiting for them to say yes.`);
    } catch (error) { setToast(friendlyError(error, 'Could not send the invitation.')); }
  };
  const takeOffCamera = async () => {
    setAudienceOpen(false);
    try { setInfo((await liveConnectApi.removeGuest(live.id)).live); }
    catch (error) { setToast(friendlyError(error, 'Could not take them off camera.')); }
  };
  const answerAsk = async (accept: boolean) => {
    setAnswering(true);
    if (accept) { onCameraRef.current = true; wantRef.current = { cam: true, mic: true }; }
    try {
      const result = await liveConnectApi.answerGuest(live.id, accept);
      infoRef.current = result.live;
      setInfo(result.live);
      // LiveKit may already have let me send (otherwise the permission change turns the camera on).
      if (accept && room?.localParticipant.permissions?.canPublish) await sendMine();
    } catch (error) {
      onCameraRef.current = false;
      setToast(friendlyError(error, 'Could not answer. Please try again.'));
    }
    setAnswering(false);
    setGuestAsk(null);
  };
  const backToWatching = async () => {
    onCameraRef.current = false;
    await stopMine();
    try { setInfo((await liveConnectApi.leaveGuest(live.id)).live); }
    catch (error) { setToast(friendlyError(error, 'Could not go back to watching.')); }
  };

  const hostWaiting = link !== 'connected' ? 'Connecting…' : host ? (camOn ? 'Starting your camera…' : 'Your camera is off') : !broadcaster ? `${firstName} is reconnecting…` : hostCam.publication?.isMuted ? `${firstName} turned the camera off` : `Waiting for ${firstName}'s camera…`;

  return (
    <div className="fixed inset-0 z-[300] bg-black text-white" role="dialog" aria-modal="true" aria-label={`${live.host.name} is live`} data-testid="live-screen" data-role={entry.role} data-state={link} data-guest={amGuest ? 'me' : info.guest ? 'other' : 'none'} data-paused={paused ? 'true' : 'false'}>
      {/* The live video, edge to edge. With a guest: the broadcaster on top, the guest below. */}
      <div className="absolute inset-0 flex flex-col" data-testid="live-video-area">
        <div className="relative min-h-0 flex-1">
          {hostCam.track
            ? <LiveVideo track={hostCam.track} mirror={host && facing === 'user'} testId="live-video" />
            : <Waiting avatar={live.host.avatar} name={live.host.name} text={hostWaiting} small={Boolean(info.guest)} testId="live-waiting" />}
        </div>
        {info.guest && (
          <div className="relative min-h-0 flex-1 border-t-2 border-black" data-testid="live-guest-area">
            {guestCam.track
              ? <LiveVideo track={guestCam.track} mirror={amGuest && facing === 'user'} testId="live-guest-video" />
              : <Waiting avatar={info.guest.avatar} name={info.guest.name} text={amGuest ? 'Turning on your camera…' : `${firstOf(info.guest.name)} is joining…`} small testId="live-guest-waiting" />}
            <span className="absolute bottom-2 left-2 flex items-center gap-1.5 rounded-md bg-black/55 px-2 py-1 text-[12px] font-semibold" data-testid="live-guest-name">
              {amGuest ? 'You' : info.guest.name}<span className="rounded-[4px] bg-white/25 px-1 text-[10px] font-bold">Guest</span>
            </span>
          </div>
        )}
        {paused && (
          <div className="absolute inset-0 grid place-items-center bg-[#111] px-8 text-center" data-testid="live-paused">
            <div>
              <div className="mx-auto grid h-16 w-16 place-items-center rounded-full bg-white/10"><Pause size={28} /></div>
              <p className="mt-4 text-[17px] font-semibold">{host ? 'Your live is paused' : `${firstName} paused the live`}</p>
              <p className="mt-1 text-[14px] text-white/70">{host ? 'Nobody can see or hear you. Viewers stay and can still comment.' : 'Stay here. It will continue soon.'}</p>
            </div>
          </div>
        )}
      </div>

      {/* Top: who is live, LIVE + time, viewers, close. Solid dark chips keep the text readable on any video. */}
      <header className="absolute inset-x-0 top-0 z-10 flex items-start gap-2 px-3 pt-[max(12px,env(safe-area-inset-top))]">
        <div className="flex min-w-0 items-center gap-2 rounded-full bg-black/55 py-1 pl-1 pr-3">
          <UserAvatar src={live.host.avatar} name={live.host.name} size={34} />
          <div className="min-w-0">
            <p className="truncate text-[14px] font-semibold leading-tight" data-testid="live-host-name">{host ? 'You' : live.host.name}</p>
            <p className="truncate text-[12px] leading-tight text-white/75">{live.title || (chatName && chatName !== live.host.name ? chatName : 'Live now')}</p>
          </div>
        </div>
        <div className="ml-auto flex shrink-0 items-center gap-1.5">
          <span className="flex h-7 items-center gap-1.5 rounded-md px-2 text-[12px] font-bold tracking-wide" style={{ background: paused ? '#3A3B3C' : LIVE_RED }} data-testid="live-badge">{paused ? 'PAUSED' : 'LIVE'}<span className="font-semibold tabular-nums">{liveClock(now - live.startedAt)}</span></span>
          <button type="button" onClick={() => setAudienceOpen(true)} aria-label={`${audience.length} watching`} data-testid="live-viewers" className="flex h-7 items-center gap-1 rounded-md bg-black/55 px-2 text-[12px] font-semibold"><Eye size={14} />{audience.length}</button>
          {canShare && <button type="button" onClick={() => setShareOpen(true)} aria-label="Share live" data-testid="live-share" className="grid h-9 w-9 place-items-center rounded-full bg-black/55"><Share2 size={18} /></button>}
          {!host && <button type="button" onClick={() => setMoreOpen(true)} aria-label="More" data-testid="live-more" className="grid h-9 w-9 place-items-center rounded-full bg-black/55"><MoreVertical size={19} /></button>}
          <button type="button" onClick={() => (host ? setConfirmEnd(true) : leaveAsViewer())} aria-label={host ? 'End live' : 'Leave live'} data-testid="live-close" className="grid h-9 w-9 place-items-center rounded-full bg-black/55"><X size={20} /></button>
        </div>
      </header>

      <div className="absolute inset-x-3 top-[calc(max(12px,env(safe-area-inset-top))+52px)] z-10 space-y-2">
        {(link === 'reconnecting' || problem || needsSound) && (
          <div className="flex items-center gap-2 rounded-lg bg-[#1F2C34] px-3 py-2 text-[13px]" role="status" data-testid="live-notice">
            <span className="min-w-0 flex-1">{needsSound ? 'Tap to hear the live.' : link === 'reconnecting' ? (host ? 'Reconnecting… Your live is still on.' : 'Reconnecting…') : problem}</span>
            {needsSound && <button type="button" onClick={() => void room?.startAudio().then(() => setNeedsSound(false))} className="flex items-center gap-1.5 rounded-md bg-[#0B5C3F] px-3 py-1.5 font-semibold"><Volume2 size={15} />Turn on sound</button>}
          </div>
        )}
        {chat.pinned && <LivePinned pinned={chat.pinned} canUnpin={host} onUnpin={() => void pinComment(null)} />}
      </div>
      <div ref={audioBox} className="hidden" aria-hidden="true" />
      <LiveFloaters floaters={chat.floaters} />

      {/* Bottom: live comments, the comment box + reactions, and the controls of whoever is on camera. */}
      <footer className="absolute inset-x-0 bottom-0 z-10 space-y-3 px-3 pb-[max(16px,env(safe-area-inset-bottom))] pt-3">
        <div className="w-[82%] max-w-[420px]">
          <LiveCommentList comments={chat.comments} pending={chat.pending} myId={myId} myName={me?.name || 'You'} myAvatar={me?.avatar || ''} now={now} onOpen={setActionFor} onRetry={item => void chat.retry(item)} />
        </div>
        <LiveComposer onSend={chat.send} onReact={chat.react} onNote={setToast} />
        {sending && (
          <div className="flex items-center justify-center gap-3">
            <RoundButton label="Switch camera" onClick={() => void flip()} disabled={!camOn || paused} testId="live-flip"><SwitchCamera size={22} /></RoundButton>
            <RoundButton label={micOn ? 'Mute microphone' : 'Unmute microphone'} onClick={toggleMic} disabled={!local || paused} off={!micOn} testId="live-mic">{micOn ? <Mic size={22} /> : <MicOff size={22} />}</RoundButton>
            <RoundButton label={camOn ? 'Turn camera off' : 'Turn camera on'} onClick={toggleCam} disabled={!local || paused} off={!camOn} testId="live-camera">{camOn ? <Video size={22} /> : <VideoOff size={22} />}</RoundButton>
            {host && <RoundButton label={paused ? 'Continue live' : 'Pause live'} onClick={() => void togglePause()} disabled={!local || pausing} off={paused} testId="live-pause">{paused ? <Play size={22} /> : <Pause size={22} />}</RoundButton>}
            {host
              ? <button type="button" onClick={() => setConfirmEnd(true)} data-testid="live-end" className="h-12 rounded-full px-5 text-[15px] font-semibold" style={{ background: LIVE_RED }}>End live</button>
              : <button type="button" onClick={() => void backToWatching()} data-testid="live-guest-leave" className="h-12 rounded-full bg-white px-4 text-[15px] font-semibold text-[#1A1A1A]">Back to watching</button>}
          </div>
        )}
      </footer>
      {toast && <div role="status" aria-live="polite" data-testid="live-toast" className="fixed left-1/2 top-[calc(max(12px,env(safe-area-inset-top))+56px)] z-[320] max-w-[calc(100%-2rem)] -translate-x-1/2 rounded-md bg-[#1A1A1A] px-4 py-2.5 text-[14px] font-medium text-white">{toast}</div>}

      {guestAsk && (
        <Sheet title={`Join ${firstOf(guestAsk.name)}'s live?`} onClose={() => void answerAsk(false)}>
          <div className="flex items-center gap-3 px-2 pb-3" data-testid="live-guest-ask">
            <UserAvatar src={guestAsk.avatar} name={guestAsk.name} size={44} />
            <p className="text-[14px] text-[#65676B]">{guestAsk.name} wants you on camera. Everyone watching will see and hear you. You can go back to watching at any time.</p>
          </div>
          <button type="button" onClick={() => void answerAsk(true)} disabled={answering} data-testid="live-guest-accept" className="flex min-h-12 w-full items-center justify-center gap-2 rounded-lg bg-[#0B5C3F] px-3 text-[15px] font-semibold text-white disabled:opacity-60"><Video size={18} />{answering ? 'Joining…' : 'Join with camera'}</button>
          <button type="button" onClick={() => void answerAsk(false)} disabled={answering} data-testid="live-guest-decline" className="mt-1 flex min-h-12 w-full items-center justify-center rounded-lg px-3 text-[15px] font-semibold text-[#1A1A1A] hover:bg-[#F0F2F5]">Not now</button>
        </Sheet>
      )}
      {actionFor && (
        <LiveCommentActions comment={actionFor} myId={myId} isHost={host} pinnedId={chat.pinned?.id} onClose={() => setActionFor(null)}
          onPin={on => { const target = actionFor; setActionFor(null); void pinComment(on ? target.id : null); }}
          onDelete={() => { const target = actionFor; setActionFor(null); chat.removeLocal(target.id); void liveConnectApi.deleteComment(live.id, target.id).catch(error => { setToast(friendlyError(error, 'Could not delete the comment.')); void chat.catchUp(); }); }}
          onRemove={block => { const target = actionFor; setActionFor(null); void removeViewer(target.userId, target.name, block); }}
          onReport={() => { const target = actionFor; setActionFor(null); setReportFor({ title: 'Report comment', commentId: target.id }); }} />
      )}
      {reportFor && <LiveReportSheet title={reportFor.title} onClose={() => setReportFor(null)} onSend={async reason => {
        await liveConnectApi.report(live.id, { reason, ...(reportFor.commentId ? { commentId: reportFor.commentId } : {}), ...(reportFor.userId ? { userId: reportFor.userId } : {}) });
        setReportFor(null);
        setToast('Thanks. The Echat team will look at it.');
      }} />}
      {removeFor && (
        <Sheet title={`Remove ${removeFor.name}?`} onClose={() => setRemoveFor(null)}>
          <p className="px-2 pb-2 text-[14px] text-[#65676B]">They leave this live at once and can't come back to it.</p>
          <button type="button" onClick={() => { const target = removeFor; setRemoveFor(null); void removeViewer(target.id, target.name, false); }} data-testid="live-remove-confirm" className="flex min-h-12 w-full items-center rounded-lg px-3 text-left text-[15px] font-semibold text-[#1A1A1A] hover:bg-[#F0F2F5]">Remove from this live</button>
          <button type="button" onClick={() => { const target = removeFor; setRemoveFor(null); void removeViewer(target.id, target.name, true); }} data-testid="live-remove-block" className="flex min-h-12 w-full items-center rounded-lg px-3 text-left text-[15px] font-semibold text-[#C62828] hover:bg-[#FDECEA]">Remove and block</button>
        </Sheet>
      )}
      {shareOpen && <LiveShareSheet live={live} canInvite={canInvite} isHost={host} onClose={() => setShareOpen(false)} onNote={setToast} />}
      {moreOpen && (
        <Sheet title="Live" onClose={() => setMoreOpen(false)}>
          <button type="button" onClick={() => { setMoreOpen(false); setReportFor({ title: 'Report this live' }); }} data-testid="live-report-live" className="flex min-h-12 w-full items-center gap-3 rounded-lg px-3 text-left text-[15px] font-medium text-[#1A1A1A] hover:bg-[#F0F2F5]"><Flag size={19} />Report this live</button>
        </Sheet>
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
            : <ul data-testid="live-audience">{audience.map(person => {
              const isGuest = info.guest?.id === person.identity;
              return (
                <li key={person.identity} className="flex min-h-14 items-center gap-2 px-2" data-testid="live-audience-person">
                  <UserAvatar src={avatarOf(person)} name={person.name || 'Echat member'} size={40} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[15px] font-semibold text-[#1A1A1A]">{person === local ? 'You' : person.name || 'Echat member'}</span>
                    {isGuest && <span className="block text-[12px] font-semibold text-[#0B5C3F]">On camera</span>}
                  </span>
                  {host && (isGuest
                    ? <button type="button" onClick={() => void takeOffCamera()} data-testid="live-guest-remove" className="flex h-8 items-center gap-1.5 rounded-full bg-[#F0F2F5] px-3 text-[13px] font-semibold text-[#1A1A1A]"><VideoOff size={14} />Off camera</button>
                    : !info.guest && !person.identity.startsWith('visitor_') && <button type="button" onClick={() => void askOnCamera(person)} aria-label={`Invite ${person.name || 'viewer'} on camera`} data-testid="live-audience-guest" className="flex h-8 items-center gap-1.5 rounded-full bg-[#E7F3EE] px-3 text-[13px] font-semibold text-[#0B5C3F]"><UserPlus size={14} />On camera</button>)}
                  {host && <button type="button" onClick={() => { setAudienceOpen(false); setRemoveFor({ id: person.identity, name: person.name || 'this person' }); }} aria-label={`Remove ${person.name || 'viewer'}`} data-testid="live-audience-remove" className="flex h-8 items-center gap-1.5 rounded-full bg-[#F0F2F5] px-3 text-[13px] font-semibold text-[#1A1A1A]"><UserMinus size={14} />Remove</button>}
                </li>
              );
            })}</ul>}
        </Sheet>
      )}
    </div>
  );
};

const RoundButton: React.FC<{ label: string; onClick: () => void; disabled?: boolean; off?: boolean; testId: string; children: React.ReactNode }> = ({ label, onClick, disabled, off, testId, children }) => (
  <button type="button" onClick={onClick} disabled={disabled} aria-label={label} aria-pressed={off} data-testid={testId} title={label}
    className={`grid h-12 w-12 place-items-center rounded-full disabled:opacity-40 ${off ? 'bg-white text-black' : 'bg-black/55 text-white active:bg-black/70'}`}>{children}</button>
);

const Waiting: React.FC<{ avatar: string; name: string; text: string; small?: boolean; testId: string }> = ({ avatar, name, text, small, testId }) => (
  <div className="grid h-full place-items-center px-8 text-center">
    <div>
      <div className="mx-auto w-fit"><UserAvatar src={avatar} name={name} size={small ? 64 : 96} /></div>
      <p className="mt-3 text-[15px] text-white/80" data-testid={testId}>{text}</p>
    </div>
  </div>
);

const LiveVideo: React.FC<{ track: NonNullable<ReturnType<Participant['getTrackPublication']>>['track']; mirror: boolean; testId: string }> = ({ track, mirror, testId }) => {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => { const element = ref.current; if (!element || !track) return; track.attach(element); return () => { track.detach(element); }; }, [track]);
  return <video ref={ref} autoPlay playsInline muted data-testid={testId} className="h-full w-full object-cover" style={mirror ? { transform: 'scaleX(-1)' } : undefined} />;
};
