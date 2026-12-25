import React, { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { Phone, PhoneOff, Video } from 'lucide-react';
import { useAuth } from '../../../context/AuthContext';
import { startCallTone, useSocket } from '../../../context/SocketContext';
import { api } from '../../../services/api';
import { beginConference, closeConference, conferenceApi, CONFERENCE_EVENT, currentConference, loadConferenceScreen, onConferenceSession, type ConferenceInfo, type ConferenceNews, type ConferenceSession } from '../../../services/conference';
import { GroupAvatar } from '../GroupBits';
import { UserAvatar } from '../../UserAvatar';

const ConferenceScreen = React.lazy(() => loadConferenceScreen().then(module => ({ default: module.ConferenceScreen })));

/** Rings this long, then it counts as missed. */
const RING_MS = 45_000;

interface Ring { groupId: string; groupName: string; groupPhoto: string; from: { id: string; name: string; avatar: string } | null; conference: ConferenceInfo }

/**
 * Echat Conference in Echat Chat: the group call ringing (on any screen: the incoming call screen with the
 * group, who is calling, voice or video, Decline and Accept, the ringtone and vibration) and the call
 * screen itself, which stays open while you move between chats. Busy in another call: no ring.
 */
export const ConferenceHost: React.FC = () => {
  const { user } = useAuth();
  const { activeCall, incomingCall } = useSocket();
  const myId = user?.id || '';
  const [ring, setRing] = useState<Ring | null>(null);
  const [session, setSession] = useState(currentConference);
  const [note, setNote] = useState('');
  const stopTone = useRef<(() => void) | null>(null);
  const busyInCall = Boolean(activeCall || incomingCall);
  const busyRef = useRef(false);
  busyRef.current = busyInCall || Boolean(session);

  useEffect(() => onConferenceSession(() => setSession(currentConference())), []);
  useEffect(() => { if (!note) return; const timer = window.setTimeout(() => setNote(''), 4000); return () => window.clearTimeout(timer); }, [note]);

  const stopRinging = useCallback(() => { stopTone.current?.(); stopTone.current = null; }, []);
  const startRinging = useCallback((next: Ring) => {
    setRing(next);
    if (!stopTone.current) stopTone.current = startCallTone('incoming');
  }, []);
  // Ringing stops after a while (missed), and whenever the ring screen goes.
  useEffect(() => {
    if (!ring) { stopRinging(); return; }
    const timer = window.setTimeout(() => setRing(null), RING_MS);
    return () => window.clearTimeout(timer);
  }, [ring, stopRinging]);
  useEffect(() => () => stopRinging(), [stopRinging]);

  // Live news: a call started in one of my groups (ring), changed or ended.
  useEffect(() => {
    const onNews = (event: Event) => {
      const news = (event as CustomEvent<ConferenceNews>).detail;
      if (!news?.groupId) return;
      if (news.type === 'conference_started') {
        if (news.from?.id === myId || news.conference.inCall.includes(myId) || busyRef.current) return;
        startRinging({ groupId: news.groupId, groupName: news.groupName || 'Group', groupPhoto: news.groupPhoto || '', from: news.from || null, conference: news.conference });
        return;
      }
      setRing(current => {
        if (!current || current.groupId !== news.groupId) return current;
        // Ended, or I joined it on another device: stop ringing here.
        if (news.type === 'conference_ended' || news.conference.inCall.includes(myId)) return null;
        return { ...current, conference: news.conference };
      });
    };
    window.addEventListener(CONFERENCE_EVENT, onNews);
    return () => window.removeEventListener(CONFERENCE_EVENT, onNews);
  }, [myId, startRinging]);

  // Opened from a call notification (/chat?group=…&conference=1): the call is offered if it is still on.
  useEffect(() => {
    if (!myId) return;
    let groupId = '';
    try {
      const params = new URLSearchParams(window.location.search);
      if (params.get('conference') === '1') groupId = params.get('group') || '';
    } catch { /* ignore */ }
    if (!/^[\w-]{1,80}$/.test(groupId)) return;
    let alive = true;
    void Promise.all([conferenceApi.status(groupId), api.getChatGroup(groupId)]).then(([status, group]) => {
      if (!alive || !status.conference || status.conference.inCall.includes(myId) || busyRef.current) return;
      const starter = group.members.find(member => member.id === status.conference!.startedBy);
      startRinging({ groupId, groupName: group.name, groupPhoto: group.photo || '', from: starter ? { id: starter.id, name: starter.name, avatar: starter.avatar || '' } : null, conference: status.conference });
    }).catch(() => {});
    return () => { alive = false; };
  }, [myId, startRinging]);

  const decline = () => {
    if (!ring) return;
    void conferenceApi.leave(ring.groupId, true).catch(() => {});
    setRing(null);
  };
  // Accept: the call screen is there at once ("Connecting…"); joining happens behind it.
  const accept = () => {
    if (!ring) return;
    const target = ring;
    stopRinging();
    setRing(null);
    if (!beginConference({ groupId: target.groupId, how: 'join', kind: target.conference.kind, myId, groupName: target.groupName, groupPhoto: target.groupPhoto })) setNote('You are already in a call.');
  };

  const video = ring?.conference.kind === 'video';
  return <>
    {ring && (
      <div className="fixed inset-0 z-[330] flex flex-col items-center bg-[#0B141A] px-6 pb-[max(28px,env(safe-area-inset-bottom))] pt-[max(48px,env(safe-area-inset-top))] text-white" role="dialog" aria-modal="true" aria-label="Incoming group call" data-testid="conference-ringing">
        <p className="text-[14px] text-white/70">{video ? 'Echat group video call' : 'Echat group voice call'}</p>
        <div className="mt-10"><GroupAvatar photo={ring.groupPhoto} name={ring.groupName} size={112} /></div>
        <h2 className="mt-5 max-w-full truncate text-[24px] font-semibold" data-testid="conference-ringing-group">{ring.groupName}</h2>
        <p className="mt-1 max-w-full truncate text-[15px] text-white/80" data-testid="conference-ringing-from">{ring.from ? `${ring.from.name} is calling` : 'A call is on'}</p>
        {ring.conference.inCall.length > 0 && <p className="mt-6 text-[13px] text-white/60">{ring.conference.inCall.length} {ring.conference.inCall.length === 1 ? 'person is' : 'people are'} in the call</p>}
        {ring.from && <div className="mt-3"><UserAvatar src={ring.from.avatar} name={ring.from.name} size={36} /></div>}
        <div className="mt-auto flex w-full max-w-xs items-start justify-between">
          <div className="flex flex-col items-center gap-2">
            <button type="button" onClick={decline} aria-label="Decline" data-testid="conference-decline" className="grid h-16 w-16 place-items-center rounded-full bg-[#E5343A] active:bg-[#C82A30]"><PhoneOff size={28} /></button>
            <span className="text-[13px] text-white/80">Decline</span>
          </div>
          <div className="flex flex-col items-center gap-2">
            <button type="button" onClick={accept} aria-label="Accept" data-testid="conference-accept" className="grid h-16 w-16 place-items-center rounded-full bg-[#1FA855] active:bg-[#178A45] disabled:opacity-60">{video ? <Video size={28} /> : <Phone size={28} />}</button>
            <span className="text-[13px] text-white/80">Accept</span>
          </div>
        </div>
      </div>
    )}
    {session && (session.entry && !session.error
      ? <Suspense fallback={<OpeningCall session={session} />}>
        <ConferenceScreen groupId={session.groupId} groupName={session.groupName} entry={session.entry} canEndForAll={session.canEndForAll} members={session.members}
          onClose={message => { closeConference(); if (message) setNote(message); }} />
      </Suspense>
      : <OpeningCall session={session} />)}
    {note && <p role="status" data-testid="conference-note" className="fixed left-1/2 top-[max(1rem,env(safe-area-inset-top))] z-[340] -translate-x-1/2 rounded-md bg-[#1A1A1A] px-4 py-2.5 text-sm font-medium text-white">{note}</p>}
  </>;
};

/**
 * The call screen while the call is being set up (shown the moment Voice / Video call or Accept is tapped,
 * like a 1-to-1 call): the group, "Connecting…" and the red button to stop. If setting up fails, it says why
 * here and closes by itself.
 */
const OpeningCall: React.FC<{ session: ConferenceSession }> = ({ session }) => {
  const failed = Boolean(session.error);
  useEffect(() => {
    if (!failed) return;
    const timer = window.setTimeout(() => { if (currentConference()?.key === session.key) closeConference(); }, 3500);
    return () => window.clearTimeout(timer);
  }, [failed, session.key]);
  return (
    <div className="fixed inset-0 z-[300] flex flex-col items-center bg-[#0B141A] px-6 pb-[max(28px,env(safe-area-inset-bottom))] pt-[max(48px,env(safe-area-inset-top))] text-white" role="dialog" aria-modal="true" aria-label={`${session.groupName} call`} data-testid="conference-screen" data-state={failed ? 'failed' : 'opening'}>
      <p className="text-[14px] text-white/70">{session.kind === 'video' ? 'Group video call' : 'Group voice call'}</p>
      <div className="mt-10"><GroupAvatar photo={session.groupPhoto} name={session.groupName} size={112} /></div>
      <h2 className="mt-5 max-w-full truncate text-[24px] font-semibold">{session.groupName}</h2>
      {failed
        ? <p role="alert" data-testid="conference-error" className="mt-3 max-w-xs text-center text-[15px] text-[#FF8A80]">{session.error}</p>
        : <p className="mt-2 text-[15px] text-white/80" data-testid="conference-connecting">Connecting…</p>}
      <div className="mt-auto flex flex-col items-center gap-2">
        <button type="button" onClick={closeConference} aria-label={failed ? 'Close' : 'Cancel call'} data-testid="conference-cancel" className="grid h-16 w-16 place-items-center rounded-full bg-[#E5343A] active:bg-[#C82A30]"><PhoneOff size={28} /></button>
        <span className="text-[13px] text-white/80">{failed ? 'Close' : 'Cancel'}</span>
      </div>
    </div>
  );
};
