import React, { useEffect, useState } from 'react';
import { CheckCircle2, ImagePlus, X } from 'lucide-react';
import { api } from '../../services/api';
import { compressImage } from '../../utils/image';
import { buyTickets, formatLeones, MAX_TICKETS_PER_ORDER, ticketsRemaining, type EchatEvent, type EventTicket } from '../../services/eventTickets';
import { TicketQr } from './TicketQr';
import { navigateTo, formatEventDate } from '../../utils/eventsNav';
import { friendlyError } from '../../services/friendlyError';

const PAYMENT_NUMBER = String(import.meta.env.VITE_ECHAT_PAYMENT_NUMBER || '').trim();

interface BuyTicketModalProps {
  event: EchatEvent;
  buyer: { id: string; name: string };
  onClose: () => void;
}

export const BuyTicketModal: React.FC<BuyTicketModalProps> = ({ event, buyer, onClose }) => {
  const remaining = ticketsRemaining(event);
  const maxQty = Math.max(1, Math.min(MAX_TICKETS_PER_ORDER, remaining));
  const isFree = event.price <= 0;
  const [qty, setQty] = useState(1);
  const [transactionId, setTransactionId] = useState('');
  const [proofFile, setProofFile] = useState<File | null>(null);
  const [proofPreview, setProofPreview] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [ticket, setTicket] = useState<EventTicket | null>(null);

  useEffect(() => { if (qty > maxQty) setQty(maxQty); }, [maxQty, qty]);
  useEffect(() => {
    if (!proofFile) { setProofPreview(''); return; }
    const url = URL.createObjectURL(proofFile);
    setProofPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [proofFile]);

  const pickProof = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const picked = e.target.files?.[0];
    e.target.value = '';
    if (!picked) return;
    if (!picked.type.startsWith('image/')) { setError('Proof must be a screenshot image (JPG, PNG or WEBP).'); return; }
    setError('');
    const compressed = await compressImage(picked, 1400, 0.8);
    if (compressed.size > 2 * 1024 * 1024) { setError('Screenshot is too large. Please choose one under 2 MB.'); return; }
    setProofFile(compressed);
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    if (qty < 1 || qty > maxQty) { setError(`Choose between 1 and ${maxQty} tickets.`); return; }
    if (!isFree) {
      if (transactionId.trim().length < 4) { setError('Enter the transaction ID from your Orange Money / Africell Money SMS.'); return; }
      if (!proofFile) { setError('Upload a screenshot of your payment as proof.'); return; }
    }
    setBusy(true);
    try {
      const proofUrl = !isFree && proofFile ? await api.uploadFile(proofFile) : '';
      setTicket(await buyTickets(event.id, buyer, { qty, transactionId, proofUrl }));
    } catch (err) {
      const message = friendlyError(err, 'Could not get your ticket.');
      setError(/permission|insufficient/i.test(message) ? 'Could not save your ticket. Please sign in again and retry.' : message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[70] flex items-end justify-center bg-black/50 sm:items-center sm:p-4" role="dialog" aria-modal="true" aria-label={`Tickets for ${event.title}`}>
      <div className="ec-human max-h-[92vh] w-full max-w-md overflow-y-auto rounded-t-lg bg-white p-5 sm:rounded-lg">
        <div className="mb-3 flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="flex items-center gap-2 text-lg font-bold text-[#1A1A1A]">{ticket ? 'Your ticket' : isFree ? 'Get free ticket' : 'Buy ticket'}</h2>
            <p className="truncate text-sm text-[#65676B]">{event.title} · {formatEventDate(event.dateTime)}</p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="grid h-10 w-10 shrink-0 place-items-center rounded-full hover:bg-slate-100"><X size={20} /></button>
        </div>

        {ticket ? (
          <div className="space-y-3 text-center">
            <CheckCircle2 size={40} className="mx-auto text-[#0B5C3F]" />
            <p className="font-bold text-[#1A1A1A]">{ticket.status === 'Confirmed' ? 'Your ticket is confirmed.' : 'Ticket reserved. Waiting for the organiser to confirm your payment.'}</p>
            <TicketQr ticket={ticket} size={180} className="mx-auto border border-[#DADDE1] p-2" />
            <p className="font-mono text-lg font-bold tracking-wider text-[#1A1A1A]">{ticket.ticketId}</p>
            <p className="text-sm text-slate-600">{ticket.qty} × {formatLeones(ticket.unitPrice)} = <strong>{formatLeones(ticket.totalPrice)}</strong></p>
            <span className={`inline-block rounded-full px-3 py-1 text-xs font-bold ${ticket.status === 'Confirmed' ? 'bg-[#E7F1EC] text-[#0B5C3F]' : 'bg-amber-100 text-amber-800'}`}>{ticket.status}</span>
            <button type="button" onClick={() => { onClose(); navigateTo('/my-tickets'); }} className="min-h-12 w-full rounded-md bg-[#0B5C3F] font-bold text-white">View my tickets</button>
          </div>
        ) : (
          <form onSubmit={submit} className="space-y-4" noValidate>
            <div>
              <label htmlFor="ticket-qty" className="mb-1 block text-sm font-semibold text-[#1A1A1A]">Quantity</label>
              <div className="flex items-center gap-2">
                {Array.from({ length: maxQty }, (_, index) => index + 1).map(value => (
                  <button key={value} type="button" onClick={() => setQty(value)} aria-pressed={qty === value} className={`h-11 w-11 rounded-md text-sm font-bold ${qty === value ? 'bg-[#0B5C3F] text-white' : 'bg-slate-100 text-slate-700 hover:bg-slate-200'}`}>{value}</button>
                ))}
              </div>
              <p className="mt-1 text-xs text-[#65676B]">{remaining} ticket{remaining === 1 ? '' : 's'} left · max {MAX_TICKETS_PER_ORDER} per order</p>
            </div>

            <div className="flex items-center justify-between rounded-md bg-[#F0F2F5] px-4 py-3">
              <span className="text-sm text-slate-600">{qty} × {formatLeones(event.price)}</span>
              <span className="text-lg font-bold text-[#1A1A1A]">{isFree ? 'Free' : formatLeones(event.price * qty)}</span>
            </div>

            {!isFree && (
              <>
                <div className="rounded-md border border-[#DADDE1] bg-[#F0F2F5] p-3 text-sm text-[#1A1A1A]">
                  <p className="font-bold">Pay with Orange Money or Africell Money</p>
                  <p className="mt-1">Send <strong>{formatLeones(event.price * qty)}</strong> to: <strong className="font-mono">{PAYMENT_NUMBER || 'Ask eChat for the number'}</strong></p>
                  <p className="mt-1 text-xs">Then enter the transaction ID from your SMS and upload a screenshot. Your ticket stays <strong>Pending</strong> until the organiser confirms payment.</p>
                </div>
                <div>
                  <label htmlFor="ticket-txn" className="mb-1 block text-sm font-semibold text-[#1A1A1A]">Transaction ID *</label>
                  <input id="ticket-txn" value={transactionId} onChange={e => setTransactionId(e.target.value)} maxLength={100} placeholder="e.g. PP240312.1534.A12345" className="w-full rounded-md border border-slate-300 px-3 py-3 text-sm focus:border-[#0B5C3F] focus:outline-none" />
                </div>
                <div>
                  <span className="mb-1 block text-sm font-semibold text-[#1A1A1A]">Payment proof *</span>
                  {proofPreview && <img src={proofPreview} alt="Payment proof preview" className="mb-2 max-h-48 w-full rounded-md border border-[#DADDE1] object-contain" />}
                  <label className="flex min-h-11 cursor-pointer items-center justify-center gap-2 rounded-md border-2 border-dashed border-slate-300 px-3 text-sm font-bold text-slate-700 hover:bg-slate-50">
                    <ImagePlus size={18} />{proofFile ? 'Change screenshot' : 'Upload screenshot'}
                    <input type="file" accept="image/*" className="hidden" onChange={e => void pickProof(e)} />
                  </label>
                </div>
              </>
            )}

            {error && <p role="alert" className="rounded-md bg-rose-50 p-3 text-sm text-rose-700">{error}</p>}
            <button type="submit" disabled={busy || remaining <= 0} className="min-h-12 w-full rounded-md bg-[#0B5C3F] font-bold text-white disabled:opacity-60">
              {busy ? 'Please wait…' : isFree ? `Get ${qty} free ticket${qty > 1 ? 's' : ''}` : 'Submit payment'}
            </button>
          </form>
        )}
      </div>
    </div>
  );
};
