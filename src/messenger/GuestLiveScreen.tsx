import React, { useCallback, useEffect, useRef, useState } from 'react';
import { DisconnectReason, Room, RoomEvent, Track, type RemoteParticipant, type RemoteTrack } from 'livekit-client';
import { Eye, LogIn, Volume2, WifiOff, X } from 'lucide-react';
import { liveGuestApi, type GuestComment, type GuestEntry } from '../services/liveGuest';
import type { PublicLive } from '../services/liveConnect';
import { UserAvatar } from '../components/UserAvatar';
import { fadeStyle, recentComments, useCommentFade } from '../components/chat/liveconnect/commentFade';

const LIVE_RED = '#E41E3F';
const POLL_MS = 4000;
const clock = (ms: number) => { const s = Math.max(0, Math.floor(ms / 1000)); const m = Math.floor(s / 60); const h = Math.floor(m / 60); return `${h ? `${h}:${String(m % 60).padStart(2, '0')}` : m}:${String(s % 60).padStart(2, '0')}`; };
const roleOf = (participant: RemoteParticipant) => { try { return String(JSON.parse(participant.metadata || '{}').role || ''); } catch { return ''; } };

/**
 * Watching a Link access live without an Echat account (the broadcaster allowed guests). Watch only: the
 * video and sound, who is live, the comments (read only, every few seconds), "Log in to comment". A dropped
 * connection comes back by itself; no internet says so; the end of the live shows an ended page.
 */
export const GuestLiveScreen: React.FC<{ liveId: string; onLogin: () => void; onClose: () => void }> = ({ liveId, onLogin, onClose }) => {
  const [entry, setEntry] = useState<GuestEntry | null>(null);
  const [live, setLive] = useState<PublicLive | null>(null);
  const [comments, setComments] = useState<GuestComment[]>([]);
  const [pinned, setPinned] = useState<GuestComment | null>(null);
  const [state, setState] = useState<'opening' | 'live' | 'reconnecting' | 'ended' | 'removed' | 'failed'>('opening');
  const [problem, setProblem] = useState('');
  const [needsSound, setNeedsSound] = useState(false);
  const [offline, setOffline] = useState(!navigator.onLine);
  const [now, setNow] = useState(Date.now());
  const [, setTick] = useState(0);
  const roomRef = useRef<Room | null>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const audioBox = useRef<HTMLDivElement>(null);
  const lastSeq = useRef(0);
  const done = useRef(false);

  const finish = useCallback((next: 'ended' | 'removed') => {
    if (done.current) return;
    done.current = true;
    setState(next);
    void roomRef.current?.disconnect();
  }, []);

  // Get a guest ticket, then into the live's room (watch only).
  const open = useCallback(async () => {
    setProblem(''); setState('opening');
    try {
      const next = await liveGuestApi.watch(liveId);
      setEntry(next); setLive(next.live); setComments(next.comments); setPinned(next.pinned); lastSeq.current = next.lastSeq;
    } catch (error) {
      if ((error as { code?: string })?.code === 'ended') { finish('ended'); return; }
      setState('failed'); setProblem(error instanceof Error ? error.message : 'Could not open the live. Please try again.');
    }
  }, [liveId, finish]);
  useEffect(() => { void open(); }, [open]);

  useEffect(() => {
    if (!entry) return;
    const room = new Room({ adaptiveStream: { pauseVideoInBackground: true }, dynacast: true });
    roomRef.current = room;
    let cancelled = false;
    const showVideo = () => {
      // The broadcaster's camera (their ticket says role "host").
      const host = [...room.remoteParticipants.values()].find(person => roleOf(person) === 'host');
      const camera = host?.getTrackPublication(Track.Source.Camera);
      const track = camera?.track && !camera.isMuted ? camera.track : null;
      if (videoRef.current) { if (track) track.attach(videoRef.current); else videoRef.current.srcObject = null; }
      setTick(value => value + 1);
    };
    room
      .on(RoomEvent.TrackSubscribed, (track: RemoteTrack) => { if (track.kind === Track.Kind.Audio && audioBox.current) audioBox.current.appendChild(track.attach()); showVideo(); })
      .on(RoomEvent.TrackUnsubscribed, (track: RemoteTrack) => { track.detach().forEach(element => element.remove()); showVideo(); })
      .on(RoomEvent.TrackMuted, showVideo).on(RoomEvent.TrackUnmuted, showVideo).on(RoomEvent.ParticipantConnected, showVideo).on(RoomEvent.ParticipantDisconnected, showVideo)
      .on(RoomEvent.AudioPlaybackStatusChanged, () => setNeedsSound(!room.canPlaybackAudio))
      .on(RoomEvent.Reconnecting, () => setState('reconnecting')).on(RoomEvent.Reconnected, () => setState('live'))
      .on(RoomEvent.Disconnected, reason => {
        if (cancelled || done.current) return;
        if (reason === DisconnectReason.ROOM_DELETED) finish('ended');
        else if (reason === DisconnectReason.PARTICIPANT_REMOVED) finish('removed');
        else if (reason !== DisconnectReason.CLIENT_INITIATED) { setState('failed'); setProblem('Connection lost.'); }
      });
    void room.connect(entry.url, entry.ticket).then(() => {
      if (cancelled) { void room.disconnect(); return; }
      setState('live'); setNeedsSound(!room.canPlaybackAudio); showVideo();
    }).catch(() => { if (!cancelled) { setState('failed'); setProblem('Could not connect. Check your internet and try again.'); } });
    return () => { cancelled = true; void room.disconnect(); };
  }, [entry, finish]);

  // Comments, the count and whether it is still on: every few seconds (also keeps this guest counted).
  useEffect(() => {
    if (!entry) return;
    let alive = true;
    const poll = () => void liveGuestApi.poll(liveId, entry.key, lastSeq.current).then(result => {
      if (!alive) return;
      setLive(result.live);
      if (result.comments.length || result.deletedIds.length) setComments(current => {
        const gone = new Set(result.deletedIds);
        const known = new Set(current.map(item => item.id));
        return [...current.filter(item => !gone.has(item.id)), ...result.comments.filter(item => !known.has(item.id))].slice(-100);
      });
      setPinned(result.pinned);
      lastSeq.current = Math.max(lastSeq.current, result.lastSeq);
    }).catch(error => {
      const code = (error as { code?: string })?.code;
      if (code === 'ended') finish('ended');
      else if (code === 'removed') finish('removed');
    });
    const timer = window.setInterval(poll, POLL_MS);
    return () => { alive = false; window.clearInterval(timer); };
  }, [entry, liveId, finish]);

  useEffect(() => { const timer = window.setInterval(() => setNow(Date.now()), 1000); return () => window.clearInterval(timer); }, []);
  useEffect(() => {
    const on = () => setOffline(false); const off = () => setOffline(true);
    window.addEventListener('online', on); window.addEventListener('offline', off);
    return () => { window.removeEventListener('online', on); window.removeEventListener('offline', off); };
  }, []);
  // Leaving (closing the page too): the seat is given back at once.
  useEffect(() => {
    if (!entry) return;
    const bye = () => void liveGuestApi.leave(liveId, entry.key);
    window.addEventListener('pagehide', bye);
    return () => { window.removeEventListener('pagehide', bye); bye(); };
  }, [entry, liveId]);
  // The comments fade away after 8 quiet seconds, the same as for everyone else (display only).
  const fade = useCommentFade(comments.length ? comments[comments.length - 1].seq : 0, 0, false);
  const shownComments = recentComments(comments, fade.fromSeq);

  if (state === 'ended' || state === 'removed') return (
    <main className="ec-human grid min-h-[100dvh] place-items-center bg-black px-8 text-center text-white" data-testid="guest-live-ended" data-state={state}>
      <div>
        {live && <div className="mx-auto w-fit"><UserAvatar src={live.host.avatar} name={live.host.name} size={80} /></div>}
        <p className="mt-4 text-[18px] font-semibold">{state === 'ended' ? 'This live has ended.' : 'You can no longer watch this live.'}</p>
        <button type="button" onClick={onLogin} className="mt-6 rounded-full bg-[#0B5C3F] px-6 py-2.5 text-[15px] font-semibold">Log in to Echat Chat</button>
      </div>
    </main>
  );

  return (
    <div className="fixed inset-0 bg-black text-white" data-testid="guest-live" data-state={state}>
      <video ref={videoRef} autoPlay playsInline muted data-testid="guest-live-video" className="absolute inset-0 h-full w-full object-cover" />
      {state !== 'live' && (
        <div className="absolute inset-0 grid place-items-center px-8 text-center">
          <div>
            {live && <div className="mx-auto w-fit"><UserAvatar src={live.host.avatar} name={live.host.name} size={88} /></div>}
            <p className="mt-3 text-[15px] text-white/80">{state === 'failed' ? problem : state === 'reconnecting' ? 'Reconnecting…' : 'Opening the live…'}</p>
            {state === 'failed' && <button type="button" onClick={() => void open()} data-testid="guest-live-retry" className="mt-4 rounded-full bg-white/15 px-5 py-2.5 text-[14px] font-semibold">Try again</button>}
          </div>
        </div>
      )}
      <div ref={audioBox} className="hidden" aria-hidden="true" />
      <header className="absolute inset-x-0 top-0 z-10 flex items-start gap-2 px-3 pt-[max(12px,env(safe-area-inset-top))]">
        {live && <div className="flex min-w-0 items-center gap-2 rounded-full bg-black/55 py-1 pl-1 pr-3">
          <UserAvatar src={live.host.avatar} name={live.host.name} size={34} />
          <div className="min-w-0"><p className="truncate text-[14px] font-semibold leading-tight" data-testid="guest-live-host">{live.host.name}</p><p className="truncate text-[12px] leading-tight text-white/75">{live.title || 'Live now'}</p></div>
        </div>}
        <div className="ml-auto flex shrink-0 items-center gap-1.5">
          {live && <span className="flex h-7 items-center gap-1.5 rounded-md px-2 text-[12px] font-bold" style={{ background: live.paused ? '#3A3B3C' : LIVE_RED }}>{live.paused ? 'PAUSED' : 'LIVE'}<span className="font-semibold tabular-nums">{clock(now - live.startedAt)}</span></span>}
          {live && <span className="flex h-7 items-center gap-1 rounded-md bg-black/55 px-2 text-[12px] font-semibold" data-testid="guest-live-count"><Eye size={14} />{live.watchingCount}</span>}
          <button type="button" onClick={onClose} aria-label="Leave live" data-testid="guest-live-close" className="grid h-9 w-9 place-items-center rounded-full bg-black/55"><X size={20} /></button>
        </div>
      </header>
      <div className="absolute inset-x-3 top-[calc(max(12px,env(safe-area-inset-top))+52px)] z-10 space-y-2">
        {(offline || needsSound) && <div className="flex items-center gap-2 rounded-lg bg-[#1F2C34] px-3 py-2 text-[13px]" role="status" data-testid="guest-live-notice">
          {offline ? <><WifiOff size={15} /><span className="flex-1">No internet. The live continues when you are back online.</span></> : <><span className="flex-1">Tap to hear the live.</span><button type="button" onClick={() => void roomRef.current?.startAudio().then(() => setNeedsSound(false))} className="flex items-center gap-1.5 rounded-md bg-[#0B5C3F] px-3 py-1.5 font-semibold"><Volume2 size={15} />Turn on sound</button></>}
        </div>}
        {pinned && <div className="rounded-lg bg-black/55 px-3 py-2 text-[13px]" data-testid="guest-live-pinned"><span className="font-semibold">{pinned.name}: </span>{pinned.text}</div>}
      </div>
      <footer className="absolute inset-x-0 bottom-0 z-10 space-y-3 px-3 pb-[max(16px,env(safe-area-inset-bottom))] pt-3">
        <ul {...fade.handlers} style={fadeStyle(fade.faded)} data-faded={fade.faded ? 'true' : 'false'}
          className="max-h-[38dvh] w-[82%] max-w-[420px] space-y-1.5 overflow-y-auto" data-testid="guest-live-comments">
          {shownComments.map(item => (
            <li key={item.id} className="flex items-start gap-2 rounded-lg bg-black/45 px-2 py-1.5 text-[13.5px]" data-testid="guest-live-comment">
              <UserAvatar src={item.avatar} name={item.name} size={24} />
              <span className="min-w-0"><span className="mr-1 font-semibold">{item.name}{item.role === 'host' && <span className="ml-1 rounded-[3px] px-1 text-[10px] font-bold" style={{ background: LIVE_RED }}>Host</span>}</span>{item.text}</span>
            </li>
          ))}
        </ul>
        <button type="button" onClick={onLogin} data-testid="guest-live-login" className="flex h-11 w-full max-w-md items-center justify-center gap-2 rounded-full bg-white/15 text-[14px] font-semibold"><LogIn size={17} />Log in to comment</button>
      </footer>
    </div>
  );
};
