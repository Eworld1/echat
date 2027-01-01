import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronLeft, ChevronRight, Download, Loader2, Maximize, Share2, X, ZoomIn, ZoomOut } from 'lucide-react';
import { friendlyError } from '../services/friendlyError';
import { saveMediaToDevice, savedMessage, shareMediaFile } from '../utils/saveMedia';
import { useBackButton } from '../hooks/useBackButton';

export interface ChatAttachmentItem {
  id: string;
  url: string;
  name: string;
  mimeType: string;
  size: number;
  kind: 'image' | 'video' | 'audio' | 'file';
  /** Optional: the caption under this photo / video, who sent it and when (chat media library). */
  caption?: string;
  /** Video length in seconds, when known. */
  duration?: number;
  senderName?: string;
  sentAt?: number;
}

export type ChatMediaItem = ChatAttachmentItem & { kind: 'image' | 'video' };

interface Props {
  items: ChatMediaItem[];
  index: number;
  onIndexChange: (index: number) => void;
  onClose: () => void;
  /** Photos not posted yet (Group / Page "Create post" preview): "2 / 10" counter, no download / share. */
  previewOnly?: boolean;
  /** Dialog name for screen readers. */
  label?: string;
}

const distance = (a: React.Touch, b: React.Touch) => Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);

export async function downloadChatAttachment(item: ChatAttachmentItem): Promise<void> {
  await saveMediaToDevice(item.url, 0, item.name);
}

/** Share the file itself (never its web address). */
export async function shareChatAttachment(item: ChatAttachmentItem): Promise<'shared' | 'cancelled'> {
  return (await shareMediaFile(item.url, item.name)) ? 'shared' : 'cancelled';
}

export const ChatMediaViewer: React.FC<Props> = ({ items, index, onIndexChange, onClose, previewOnly = false, label = 'Chat media viewer' }) => {
  useBackButton(true, onClose);
  const [zoom, setZoom] = useState(1);
  const [status, setStatus] = useState('');
  const saving = useRef(false);
  const [savingNow, setSavingNow] = useState(false);
  const videoRef = useRef<HTMLVideoElement>(null);
  const touchStart = useRef<{ x: number; y: number } | null>(null);
  const pinchStart = useRef<{ distance: number; zoom: number } | null>(null);
  const item = items[index];

  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.body.style.overflow = previousOverflow; };
  }, []);

  useEffect(() => { setZoom(1); setStatus(''); }, [index]);
  // "Saved to Gallery" / an error: a short note that goes away by itself ("Saving…" stays until it's done).
  useEffect(() => { if (!status || status === 'Saving…') return; const timer = window.setTimeout(() => setStatus(''), 3000); return () => window.clearTimeout(timer); }, [status]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
      if (event.key === 'ArrowLeft') onIndexChange(Math.max(0, index - 1));
      if (event.key === 'ArrowRight') onIndexChange(Math.min(items.length - 1, index + 1));
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [index, items.length, onClose, onIndexChange]);

  if (!item) return null;

  const changeZoom = (amount: number) => setZoom(value => Math.min(4, Math.max(1, value + amount)));
  // One save at a time: more taps while it saves do nothing (no double copies).
  const download = async () => {
    if (saving.current) return;
    saving.current = true;
    setSavingNow(true);
    setStatus('Saving…');
    try {
      await downloadChatAttachment(item);
      setStatus(savedMessage());
    } catch (error) {
      setStatus(friendlyError(error, 'Could not save this media. Please try again.'));
    } finally {
      saving.current = false;
      setSavingNow(false);
    }
  };
  const share = async () => {
    setStatus('');
    try {
      const result = await shareChatAttachment(item);
      setStatus(result === 'shared' ? 'Shared' : '');
    } catch (error) {
      setStatus(friendlyError(error, 'Could not share this media.'));
    }
  };

  return createPortal(
    <div
      className="fixed inset-0 z-[130] flex h-[100dvh] w-full flex-col bg-black/95 text-white"
      role="dialog"
      aria-modal="true"
      aria-label={label}
      onClick={event => { if (event.target === event.currentTarget) onClose(); }}
    >
      <header className="z-10 flex min-h-14 shrink-0 items-center justify-between gap-3 bg-black/60 px-3 py-2 sm:px-5">
        <span className="min-w-0 flex-1 truncate text-sm font-medium">{previewOnly ? `${index + 1} / ${items.length}` : `${index + 1} of ${items.length}`}</span>
        <div className="flex shrink-0 items-center gap-1.5">
          {item.kind === 'image' && <>
            <button type="button" onClick={() => changeZoom(-0.5)} disabled={zoom <= 1} aria-label="Zoom out" className="grid h-10 w-10 place-items-center rounded-full bg-white/10 disabled:opacity-40"><ZoomOut size={19}/></button>
            <button type="button" onClick={() => changeZoom(0.5)} disabled={zoom >= 4} aria-label="Zoom in" className="grid h-10 w-10 place-items-center rounded-full bg-white/10 disabled:opacity-40"><ZoomIn size={19}/></button>
          </>}
          {item.kind === 'video' && <button type="button" onClick={() => { void videoRef.current?.requestFullscreen().catch(error => setStatus(friendlyError(error, 'Fullscreen is unavailable.'))); }} aria-label="Fullscreen video" className="grid h-10 w-10 place-items-center rounded-full bg-white/10"><Maximize size={19}/></button>}
          {!previewOnly && <>
            <button type="button" onClick={() => void download()} disabled={savingNow} aria-label="Download media" data-testid="media-save" className="grid h-10 w-10 place-items-center rounded-full bg-white/10 disabled:opacity-50">{savingNow ? <Loader2 size={19} className="animate-spin"/> : <Download size={19}/>}</button>
            <button type="button" onClick={() => void share()} aria-label="Share media" className="grid h-10 w-10 place-items-center rounded-full bg-white/10"><Share2 size={19}/></button>
          </>}
          <button type="button" onClick={onClose} aria-label="Close media viewer" className="grid h-10 w-10 place-items-center rounded-full bg-white/10"><X size={20}/></button>
        </div>
      </header>
      <section
        className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden p-2 sm:p-5"
        onTouchStart={event => {
          const touches = event.touches;
          if (touches.length === 2) pinchStart.current = { distance: distance(touches[0], touches[1]), zoom };
          else if (touches[0]) touchStart.current = { x: touches[0].clientX, y: touches[0].clientY };
        }}
        onTouchMove={event => {
          if (event.touches.length !== 2 || !pinchStart.current) return;
          event.preventDefault();
          setZoom(Math.min(4, Math.max(1, pinchStart.current.zoom * distance(event.touches[0], event.touches[1]) / pinchStart.current.distance)));
        }}
        onTouchEnd={event => {
          const start = touchStart.current;
          const touch = event.changedTouches[0];
          touchStart.current = null;
          pinchStart.current = null;
          if (!start || !touch || zoom > 1 || items.length < 2) return;
          const dx = touch.clientX - start.x;
          const dy = touch.clientY - start.y;
          if (Math.abs(dx) > 55 && Math.abs(dx) > Math.abs(dy)) onIndexChange(Math.max(0, Math.min(items.length - 1, index + (dx < 0 ? 1 : -1))));
        }}
      >
        {item.kind === 'image'
          ? <img src={item.url} alt={item.name} draggable={false} style={{ transform: `scale(${zoom})`, touchAction: 'none' }} className="max-h-full max-w-full select-none object-contain transition-transform duration-100"/>
          : <video ref={videoRef} src={item.url} controls playsInline className="max-h-full max-w-full object-contain"/>}
        {items.length > 1 && <>
          <button type="button" onClick={() => onIndexChange(Math.max(0, index - 1))} disabled={index === 0} aria-label="Previous media" className="absolute left-2 top-1/2 grid h-11 w-11 -translate-y-1/2 place-items-center rounded-full bg-black/50 disabled:opacity-30 sm:left-4"><ChevronLeft size={24}/></button>
          <button type="button" onClick={() => onIndexChange(Math.min(items.length - 1, index + 1))} disabled={index === items.length - 1} aria-label="Next media" className="absolute right-2 top-1/2 grid h-11 w-11 -translate-y-1/2 place-items-center rounded-full bg-black/50 disabled:opacity-30 sm:right-4"><ChevronRight size={24}/></button>
        </>}
        {status && <p role="status" className="absolute bottom-3 left-1/2 -translate-x-1/2 rounded-full bg-black/75 px-3 py-2 text-xs">{status}</p>}
      </section>
      {item.caption || item.senderName
        ? <div className="shrink-0 bg-black/60 px-4 py-2 text-center" data-testid="viewer-details">
          {item.caption && <p className="mx-auto max-h-20 max-w-2xl overflow-y-auto whitespace-pre-wrap break-words text-[14px] text-white" dir="auto">{item.caption}</p>}
          {item.senderName && <p className="mt-0.5 truncate text-xs text-white/70">{item.senderName}{item.sentAt ? ` · ${new Date(item.sentAt).toLocaleString(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' })}` : ''}</p>}
        </div>
        : <p className="shrink-0 truncate bg-black/60 px-4 py-2 text-center text-xs text-white/75">{item.name}</p>}
    </div>,
    document.body
  );
};
