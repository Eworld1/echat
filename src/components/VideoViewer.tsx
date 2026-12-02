import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Download, X } from 'lucide-react';
import { useBackButton } from '../hooks/useBackButton';
import { friendlyError } from '../services/friendlyError';
import { saveMediaToDevice, savedMessage } from '../utils/saveMedia';

/**
 * Tap a video in the feed → it opens full screen like Facebook: black, plays at once with sound from where
 * it was, swipe down or X to close (the feed video carries on muted). "Save video" goes straight to Gallery.
 */
export const VideoViewer: React.FC<{ src: string; poster?: string; startAt: number; onClose: (time: number) => void }> = ({ src, poster, startAt, onClose }) => {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [dragY, setDragY] = useState(0);
  const [toast, setToast] = useState('');
  const start = useRef<{ y: number; x: number } | null>(null);
  const close = () => onClose(videoRef.current?.currentTime || 0);

  useBackButton(true, close, 'video-viewer');
  useEffect(() => {
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const video = videoRef.current;
    if (video) {
      const begin = () => { try { if (startAt > 0) video.currentTime = startAt; } catch { /* not seekable yet */ } void video.play().catch(() => { video.muted = true; void video.play().catch(() => {}); }); };
      if (video.readyState >= 1) begin(); else video.addEventListener('loadedmetadata', begin, { once: true });
    }
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') close(); };
    window.addEventListener('keydown', onKey);
    return () => { document.body.style.overflow = previous; window.removeEventListener('keydown', onKey); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => { if (!toast) return; const timer = window.setTimeout(() => setToast(''), 2300); return () => window.clearTimeout(timer); }, [toast]);

  const save = async () => {
    setToast('Saving…');
    try { await saveMediaToDevice(src); setToast(savedMessage()); }
    catch (error) { setToast(friendlyError(error, 'Could not save. Please try again.')); }
  };

  return createPortal(
    <div
      className="fixed inset-0 z-[120] flex items-center justify-center"
      style={{ backgroundColor: `rgba(0,0,0,${Math.max(0.35, 1 - dragY / 400)})` }}
      role="dialog" aria-modal="true" aria-label="Video"
      onTouchStart={event => { const t = event.touches[0]; start.current = { y: t.clientY, x: t.clientX }; }}
      onTouchMove={event => { const s = start.current; if (!s) return; const t = event.touches[0]; const dy = t.clientY - s.y; if (dy > 0 && Math.abs(dy) > Math.abs(t.clientX - s.x)) setDragY(dy); }}
      onTouchEnd={() => { start.current = null; if (dragY > 120) close(); else setDragY(0); }}
    >
      <video
        ref={videoRef}
        src={src}
        poster={poster}
        controls
        playsInline
        autoPlay
        controlsList="nodownload noplaybackrate"
        disablePictureInPicture
        className="max-h-full max-w-full bg-black"
        style={{ transform: dragY ? `translateY(${dragY}px)` : undefined, transition: dragY ? 'none' : 'transform 200ms ease-out' }}
      />
      <div className="absolute inset-x-0 top-0 flex items-center justify-between px-2 pt-[max(0.5rem,env(safe-area-inset-top))]">
        <button type="button" onClick={close} aria-label="Close video" className="grid h-11 w-11 place-items-center rounded-full bg-black/50 text-white hover:bg-black/70"><X size={24} /></button>
        <button type="button" onClick={() => void save()} aria-label="Save video" className="flex h-11 items-center gap-2 rounded-full bg-black/50 px-4 text-sm font-semibold text-white hover:bg-black/70"><Download size={18} />Save</button>
      </div>
      {toast && <p role="status" className="absolute left-1/2 top-[max(4rem,calc(env(safe-area-inset-top)+3.5rem))] -translate-x-1/2 rounded-full bg-white px-4 py-2 text-sm font-semibold text-[#1A1A1A]">{toast}</p>}
    </div>,
    document.body
  );
};
