/**
 * Echat Chat: an event inside a chat (private or group), like WhatsApp events, in Echat green.
 * Card: date tile, name, time, place or meeting link, who made it, a short description, the answers
 * (Going / Interested / Can't go) and View details. Answers show the moment they are tapped; the server's
 * answer then replaces them, and a failed save goes back with a short note.
 */
import React, { Suspense, lazy, useContext, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { CalendarDays, Check, Clock, Link2, MapPin, Star, X } from 'lucide-react';
import { ChatCardsContext } from './ChatCardBubbles';
import { friendlyError } from '../../services/friendlyError';
import { RSVP_LABEL, eventStatusNow, rsvpEvent, withMyRsvp, type ChatEvent, type Rsvp } from '../../services/chatCards';
import { assetUrl } from '../../services/apiBase';
import { deleteQueued, retryMessage, useOutbox } from '../../services/outbox';

const EventDetails = lazy(() => import('./ChatEventSheets').then(module => ({ default: module.EventDetails })));

export const eventDay = (time: number) => new Date(time).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
export const eventTime = (time: number) => new Date(time).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
export function eventWhen(event: Pick<ChatEvent, 'startAt' | 'endAt'>): string {
  const sameDay = event.endAt && new Date(event.endAt).toDateString() === new Date(event.startAt).toDateString();
  if (!event.endAt) return `${eventDay(event.startAt)} · ${eventTime(event.startAt)}`;
  return sameDay ? `${eventDay(event.startAt)} · ${eventTime(event.startAt)} – ${eventTime(event.endAt)}` : `${eventDay(event.startAt)}, ${eventTime(event.startAt)} – ${eventDay(event.endAt)}, ${eventTime(event.endAt)}`;
}
export const RSVP_ICON: Record<Rsvp, React.ReactNode> = { going: <Check size={15} strokeWidth={3} />, maybe: <Star size={14} />, no: <X size={15} strokeWidth={3} /> };

/** The event as shown: newest confirmed version from the server, with my answer on top while it saves. */
export function useEventState(messageId: string, fromChat: ChatEvent) {
  const env = useContext(ChatCardsContext);
  const [confirmed, setConfirmed] = useState<ChatEvent>(fromChat);
  useEffect(() => { setConfirmed(current => (fromChat.rev >= current.rev || current.id !== fromChat.id ? fromChat : current)); }, [fromChat]);
  const [desired, setDesired] = useState<Rsvp | null | undefined>(undefined);
  const inFlight = useRef(false);
  const queued = useRef<Rsvp | null | undefined>(undefined);
  const [error, setError] = useState('');
  useEffect(() => { if (!error) return; const timer = window.setTimeout(() => setError(''), 4000); return () => window.clearTimeout(timer); }, [error]);
  const me = env.myId ? { id: env.myId, name: env.myName || 'You', avatar: env.myAvatar } : undefined;
  const event = desired !== undefined ? withMyRsvp(confirmed, desired, me) : confirmed;
  const send = (next: Rsvp | null) => {
    inFlight.current = true;
    void rsvpEvent(messageId, next).then(result => {
      if (queued.current !== undefined) { const again = queued.current; queued.current = undefined; send(again); return; }
      inFlight.current = false;
      setConfirmed(current => (result.event.rev >= current.rev ? result.event : current));
      setDesired(undefined);
    }).catch(err => {
      inFlight.current = false; queued.current = undefined;
      setDesired(undefined);
      setError(friendlyError(err, 'Your answer was not saved. Please try again.'));
    });
  };
  /** Tap an answer; tapping my current answer again takes it back. */
  const choose = (answer: Rsvp) => {
    const next = event.mine === answer ? null : answer;
    setError('');
    setDesired(next);
    if (inFlight.current) queued.current = next; else send(next);
  };
  return { event, choose, error, setError, setConfirmed: (value: ChatEvent) => { setConfirmed(value); setDesired(undefined); } };
}

export const RsvpButtons: React.FC<{ event: ChatEvent; disabled: boolean; onChoose: (answer: Rsvp) => void; large?: boolean }> = ({ event, disabled, onChoose, large }) => (
  <div className="grid grid-cols-3 gap-1.5" role="group" aria-label="Your answer">
    {(['going', 'maybe', 'no'] as const).map(answer => {
      const on = event.mine === answer;
      return <button key={answer} type="button" disabled={disabled} onClick={() => onChoose(answer)} aria-pressed={on} data-testid={`rsvp-${answer}`} data-chosen={on ? 'yes' : 'no'}
        className={`flex items-center justify-center gap-1 rounded-full border font-semibold transition-colors duration-100 disabled:cursor-default disabled:opacity-60 ${large ? 'min-h-11 text-[14.5px]' : 'min-h-9 text-[13px]'} ${on ? 'border-[#0B5C3F] bg-[#0B5C3F] text-white' : 'border-[#0B5C3F]/35 bg-white text-[#0B5C3F] hover:bg-[#E7F1EC]'}`}>
        {RSVP_ICON[answer]}{RSVP_LABEL[answer]}
      </button>;
    })}
  </div>
);

export const statusChip = (status: ChatEvent['status']) => status === 'cancelled'
  ? <span data-testid="event-status" data-status="cancelled" className="inline-block rounded bg-[#FDECEA] px-1.5 py-0.5 text-[11px] font-bold text-[#C62828]">Cancelled</span>
  : status === 'ongoing' ? <span data-testid="event-status" data-status="ongoing" className="inline-block rounded bg-[#E7F1EC] px-1.5 py-0.5 text-[11px] font-bold text-[#0B5C3F]">Happening now</span>
  : status === 'ended' ? <span data-testid="event-status" data-status="ended" className="inline-block rounded bg-black/[0.06] px-1.5 py-0.5 text-[11px] font-bold text-[#54656F]">Ended</span> : null;

/** My change to this event, waiting for the connection (or refused): a calm line on the card. */
const PendingEventChange: React.FC<{ messageId: string; myId?: string }> = ({ messageId, myId }) => {
  const change = useOutbox(myId).find(item => item.edit?.messageId === messageId);
  if (!change) return null;
  if (change.state === 'failed') return <p role="status" data-testid="event-change-waiting" data-state="failed" className="mt-1 text-[12px] text-[#C62828]">Your changes were not saved{change.error ? `: ${change.error}` : '.'} <button type="button" onClick={() => retryMessage(change.id)} className="font-semibold text-[#0B5C3F]">Retry</button> <button type="button" onClick={() => deleteQueued(change.id)} className="font-semibold text-[#65676B]">Discard</button></p>;
  return <p role="status" data-testid="event-change-waiting" data-state={change.state} className="mt-1 flex items-center gap-1 text-[12px] text-[#667781]"><Clock size={12} />{change.state === 'sending' ? 'Saving your changes…' : 'Your changes will be saved when you\'re back online'}</p>;
};

export const EventCard: React.FC<{ messageId: string; event: ChatEvent; isMine: boolean; meta: React.ReactNode; quote?: React.ReactNode; bubbleClass: string; sending?: boolean }> = ({ messageId, event: fromChat, meta, quote, bubbleClass, sending }) => {
  const env = useContext(ChatCardsContext);
  const state = useEventState(messageId, fromChat);
  const { event } = state;
  const [open, setOpen] = useState(false);
  // Time moves on: "Happening now" / "Ended" without waiting for the server.
  const [, setTick] = useState(0);
  useEffect(() => { const timer = window.setInterval(() => setTick(n => n + 1), 60_000); return () => window.clearInterval(timer); }, []);
  const status = eventStatusNow(event);
  const canAnswer = env.chatApp && !sending && (status === 'upcoming' || status === 'ongoing');
  const creator = event.creatorId === env.myId ? 'You' : event.people[event.creatorId]?.name || 'Someone';
  const start = new Date(event.startAt);
  const total = event.counts.going + event.counts.maybe;

  return <div className={`${bubbleClass} w-[300px] max-w-full overflow-hidden p-0`} data-testid="event-card" data-status={status}>
    {quote && <div className="px-3 pt-2">{quote}</div>}
    {event.imageUrl && <img src={assetUrl(event.imageUrl)} alt="" loading="lazy" className={`block max-h-40 w-full object-cover ${status === 'cancelled' ? 'grayscale' : ''}`} />}
    <button type="button" onClick={() => setOpen(true)} className="block w-full px-3 pb-1 pt-2.5 text-left" aria-label={`Open event ${event.title}`} data-testid="event-open">
      <span className="flex items-start gap-3">
        <span className={`flex w-12 shrink-0 flex-col items-center overflow-hidden rounded-lg border ${status === 'cancelled' ? 'border-[#C62828]/30' : 'border-[#0B5C3F]/30'} bg-white`} aria-hidden="true">
          <span className={`w-full py-0.5 text-center text-[10.5px] font-bold uppercase text-white ${status === 'cancelled' ? 'bg-[#C62828]' : 'bg-[#0B5C3F]'}`}>{start.toLocaleDateString(undefined, { month: 'short' })}</span>
          <span className="py-0.5 text-[19px] font-bold leading-6 text-[#1A1A1A]">{start.getDate()}</span>
        </span>
        <span className="min-w-0 flex-1">
          {statusChip(status)}
          <span className={`block break-words text-[15.5px] font-bold leading-[21px] text-[#1A1A1A] ${status === 'cancelled' ? 'line-through decoration-[#C62828]/60' : ''}`} dir="auto" data-testid="event-title">{event.title}</span>
          <span className="mt-0.5 flex items-start gap-1 text-[12.5px] text-[#54656F]" data-testid="event-when"><Clock size={13} className="mt-0.5 shrink-0" />{eventWhen(event)}</span>
          {event.location && <span className="mt-0.5 flex items-start gap-1 text-[12.5px] text-[#54656F]"><MapPin size={13} className="mt-0.5 shrink-0" /><span className="break-words" dir="auto">{event.location}</span></span>}
          {event.link && <span className="mt-0.5 flex items-start gap-1 text-[12.5px] text-[#0B5C3F]"><Link2 size={13} className="mt-0.5 shrink-0" /><span className="truncate">{event.link.replace(/^https?:\/\//, '')}</span></span>}
        </span>
      </span>
      {event.description && <span className="mt-2 line-clamp-3 block whitespace-pre-wrap break-words text-[13.5px] text-[#1A1A1A]" dir="auto">{event.description}</span>}
      <span className="mt-1.5 flex items-center gap-1 text-[12px] text-[#667781]"><CalendarDays size={13} />Created by {creator}{event.editedAt ? ' · Edited' : ''}</span>
    </button>
    <div className="px-3 pb-2">
      <p className="mb-2 text-[12.5px] text-[#54656F]" data-testid="event-counts">
        <strong className="text-[#1A1A1A]">{event.counts.going}</strong> going · <strong className="text-[#1A1A1A]">{event.counts.maybe}</strong> interested{event.counts.no ? <> · {event.counts.no} can't go</> : null}
      </p>
      {canAnswer && <RsvpButtons event={event} disabled={!canAnswer} onChoose={state.choose} />}
      {!env.chatApp && status !== 'cancelled' && status !== 'ended' && <p className="text-[12px] text-[#667781]">Open Echat Chat to answer.</p>}
      {state.error && <p role="alert" data-testid="event-error" className="mt-1 text-[12px] text-[#C62828]">{state.error}</p>}
      <PendingEventChange messageId={messageId} myId={env.myId} />
      <div className="mt-1.5 flex justify-end">{meta}</div>
    </div>
    <button type="button" data-testid="event-view-details" onClick={() => setOpen(true)} className="block min-h-11 w-full border-t border-black/10 text-center text-[15px] font-semibold text-[#0B5C3F] hover:bg-black/[0.03]">{total ? `View details · ${total} coming` : 'View details'}</button>
    {open && createPortal(<Suspense fallback={null}><EventDetails messageId={messageId} state={state} env={env} onClose={() => setOpen(false)} /></Suspense>, document.body)}
  </div>;
};
