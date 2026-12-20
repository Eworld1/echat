/**
 * Echat Chat: the Location and Poll cards inside a chat (private and group).
 * The map picture uses free OpenStreetMap tiles (no key, no paid service), with their credit line.
 */
import React, { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Check, CheckCheck, Download, ExternalLink, Loader2, MapPin, MessageCircle, Navigation, Phone, Radio, Square, UserPlus, X } from 'lucide-react';
import { useBackButton } from '../../hooks/useBackButton';
import { UserAvatar } from '../UserAvatar';
import { useSocket } from '../../context/SocketContext';
import { OPEN_CHAT_EVENT } from '../../services/messageAlerts';
import { echatConfirm } from '../EchatDialog';
import { friendlyError } from '../../services/friendlyError';
import {
  appleMapsUrl, endPoll, forgetLiveSharing, geoUrl, googleMapsUrl, isAndroidPhone, isApplePhone, isSendingLive,
  inviteToEchat, onLiveSharingChange, pollPercent, saveContactCard, startLiveSharing, withMyVote, stopLiveSharing, votePoll, type ChatContact, type ChatLocation, type ChatPoll
} from '../../services/chatCards';

/** What the cards need to know about the chat they are in. */
export interface ChatCardsEnv {
  /** Inside Echat Chat (voting, stopping live sharing). The main eChat app only shows the cards. */
  chatApp: boolean;
  myId?: string;
  /** A group admin may end any poll in the group. */
  isChatAdmin?: boolean;
  /** Names for voters ("You" for me). */
  nameOf?: (id: string) => string;
  /** Me, for showing my own vote at once (name and photo next to my choice). */
  myName?: string;
  myAvatar?: string;
}
export const ChatCardsContext = createContext<ChatCardsEnv>({ chatApp: false });

export const TILE_URL = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
export const MAP_CREDIT = '© OpenStreetMap';

/** Ticks every `ms` (countdowns, "updated 2 min ago"). */
function useNow(ms: number) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const timer = window.setInterval(() => setNow(Date.now()), ms); return () => window.clearInterval(timer); }, [ms]);
  return now;
}

/** A small map picture made from map tiles around the spot, with a pin in the middle. */
export const StaticMap: React.FC<{ lat: number; lng: number; width?: number; height?: number; zoom?: number; live?: boolean }> = ({ lat, lng, width = 264, height = 140, zoom = 15, live }) => {
  const tiles = useMemo(() => {
    const world = 256 * 2 ** zoom;
    const x = ((lng + 180) / 360) * world;
    const rad = (Math.max(-85, Math.min(85, lat)) * Math.PI) / 180;
    const y = ((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * world;
    const left = x - width / 2, top = y - height / 2;
    const out: { key: string; url: string; left: number; top: number }[] = [];
    const count = 2 ** zoom;
    for (let tx = Math.floor(left / 256); tx <= Math.floor((left + width) / 256); tx++) {
      for (let ty = Math.floor(top / 256); ty <= Math.floor((top + height) / 256); ty++) {
        if (ty < 0 || ty >= count) continue;
        const wrapped = ((tx % count) + count) % count;
        out.push({ key: `${tx}-${ty}`, url: TILE_URL.replace('{z}', String(zoom)).replace('{x}', String(wrapped)).replace('{y}', String(ty)), left: tx * 256 - left, top: ty * 256 - top });
      }
    }
    return out;
  }, [lat, lng, width, height, zoom]);
  return <span className="relative block overflow-hidden bg-[#E9EDEF]" style={{ height }} aria-hidden="true">
    {tiles.map(tile => <img key={tile.key} src={tile.url} alt="" loading="lazy" draggable={false} referrerPolicy="strict-origin-when-cross-origin" className="absolute h-64 w-64 max-w-none select-none" style={{ left: `calc(50% - ${width / 2}px + ${tile.left}px)`, top: tile.top }} />)}
    <span className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-full text-[#0B5C3F]"><MapPin size={34} fill={live ? '#0B5C3F' : '#E53935'} color="#fff" strokeWidth={1.6} /></span>
    <span className="absolute bottom-0 right-0 bg-white/80 px-1 text-[9px] leading-[13px] text-[#54656F]">{MAP_CREDIT}</span>
  </span>;
};

/** "Open in Maps": Google Maps everywhere, Apple Maps on iPhone, any map app on Android. */
const OpenInMaps: React.FC<{ lat: number; lng: number; name?: string }> = ({ lat, lng, name }) => {
  const [open, setOpen] = useState(false);
  const choices = [
    { label: 'Google Maps', url: googleMapsUrl(lat, lng) },
    ...(isApplePhone() ? [{ label: 'Apple Maps', url: appleMapsUrl(lat, lng, name) }] : []),
    ...(isAndroidPhone() ? [{ label: 'Other map app', url: geoUrl(lat, lng, name) }] : [])
  ];
  const go = (url: string) => { setOpen(false); if (url.startsWith('geo:')) window.location.href = url; else window.open(url, '_blank', 'noopener,noreferrer'); };
  return <span className="relative block">
    <button type="button" data-testid="location-open-maps" onClick={() => (choices.length === 1 ? go(choices[0].url) : setOpen(value => !value))} aria-expanded={open}
      className="flex min-h-10 w-full items-center justify-center gap-2 border-t border-black/10 text-[14px] font-semibold text-[#0B5C3F] hover:bg-black/[0.03]"><ExternalLink size={16} />Open in Maps</button>
    {open && <span role="menu" className="absolute bottom-full left-2 right-2 z-20 mb-1 block overflow-hidden rounded-lg border border-slate-200 bg-white p-1 shadow-md">
      {choices.map(choice => <button key={choice.label} type="button" role="menuitem" data-testid="location-map-choice" data-url={choice.url} onClick={() => go(choice.url)} className="flex min-h-10 w-full items-center px-3 text-left text-[14px] font-medium text-[#1A1A1A] hover:bg-[#F0F2F5]">{choice.label}</button>)}
    </span>}
  </span>;
};

const minutesLeft = (until: number, now: number) => {
  const minutes = Math.max(0, Math.ceil((until - now) / 60_000));
  if (minutes >= 60) { const hours = Math.floor(minutes / 60), rest = minutes % 60; return rest ? `${hours} h ${rest} min` : `${hours} h`; }
  return `${minutes} min`;
};
const agoLabel = (at: number, now: number) => {
  const seconds = Math.max(0, Math.round((now - at) / 1000));
  if (seconds < 60) return 'just now';
  const minutes = Math.round(seconds / 60);
  return minutes < 60 ? `${minutes} min ago` : `${Math.round(minutes / 60)} h ago`;
};

export const LocationCard: React.FC<{ messageId: string; location: ChatLocation; isMine: boolean; meta: React.ReactNode; quote?: React.ReactNode; bubbleClass: string }> = ({ messageId, location, isMine, meta, quote, bubbleClass }) => {
  const env = useContext(ChatCardsContext);
  const now = useNow(30_000);
  const [, setTick] = useState(0);
  useEffect(() => onLiveSharingChange(() => setTick(value => value + 1)), []);
  const [stopping, setStopping] = useState(false);
  const [error, setError] = useState('');
  const live = location.live;
  const active = Boolean(live && live.status === 'live' && live.expiresAt > now);
  // Sharing ended (time ran out, stopped on another phone): this phone stops sending too.
  useEffect(() => { if (live && !active && isSendingLive(messageId)) forgetLiveSharing(messageId); }, [live, active, messageId]);

  if (live && !active) {
    return <div className={`${bubbleClass} w-[264px] max-w-full overflow-hidden p-0`} data-testid="location-card" data-live="ended">
      {quote && <div className="px-2 pt-2">{quote}</div>}
      <div className="flex items-center gap-3 px-3 py-3">
        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-[#E9EDEF] text-[#667781]"><Navigation size={19} /></span>
        <span className="min-w-0 flex-1"><span className="block text-[14.5px] font-semibold text-[#1A1A1A]">Live location ended</span>
          <span className="block text-[12.5px] text-[#667781]" data-testid="live-ended-reason">{live.endReason === 'stopped' ? (isMine ? 'You stopped sharing' : 'Sharing was stopped') : live.endReason === 'deleted' ? 'Sharing was stopped' : 'Sharing time is over'}</span></span>
      </div>
      <span className="block px-2 pb-1.5 text-right">{meta}</span>
    </div>;
  }
  if (typeof location.lat !== 'number' || typeof location.lng !== 'number') return null;
  const title = live ? 'Live location' : (location.name || (location.source === 'current' ? 'Current location' : 'Pinned location'));
  const sendingHere = isSendingLive(messageId);
  const stop = async () => {
    if (!(await echatConfirm({ title: 'Stop sharing live location?', message: 'People in this chat will no longer see where you are.', confirmLabel: 'Stop sharing', danger: true }))) return;
    setStopping(true); setError('');
    try { await stopLiveSharing(messageId); }
    catch (err) { setError(friendlyError(err, 'Could not stop sharing. Please try again.')); }
    finally { setStopping(false); }
  };
  return <div className={`${bubbleClass} w-[264px] max-w-full overflow-hidden p-0`} data-testid="location-card" data-live={active ? 'live' : 'no'}>
    {quote && <div className="px-2 pt-2">{quote}</div>}
    <a href={googleMapsUrl(location.lat, location.lng)} target="_blank" rel="noopener noreferrer" aria-label={`Open ${title} in Google Maps`} className="block">
      <StaticMap lat={location.lat} lng={location.lng} live={active} />
    </a>
    <div className="px-3 pb-1 pt-2">
      {active && <span className="mb-0.5 flex items-center gap-1.5 text-[12px] font-bold uppercase tracking-wide text-[#0B5C3F]" data-testid="live-badge"><Radio size={14} />Sharing live</span>}
      <span className="block text-[14.5px] font-semibold leading-5 text-[#1A1A1A]">{title}</span>
      {location.address && <span className="block text-[12.5px] leading-[17px] text-[#667781]">{location.address}</span>}
      {active && live && <span className="mt-0.5 block text-[12.5px] text-[#667781]" data-testid="live-time-left">Ends in {minutesLeft(live.expiresAt, now)} · Updated {agoLabel(live.updatedAt, now)}</span>}
      {active && isMine && env.chatApp && <span className="mt-0.5 block text-[12px] text-[#667781]">{sendingHere ? 'Updates while Echat Chat is open on this phone.' : 'Not updating from this phone.'}</span>}
      {error && <span role="alert" className="mt-1 block text-[12px] text-[#C62828]">{error}</span>}
    </div>
    {active && isMine && env.chatApp && <div className="flex border-t border-black/10">
      {!sendingHere && live && <button type="button" onClick={() => startLiveSharing(messageId, live.expiresAt)} className="flex min-h-10 flex-1 items-center justify-center gap-1.5 text-[13.5px] font-semibold text-[#0B5C3F] hover:bg-black/[0.03]">Update from here</button>}
      <button type="button" data-testid="live-stop" disabled={stopping} onClick={() => void stop()} className="flex min-h-10 flex-1 items-center justify-center gap-1.5 text-[14px] font-semibold text-[#C62828] hover:bg-black/[0.03] disabled:opacity-60">{stopping ? <Loader2 size={15} className="animate-spin" /> : <Square size={14} fill="currentColor" />}Stop sharing</button>
    </div>}
    <OpenInMaps lat={location.lat} lng={location.lng} name={location.name} />
    <span className="block px-2 pb-1.5 text-right">{meta}</span>
  </div>;
};

/** Up to two small voter photos, overlapping (like a chat app's poll). */
const VoterFaces: React.FC<{ ids: string[]; people?: ChatPoll['people'] }> = ({ ids, people }) => (
  <span className="flex -space-x-1.5" aria-hidden="true">
    {ids.slice(-2).map(id => <span key={id} className="rounded-full ring-2 ring-white"><UserAvatar src={people?.[id]?.avatar} name={people?.[id]?.name || 'Voter'} size={20} /></span>)}
  </span>
);

/**
 * Poll in the chat (Echat Chat): question, "Select one" / "Select one or more", each option with its circle,
 * voter photos and count, a bar (green for the leading option), the total, time and ticks, and View votes.
 *
 * Voting is instant: my choice shows the moment I tap (optimistic), the request goes in the background, and
 * the server's answer quietly replaces it. Taps while a request is on its way are merged into one follow-up
 * request (never a pile of requests). If saving fails, the last confirmed results come back with a short note.
 */
export const PollCard: React.FC<{ messageId: string; poll: ChatPoll; isMine: boolean; meta: React.ReactNode; quote?: React.ReactNode; bubbleClass: string; sending?: boolean }> = ({ messageId, poll: fromChat, meta, quote, bubbleClass, sending }) => {
  const env = useContext(ChatCardsContext);
  // The newest results the server confirmed (from the chat's live updates or my own vote's answer).
  const [confirmed, setConfirmed] = useState<ChatPoll>(fromChat);
  useEffect(() => { setConfirmed(current => ((fromChat.rev ?? 0) >= (current.rev ?? 0) || current.id !== fromChat.id ? fromChat : current)); }, [fromChat]);
  // My choice while it is being saved (shown on top of the confirmed results).
  const [desired, setDesired] = useState<string[] | null>(null);
  const inFlight = useRef(false);
  const queued = useRef<string[] | null>(null);
  const [error, setError] = useState('');
  const [busyEnd, setBusyEnd] = useState(false);
  const [votesOpen, setVotesOpen] = useState(false);
  useEffect(() => { if (!error) return; const timer = window.setTimeout(() => setError(''), 4000); return () => window.clearTimeout(timer); }, [error]);
  const me = env.myId ? { id: env.myId, name: env.myName || 'You', avatar: env.myAvatar } : undefined;
  const poll = desired ? withMyVote(confirmed, desired, me) : confirmed;
  const ended = poll.status === 'ended';
  const canVote = env.chatApp && !ended && !sending;
  const canEnd = env.chatApp && !ended && !sending && (poll.creatorId === env.myId || Boolean(env.isChatAdmin));
  const leading = Math.max(0, ...poll.options.map(option => option.votes));

  const send = (next: string[]) => {
    inFlight.current = true;
    void votePoll(messageId, next).then(result => {
      if (queued.current) { const again = queued.current; queued.current = null; send(again); return; }
      inFlight.current = false;
      setConfirmed(current => ((result.poll.rev ?? 0) >= (current.rev ?? 0) ? result.poll : current));
      setDesired(null);
    }).catch(err => {
      inFlight.current = false; queued.current = null;
      setDesired(null); // back to the last confirmed results
      setError(friendlyError(err, 'Your vote was not saved. Please try again.'));
    });
  };
  const choose = (optionId: string) => {
    if (!canVote) return;
    const mine = poll.mine || [];
    const next = poll.multiple ? (mine.includes(optionId) ? mine.filter(id => id !== optionId) : [...mine, optionId]) : (mine.length === 1 && mine[0] === optionId ? [] : [optionId]);
    setError('');
    setDesired(next);
    if (inFlight.current) queued.current = next; else send(next);
  };
  const finish = async () => {
    if (!(await echatConfirm({ title: 'End this poll?', message: 'Nobody can vote or change their vote after this. The final results stay in the chat.', confirmLabel: 'End poll', danger: true }))) return;
    setBusyEnd(true); setError('');
    try { const result = await endPoll(messageId); setConfirmed(result.poll); setDesired(null); }
    catch (err) { setError(friendlyError(err, 'Could not end the poll. Please try again.')); }
    finally { setBusyEnd(false); }
  };

  return <div className={`${bubbleClass} w-[300px] max-w-full overflow-hidden p-0`} data-testid="poll-card" data-status={poll.status}>
    <div className="px-3 pb-1 pt-2.5">
      {quote && <div className="mb-1">{quote}</div>}
      {ended && <span data-testid="poll-ended" className="mb-1 inline-block rounded bg-black/[0.06] px-1.5 py-0.5 text-[11px] font-bold text-[#54656F]">Ended</span>}
      <p className="whitespace-pre-wrap break-words text-[15.5px] font-bold leading-[21px] text-[#1A1A1A]" dir="auto" data-testid="poll-question">{poll.question}</p>
      <p className="mt-0.5 flex items-center gap-1 text-[12.5px] text-[#667781]" data-testid="poll-instruction">{ended ? 'Final results' : poll.multiple ? <><CheckCheck size={14} className="text-[#0B5C3F]" />Select one or more</> : <><Check size={14} className="text-[#0B5C3F]" />Select one</>}{poll.anonymous ? ' · Anonymous' : ''}</p>
      <ul className="mt-2.5 space-y-3">
        {poll.options.map(option => {
          const chosen = (poll.mine || []).includes(option.id);
          const percent = pollPercent(option.votes, poll.totalVoters);
          const top = option.votes > 0 && option.votes === leading;
          return <li key={option.id}>
            <button type="button" data-testid="poll-option" data-option-id={option.id} data-chosen={chosen ? 'yes' : 'no'} disabled={!canVote} onClick={() => choose(option.id)}
              aria-pressed={chosen} aria-label={`${option.text}, ${option.votes} ${option.votes === 1 ? 'vote' : 'votes'}`} className="block w-full text-left disabled:cursor-default">
              <span className="flex items-start gap-2.5">
                <span className={`mt-px grid h-[22px] w-[22px] shrink-0 place-items-center rounded-full border-2 transition-colors duration-100 ${chosen ? 'border-[#0B5C3F] bg-[#0B5C3F] text-white' : 'border-[#8696A0]'}`} data-testid="poll-circle">{chosen && <Check size={14} strokeWidth={3.2} />}</span>
                <span className="min-w-0 flex-1 break-words text-[15px] leading-[21px] text-[#1A1A1A]" dir="auto">{option.text}</span>
                <span className="flex shrink-0 items-center gap-1.5 pt-px">
                  {!poll.anonymous && <VoterFaces ids={option.voters || []} people={poll.people} />}
                  <span className="min-w-[1ch] text-[13px] font-medium text-[#54656F]" data-testid="poll-option-count">{option.votes}</span>
                </span>
              </span>
              <span className="ml-[32px] mt-1.5 block h-[7px] overflow-hidden rounded-full bg-[#E9EDEF]">
                <span className={`block h-full rounded-full transition-[width,background-color] duration-300 ease-out ${top ? 'bg-[#0B5C3F]' : 'bg-[#B9C3C9]'}`} style={{ width: `${percent}%` }} data-testid="poll-bar" data-percent={percent} data-leading={top ? 'yes' : 'no'} />
              </span>
            </button>
          </li>;
        })}
      </ul>
      <div className="mt-2 flex items-end gap-2">
        <span className="min-w-0 flex-1 text-[12px] text-[#667781]" data-testid="poll-total">{poll.totalVoters === 1 ? '1 person voted' : `${poll.totalVoters} people voted`}</span>
        <span className="shrink-0">{meta}</span>
      </div>
      {!env.chatApp && !ended && <p className="mt-1 text-[12px] text-[#667781]">Open Echat Chat to vote.</p>}
      {error && <p role="alert" data-testid="poll-error" className="mt-1 text-[12px] text-[#C62828]">{error}</p>}
    </div>
    <button type="button" data-testid="poll-view-votes" onClick={() => setVotesOpen(true)} className="block min-h-11 w-full border-t border-black/10 text-center text-[15px] font-semibold text-[#0B5C3F] hover:bg-black/[0.03]">View votes</button>
    {votesOpen && <PollVotesSheet poll={poll} myId={env.myId} canEnd={canEnd} busyEnd={busyEnd} onEnd={() => void finish()} onClose={() => setVotesOpen(false)} />}
  </div>;
};

/** View votes: every option with its count and, when the poll is not anonymous, who chose it. */
const PollVotesSheet: React.FC<{ poll: ChatPoll; myId?: string; canEnd: boolean; busyEnd: boolean; onEnd: () => void; onClose: () => void }> = ({ poll, myId, canEnd, busyEnd, onEnd, onClose }) => {
  useBackButton(true, onClose);
  useEffect(() => { const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose(); }; document.addEventListener('keydown', onKey); return () => document.removeEventListener('keydown', onKey); }, [onClose]);
  const ordered = [...poll.options].sort((a, b) => b.votes - a.votes);
  return <div className="fixed inset-0 z-[125] flex items-end justify-center bg-black/40 sm:items-center" role="presentation" onClick={onClose}>
    <div role="dialog" aria-label="Poll votes" data-testid="poll-votes" onClick={event => event.stopPropagation()} className="flex max-h-[85dvh] w-full max-w-md flex-col rounded-t-xl bg-white sm:rounded-xl">
      <header className="flex items-start gap-2 border-b border-slate-200 px-4 py-3">
        <span className="min-w-0 flex-1"><span className="block text-[12px] font-semibold uppercase tracking-wide text-[#0B5C3F]">Poll results</span><span className="block break-words text-[16px] font-bold text-[#1A1A1A]" dir="auto">{poll.question}</span>
          <span className="block text-[12.5px] text-[#667781]">{poll.totalVoters === 1 ? '1 person voted' : `${poll.totalVoters} people voted`}{poll.multiple ? ' · People could pick more than one' : ''}{poll.status === 'ended' ? ' · Ended' : ''}</span></span>
        <button type="button" onClick={onClose} aria-label="Close" className="grid h-9 w-9 shrink-0 place-items-center rounded-full text-[#54656F] hover:bg-[#F0F2F5]"><X size={18} /></button>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto pb-[env(safe-area-inset-bottom)]">
        {poll.anonymous && <p className="mx-4 mt-3 rounded-md bg-[#F0F2F5] px-3 py-2 text-[13px] text-[#54656F]" data-testid="poll-votes-anonymous">This poll is anonymous: nobody can see who voted for what. Only the totals are shown.</p>}
        {ordered.map(option => {
          const voters = option.voters || [];
          return <section key={option.id} className="border-b border-[#F0F2F5] px-4 py-3" data-testid="poll-votes-option" data-option-id={option.id}>
            <div className="flex items-baseline gap-2"><span className="min-w-0 flex-1 break-words text-[15px] font-semibold text-[#1A1A1A]" dir="auto">{option.text}</span>
              <span className="shrink-0 text-[13px] text-[#54656F]">{option.votes} {option.votes === 1 ? 'vote' : 'votes'} · {pollPercent(option.votes, poll.totalVoters)}%</span></div>
            {!poll.anonymous && voters.length > 0 && <ul className="mt-2 space-y-2">
              {voters.map(id => <li key={id} className="flex items-center gap-3" data-testid="poll-votes-voter"><UserAvatar src={poll.people?.[id]?.avatar} name={poll.people?.[id]?.name || 'Voter'} size={34} /><span className="truncate text-[14.5px] text-[#1A1A1A]">{id === myId ? 'You' : poll.people?.[id]?.name || 'Echat user'}</span></li>)}
            </ul>}
            {!poll.anonymous && !voters.length && <p className="mt-1 text-[13px] text-[#8A8D91]">No votes yet</p>}
          </section>;
        })}
        {canEnd && <div className="px-4 py-3"><button type="button" data-testid="poll-end" disabled={busyEnd} onClick={onEnd} className="flex min-h-11 w-full items-center justify-center gap-2 rounded-full border border-[#C62828] text-[15px] font-semibold text-[#C62828] disabled:opacity-60">{busyEnd && <Loader2 size={16} className="animate-spin" />}End poll</button></div>}
      </div>
    </div>
  </div>;
};

/**
 * A shared contact. Echat account: Message (opens the chat), Call (an Echat voice call), Save contact.
 * Phone contact: Invite to Echat (no pretend chat), Call (the phone's dialler), Save contact (.vcf).
 */
export const ContactCard: React.FC<{ contact: ChatContact; isMine: boolean; meta: React.ReactNode; quote?: React.ReactNode; bubbleClass: string }> = ({ contact, meta, quote, bubbleClass }) => {
  const env = useContext(ChatCardsContext);
  const { startCall } = useSocket();
  const [note, setNote] = useState('');
  useEffect(() => { if (!note) return; const timer = window.setTimeout(() => setNote(''), 4000); return () => window.clearTimeout(timer); }, [note]);
  const onEchat = contact.kind === 'echat' && Boolean(contact.userId) && !contact.gone;
  const isMe = onEchat && contact.userId === env.myId;
  const phone = contact.phones?.[0];
  const save = async () => {
    const result = await saveContactCard(contact).catch(() => 'failed' as const);
    setNote(result === 'downloaded' ? 'Contact file downloaded. Open it to add it to your contacts.' : result === 'failed' ? 'Could not save this contact.' : '');
  };
  const invite = async () => {
    const result = await inviteToEchat(contact.name);
    setNote(result === 'copied' ? 'Invitation copied. Paste it in SMS or WhatsApp.' : result === 'failed' ? 'Could not share the invitation.' : '');
  };
  const action = 'flex min-h-10 flex-1 items-center justify-center gap-1.5 text-[13.5px] font-semibold text-[#0B5C3F] hover:bg-black/[0.03] disabled:opacity-50';
  return <div className={`${bubbleClass} w-[264px] max-w-full overflow-hidden p-0`} data-testid="contact-card" data-kind={contact.kind}>
    {quote && <div className="px-2 pt-2">{quote}</div>}
    <div className="flex items-center gap-3 px-3 pb-2 pt-3">
      <UserAvatar src={contact.avatar} name={contact.name} size={46} />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[15px] font-semibold text-[#1A1A1A]" data-testid="contact-name">{contact.name}</span>
        {(contact.phones || []).map(number => <span key={number} className="block truncate text-[13px] text-[#54656F]" data-testid="contact-phone">{number}</span>)}
        <span className="block text-[12px] text-[#667781]">{contact.gone ? 'This Echat account is no longer available' : onEchat ? 'On Echat' : 'Not on Echat yet'}</span>
      </span>
    </div>
    {note && <p role="status" className="px-3 pb-2 text-[12px] text-[#0B5C3F]" data-testid="contact-note">{note}</p>}
    {env.chatApp && <div className="flex border-t border-black/10">
      {onEchat && !isMe && <button type="button" data-testid="contact-message" className={action} onClick={() => window.dispatchEvent(new CustomEvent(OPEN_CHAT_EVENT, { detail: { userId: contact.userId } }))}><MessageCircle size={16} />Message</button>}
      {!onEchat && !contact.gone && <button type="button" data-testid="contact-invite" className={action} onClick={() => void invite()}><UserPlus size={16} />Invite</button>}
      {onEchat && !isMe && <button type="button" data-testid="contact-call" className={action} onClick={() => void startCall(contact.userId!, contact.name, contact.avatar || '', 'audio')}><Phone size={16} />Call</button>}
      {!onEchat && phone && <a data-testid="contact-call" href={`tel:${phone.replace(/[^\d+]/g, '')}`} className={action}><Phone size={16} />Call</a>}
      <button type="button" data-testid="contact-save" className={action} onClick={() => void save()}><Download size={16} />Save</button>
    </div>}
    <span className="block px-2 pb-1.5 text-right">{meta}</span>
  </div>;
};
