import React from 'react';
import { CalendarDays, MapPin, Share2, Star, Ticket, Users } from 'lucide-react';
import { ListingImage } from '../ListingPhoto';
import { formatLeones, isPastEvent, ticketsRemaining, type EchatEvent } from '../../services/eventTickets';
import { formatEventDate } from '../../utils/eventsNav';

interface EventCardProps {
  event: EchatEvent;
  isGoing: boolean;
  goingBusy?: boolean;
  onOpen: () => void;
  onBuy: () => void;
  onToggleGoing: () => void;
  onShare: () => void;
}

export const EventCard: React.FC<EventCardProps> = ({ event, isGoing, goingBusy, onOpen, onBuy, onToggleGoing, onShare }) => {
  const past = isPastEvent(event);
  const remaining = ticketsRemaining(event);
  const date = new Date(event.dateTime);
  const validDate = Number.isFinite(date.getTime());
  const soldOut = !event.legacy && remaining <= 0;

  return (
    <article className={`ec-human overflow-hidden rounded-lg border border-[#DADDE1] bg-white transition ${past ? 'opacity-60 grayscale-[40%]' : ''}`}>
      <button type="button" onClick={onOpen} className="relative block h-40 w-full bg-slate-100 text-left sm:h-44" aria-label={`Open ${event.title}`}>
        <ListingImage src={event.coverUrl} name={event.title} className="h-full w-full" letterClassName="text-5xl" />
        {validDate && <div className="absolute left-3 top-3 rounded-md bg-white/95 px-2.5 py-1 text-center">
          <div className="text-[10px] font-bold uppercase leading-none text-[#E41E3F]">{date.toLocaleString(undefined, { month: 'short' })}</div>
          <div className="text-lg font-bold leading-tight text-[#1A1A1A]">{date.getDate()}</div>
        </div>}
        <span className={`absolute right-3 top-3 rounded-full px-2.5 py-1 text-xs font-bold ${event.price > 0 ? 'bg-white text-[#1A1A1A]' : 'bg-white text-[#0B5C3F]'}`}>{formatLeones(event.price)}</span>
        {past && <span className="absolute bottom-3 left-3 rounded-full bg-slate-900/80 px-2.5 py-1 text-xs font-bold text-white">Event ended</span>}
      </button>
      <div className="space-y-2 p-4">
        <button type="button" onClick={onOpen} className="block w-full text-left">
          <h3 className="line-clamp-2 text-base font-bold text-[#1A1A1A]">{event.title}</h3>
        </button>
        <p className="flex items-center gap-1.5 text-sm text-slate-600"><CalendarDays size={15} className="shrink-0 text-[#65676B]" />{formatEventDate(event.dateTime)}</p>
        <p className="flex items-center gap-1.5 text-sm text-slate-600"><MapPin size={15} className="shrink-0 text-[#65676B]" /><span className="truncate">{event.location}</span></p>
        <div className="flex flex-wrap items-center gap-3 text-xs font-semibold text-[#65676B]">
          <span className="flex items-center gap-1"><Users size={14} />{event.goingCount} going</span>
          {!event.legacy && <span className="flex items-center gap-1"><Ticket size={14} />{soldOut ? 'Sold out' : `${remaining} left`}</span>}
        </div>
        <div className="flex gap-2 pt-1">
          {event.legacy ? (
            <button type="button" onClick={onOpen} className="min-h-11 flex-1 rounded-md bg-[#0B5C3F] px-3 text-sm font-bold text-white hover:bg-[#094A33]">View details</button>
          ) : (
            <button type="button" onClick={onBuy} disabled={past || soldOut} className="min-h-11 flex-1 rounded-md bg-[#0B5C3F] px-3 text-sm font-bold text-white hover:bg-[#094A33] disabled:cursor-not-allowed disabled:bg-slate-300">
              {past ? 'Event ended' : soldOut ? 'Sold out' : event.price > 0 ? 'Buy ticket' : 'Get free ticket'}
            </button>
          )}
          <button type="button" onClick={onToggleGoing} disabled={goingBusy || past} aria-pressed={isGoing} className={`flex min-h-11 items-center gap-1.5 rounded-md px-3 text-sm font-bold transition disabled:opacity-60 ${isGoing ? 'bg-[#E7F1EC] text-[#0B5C3F]' : 'bg-slate-100 text-slate-700 hover:bg-slate-200'}`}>
            <Star size={16} className={isGoing ? 'fill-[#0B5C3F]' : ''} />{isGoing ? 'Going' : 'Interested'}
          </button>
          <button type="button" onClick={onShare} aria-label={`Share ${event.title}`} className="grid min-h-11 w-11 place-items-center rounded-md bg-slate-100 text-slate-700 hover:bg-slate-200"><Share2 size={17} /></button>
        </div>
      </div>
    </article>
  );
};
