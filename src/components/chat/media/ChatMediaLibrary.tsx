/**
 * Echat Chat: "Media, links and docs" of one chat.
 * Read from the chat's own messages by the server (members only), newest first in pages of 60,
 * with Newest / Oldest order, a full-screen viewer, link titles, and document Open / Download.
 */
import { withRetry } from '../../../services/retry';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowLeft, Download, ExternalLink, FileArchive, FileAudio, FileSpreadsheet, FileText, Image as ImageIcon, Link2, Loader2, Play, Presentation, X } from 'lucide-react';
import { useBackButton } from '../../../hooks/useBackButton';
import { ChatMediaViewer, downloadChatAttachment, type ChatMediaItem } from '../../ChatMediaViewer';
import { canPreviewDoc, docLabel, inlineMediaUrl, linkInfo, loadLibraryPage, thumbUrl, useLibraryUrl, type LibraryItem, type LibraryType, type LinkInfo } from '../../../services/chatMedia';
import { durationLabel, sizeLabel } from '../../../services/mediaSend';
import { assetUrl } from '../../../services/apiBase';
import { friendlyError } from '../../../services/friendlyError';
import { savedMessage } from '../../../utils/saveMedia';
import type { CardChat } from '../../../services/chatCards';

const TABS: { key: LibraryType; label: string }[] = [{ key: 'media', label: 'Media' }, { key: 'links', label: 'Links' }, { key: 'docs', label: 'Docs' }];
const MAX_PAGES_FOR_OLDEST = 40;
const monthLabel = (time: number) => {
  const date = new Date(time), now = new Date();
  if (date.getFullYear() === now.getFullYear() && date.getMonth() === now.getMonth()) return 'This month';
  return date.toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
};
const shortDate = (time: number) => new Date(time).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });

const Thumb: React.FC<{ item: LibraryItem; onOpen: () => void }> = ({ item, onOpen }) => {
  const inline = useLibraryUrl(item);
  const [failed, setFailed] = useState(false);
  const small = item.inline ? inline : thumbUrl(item);
  return <button type="button" onClick={onOpen} data-testid="library-thumb" data-kind={item.kind} aria-label={`Open ${item.kind === 'video' ? 'video' : 'photo'} from ${item.senderName}, ${shortDate(item.createdAt)}`}
    className="relative aspect-square w-full overflow-hidden bg-[#E9EDEF]">
    {small && !failed ? <img src={small} alt="" loading="lazy" onError={() => setFailed(true)} className="h-full w-full object-cover" />
      : item.kind === 'video' && !item.inline ? <video src={assetUrl(item.url)} muted preload="metadata" className="h-full w-full object-cover" />
      : <span className="grid h-full w-full place-items-center text-[#667781]">{item.inline && !inline ? <Loader2 size={18} className="animate-spin" /> : <ImageIcon size={22} />}</span>}
    {item.kind === 'video' && <span className="absolute bottom-1 left-1 flex items-center gap-1 rounded bg-black/60 px-1.5 py-0.5 text-[11px] font-semibold text-white"><Play size={11} fill="currentColor" />{durationLabel(item.duration)}</span>}
  </button>;
};

const LinkRow: React.FC<{ item: LibraryItem }> = ({ item }) => {
  const [info, setInfo] = useState<LinkInfo>({});
  useEffect(() => { let alive = true; void linkInfo(item.url).then(value => { if (alive) setInfo(value); }); return () => { alive = false; }; }, [item.url]);
  return <a href={item.url} target="_blank" rel="noopener noreferrer nofollow" data-testid="library-link" className="flex items-center gap-3 px-4 py-3 hover:bg-[#F7F8FA]">
    <span className="grid h-14 w-14 shrink-0 place-items-center overflow-hidden rounded-md bg-[#E7F1EC] text-[#0B5C3F]">{info.image ? <img src={info.image} alt="" loading="lazy" className="h-full w-full object-cover" /> : <Link2 size={22} />}</span>
    <span className="min-w-0 flex-1">
      <span className="block truncate text-[14.5px] font-semibold text-[#1A1A1A]">{info.title || item.caption || item.domain}</span>
      <span className="block truncate text-[12.5px] text-[#0B5C3F]">{item.domain}</span>
      <span className="block truncate text-[12px] text-[#667781]">{item.senderName} · {shortDate(item.createdAt)}</span>
    </span>
    <ExternalLink size={17} className="shrink-0 text-[#667781]" />
  </a>;
};

const docIcon = (item: LibraryItem) => {
  const label = docLabel(item);
  if (label === 'Excel') return <FileSpreadsheet size={22} />;
  if (label === 'PowerPoint') return <Presentation size={22} />;
  if (label === 'ZIP') return <FileArchive size={22} />;
  if (label === 'Audio') return <FileAudio size={22} />;
  return <FileText size={22} />;
};

/** A plain-text document shown inside Echat (first 200 KB). */
const TextPreview: React.FC<{ item: LibraryItem; onClose: () => void }> = ({ item, onClose }) => {
  useBackButton(true, onClose);
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let alive = true;
    void fetch(assetUrl(item.url)).then(async res => {
      if (!res.ok) throw new Error('This document could not be opened.');
      const blob = await res.blob();
      const value = await blob.slice(0, 200 * 1024).text();
      if (alive) setText(value + (blob.size > 200 * 1024 ? '\n\n… (open the downloaded file to read the rest)' : ''));
    }).catch(err => { if (alive) setError(friendlyError(err, 'This document could not be opened.')); });
    return () => { alive = false; };
  }, [item.url]);
  return <div role="dialog" aria-modal="true" aria-label={item.name} data-testid="doc-preview" className="fixed inset-0 z-[135] flex flex-col bg-white">
    <div className="flex min-h-14 items-center gap-2 border-b border-slate-200 px-2"><button type="button" onClick={onClose} aria-label="Close document" className="grid h-10 w-10 place-items-center rounded-full hover:bg-[#F0F2F5]"><X size={20} /></button><span className="truncate font-semibold">{item.name}</span></div>
    <div className="min-h-0 flex-1 overflow-auto p-4">{error ? <p className="text-sm text-red-600">{error}</p> : text === null ? <p className="text-sm text-[#667781]">Opening…</p> : <pre className="whitespace-pre-wrap break-words font-mono text-[13px] text-[#1A1A1A]">{text}</pre>}</div>
  </div>;
};

export const ChatMediaLibrary: React.FC<{
  chat: CardChat;
  title: string;
  /** Changes when a new message arrives in the chat: the first page loads again. */
  refreshKey?: string;
  onClose: () => void;
}> = ({ chat, title, refreshKey, onClose }) => {
  useBackButton(true, onClose);
  const [tab, setTab] = useState<LibraryType>('media');
  const [order, setOrder] = useState<'newest' | 'oldest'>('newest');
  const [items, setItems] = useState<LibraryItem[]>([]);
  const [next, setNext] = useState<number | null>(null);
  // Starts as loading: no "No photos yet" flash before the first answer.
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [viewer, setViewer] = useState<{ items: ChatMediaItem[]; index: number } | null>(null);
  const [textDoc, setTextDoc] = useState<LibraryItem | null>(null);
  const requestRef = useRef(0);
  const sentinelRef = useRef<HTMLDivElement>(null);

  const load = useCallback(async (reset: boolean) => {
    const ticket = ++requestRef.current;
    setLoading(true); setError('');
    try {
      if (order === 'oldest') {
        // Oldest first needs the whole list: load every page (a very long chat stops after 40 pages).
        let all: LibraryItem[] = [], cursor: number | null = null, pages = 0;
        do { const from = cursor; const page = await withRetry(() => loadLibraryPage(chat, tab, from), { feature: 'chat-media-library' }); all = [...all, ...page.items]; cursor = page.nextBefore; pages += 1; } while (cursor && pages < MAX_PAGES_FOR_OLDEST);
        if (ticket === requestRef.current) { setItems(all.reverse()); setNext(null); }
      } else {
        const page = await withRetry(() => loadLibraryPage(chat, tab, reset ? null : next), { feature: 'chat-media-library' });
        if (ticket !== requestRef.current) return;
        setItems(current => {
          if (!reset) return [...current, ...page.items.filter(item => !current.some(old => old.id === item.id))];
          return page.items;
        });
        setNext(page.nextBefore);
      }
    } catch (err) { if (ticket === requestRef.current) setError(friendlyError(err, 'Could not load this chat\'s media. Please try again.')); }
    finally { if (ticket === requestRef.current) setLoading(false); }
  }, [chat, tab, order, next]);

  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { setItems([]); setNext(null); void load(true); }, [tab, order, chat.kind, chat.id]);
  // A new message in the chat: load the newest page again (new photos appear at the top).
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { if (refreshKey && order === 'newest') void loadLatest(); }, [refreshKey]);
  const loadLatest = async () => {
    try {
      const page = await loadLibraryPage(chat, tab, null);
      setItems(current => { const seen = new Set<string>(); return [...page.items, ...current].filter(item => !seen.has(item.id) && Boolean(seen.add(item.id))); });
    } catch { /* keep what is shown */ }
  };
  // Load more when the end of the list comes into view.
  useEffect(() => {
    const el = sentinelRef.current;
    if (!el || !next || loading || order !== 'newest') return;
    const observer = new IntersectionObserver(entries => { if (entries.some(entry => entry.isIntersecting)) void load(false); }, { rootMargin: '400px' });
    observer.observe(el);
    return () => observer.disconnect();
  }, [next, loading, order, load]);
  useEffect(() => { if (!notice) return; const timer = window.setTimeout(() => setNotice(''), 2500); return () => window.clearTimeout(timer); }, [notice]);

  const groups = useMemo(() => {
    const out: { label: string; items: LibraryItem[] }[] = [];
    for (const item of items) {
      const label = monthLabel(item.createdAt);
      const last = out[out.length - 1];
      if (last?.label === label) last.items.push(item); else out.push({ label, items: [item] });
    }
    return out;
  }, [items]);

  const openMedia = async (item: LibraryItem) => {
    const media = items.filter(entry => entry.kind === 'image' || entry.kind === 'video');
    const resolved = await Promise.all(media.map(async entry => ({
      id: entry.id, kind: entry.kind as 'image' | 'video', name: entry.name || (entry.kind === 'video' ? 'video.mp4' : 'photo.jpg'), mimeType: entry.mimeType || `${entry.kind}/*`, size: entry.size || 0,
      url: entry.inline ? await inlineMediaUrl(entry.messageId).catch(() => '') : assetUrl(entry.url),
      ...(entry.caption ? { caption: entry.caption } : {}), senderName: entry.senderName, sentAt: entry.createdAt
    })));
    const usable = resolved.filter(entry => entry.url);
    const index = usable.findIndex(entry => entry.id === item.id);
    if (index >= 0) setViewer({ items: usable, index });
  };
  const download = async (item: LibraryItem) => {
    try { await downloadChatAttachment({ id: item.id, url: assetUrl(item.url), name: item.name || 'file', mimeType: item.mimeType || 'application/octet-stream', size: item.size || 0, kind: 'file' }); setNotice(savedMessage()); }
    catch (err) { setNotice(friendlyError(err, 'Could not download this file.')); }
  };
  const openDoc = (item: LibraryItem) => {
    if (/^text\/|\.(txt|csv)$/i.test(`${item.mimeType || ''} ${item.name || ''}`.trim()) && !/pdf/i.test(item.mimeType || '')) { setTextDoc(item); return; }
    window.open(assetUrl(item.url), '_blank', 'noopener,noreferrer');
  };

  const empty = { media: 'No photos or videos in this chat yet.', links: 'No links in this chat yet.', docs: 'No documents in this chat yet.' }[tab];

  return createPortal(<div role="dialog" aria-modal="true" aria-label="Media, links and docs" data-testid="chat-media-library" className="fixed inset-0 z-[110] flex flex-col bg-white">
    <div className="flex min-h-14 shrink-0 items-center gap-2 border-b border-slate-200 px-2 pt-[env(safe-area-inset-top)]">
      <button type="button" onClick={onClose} aria-label="Back" data-testid="library-back" className="grid h-10 w-10 place-items-center rounded-full text-[#1A1A1A] hover:bg-[#F0F2F5]"><ArrowLeft size={20} /></button>
      <div className="min-w-0 flex-1"><p className="truncate text-[16px] font-semibold text-[#1A1A1A]">{title}</p><p className="truncate text-[12px] text-[#667781]">Media, links and docs</p></div>
      <label className="sr-only" htmlFor="library-order">Order</label>
      <select id="library-order" value={order} onChange={event => setOrder(event.target.value as 'newest' | 'oldest')} data-testid="library-sort" className="h-9 rounded-full border border-slate-200 bg-white px-3 text-[13px] font-semibold text-[#1A1A1A] outline-none focus:ring-2 focus:ring-[#0B5C3F]/30">
        <option value="newest">Newest first</option>
        <option value="oldest">Oldest first</option>
      </select>
    </div>
    <div role="tablist" aria-label="What to show" className="flex shrink-0 border-b border-slate-200">
      {TABS.map(item => <button key={item.key} type="button" role="tab" aria-selected={tab === item.key} data-testid={`library-tab-${item.key}`} onClick={() => setTab(item.key)}
        className={`flex-1 border-b-[3px] py-3 text-[14px] font-semibold ${tab === item.key ? 'border-[#0B5C3F] text-[#0B5C3F]' : 'border-transparent text-[#667781] hover:bg-[#F7F8FA]'}`}>{item.label}</button>)}
    </div>
    <div className="min-h-0 flex-1 overflow-y-auto" data-testid="library-list">
      {error && <div className="m-4 rounded-md bg-red-50 p-3 text-sm text-red-700">{error} <button type="button" onClick={() => void load(true)} className="font-semibold underline">Retry</button></div>}
      {!loading && !error && !items.length && <p className="mt-16 px-6 text-center text-[14px] text-[#667781]" data-testid="library-empty">{empty}</p>}
      {/* First load: grey tiles where the photos will be (not an empty screen). */}
      {loading && !items.length && !error && (tab === 'media'
        ? <div className="grid grid-cols-3 gap-0.5 p-0.5 sm:grid-cols-4" aria-label="Loading" data-testid="library-skeleton">{Array.from({ length: 12 }, (_, index) => <span key={index} className="aspect-square animate-pulse bg-[#E9EDEF]" />)}</div>
        : <div className="space-y-3 p-4" aria-label="Loading" data-testid="library-skeleton">{Array.from({ length: 5 }, (_, index) => <div key={index} className="flex items-center gap-3"><span className="h-12 w-12 animate-pulse rounded-md bg-[#E9EDEF]" /><span className="h-4 flex-1 animate-pulse rounded bg-[#E9EDEF]" /></div>)}</div>)}
      {tab === 'media' && groups.map(group => <section key={group.label}>
        <h3 className="sticky top-0 z-10 bg-white/95 px-4 py-2 text-[12.5px] font-semibold uppercase tracking-wide text-[#667781]">{group.label}</h3>
        <div className="grid grid-cols-3 gap-0.5 sm:grid-cols-4 lg:grid-cols-6">{group.items.map(item => <Thumb key={item.id} item={item} onOpen={() => void openMedia(item)} />)}</div>
      </section>)}
      {tab === 'links' && <div className="divide-y divide-slate-100">{items.map(item => <LinkRow key={item.id} item={item} />)}</div>}
      {tab === 'docs' && <div className="divide-y divide-slate-100">{items.map(item => <div key={item.id} data-testid="library-doc" className="flex items-center gap-3 px-4 py-3">
        <span className="grid h-12 w-12 shrink-0 place-items-center rounded-md bg-[#E7F1EC] text-[#0B5C3F]">{docIcon(item)}</span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[14.5px] font-semibold text-[#1A1A1A]">{item.name}</span>
          <span className="block truncate text-[12.5px] text-[#54656F]">{docLabel(item)}{item.size ? ` · ${sizeLabel(item.size)}` : ''}</span>
          <span className="block truncate text-[12px] text-[#667781]">{item.senderName} · {shortDate(item.createdAt)}</span>
        </span>
        {canPreviewDoc(item) && <button type="button" onClick={() => openDoc(item)} data-testid="doc-open" className="h-9 rounded-full px-3 text-[13px] font-semibold text-[#0B5C3F] hover:bg-[#E7F1EC]">Open</button>}
        <button type="button" onClick={() => void download(item)} aria-label={`Download ${item.name}`} data-testid="doc-download" className="grid h-9 w-9 place-items-center rounded-full text-[#54656F] hover:bg-[#F0F2F5]"><Download size={18} /></button>
      </div>)}</div>}
      {loading && items.length > 0 && <p className="flex items-center justify-center gap-2 py-6 text-sm text-[#667781]" role="status"><Loader2 size={16} className="animate-spin" />Loading more…</p>}
      {next && !loading && order === 'newest' && <div ref={sentinelRef} className="flex justify-center py-4"><button type="button" onClick={() => void load(false)} data-testid="library-more" className="rounded-full bg-[#F0F2F5] px-4 py-2 text-[13px] font-semibold text-[#0B5C3F]">Load more</button></div>}
    </div>
    {notice && <p role="status" className="absolute bottom-4 left-1/2 -translate-x-1/2 rounded-full bg-[#1A1A1A] px-4 py-2 text-[13px] text-white">{notice}</p>}
    {viewer && <ChatMediaViewer items={viewer.items} index={viewer.index} onIndexChange={index => setViewer(current => (current ? { ...current, index } : current))} onClose={() => setViewer(null)} label="Chat media" />}
    {textDoc && <TextPreview item={textDoc} onClose={() => setTextDoc(null)} />}
  </div>, document.body);
};

export default ChatMediaLibrary;
