/**
 * Pieces shared by Contact info and Group info (Echat Chat): rows, the media summary, starred messages and
 * the honest security note.
 */
import { withRetry } from '../../../services/retry';
import React, { useEffect, useState } from 'react';
import { ChevronRight, Image as ImageIcon, Loader2, Lock, Play, Star, X } from 'lucide-react';
import { useBackButton } from '../../../hooks/useBackButton';
import { cachedSummary, loadMediaSummary, loadStarred, setStar, type MediaSummary, type StarredItem } from '../../../services/chatInfo';
import { thumbUrl, useLibraryUrl, type LibraryItem } from '../../../services/chatMedia';
import { durationLabel } from '../../../services/mediaSend';
import { friendlyError } from '../../../services/friendlyError';
import { messagePreview } from '../../../../server/messagePreview';
import type { CardChat } from '../../../services/chatCards';

export const infoRow = 'flex min-h-[56px] w-full items-center gap-4 px-4 py-2 text-left hover:bg-[#F7F8FA] disabled:cursor-default';
export const InfoSection: React.FC<{ title?: string; children: React.ReactNode; testId?: string }> = ({ title, children, testId }) => (
  <section className="mt-2 bg-white py-1" data-testid={testId}>
    {title && <p className="px-4 pt-2 text-[13px] font-semibold text-[#65676B]">{title}</p>}
    {children}
  </section>
);
export const InfoRow: React.FC<{ icon: React.ReactNode; label: string; note?: string; onClick?: () => void; testId?: string; danger?: boolean; right?: React.ReactNode }> = ({ icon, label, note, onClick, testId, danger, right }) => (
  <button type="button" onClick={onClick} data-testid={testId} className={infoRow}>
    <span className={danger ? 'text-[#C62828]' : 'text-[#54656F]'}>{icon}</span>
    <span className="min-w-0 flex-1">
      <span className={`block text-[15px] font-medium ${danger ? 'text-[#C62828]' : 'text-[#1A1A1A]'}`}>{label}</span>
      {note && <span className="block truncate text-[13px] text-[#667781]">{note}</span>}
    </span>
    {right}
  </button>
);

const SmallThumb: React.FC<{ item: LibraryItem }> = ({ item }) => {
  const inline = useLibraryUrl(item);
  const src = item.inline ? inline : thumbUrl(item, 160);
  return <span className="relative block h-[72px] w-[72px] shrink-0 overflow-hidden rounded-md bg-[#E9EDEF]">
    {src ? <img src={src} alt="" loading="lazy" className="h-full w-full object-cover" /> : <span className="grid h-full w-full place-items-center text-[#8696A0]"><ImageIcon size={20} /></span>}
    {item.kind === 'video' && <span className="absolute bottom-0.5 left-0.5 flex items-center gap-0.5 rounded bg-black/60 px-1 text-[10px] font-semibold text-white"><Play size={9} fill="currentColor" />{durationLabel(item.duration)}</span>}
  </span>;
};

/** "Media, links and docs" with counts and the newest photos; opens the library. Refreshes with the chat. */
export const MediaSummaryRow: React.FC<{ chat: CardChat; refreshKey?: string; onOpen: () => void }> = ({ chat, refreshKey, onOpen }) => {
  const [summary, setSummary] = useState<MediaSummary | null>(() => cachedSummary(chat));
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    setFailed(false);
    void loadMediaSummary(chat, controller.signal).then(setSummary).catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chat.kind, chat.id, refreshKey]);
  const more = summary?.capped ? '+' : '';
  const note = summary ? `${summary.counts.media}${more} media · ${summary.counts.links}${more} links · ${summary.counts.docs}${more} docs` : failed ? 'Tap to open' : 'Loading…';
  return <section className="mt-2 bg-white" data-testid="info-media">
    <button type="button" onClick={onOpen} data-testid="info-media-open" className="flex w-full items-center gap-3 px-4 pb-1 pt-3 text-left">
      <span className="min-w-0 flex-1"><span className="block text-[15px] font-medium text-[#1A1A1A]">Media, links and docs</span><span className="block text-[13px] text-[#667781]" data-testid="info-media-counts">{note}</span></span>
      <ChevronRight size={20} className="text-[#8696A0]" />
    </button>
    {summary && summary.recent.length > 0 && <button type="button" onClick={onOpen} aria-label="Open media" className="flex w-full gap-1.5 overflow-x-auto px-4 pb-3 pt-1">{summary.recent.map(item => <SmallThumb key={item.id} item={item} />)}</button>}
    {!summary?.recent.length && <div className="h-2" />}
  </section>;
};

/** My starred messages in this chat. Tap one to go to it; the star takes it off the list. */
export const StarredSheet: React.FC<{ chat: CardChat; myId?: string; onOpenMessage: (id: string) => void; onClose: () => void }> = ({ chat, myId, onOpenMessage, onClose }) => {
  useBackButton(true, onClose);
  const [items, setItems] = useState<StarredItem[] | null>(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setError('');
    void withRetry(() => loadStarred(chat, controller.signal), { feature: 'chat-starred', signal: controller.signal }).then(result => setItems(result.items)).catch(err => { if (!controller.signal.aborted) setError(friendlyError(err, 'Could not load starred messages.')); });
    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chat.kind, chat.id, attempt]);
  const unstar = async (id: string) => {
    const before = items;
    setItems(current => current?.filter(item => item.messageId !== id) || null);
    try { await setStar(chat, id, false); } catch (err) { setItems(before); setError(friendlyError(err, 'Could not save.')); }
  };
  return <div role="dialog" aria-modal="true" aria-label="Starred messages" data-testid="starred-sheet" className="fixed inset-0 z-[112] flex flex-col bg-white md:left-auto md:w-[440px] md:border-l md:border-slate-200">
    <header className="flex min-h-14 shrink-0 items-center gap-2 border-b border-slate-200 px-2 pt-[env(safe-area-inset-top)]">
      <button type="button" onClick={onClose} aria-label="Back" className="grid h-10 w-10 place-items-center rounded-full hover:bg-[#F0F2F5]"><X size={20} /></button>
      <h2 className="flex-1 text-[17px] font-bold text-[#1A1A1A]">Starred messages</h2>
    </header>
    <div className="min-h-0 flex-1 overflow-y-auto">
      {error && <p role="alert" className="m-4 rounded-md bg-red-50 p-3 text-sm text-red-700">{error} <button type="button" onClick={() => setAttempt(n => n + 1)} className="font-semibold underline">Retry</button></p>}
      {!items && !error && <p className="flex items-center justify-center gap-2 py-10 text-sm text-[#667781]"><Loader2 size={16} className="animate-spin" />Loading…</p>}
      {items && !items.length && <div className="px-8 py-16 text-center" data-testid="starred-empty"><Star size={36} className="mx-auto text-[#8696A0]" /><p className="mt-3 text-[15px] font-semibold text-[#1A1A1A]">No starred messages</p><p className="mt-1 text-[13.5px] text-[#667781]">Hold a message and tap Star to find it here quickly.</p></div>}
      {items?.map(item => {
        const message = item.message as { senderId: string; senderName?: string; createdAt: number };
        return <div key={item.messageId} className="flex items-start gap-2 border-b border-slate-100 px-3 py-2.5" data-testid="starred-item">
          <button type="button" onClick={() => onOpenMessage(item.messageId)} className="min-w-0 flex-1 text-left" data-testid="starred-open">
            <span className="flex items-baseline justify-between gap-2"><span className="truncate text-[13.5px] font-semibold text-[#0B5C3F]">{message.senderId === myId ? 'You' : message.senderName || 'Them'}</span><span className="shrink-0 text-[12px] text-[#667781]">{new Date(message.createdAt).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })}</span></span>
            <span className="mt-0.5 line-clamp-3 block whitespace-pre-wrap break-words text-[14.5px] text-[#1A1A1A]" dir="auto">{messagePreview(item.message)}</span>
          </button>
          <button type="button" onClick={() => void unstar(item.messageId)} aria-label="Unstar" data-testid="starred-unstar" className="grid h-9 w-9 shrink-0 place-items-center rounded-full text-[#F5B400] hover:bg-[#F0F2F5]"><Star size={18} fill="currentColor" /></button>
        </div>;
      })}
    </div>
  </div>;
};

/** What Echat really does today (no end-to-end encryption claim). */
export const SecurityNote: React.FC = () => {
  const [open, setOpen] = useState(false);
  return <section className="mt-2 bg-white" data-testid="info-security">
    <button type="button" onClick={() => setOpen(value => !value)} aria-expanded={open} className={infoRow}>
      <span className="text-[#54656F]"><Lock size={20} /></span>
      <span className="min-w-0 flex-1"><span className="block text-[15px] font-medium text-[#1A1A1A]">Security</span><span className="block text-[13px] text-[#667781]">Messages travel encrypted (HTTPS). Not end-to-end encrypted.</span></span>
    </button>
    {open && <div className="space-y-2 px-4 pb-4 text-[13.5px] leading-5 text-[#54656F]" data-testid="info-security-details">
      <p>Everything you send in Echat Chat travels between your phone and Echat's servers over an encrypted connection (HTTPS / TLS), so other people on your network can't read it.</p>
      <p>Echat Chat is <strong>not end-to-end encrypted</strong>: messages are stored on Echat's servers so they can reach all your devices, and only the people in the chat can open them through the app.</p>
      <p>Chats you lock (Security &amp; Privacy) and disappearing messages add more privacy on top.</p>
    </div>}
  </section>;
};
