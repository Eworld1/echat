/**
 * Echat Chat > ⋮ > Starred and Events: every starred message and every event from all my chats, each opening
 * its chat at the original message. Both read the server (only chats I can still see).
 */
import { withRetry } from '../../services/retry';
import React, { useEffect, useState } from 'react';
import { CalendarDays, Loader2, MapPin, Star, Users } from 'lucide-react';
import { useBackButton } from '../../hooks/useBackButton';
import { UserAvatar } from '../../components/UserAvatar';
import { friendlyError } from '../../services/friendlyError';
import { messagePreview } from '../../../server/messagePreview';
import { setStar } from '../../services/chatInfo';
import { eventStatusNow, rsvpEvent, type ChatEvent, type Rsvp } from '../../services/chatCards';
import { RsvpButtons, eventWhen, statusChip } from '../../components/chat/EventCard';
import { assetUrl } from '../../services/apiBase';
import { loadAllEvents, loadAllStarred, type AllEventItem, type AllStarredItem } from '../../services/statusPrivacy';
import { Screen } from './StatusPrivacy';

const chatOf = (key: string) => ({ kind: key.startsWith('group:') ? 'group' as const : 'dm' as const, id: key.slice(key.indexOf(':') + 1) });
const day = (time: number) => new Date(time).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });

/** A small photo / video picture for a starred message, when it has one. */
function thumbOf(message: AllStarredItem['message']): string {
  const m = message as { attachments?: { url: string; mimeType: string }[]; mediaUrl?: string; mediaType?: string };
  const photo = m.attachments?.find(item => item.mimeType.startsWith('image/'));
  if (photo) return assetUrl(photo.url);
  if (m.mediaUrl && m.mediaType === 'image' && !m.mediaUrl.startsWith('data:')) return assetUrl(m.mediaUrl);
  return '';
}

export const AllStarredScreen: React.FC<{ myId: string; onClose: () => void; onOpen: (chat: string, messageId: string) => void }> = ({ myId, onClose, onOpen }) => {
  useBackButton(true, onClose);
  const [items, setItems] = useState<AllStarredItem[] | null>(null);
  const [next, setNext] = useState(0);
  const [error, setError] = useState('');
  const [loadingMore, setLoadingMore] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setError('');
    withRetry(() => loadAllStarred(0, controller.signal), { feature: 'chat-starred', signal: controller.signal }).then(result => { setItems(result.items); setNext(result.next); })
      .catch(err => { if (!controller.signal.aborted) setError(friendlyError(err, 'Could not load starred messages.')); });
    return () => controller.abort();
  }, [attempt]);
  const more = async () => {
    if (!next || loadingMore) return;
    setLoadingMore(true);
    try { const from = next; const result = await withRetry(() => loadAllStarred(from), { feature: 'chat-starred', op: 'load-more' }); setItems(current => [...(current || []), ...result.items.filter(item => !current?.some(old => old.messageId === item.messageId))]); setNext(result.next); }
    catch (err) { setError(friendlyError(err, 'Could not load more.')); }
    finally { setLoadingMore(false); }
  };
  const unstar = async (item: AllStarredItem) => {
    const before = items;
    setItems(current => current?.filter(row => row.messageId !== item.messageId) || null);
    try { await setStar(chatOf(item.chat), item.messageId, false); }
    catch (err) { setItems(before); setError(friendlyError(err, 'Could not save.')); }
  };
  return (
    <Screen title="Starred messages" onBack={onClose} testId="all-starred">
      {error && <p role="alert" className="m-4 rounded-md bg-red-50 p-3 text-sm text-red-700">{error} <button type="button" onClick={() => setAttempt(n => n + 1)} className="font-semibold underline">Retry</button></p>}
      {!items && !error && <p className="flex items-center justify-center gap-2 py-10 text-sm text-[#65676B]"><Loader2 size={16} className="animate-spin" />Loading…</p>}
      {items && !items.length && <div className="px-8 py-16 text-center" data-testid="all-starred-empty"><Star size={36} className="mx-auto text-[#8A8D91]" /><p className="mt-3 text-[15px] font-semibold text-[#1A1A1A]">No starred messages</p><p className="mt-1 text-[13.5px] text-[#65676B]">Hold a message in any chat and tap Star to find it here.</p></div>}
      {items?.map(item => {
        const message = item.message as { senderId: string; senderName?: string; createdAt: number };
        const sender = message.senderId === myId ? 'You' : message.senderName || item.chatName;
        const thumb = thumbOf(item.message);
        const group = item.chat.startsWith('group:');
        return <div key={item.messageId} className="flex items-start gap-3 border-b border-[#F0F2F5] px-4 py-3" data-testid="all-starred-item">
          <button type="button" onClick={() => onOpen(item.chat, item.messageId)} className="flex min-w-0 flex-1 items-start gap-3 text-left" data-testid="all-starred-open">
            <UserAvatar src={item.chatAvatar} name={item.chatName} size={40} />
            <span className="min-w-0 flex-1">
              <span className="flex items-baseline justify-between gap-2">
                <span className="flex min-w-0 items-center gap-1 truncate text-[14px] font-bold text-[#1A1A1A]">{group && <Users size={13} className="shrink-0 text-[#65676B]" />}<span className="truncate" data-testid="all-starred-chat">{item.chatName}</span></span>
                <span className="shrink-0 text-[12px] text-[#65676B]">{day(message.createdAt)}</span>
              </span>
              <span className="block truncate text-[13px] font-semibold text-[#0B5C3F]">{sender}</span>
              <span className="mt-0.5 line-clamp-3 block whitespace-pre-wrap break-words text-[14.5px] text-[#1A1A1A]" dir="auto">{messagePreview(item.message)}</span>
            </span>
            {thumb && <img src={thumb} alt="" loading="lazy" className="h-14 w-14 shrink-0 rounded-md object-cover" />}
          </button>
          <button type="button" onClick={() => void unstar(item)} aria-label="Unstar" data-testid="all-starred-unstar" className="grid h-9 w-9 shrink-0 place-items-center rounded-full text-[#F5B400] hover:bg-[#F0F2F5]"><Star size={18} fill="currentColor" /></button>
        </div>;
      })}
      {next > 0 && <button type="button" onClick={() => void more()} disabled={loadingMore} className="mx-auto my-4 block rounded-full bg-[#F0F2F5] px-5 py-2 text-[14px] font-semibold text-[#0B5C3F] disabled:opacity-60">{loadingMore ? 'Loading…' : 'Show more'}</button>}
    </Screen>
  );
};

const EventRow: React.FC<{ item: AllEventItem; onOpen: () => void; onChange: (event: ChatEvent) => void }> = ({ item, onOpen, onChange }) => {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const event = item.event;
  const status = eventStatusNow(event);
  const answer = (choice: Rsvp) => {
    if (busy) return;
    setBusy(true); setError('');
    rsvpEvent(item.messageId, event.mine === choice ? null : choice).then(result => onChange(result.event))
      .catch(err => setError(friendlyError(err, 'Your answer was not saved. Please try again.')))
      .finally(() => setBusy(false));
  };
  return <div className="border-b border-[#F0F2F5] px-4 py-3" data-testid="all-events-item">
    <button type="button" onClick={onOpen} className="flex w-full items-start gap-3 text-left" data-testid="all-events-open">
      <span className="grid h-11 w-11 shrink-0 place-items-center rounded-lg bg-[#E7F3EE] text-[#0B5C3F]"><CalendarDays size={22} /></span>
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-2"><span className="truncate text-[15.5px] font-bold text-[#1A1A1A]" data-testid="all-events-title">{event.title}</span>{statusChip(status)}</span>
        <span className="block text-[13px] text-[#1A1A1A]">{eventWhen(event)}</span>
        {event.location && <span className="flex items-center gap-1 truncate text-[13px] text-[#65676B]"><MapPin size={13} />{event.location}</span>}
        <span className="block truncate text-[12.5px] text-[#65676B]">In {item.chatName} · {event.counts.going} going{event.counts.maybe ? ` · ${event.counts.maybe} interested` : ''}</span>
      </span>
    </button>
    {(status === 'upcoming' || status === 'ongoing') && <div className="mt-2 pl-14"><RsvpButtons event={event} disabled={busy} onChoose={answer} /></div>}
    {error && <p role="alert" className="mt-1 pl-14 text-[12.5px] font-semibold text-[#C62828]">{error}</p>}
  </div>;
};

export const AllEventsScreen: React.FC<{ onClose: () => void; onOpen: (chat: string, messageId: string) => void }> = ({ onClose, onOpen }) => {
  useBackButton(true, onClose);
  const [items, setItems] = useState<AllEventItem[] | null>(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setError('');
    withRetry(() => loadAllEvents(controller.signal), { feature: 'chat-events', signal: controller.signal }).then(result => setItems(result.items)).catch(err => { if (!controller.signal.aborted) setError(friendlyError(err, 'Could not load events.')); });
    return () => controller.abort();
  }, [attempt]);
  const upcoming = items?.filter(item => { const status = eventStatusNow(item.event); return status === 'upcoming' || status === 'ongoing'; }) || [];
  const past = items?.filter(item => !upcoming.includes(item)) || [];
  const update = (messageId: string, event: ChatEvent) => setItems(current => current?.map(row => (row.messageId === messageId ? { ...row, event } : row)) || null);
  return (
    <Screen title="Events" onBack={onClose} testId="all-events">
      {error && <p role="alert" className="m-4 rounded-md bg-red-50 p-3 text-sm text-red-700">{error} <button type="button" onClick={() => setAttempt(n => n + 1)} className="font-semibold underline">Retry</button></p>}
      {!items && !error && <p className="flex items-center justify-center gap-2 py-10 text-sm text-[#65676B]"><Loader2 size={16} className="animate-spin" />Loading…</p>}
      {items && !items.length && <div className="px-8 py-16 text-center" data-testid="all-events-empty"><CalendarDays size={36} className="mx-auto text-[#8A8D91]" /><p className="mt-3 text-[15px] font-semibold text-[#1A1A1A]">No events yet</p><p className="mt-1 text-[13.5px] text-[#65676B]">Events from your chats and groups show here. To make one, open a chat, tap + and choose Event.</p></div>}
      {upcoming.length > 0 && <p className="px-4 pb-1 pt-3 text-[13px] font-bold text-[#0B5C3F]">Coming up</p>}
      {upcoming.map(item => <EventRow key={item.messageId} item={item} onOpen={() => onOpen(item.chat, item.messageId)} onChange={event => update(item.messageId, event)} />)}
      {past.length > 0 && <p className="px-4 pb-1 pt-3 text-[13px] font-bold text-[#65676B]">Past and cancelled</p>}
      {past.map(item => <EventRow key={item.messageId} item={item} onOpen={() => onOpen(item.chat, item.messageId)} onChange={event => update(item.messageId, event)} />)}
    </Screen>
  );
};

