import React, { useCallback, useEffect, useRef, useState } from 'react';
import { DisconnectReason, Room, RoomEvent, Track, type Participant, type RemoteTrack } from 'livekit-client';
import { Hand, Loader2, MessageSquare, Mic, MicOff, MonitorUp, PhoneOff, Send, Users, Video, VideoOff, Volume2, X } from 'lucide-react';
import { UserAvatar } from '../components/UserAvatar';
import { useBackButton } from '../hooks/useBackButton';
import { friendlyError } from '../services/friendlyError';
import { ClassStatusText } from './ClassesPanel';
import { learningApi, type ClassDetailView } from './learningApi';
import { ErrorBox, GREEN, Notice, PageHeader, Spinner, card, dangerButton, formatWhen, primaryButton, secondaryButton } from './ui';

/** /learning/courses/:id/classes/:cid — the class page (before and after) and the live room itself. */
export const ClassPage: React.FC<{ courseId: string; classId: string }> = ({ courseId, classId }) => {
  const [view, setView] = useState<ClassDetailView | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState('');
  const [inRoom, setInRoom] = useState<{ url: string; token: string; identity: string; teacher: boolean; camera: boolean; mic: boolean } | null>(null);
  const [camera, setCamera] = useState(false);
  const [mic, setMic] = useState(false);
  const back = `/learning/courses/${courseId}`;

  const load = useCallback(async () => {
    setError('');
    try { const next = await learningApi.liveClass(courseId, classId); setView(next); return next; }
    catch (err) { setError(friendlyError(err, 'Could not open this class.')); return null; }
  }, [courseId, classId]);
  useEffect(() => { void load().then(next => { if (next?.canHost) { setCamera(true); setMic(true); } }); }, [load]);
  // While waiting for the class to start, look again every 20 seconds (one small request, the server only).
  useEffect(() => {
    if (view?.class.status !== 'scheduled' || inRoom) return;
    const timer = window.setInterval(() => { if (document.visibilityState === 'visible') void load(); }, 20_000);
    return () => window.clearInterval(timer);
  }, [view?.class.status, inRoom, load]);

  const act = async (key: string, run: () => Promise<unknown>, done = '') => {
    setBusy(key); setError(''); setNotice('');
    try { await run(); if (done) setNotice(done); }
    catch (err) { setError(friendlyError(err, 'Could not do that. Please try again.')); }
    finally { setBusy(''); }
  };
  const join = () => act('join', async () => {
    const ticket = await learningApi.joinClass(courseId, classId);
    setInRoom({ ...ticket, camera, mic });
  });

  if (inRoom && view) {
    return <ClassRoom courseId={courseId} classId={classId} title={view.class.title} ticket={inRoom}
      onLeave={message => { setInRoom(null); if (message) setNotice(message); void load(); }} />;
  }
  if (!view) return <main className="ec-human mx-auto w-full max-w-3xl px-3 pb-24 pt-3 sm:px-4"><PageHeader title="Class" back={back} />{error ? <ErrorBox message={error} onRetry={() => void load()} /> : <Spinner />}</main>;
  const item = view.class;
  const toggle = (label: string, on: boolean, set: (v: boolean) => void, iconOn: React.ReactNode, iconOff: React.ReactNode) => (
    <button type="button" aria-pressed={on} onClick={() => set(!on)} className={`inline-flex h-10 items-center gap-2 rounded-md px-3 text-[14px] font-semibold ${on ? 'bg-[#E7F1EC] text-[#0B5C3F]' : 'bg-[#E4E6EB] text-[#1A1A1A]'}`}>{on ? iconOn : iconOff}{label} {on ? 'on' : 'off'}</button>
  );

  return (
    <main className="ec-human mx-auto w-full max-w-3xl space-y-3 px-3 pb-24 pt-3 sm:space-y-4 sm:px-4" data-testid="class-page">
      <PageHeader title={item.title} back={back} />
      <Notice text={notice} />
      {error && <ErrorBox message={error} />}
      <section className={`${card} p-4 sm:p-5`} aria-label="About this class">
        <div className="flex flex-wrap items-center gap-2"><h2 className="text-[19px] font-bold text-[#1A1A1A]">{item.title}</h2><ClassStatusText item={item} /></div>
        <p className="mt-1 text-[14px] text-[#65676B]">{formatWhen(item.startsAt)} · {item.durationMinutes} minutes · With {item.host}</p>
        {item.description && <p className="mt-3 whitespace-pre-wrap text-[15px]">{item.description}</p>}
        {!view.available && <p className="mt-3 rounded-md bg-[#FFF4E0] p-3 text-[14px] text-[#8A5300]">Live classes aren't available right now.</p>}

        {item.status === 'scheduled' && !view.canHost && <p className="mt-3 rounded-md bg-[#F7F8FA] p-3 text-[14px]" data-testid="class-waiting">The class hasn't started yet. You'll get a notification when it does, and this page updates by itself.</p>}
        {item.status === 'ended' && <p className="mt-3 text-[14px] text-[#65676B]">This class ended{item.endedAt ? ` ${formatWhen(item.endedAt)}` : ''}.</p>}

        {(item.status === 'live' || (item.status === 'scheduled' && view.canHost)) && view.available && (
          <div className="mt-4 space-y-3">
            <div className="flex flex-wrap gap-2">
              {toggle('Camera', camera, setCamera, <Video size={16} />, <VideoOff size={16} />)}
              {toggle('Microphone', mic, setMic, <Mic size={16} />, <MicOff size={16} />)}
            </div>
            <div className="flex flex-wrap gap-2">
              {item.status === 'live'
                ? <button type="button" data-testid="join-class" disabled={busy !== ''} onClick={() => void join()} className={primaryButton}>{busy === 'join' && <Loader2 size={15} className="animate-spin" />}Join class</button>
                : <button type="button" data-testid="start-class" disabled={busy !== ''} onClick={() => void act('start', async () => { await learningApi.startClass(courseId, classId); await load(); await join(); })} className={primaryButton}>{busy && <Loader2 size={15} className="animate-spin" />}Start class</button>}
              {view.canHost && item.status === 'live' && <button type="button" disabled={busy !== ''} onClick={() => void act('end', async () => { await learningApi.endClass(courseId, classId); await load(); }, 'Class ended for everyone.')} className={dangerButton}>End class for everyone</button>}
              {view.canHost && item.status === 'scheduled' && <button type="button" disabled={busy !== ''} onClick={() => void act('cancel', async () => { await learningApi.updateClass(courseId, classId, { status: 'cancelled' }); await load(); }, 'Class cancelled. Learners were told.')} className={secondaryButton}>Cancel class</button>}
            </div>
          </div>
        )}
      </section>

      {view.attendance && item.status !== 'scheduled' && (
        <section className={`${card} p-4 sm:p-5`} aria-label="Attendance" data-testid="class-attendance">
          <h3 className="mb-2 text-[16px] font-bold">Attendance ({view.attendance.length})</h3>
          {view.attendance.length === 0 ? <p className="text-[14px] text-[#65676B]">No learners have joined yet.</p> : (
            <ul className="divide-y divide-[#E4E6EB]">{view.attendance.map(person => (
              <li key={person.userId} className="flex items-center gap-3 py-2"><UserAvatar src={person.avatar} name={person.name} size={32} /><span className="min-w-0 flex-1 truncate text-[15px] font-semibold">{person.name}</span><span className="text-[13px] text-[#65676B]">Joined {formatWhen(person.firstJoinedAt)}</span></li>
            ))}</ul>
          )}
        </section>
      )}
    </main>
  );
};

type ChatLine = { id: string; from: string; text: string; at: number; mine: boolean };
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const roleOf = (participant: Participant): { teacher?: boolean } => { try { return JSON.parse(participant.metadata || '{}'); } catch { return {}; } };

/** The live room: everyone's video, microphone / camera / screen share, raise hand, chat, people. */
const ClassRoom: React.FC<{ courseId: string; classId: string; title: string; ticket: { url: string; token: string; identity: string; teacher: boolean; camera: boolean; mic: boolean }; onLeave: (message?: string) => void }> = ({ courseId, classId, title, ticket, onLeave }) => {
  const roomRef = useRef<Room | null>(null);
  const [, setVersion] = useState(0);
  const refresh = useCallback(() => setVersion(v => v + 1), []);
  const [state, setState] = useState<'connecting' | 'connected' | 'reconnecting'>('connecting');
  const [error, setError] = useState('');
  const [panel, setPanel] = useState<'' | 'chat' | 'people'>('');
  const [chat, setChat] = useState<ChatLine[]>([]);
  const [unread, setUnread] = useState(0);
  const [draft, setDraft] = useState('');
  const [hands, setHands] = useState<Record<string, boolean>>({});
  const [needsSound, setNeedsSound] = useState(false);
  const audioBox = useRef<HTMLDivElement | null>(null);
  const leaving = useRef(false);
  const panelRef = useRef(panel);
  panelRef.current = panel;
  // The page above may redraw while the class runs; keep one connection and always call its latest handler.
  const onLeaveRef = useRef(onLeave);
  onLeaveRef.current = onLeave;
  const exit = useCallback((message?: string) => onLeaveRef.current(message), []);

  const leave = useCallback((message?: string) => {
    leaving.current = true;
    void roomRef.current?.disconnect();
    exit(message);
  }, [exit]);
  useBackButton(true, () => leave(), `class-room-${classId}`);

  useEffect(() => {
    const room = new Room({ adaptiveStream: { pauseVideoInBackground: true }, dynacast: true });
    roomRef.current = room;
    let cancelled = false;
    const update = () => { if (!cancelled) refresh(); };
    room
      .on(RoomEvent.ParticipantConnected, update).on(RoomEvent.ParticipantDisconnected, participant => { setHands(current => { const next = { ...current }; delete next[participant.identity]; return next; }); update(); })
      .on(RoomEvent.TrackSubscribed, (track: RemoteTrack) => { if (track.kind === Track.Kind.Audio && audioBox.current) audioBox.current.appendChild(track.attach()); update(); })
      .on(RoomEvent.TrackUnsubscribed, (track: RemoteTrack) => { track.detach().forEach(element => element.remove()); update(); })
      .on(RoomEvent.TrackMuted, update).on(RoomEvent.TrackUnmuted, update).on(RoomEvent.LocalTrackPublished, update).on(RoomEvent.LocalTrackUnpublished, update)
      .on(RoomEvent.ActiveSpeakersChanged, update)
      .on(RoomEvent.AudioPlaybackStatusChanged, () => setNeedsSound(!room.canPlaybackAudio))
      .on(RoomEvent.Reconnecting, () => setState('reconnecting')).on(RoomEvent.Reconnected, () => setState('connected'))
      .on(RoomEvent.DataReceived, (payload, participant, _kind, topic) => {
        if (!participant) return;
        let message: { text?: string; raised?: boolean } = {};
        try { message = JSON.parse(decoder.decode(payload)); } catch { return; }
        if (topic === 'chat' && typeof message.text === 'string') {
          const text = message.text.slice(0, 500);
          setChat(list => [...list.slice(-199), { id: `${participant.identity}-${Date.now()}-${Math.random()}`, from: participant.name || 'eChat member', text, at: Date.now(), mine: false }]);
          if (panelRef.current !== 'chat') setUnread(count => count + 1);
        }
        if (topic === 'hand') setHands(current => ({ ...current, [participant.identity]: Boolean(message.raised) }));
      })
      .on(RoomEvent.Disconnected, reason => {
        if (cancelled || leaving.current) return;
        if (reason === DisconnectReason.ROOM_DELETED) exit('The class has ended.');
        else if (reason === DisconnectReason.PARTICIPANT_REMOVED) exit('You were removed from the class by the teacher.');
        else if (reason === DisconnectReason.DUPLICATE_IDENTITY) exit('You joined this class on another device, so this one left.');
        else exit('The connection to the class was lost. Tap Join class to go back in.');
      });
    (async () => {
      try {
        await room.connect(ticket.url, ticket.token);
        if (cancelled) { void room.disconnect(); return; }
        setState('connected');
        setNeedsSound(!room.canPlaybackAudio);
        const problems: string[] = [];
        if (ticket.mic) await room.localParticipant.setMicrophoneEnabled(true).catch(() => problems.push('microphone'));
        if (ticket.camera) await room.localParticipant.setCameraEnabled(true).catch(() => problems.push('camera'));
        if (problems.length) setError(`Your ${problems.join(' and ')} couldn't be turned on. Check that eChat is allowed to use it.`);
        update();
      } catch (err) {
        if (!cancelled) exit(friendlyError(err, 'Could not connect to the class. Please check your internet and try again.'));
      }
    })();
    return () => { cancelled = true; void room.disconnect(); roomRef.current = null; };
  }, [ticket, refresh, exit]);

  const room = roomRef.current;
  const local = room?.localParticipant;
  const people: Participant[] = room ? [room.localParticipant, ...room.remoteParticipants.values()] : [];
  const screen = people.map(person => ({ person, track: person.getTrackPublication(Track.Source.ScreenShare)?.track })).find(entry => entry.track);
  const micOn = Boolean(local?.isMicrophoneEnabled);
  const camOn = Boolean(local?.isCameraEnabled);
  const sharing = Boolean(local?.isScreenShareEnabled);
  const canShare = ticket.teacher && typeof navigator.mediaDevices?.getDisplayMedia === 'function';
  const myHand = Boolean(hands[ticket.identity]);

  const run = async (action: () => Promise<unknown>, failure: string) => { setError(''); try { await action(); } catch (err) { setError(friendlyError(err, failure)); } refresh(); };
  const send = async () => {
    const text = draft.trim().slice(0, 500);
    if (!text || !local) return;
    await run(() => local.publishData(encoder.encode(JSON.stringify({ text })), { reliable: true, topic: 'chat' }), 'Your message wasn\'t sent.');
    setChat(list => [...list.slice(-199), { id: `me-${Date.now()}`, from: 'You', text, at: Date.now(), mine: true }]);
    setDraft('');
  };
  const raiseHand = (raised: boolean) => run(async () => {
    await local?.publishData(encoder.encode(JSON.stringify({ raised })), { reliable: true, topic: 'hand' });
    setHands(current => ({ ...current, [ticket.identity]: raised }));
  }, 'Could not raise your hand.');
  const moderate = (action: 'mute' | 'remove', person: Participant) => run(async () => {
    const trackSid = person.getTrackPublication(Track.Source.Microphone)?.trackSid;
    await learningApi.moderateClass(courseId, classId, { action, identity: person.identity, ...(trackSid ? { trackSid } : {}) });
  }, 'Could not do that.');
  const control = (label: string, onClick: () => void, icon: React.ReactNode, active = false, badge = 0, testId?: string) => (
    <button type="button" aria-label={label} title={label} onClick={onClick} data-testid={testId}
      className={`relative grid h-12 w-12 shrink-0 place-items-center rounded-full ${active ? 'bg-white text-[#1A1A1A]' : 'bg-[#3A3B3C] text-white hover:bg-[#4E4F50]'}`}>
      {icon}{badge > 0 && <span className="absolute -right-0.5 -top-0.5 grid h-5 min-w-5 place-items-center rounded-full bg-[#C62828] px-1 text-[11px] font-bold text-white">{badge}</span>}
    </button>
  );

  return (
    <div className="ec-human fixed inset-0 z-[9400] flex flex-col bg-[#18191A] text-white" data-testid="class-room" role="dialog" aria-label={`Class: ${title}`}>
      <header className="flex items-center gap-2 px-3 py-2">
        <span className="rounded bg-[#C62828] px-1.5 py-0.5 text-[11px] font-bold uppercase">Live</span>
        <h1 className="min-w-0 flex-1 truncate text-[16px] font-bold">{title}</h1>
        <span className="text-[13px] text-[#B0B3B8]">{people.length} here</span>
      </header>
      {state !== 'connected' && <p className="mx-3 rounded-md bg-[#3A3B3C] px-3 py-2 text-[14px]" role="status"><Loader2 size={14} className="mr-2 inline animate-spin" />{state === 'connecting' ? 'Joining the class…' : 'Connection lost. Reconnecting…'}</p>}
      {error && <p className="mx-3 mt-2 rounded-md bg-[#5C1F1F] px-3 py-2 text-[14px]" role="alert">{error}</p>}
      {needsSound && <button type="button" onClick={() => void room?.startAudio().then(() => setNeedsSound(false))} className="mx-3 mt-2 inline-flex items-center justify-center gap-2 rounded-md bg-white px-3 py-2 text-[14px] font-semibold text-[#1A1A1A]"><Volume2 size={16} />Tap to turn on sound</button>}

      <div className="flex min-h-0 flex-1">
        <div className="flex min-h-0 flex-1 flex-col gap-2 p-2">
          {screen && <div className="min-h-0 flex-[3] overflow-hidden rounded-lg bg-black"><TrackView track={screen.track!} fit="contain" label={`${screen.person.isLocal ? 'You are' : `${screen.person.name || 'Someone'} is`} sharing the screen`} /></div>}
          <div className={`grid min-h-0 flex-1 auto-rows-fr gap-2 ${people.length <= 1 ? 'grid-cols-1' : people.length <= 4 ? 'grid-cols-2' : 'grid-cols-2 sm:grid-cols-3 lg:grid-cols-4'}`} data-testid="class-tiles">
            {people.map(person => <PersonTile key={person.identity} person={person} hand={Boolean(hands[person.identity])} />)}
          </div>
        </div>
        {panel && (
          <aside className="absolute inset-x-0 bottom-[72px] top-12 z-10 flex flex-col bg-white text-[#1A1A1A] sm:static sm:w-80 sm:shrink-0" aria-label={panel === 'chat' ? 'Class chat' : 'People in the class'}>
            <div className="flex items-center gap-2 border-b border-[#E4E6EB] px-3 py-2"><h2 className="flex-1 text-[15px] font-bold">{panel === 'chat' ? 'Chat' : `People (${people.length})`}</h2><button type="button" aria-label="Close" onClick={() => setPanel('')} className="grid h-9 w-9 place-items-center rounded-full hover:bg-[#F0F2F5]"><X size={18} /></button></div>
            {panel === 'chat' ? (
              <>
                <p className="px-3 pt-2 text-[12px] text-[#65676B]">Chat is only for this class and isn't saved afterwards.</p>
                <ul className="min-h-0 flex-1 space-y-2 overflow-y-auto px-3 py-2" data-testid="class-chat">{chat.map(line => (
                  <li key={line.id} className={line.mine ? 'text-right' : ''}><span className="block text-[12px] text-[#65676B]">{line.from}</span><span className={`inline-block max-w-[85%] whitespace-pre-wrap rounded-lg px-3 py-1.5 text-left text-[14px] ${line.mine ? 'bg-[#0B5C3F] text-white' : 'bg-[#F0F2F5]'}`}>{line.text}</span></li>
                ))}</ul>
                <form className="flex gap-2 border-t border-[#E4E6EB] p-2" onSubmit={event => { event.preventDefault(); void send(); }}>
                  <input value={draft} onChange={event => setDraft(event.target.value.slice(0, 500))} aria-label="Message" placeholder="Message the class" className="h-10 min-w-0 flex-1 rounded-full border border-[#DADDE1] px-4 text-[14px] outline-none focus:border-[#0B5C3F]" />
                  <button type="submit" aria-label="Send" disabled={!draft.trim()} className="grid h-10 w-10 place-items-center rounded-full text-white disabled:opacity-50" style={{ background: GREEN }}><Send size={17} /></button>
                </form>
              </>
            ) : (
              <ul className="min-h-0 flex-1 divide-y divide-[#E4E6EB] overflow-y-auto px-3" data-testid="class-people">{people.map(person => {
                const teacher = roleOf(person).teacher;
                const hasMic = Boolean(person.getTrackPublication(Track.Source.Microphone)?.track && !person.getTrackPublication(Track.Source.Microphone)?.isMuted);
                return (
                  <li key={person.identity} className="flex items-center gap-2 py-2">
                    <span className="min-w-0 flex-1"><span className="block truncate text-[14px] font-semibold">{person.isLocal ? 'You' : person.name || 'eChat member'}{hands[person.identity] && <Hand size={14} className="ml-1 inline text-[#E7A100]" />}</span><span className="text-[12px] text-[#65676B]">{teacher ? 'Teacher' : 'Learner'}</span></span>
                    {hasMic ? <Mic size={15} /> : <MicOff size={15} className="text-[#8A8D91]" />}
                    {ticket.teacher && !person.isLocal && !teacher && <>
                      {hasMic && <button type="button" onClick={() => void moderate('mute', person)} className="rounded-md bg-[#E4E6EB] px-2 py-1 text-[12px] font-semibold">Mute</button>}
                      <button type="button" onClick={() => void moderate('remove', person)} className="rounded-md bg-[#FDECEA] px-2 py-1 text-[12px] font-semibold text-[#C62828]">Remove</button>
                    </>}
                  </li>
                );
              })}</ul>
            )}
          </aside>
        )}
      </div>

      <footer className="flex items-center justify-center gap-2 overflow-x-auto px-2 py-3 sm:gap-3">
        {control(micOn ? 'Turn microphone off' : 'Turn microphone on', () => void run(() => local!.setMicrophoneEnabled(!micOn), 'Your microphone couldn\'t be turned on.'), micOn ? <Mic size={20} /> : <MicOff size={20} />, micOn, 0, 'class-mic')}
        {control(camOn ? 'Turn camera off' : 'Turn camera on', () => void run(() => local!.setCameraEnabled(!camOn), 'Your camera couldn\'t be turned on.'), camOn ? <Video size={20} /> : <VideoOff size={20} />, camOn, 0, 'class-camera')}
        {canShare && control(sharing ? 'Stop sharing your screen' : 'Share your screen', () => void run(() => local!.setScreenShareEnabled(!sharing, { audio: true }), 'Screen sharing didn\'t start.'), <MonitorUp size={20} />, sharing)}
        {!ticket.teacher && control(myHand ? 'Lower your hand' : 'Raise your hand', () => void raiseHand(!myHand), <Hand size={20} />, myHand, 0, 'class-hand')}
        {control('Chat', () => { setPanel(panel === 'chat' ? '' : 'chat'); setUnread(0); }, <MessageSquare size={20} />, panel === 'chat', unread, 'class-chat-button')}
        {control('People', () => setPanel(panel === 'people' ? '' : 'people'), <Users size={20} />, panel === 'people', Object.values(hands).filter(Boolean).length)}
        <button type="button" onClick={() => leave()} aria-label="Leave class" data-testid="leave-class" className="inline-flex h-12 shrink-0 items-center gap-2 rounded-full bg-[#C62828] px-4 text-[14px] font-semibold text-white hover:bg-[#A82020]"><PhoneOff size={19} />Leave</button>
      </footer>
      <div ref={audioBox} className="hidden" aria-hidden="true" />
    </div>
  );
};

const TrackView: React.FC<{ track: Track; fit?: 'cover' | 'contain'; label: string; mirror?: boolean }> = ({ track, fit = 'cover', label, mirror }) => {
  const ref = useRef<HTMLVideoElement | null>(null);
  useEffect(() => { const element = ref.current; if (!element) return; track.attach(element); return () => { track.detach(element); }; }, [track]);
  return <video ref={ref} aria-label={label} muted playsInline autoPlay className={`h-full w-full ${fit === 'contain' ? 'object-contain' : 'object-cover'} ${mirror ? '-scale-x-100' : ''}`} />;
};

const PersonTile: React.FC<{ person: Participant; hand: boolean }> = ({ person, hand }) => {
  const camera = person.getTrackPublication(Track.Source.Camera);
  const showVideo = camera?.track && !camera.isMuted;
  const micMuted = !person.getTrackPublication(Track.Source.Microphone)?.track || person.getTrackPublication(Track.Source.Microphone)?.isMuted;
  const name = person.isLocal ? 'You' : person.name || 'eChat member';
  return (
    <div className={`relative min-h-[96px] overflow-hidden rounded-lg bg-[#242526] ${person.isSpeaking ? 'ring-2 ring-[#2BB673]' : ''}`} data-testid="class-tile">
      {showVideo ? <TrackView track={camera.track!} label={`${name}'s camera`} mirror={person.isLocal} /> : (
        <div className="grid h-full w-full place-items-center"><span className="grid h-16 w-16 place-items-center rounded-full bg-[#3A3B3C] text-[24px] font-bold">{(person.name || '?').trim().charAt(0).toUpperCase()}</span></div>
      )}
      <span className="absolute bottom-1.5 left-1.5 inline-flex max-w-[85%] items-center gap-1 truncate rounded bg-black/60 px-1.5 py-0.5 text-[12px]">
        {micMuted && <MicOff size={12} />}{hand && <Hand size={12} className="text-[#FFC53D]" />}{name}{roleOf(person).teacher ? ' · Teacher' : ''}
      </span>
    </div>
  );
};

export default ClassPage;
