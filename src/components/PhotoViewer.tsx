import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronLeft, ChevronRight, Download, MessageCircle, MoreHorizontal, Share2, ThumbsUp, X } from 'lucide-react';
import type { Post } from '../types';
import { assetUrl } from '../services/apiBase';
import { useBackButton } from '../hooks/useBackButton';
import { friendlyError } from '../services/friendlyError';
import { RichText } from './RichText';
import { saveMediaToDevice, savedMessage, shareMediaFile } from '../utils/saveMedia';

interface Props {
  post: Post;
  images: string[];
  initialIndex: number;
  onClose: () => void;
  /** Like / Comment / Share come from the post card, so they are instant and stay in sync with the feed. */
  liked: boolean;
  onLike: () => void;
  onComment: () => void;
  /** Missing = this post can't be shared (profile picture posts): no Share button. */
  onShare?: () => void;
}
const photoPath = (postId: string, index: number) => `/photo/${encodeURIComponent(postId)}/${index}`;
const distance = (a: React.Touch, b: React.Touch) => Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);

/**
 * Facebook-style photo viewer: black full screen, the photo fills it. Swipe left / right for the next photo,
 * pinch or double-tap to zoom, swipe down or X to close, tap to hide / show the buttons.
 * Like / Comment / Share at the bottom. "⋯" → Save photo (straight to Gallery) or Share photo. No links shown.
 */
export const PhotoViewer: React.FC<Props> = ({ post, images, initialIndex, onClose, liked, onLike, onComment, onShare }) => {
  const [index, setIndex] = useState(Math.max(0, Math.min(initialIndex, images.length - 1)));
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [drag, setDrag] = useState({ x: 0, y: 0 });
  const [chrome, setChrome] = useState(true);
  const [menuOpen, setMenuOpen] = useState(false);
  const [toast, setToast] = useState('');
  const [captionOpen, setCaptionOpen] = useState(false);
  const gesture = useRef<{ x: number; y: number; panX: number; panY: number; axis: 'x' | 'y' | null; moved: boolean } | null>(null);
  const pinch = useRef<{ distance: number; zoom: number } | null>(null);
  const lastTap = useRef(0);
  const tapTimer = useRef<number | undefined>(undefined);
  const likeCount = post.reactions?.length || 0;
  const commentCount = post.comments?.length || 0;

  useBackButton(true, onClose, `photo-viewer-${post.id}`);
  useEffect(() => {
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.body.style.overflow = previous; };
  }, []);
  useEffect(() => {
    if (window.location.pathname.startsWith('/photo/')) return;
    window.history.pushState({ ...window.history.state, echatPhotoViewer: true }, '', photoPath(post.id, index));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (window.location.pathname.startsWith('/photo/')) window.history.replaceState({ ...window.history.state, echatPhotoViewer: window.history.state?.echatPhotoViewer === true }, '', photoPath(post.id, index));
  }, [post.id, index]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') close(); if (event.key === 'ArrowLeft') go(-1); if (event.key === 'ArrowRight') go(1); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });
  useEffect(() => { if (!toast) return; const timer = window.setTimeout(() => setToast(''), 2300); return () => window.clearTimeout(timer); }, [toast]);

  function close() {
    if (window.history.state?.echatPhotoViewer) { window.history.back(); return; }
    if (window.location.pathname.startsWith('/photo/')) window.history.replaceState({ ...window.history.state, echatPhotoViewer: false }, '', '/home');
    onClose();
  }
  const resetZoom = () => { setZoom(1); setPan({ x: 0, y: 0 }); };
  function go(step: number) {
    setIndex(value => Math.max(0, Math.min(images.length - 1, value + step)));
    resetZoom();
    setMenuOpen(false);
  }
  const current = assetUrl(images[index] || '');

  const save = async () => {
    setMenuOpen(false);
    setToast('Saving…');
    try { await saveMediaToDevice(current, index); setToast(savedMessage()); }
    catch (error) { setToast(friendlyError(error, 'Could not save. Please try again.')); }
  };
  const sharePhoto = async () => {
    setMenuOpen(false);
    try { if (await shareMediaFile(current)) setToast('Shared'); }
    catch (error) { setToast(friendlyError(error, 'Could not share. Please try again.')); }
  };

  // ----- touch: swipe between photos, swipe down to close, pinch / double-tap zoom, pan when zoomed -----
  const onTouchStart = (event: React.TouchEvent) => {
    if (event.touches.length === 2) { pinch.current = { distance: distance(event.touches[0], event.touches[1]), zoom }; gesture.current = null; return; }
    const t = event.touches[0];
    gesture.current = { x: t.clientX, y: t.clientY, panX: pan.x, panY: pan.y, axis: null, moved: false };
  };
  const onTouchMove = (event: React.TouchEvent) => {
    if (event.touches.length === 2 && pinch.current) {
      const next = Math.min(4, Math.max(1, pinch.current.zoom * distance(event.touches[0], event.touches[1]) / pinch.current.distance));
      setZoom(next);
      if (next === 1) setPan({ x: 0, y: 0 });
      return;
    }
    const g = gesture.current;
    if (!g) return;
    const t = event.touches[0];
    const dx = t.clientX - g.x, dy = t.clientY - g.y;
    if (Math.abs(dx) > 6 || Math.abs(dy) > 6) g.moved = true;
    if (zoom > 1) { setPan({ x: g.panX + dx, y: g.panY + dy }); return; }
    if (!g.axis && g.moved) g.axis = Math.abs(dx) > Math.abs(dy) ? 'x' : 'y';
    if (g.axis === 'x') setDrag({ x: dx, y: 0 });
    if (g.axis === 'y' && dy > 0) setDrag({ x: 0, y: dy });
  };
  const onTouchEnd = () => {
    if (pinch.current) { pinch.current = null; return; }
    const g = gesture.current;
    gesture.current = null;
    if (!g) return;
    if (!g.moved) { handleTap(); return; }
    if (zoom > 1) return;
    const width = window.innerWidth;
    if (g.axis === 'x' && Math.abs(drag.x) > width * 0.18) go(drag.x < 0 ? 1 : -1);
    if (g.axis === 'y' && drag.y > 120) { close(); return; }
    setDrag({ x: 0, y: 0 });
  };
  // One tap: hide / show the buttons. Two quick taps: zoom in / out.
  const handleTap = () => {
    const now = Date.now();
    if (now - lastTap.current < 280) {
      window.clearTimeout(tapTimer.current);
      lastTap.current = 0;
      if (zoom > 1) resetZoom(); else setZoom(2.2);
      return;
    }
    lastTap.current = now;
    tapTimer.current = window.setTimeout(() => setChrome(value => !value), 280);
  };

  const fade = drag.y > 0 ? Math.max(0.35, 1 - drag.y / 400) : 1;
  const buttonCls = 'flex min-h-11 flex-1 items-center justify-center gap-2 rounded-md text-[15px] font-semibold text-white hover:bg-white/10';

  return createPortal(
    <div className="fixed inset-0 z-[120] select-none bg-black text-white" style={{ backgroundColor: `rgba(0,0,0,${fade})` }} role="dialog" aria-modal="true" aria-label="Photo viewer">
      {/* photos (one track, slides sideways) */}
      <div
        className="absolute inset-0 overflow-hidden"
        onTouchStart={onTouchStart}
        onTouchMove={onTouchMove}
        onTouchEnd={onTouchEnd}
        onClick={event => { if ((event.nativeEvent as PointerEvent).pointerType !== 'touch' && event.detail === 1) setChrome(value => !value); }}
        onDoubleClick={() => { if (zoom > 1) resetZoom(); else setZoom(2.2); }}
        style={{ touchAction: 'none' }}
      >
        <div
          className="flex h-full"
          style={{ width: `${images.length * 100}%`, transform: `translate3d(calc(${(-index * 100) / images.length}% + ${drag.x}px), ${drag.y}px, 0)`, transition: gesture.current ? 'none' : 'transform 220ms ease-out' }}
        >
          {images.map((image, i) => (
            <div key={`${image}-${i}`} className="flex h-full items-center justify-center" style={{ width: `${100 / images.length}%` }}>
              <img
                src={assetUrl(image)}
                alt={`Photo ${i + 1} of ${images.length}`}
                draggable={false}
                loading={Math.abs(i - index) <= 1 ? 'eager' : 'lazy'}
                className="max-h-full max-w-full object-contain"
                style={i === index ? { transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`, transition: gesture.current || pinch.current ? 'none' : 'transform 160ms ease-out' } : undefined}
              />
            </div>
          ))}
        </div>
      </div>

      {/* top bar */}
      <div className={`absolute inset-x-0 top-0 z-10 flex items-center justify-between px-2 pt-[max(0.5rem,env(safe-area-inset-top))] transition-opacity ${chrome ? 'opacity-100' : 'pointer-events-none opacity-0'}`}>
        <button type="button" onClick={close} aria-label="Close" className="grid h-11 w-11 place-items-center rounded-full bg-black/40 hover:bg-black/60"><X size={24} /></button>
        {images.length > 1 && <span className="rounded-full bg-black/40 px-3 py-1 text-sm font-semibold">{index + 1} / {images.length}</span>}
        <div className="relative">
          <button type="button" onClick={() => setMenuOpen(value => !value)} aria-label="Photo options" aria-expanded={menuOpen} className="grid h-11 w-11 place-items-center rounded-full bg-black/40 hover:bg-black/60"><MoreHorizontal size={24} /></button>
          {menuOpen && <div role="menu" className="absolute right-0 top-12 w-52 overflow-hidden rounded-lg bg-white py-1 text-[15px] font-semibold text-[#1A1A1A] shadow-lg">
            <button type="button" role="menuitem" onClick={() => void save()} className="flex min-h-11 w-full items-center gap-3 px-4 hover:bg-[#F0F2F5]"><Download size={19} />Save photo</button>
            {typeof navigator.share === 'function' && <button type="button" role="menuitem" onClick={() => void sharePhoto()} className="flex min-h-11 w-full items-center gap-3 px-4 hover:bg-[#F0F2F5]"><Share2 size={19} />Share photo</button>}
          </div>}
        </div>
      </div>

      {/* computer arrows */}
      {chrome && index > 0 && <button type="button" onClick={() => go(-1)} aria-label="Previous photo" className="absolute left-3 top-1/2 z-10 hidden h-12 w-12 -translate-y-1/2 place-items-center rounded-full bg-white/15 hover:bg-white/25 md:grid"><ChevronLeft size={28} /></button>}
      {chrome && index < images.length - 1 && <button type="button" onClick={() => go(1)} aria-label="Next photo" className="absolute right-3 top-1/2 z-10 hidden h-12 w-12 -translate-y-1/2 place-items-center rounded-full bg-white/15 hover:bg-white/25 md:grid"><ChevronRight size={28} /></button>}

      {/* bottom: who, caption, counts, Like / Comment / Share */}
      <div className={`absolute inset-x-0 bottom-0 z-10 bg-black/55 px-3 pb-[max(0.5rem,env(safe-area-inset-bottom))] pt-3 transition-opacity ${chrome ? 'opacity-100' : 'pointer-events-none opacity-0'}`}>
        <div className="mx-auto max-w-2xl">
          <p className="text-[15px] font-semibold">{post.author?.name || 'eChat member'}</p>
          {post.content && <button type="button" onClick={() => setCaptionOpen(value => !value)} className={`mt-0.5 block w-full text-left text-[14px] leading-5 text-white/90 ${captionOpen ? 'max-h-[40dvh] overflow-y-auto' : 'line-clamp-2'}`}><RichText text={post.content} mentions={post.mentions} dark /></button>}
          {(likeCount > 0 || commentCount > 0) && <p className="mt-2 flex justify-between text-[13px] text-white/75"><span>{likeCount > 0 ? `👍 ${likeCount}` : ''}</span><span>{commentCount > 0 ? `${commentCount} comment${commentCount === 1 ? '' : 's'}` : ''}</span></p>}
          <div className="mt-1.5 flex border-t border-white/20 pt-1">
            <button type="button" onClick={onLike} aria-pressed={liked} className={`${buttonCls} ${liked ? 'text-[#4599FF]' : ''}`}><ThumbsUp size={20} fill={liked ? 'currentColor' : 'none'} />Like</button>
            <button type="button" onClick={() => { close(); window.setTimeout(onComment, 60); }} className={buttonCls}><MessageCircle size={20} />Comment</button>
            {onShare && <button type="button" onClick={() => { close(); window.setTimeout(onShare, 60); }} className={buttonCls}><Share2 size={20} />Share</button>}
          </div>
        </div>
      </div>

      {toast && <p role="status" className="absolute left-1/2 top-[max(4rem,calc(env(safe-area-inset-top)+3.5rem))] z-20 -translate-x-1/2 rounded-full bg-white px-4 py-2 text-sm font-semibold text-[#1A1A1A]">{toast}</p>}
    </div>,
    document.body
  );
};
