import React, { useEffect, useState } from 'react';
import { AlertCircle, Clock3, CloudOff, Loader2, RotateCcw, Trash2, X } from 'lucide-react';
import { cardPreview, deleteQueued, retryAll, retryMessage, useOutbox, type OutboxItem } from '../../services/outbox';
import { useBackButton } from '../../hooks/useBackButton';

/** Online / offline as the phone reports it, live. */
export function useOnlineStatus(): boolean {
  const [online, setOnline] = useState(() => typeof navigator === 'undefined' || navigator.onLine !== false);
  useEffect(() => {
    const update = () => setOnline(navigator.onLine !== false);
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    return () => { window.removeEventListener('online', update); window.removeEventListener('offline', update); };
  }, []);
  return online;
}

/** What a queued message says, short (voice notes and photos are never shown as raw data). */
export const queuedPreview = (text: string) => /^\[(VOICE|AUDIO)\]/.test(text) ? 'Voice message' : /^\[IMAGE\]/.test(text) ? 'Photo' : text;
/** The same for a whole queued item (a card shows what it is: Location, Poll, Contact, Event). */
const itemPreview = (item: OutboxItem) => (item.card ? item.preview || cardPreview(item.card) : queuedPreview(item.text));

const STATE_LABEL: Record<OutboxItem['state'], string> = { pending: 'Pending', sending: 'Sending', failed: 'Failed' };
/** Pending / Sending / Failed; a waiting message says "Waiting for connection" while the phone is offline. */
export const QueueState: React.FC<{ item: OutboxItem }> = ({ item }) => {
  const online = useOnlineStatus();
  return (
    <span data-testid="queue-state" className={`inline-flex items-center gap-1 text-[12px] font-semibold ${item.state === 'failed' ? 'text-[#C62828]' : 'text-[#667781]'}`}>
      {item.state === 'sending' ? <Loader2 size={13} className="animate-spin" /> : item.state === 'failed' ? <AlertCircle size={13} /> : <Clock3 size={13} />}
      {item.state === 'pending' && !online ? 'Waiting for connection' : STATE_LABEL[item.state]}
    </span>
  );
};

/**
 * Top of the chat list (and above the message box): offline notice + View queue, or what the queue is doing.
 * Shows nothing when online with an empty queue.
 */
export const OfflineQueueBanner: React.FC<{ uid?: string; compact?: boolean }> = ({ uid, compact }) => {
  const online = useOnlineStatus();
  const queue = useOutbox(uid);
  const [open, setOpen] = useState(false);
  const failed = queue.filter(item => item.state === 'failed').length;
  if (online && !queue.length) return null;
  const viewButton = queue.length > 0 && (
    <button type="button" onClick={() => setOpen(true)} data-testid="view-queue" className="shrink-0 rounded-full bg-white px-3 py-1 text-[13px] font-semibold text-[#1A1A1A] ring-1 ring-black/10">View queue ({queue.length})</button>
  );
  return (
    <>
      {!online ? (
        <div role="status" data-testid="offline-banner" className={`flex items-center gap-3 bg-[#F0F2F5] px-3 text-[#3B4A54] ${compact ? 'py-2' : 'mx-2 my-2 rounded-lg py-2.5'}`}>
          <CloudOff size={20} className="shrink-0" />
          <p className="min-w-0 flex-1 text-[13px] leading-4"><span className="block font-semibold">You are offline.</span>Messages will send when you are back online.</p>
          {viewButton}
        </div>
      ) : (
        <div role="status" data-testid="queue-banner" className={`flex items-center gap-3 px-3 ${failed ? 'bg-[#FDECEC] text-[#8A1C1C]' : 'bg-[#E7F1EC] text-[#0B5C3F]'} ${compact ? 'py-2' : 'mx-2 my-2 rounded-lg py-2.5'}`}>
          {failed ? <AlertCircle size={18} className="shrink-0" /> : <Loader2 size={18} className="shrink-0 animate-spin" />}
          <p className="min-w-0 flex-1 text-[13px] font-semibold">{failed ? `${failed} message${failed === 1 ? '' : 's'} not sent` : `Sending ${queue.length} message${queue.length === 1 ? '' : 's'}…`}</p>
          {viewButton}
        </div>
      )}
      {open && <QueueSheet uid={uid} onClose={() => setOpen(false)} />}
    </>
  );
};

/** "View queue": every message waiting to be sent, with its state, Retry and Delete. */
export const QueueSheet: React.FC<{ uid?: string; onClose: () => void }> = ({ uid, onClose }) => {
  const queue = useOutbox(uid);
  const online = useOnlineStatus();
  useBackButton(true, onClose);
  const failed = queue.some(item => item.state === 'failed');
  return (
    <div className="fixed inset-0 z-[90] flex items-end justify-center bg-black/50 sm:items-center" onClick={onClose}>
      <section role="dialog" aria-modal="true" aria-label="Message queue" data-testid="queue-sheet" onClick={event => event.stopPropagation()} className="flex max-h-[80dvh] w-full max-w-md flex-col rounded-t-xl bg-white pb-[env(safe-area-inset-bottom)] sm:rounded-xl">
        <header className="flex items-center gap-2 border-b border-[#E4E6EB] px-4 py-3">
          <h2 className="flex-1 text-[17px] font-bold text-[#1A1A1A]">Message queue</h2>
          <button type="button" onClick={onClose} aria-label="Close" className="grid h-9 w-9 place-items-center rounded-full hover:bg-[#F0F2F5]"><X size={20} /></button>
        </header>
        <p className="px-4 pt-2 text-[13px] text-[#65676B]">{online ? 'Messages are sent in the order you wrote them.' : 'You are offline. These messages will send when you are back online, while Echat is open.'}</p>
        <ul className="min-h-0 flex-1 overflow-y-auto px-2 py-2">
          {queue.length === 0 && <li className="px-2 py-8 text-center text-[15px] text-[#65676B]">All messages sent.</li>}
          {queue.map(item => (
            <li key={item.id} data-testid="queue-item" className="flex items-start gap-3 rounded-lg px-2 py-2.5 hover:bg-[#F7F8FA]">
              <div className="min-w-0 flex-1">
                <p className="truncate text-[15px] font-semibold text-[#1A1A1A]">To {item.partnerName || 'Echat user'}</p>
                <p className="truncate text-[14px] text-[#4B4F56]">{itemPreview(item)}</p>
                <div className="mt-0.5 flex flex-wrap items-center gap-x-2"><QueueState item={item} />{item.error && <span className="text-[12px] text-[#C62828]">{item.error}</span>}{item.notSaved && <span className="text-[12px] text-[#65676B]">Keep Echat open until it sends.</span>}</div>
              </div>
              {item.state === 'failed' && <button type="button" onClick={() => retryMessage(item.id)} aria-label="Retry" className="grid h-9 w-9 shrink-0 place-items-center rounded-full text-[#0B5C3F] hover:bg-[#E7F1EC]"><RotateCcw size={18} /></button>}
              {item.state !== 'sending' && <button type="button" onClick={() => deleteQueued(item.id)} aria-label="Delete" className="grid h-9 w-9 shrink-0 place-items-center rounded-full text-[#65676B] hover:bg-[#F0F2F5]"><Trash2 size={18} /></button>}
            </li>
          ))}
        </ul>
        {failed && uid && <div className="border-t border-[#E4E6EB] p-3"><button type="button" onClick={() => retryAll(uid)} className="h-11 w-full rounded-lg bg-[#0B5C3F] text-[15px] font-semibold text-white">Retry all</button></div>}
      </section>
    </div>
  );
};

/** A queued message inside its chat: my bubble with Pending / Sending / Failed (Retry, Delete). */
export const QueuedBubble: React.FC<{ item: OutboxItem; className?: string }> = ({ item, className = '' }) => (
  <div data-testid="queued-bubble" className={`mt-0.5 flex flex-col items-end ${className}`}>
    <div className={`max-w-[85%] rounded-lg bg-[#D9FDD3] px-2 pb-1.5 pt-1.5 text-[14.5px] leading-[19px] text-[#111B21] shadow-[0_1px_0.5px_rgba(11,20,26,0.13)] ${item.state === 'failed' ? 'ring-1 ring-[#C62828]/40' : ''}`}>
      {item.replyTo && <p className="mb-1 truncate rounded border-l-4 border-[#0B5C3F] bg-black/5 px-2 py-1 text-[12.5px] text-[#4B4F56]">{item.replyTo.preview}</p>}
      <p className="whitespace-pre-wrap break-words">{itemPreview(item)}</p>
      <div className="mt-0.5 flex justify-end"><QueueState item={item} /></div>
    </div>
    {item.state === 'failed' && (
      <div className="mt-1 flex items-center gap-3 text-[12.5px]">
        {item.error && <span className="text-[#C62828]">{item.error}</span>}
        <button type="button" onClick={() => retryMessage(item.id)} className="font-semibold text-[#0B5C3F]">Retry</button>
        <button type="button" onClick={() => deleteQueued(item.id)} className="font-semibold text-[#65676B]">Delete</button>
      </div>
    )}
  </div>
);
