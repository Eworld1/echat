import React, { useEffect, useRef, useState } from 'react';
import { UserAvatar } from '../UserAvatar';
import type { LiveComment } from '../../types';

const SHOW_MS = 5000;
const FADE_MS = 600;

/**
 * Facebook / TikTok Live style: each new comment slides up over the video (bottom-left),
 * stays 5 seconds, then fades. Comments written before this screen opened do not pop up.
 */
export const LiveFloatingComments: React.FC<{ comments: LiveComment[]; hostId?: string; className?: string; max?: number }> = ({ comments, hostId, className = '', max = 4 }) => {
  const openedAt = useRef(Date.now());
  const seen = useRef(new Set<string>());
  const [shown, setShown] = useState<Array<{ comment: LiveComment; at: number }>>([]);
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    const arrived: Array<{ comment: LiveComment; at: number }> = [];
    for (const comment of comments) {
      if (seen.current.has(comment.id)) continue;
      // My "sending" copy and its saved copy are the same comment: float it once.
      const twin = comment.pending ? '' : `${comment.userId}:${comment.text}`;
      seen.current.add(comment.id);
      if (twin && seen.current.has(`pending:${twin}`)) continue;
      if (comment.pending) seen.current.add(`pending:${comment.userId}:${comment.text}`);
      if (comment.createdAt < openedAt.current - 3000) continue;
      if (comment.kind && comment.kind !== 'question') continue; // gifts / Super Chats have their own animation
      arrived.push({ comment, at: Date.now() });
    }
    if (arrived.length) { setShown(list => [...list, ...arrived].slice(-12)); setNow(Date.now()); }
    // A comment that was refused (too fast, offline…) disappears from the list: take it off the video too.
    setShown(list => {
      const failed = list.filter(({ comment }) => comment.pending && !comments.some(c => c.id === comment.id || (c.userId === comment.userId && c.text === comment.text)));
      if (!failed.length) return list;
      for (const { comment } of failed) seen.current.delete(`pending:${comment.userId}:${comment.text}`);
      return list.filter(item => !failed.includes(item));
    });
  }, [comments]);

  useEffect(() => {
    if (!shown.length) return;
    const timer = window.setInterval(() => {
      const t = Date.now();
      setNow(t);
      setShown(list => { const next = list.filter(item => t - item.at < SHOW_MS + FADE_MS); return next.length === list.length ? list : next; });
    }, 250);
    return () => window.clearInterval(timer);
  }, [shown.length]);

  const visible = shown.filter(item => now - item.at < SHOW_MS + FADE_MS).slice(-max);
  if (!visible.length) return null;
  return (
    <div data-testid="live-floating-comments" aria-live="polite" className={`pointer-events-none absolute bottom-16 left-3 z-20 flex w-[70%] max-w-sm flex-col items-start gap-1.5 ${className}`}>
      {visible.map(({ comment: c, at }) => {
        const fading = now - at > SHOW_MS;
        const host = c.isHost || (hostId && c.userId === hostId);
        return (
          // Inline colours: light-theme screens (Live Studio) restyle Tailwind colour classes.
          <div key={c.id} style={{ background: 'rgba(0,0,0,0.6)', color: '#fff' }} className={`flex max-w-full items-start gap-2 rounded-2xl py-1.5 pl-1.5 pr-3 text-[13px] leading-snug transition-opacity duration-500 animate-in fade-in slide-in-from-bottom-3 ${fading ? 'opacity-0' : 'opacity-100'}`}>
            <UserAvatar src={c.userAvatar} name={c.userName} size={26} className="shrink-0" />
            <p className="min-w-0 break-words">
              <span className="mr-1 font-semibold" style={{ color: '#E4E6EB' }}>{c.userName}{host && <span className="ml-1 rounded px-1 py-px align-middle text-[9px] font-bold uppercase" style={{ background: '#E41E3F', color: '#fff' }}>Host</span>}:</span>
              {c.text}
            </p>
          </div>
        );
      })}
    </div>
  );
};

/**
 * Full-screen live (phones): the latest comments stay over the bottom of the video, newest at the bottom,
 * like Facebook / YouTube Live. Gifts and Super Chats have their own animation; held comments are not here.
 */
export const LiveCommentOverlay: React.FC<{ comments: LiveComment[]; hostId?: string; className?: string; max?: number }> = ({ comments, hostId, className = '', max = 5 }) => {
  const list = comments.filter(c => (!c.kind || c.kind === 'question') && !c.held).slice(-max);
  if (!list.length) return null;
  return (
    <div data-testid="live-comment-overlay" aria-live="polite" className={`pointer-events-none absolute left-3 z-20 flex w-[calc(100%-5.5rem)] max-w-sm flex-col items-start gap-1.5 ${className}`}>
      {list.map(c => {
        const host = c.isHost || (hostId && c.userId === hostId);
        return (
          <div key={c.id} data-testid="live-overlay-comment" style={{ background: 'rgba(0,0,0,0.55)', color: '#fff' }} className={`flex max-w-full items-start gap-2 rounded-2xl py-1.5 pl-1.5 pr-3 text-[13px] leading-snug animate-in fade-in slide-in-from-bottom-2 ${c.pending ? 'opacity-70' : ''}`}>
            <UserAvatar src={c.userAvatar} name={c.userName} size={26} className="shrink-0" />
            <p className="min-w-0 break-words">
              <span className="mr-1 font-semibold" style={{ color: '#E4E6EB' }}>{c.userName}{host && <span className="ml-1 rounded px-1 py-px align-middle text-[9px] font-bold uppercase" style={{ background: '#E41E3F', color: '#fff' }}>Host</span>}:</span>
              {c.text}
            </p>
          </div>
        );
      })}
    </div>
  );
};
