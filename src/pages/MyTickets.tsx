import React, { useEffect, useState } from 'react';
import { CalendarDays, MapPin, Ticket, X } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { auth } from '../services/firebase';
import { formatLeones, isPastEvent, listenMyTickets, type EventTicket } from '../services/eventTickets';
import { TicketQr } from '../components/events/TicketQr';
import { formatEventDate, navigateTo } from '../utils/eventsNav';
import { friendlyError } from '../services/friendlyError';

const statusClass: Record<EventTicket['status'], string> = {
  Pending: 'bg-amber-100 text-amber-800',
  Confirmed: 'bg-[#E7F1EC] text-[#0B5C3F]',
  'Checked-in': 'bg-[#E4E6EB] text-[#1A1A1A]'
};

export const MyTickets: React.FC = () => {
  const { user } = useAuth();
  const uid = auth.currentUser?.uid || '';
  const [tickets, setTickets] = useState<EventTicket[] | null>(null);
  const [error, setError] = useState('');
  const [enlarged, setEnlarged] = useState<EventTicket | null>(null);

  useEffect(() => {
    if (!uid) { setTickets([]); return; }
    return listenMyTickets(uid, items => { setTickets(items); setError(''); }, err => { setError(friendlyError(err)); setTickets([]); });
  }, [uid]);

  if (!user) return <div className="ec-human mx-auto max-w-xl rounded-lg border border-[#DADDE1] bg-white p-8 text-center text-sm text-[#65676B]">Sign in to see your tickets.</div>;

  return (
    <div className="ec-human mx-auto max-w-3xl space-y-3 pb-16">
      <header className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[#DADDE1] bg-white p-4">
        <div>
          <h1 className="text-2xl font-bold text-[#1A1A1A]">My tickets</h1>
          <p className="text-[13px] text-[#65676B]">Show the QR code at the gate. Tap it to make it bigger.</p>
        </div>
        {Boolean(tickets?.length) && <button type="button" onClick={() => navigateTo('/events')} className="min-h-10 rounded-md bg-[#E4E6EB] hover:bg-[#D8DADF] px-4 text-sm font-semibold text-[#1A1A1A]">Find events</button>}
      </header>
      {error && <p role="alert" className="rounded-lg border border-[#DADDE1] bg-white p-3 text-sm text-[#1A1A1A]">Could not load your tickets. Check your connection and try again.</p>}
      {tickets === null ? <div className="py-10 text-center text-sm text-[#65676B]">Loading tickets…</div>
        : tickets.length === 0 ? (
          <div className="rounded-lg border border-[#DADDE1] bg-white px-6 py-10 text-center">
            <div className="mx-auto mb-3 h-14 w-14 rounded-full bg-[#E7F1EC] text-[#0B5C3F] flex items-center justify-center"><Ticket size={26} /></div>
            <p className="font-semibold text-[#1A1A1A]">No tickets yet</p>
            <p className="text-sm text-[#65676B] mt-1">When you buy or get a free ticket, it shows here with its QR code.</p>
            <button type="button" onClick={() => navigateTo('/events')} className="mt-4 min-h-10 rounded-md bg-[#0B5C3F] hover:bg-[#094A33] px-4 text-sm font-semibold text-white">See events</button>
          </div>
        ) : (
          <ul className="space-y-2">
            {tickets.map(ticket => (
              <li key={ticket.ticketId} className={`flex gap-3 sm:gap-4 rounded-lg border border-[#DADDE1] bg-white p-3 sm:p-4 ${isPastEvent({ dateTime: ticket.eventDate }) ? 'opacity-70' : ''}`}>
                <button type="button" onClick={() => setEnlarged(ticket)} aria-label={`Show QR code for ${ticket.ticketId} full size`} className="shrink-0">
                  <TicketQr ticket={ticket} size={104} className="border border-[#DADDE1] p-1" />
                </button>
                <div className="min-w-0 flex-1 space-y-1">
                  <button type="button" onClick={() => navigateTo(`/events/${ticket.eventId}`)} className="block text-left text-[15px] font-semibold leading-snug text-[#1A1A1A] hover:underline">{ticket.eventTitle}</button>
                  <p className="flex items-center gap-1.5 text-[13px] text-[#65676B]"><CalendarDays size={14} />{formatEventDate(ticket.eventDate)}</p>
                  {ticket.eventLocation && <p className="flex items-center gap-1.5 text-[13px] text-[#65676B]"><MapPin size={14} /><span className="truncate">{ticket.eventLocation}</span></p>}
                  <p className="font-mono text-sm font-semibold tracking-wider text-[#1A1A1A]">{ticket.ticketId}</p>
                  <div className="flex flex-wrap items-center gap-2 text-xs text-[#65676B]">
                    <span className={`rounded-full px-2.5 py-0.5 font-semibold ${statusClass[ticket.status]}`}>{ticket.status}</span>
                    <span>{ticket.qty} ticket{ticket.qty === 1 ? '' : 's'} · {formatLeones(ticket.totalPrice)}</span>
                  </div>
                  {ticket.status === 'Pending' && <p className="text-xs text-amber-700">Waiting for the organiser to confirm your payment.</p>}
                </div>
              </li>
            ))}
          </ul>
        )}

      {enlarged && (
        <div role="dialog" aria-modal="true" aria-label="Ticket QR code" className="fixed inset-0 z-[70] grid place-items-center bg-black/70 p-4" onClick={() => setEnlarged(null)}>
          <div className="w-full max-w-xs rounded-lg bg-white p-5 text-center" onClick={e => e.stopPropagation()}>
            <div className="mb-2 flex justify-end"><button type="button" onClick={() => setEnlarged(null)} aria-label="Close" className="grid h-9 w-9 place-items-center rounded-full bg-[#E4E6EB] hover:bg-[#D8DADF]"><X size={18} /></button></div>
            <TicketQr ticket={enlarged} size={240} className="mx-auto" />
            <p className="mt-3 font-mono text-lg font-bold tracking-wider text-[#1A1A1A]">{enlarged.ticketId}</p>
            <p className="text-sm text-[#65676B]">{enlarged.eventTitle} · Admit {enlarged.qty}</p>
            <span className={`mt-2 inline-block rounded-full px-3 py-1 text-xs font-semibold ${statusClass[enlarged.status]}`}>{enlarged.status}</span>
          </div>
        </div>
      )}
    </div>
  );
};
