import React, { useEffect, useRef, useState } from 'react';
import { UserAvatar } from '../UserAvatar';
import type { LiveComment } from '../../types';

/** Each comment stays on the video this long after it appears, then fades. */
export const COMMENT_SHOW_MS = 7000;
export const COMMENT_FADE_MS = 500;
/** At most this many comments over the video at once (newest at the bottom). */
export const COMMENT_MAX_ON_SCREEN = 5;

export interface OnScreenComment { key: string; comment: LiveComment; at: number; fading: boolean }

/**
 * Which comments are over the live video right now (display only: nothing is deleted anywhere; the full list
 * stays in the comments panel). Main Echat Live, host and viewers alike:
 *  - each comment shows for 7 s from when it appears on this screen, then fades (0.5 s) and goes. Its own
 *    timer: a newer comment never keeps an older one up longer;
 *  - at most 5 at once, newest at the bottom: a 6th takes the oldest off at once;
 *  - nobody writing: after the last timer the video is clean again;
 *  - my "sending" copy and its saved copy are one comment (one timer, no flicker); a send that failed, a comment
 *    deleted or held by a moderator leaves the screen; comments from before this screen opened don't pop up;
 *    gifts / Super Chats have their own animation.
 * Timers are cleared when a comment leaves and when the screen closes.
 */
export function useOnScreenComments(comments: LiveComment[], max = COMMENT_MAX_ON_SCREEN): OnScreenComment[] {
  const openedAt = useRef(Date.now());
  const seen = useRef(new Set<string>());
  const listRef = useRef<OnScreenComment[]>([]);
  const timers = useRef(new Map<string, number[]>());
  const [, setVersion] = useState(0);

  const clear = (key: string) => { timers.current.get(key)?.forEach(timer => window.clearTimeout(timer)); timers.current.delete(key); };
  const commit = (next: OnScreenComment[]) => { listRef.current = next; setVersion(version => version + 1); };

  useEffect(() => {
    const now = Date.now();
    const sameWords = (a: LiveComment, b: LiveComment) => a.userId === b.userId && a.text === b.text;
    let list = listRef.current;
    let changed = false;
    // My "sending" copy was saved: the saved copy takes its place (same timer, same spot).
    list = list.map(item => {
      if (!item.comment.pending) return item;
      const saved = comments.find(c => !c.pending && !seen.current.has(c.id) && sameWords(c, item.comment));
      if (!saved) return item;
      seen.current.add(saved.id);
      changed = true;
      return { ...item, comment: saved };
    });
    // Gone from the list (a failed send, deleted or held by a moderator): off the video too.
    const kept = list.filter(item => comments.some(c => c.id === item.comment.id && !c.held));
    if (kept.length !== list.length) {
      for (const item of list) if (!kept.includes(item)) clear(item.key);
      list = kept;
      changed = true;
    }
    for (const comment of comments) {
      if (seen.current.has(comment.id)) continue;
      seen.current.add(comment.id);
      if (comment.kind && comment.kind !== 'question') continue;
      if (comment.held || comment.createdAt < openedAt.current - 3000) continue;
      const key = comment.id;
      list = [...list, { key, comment, at: now, fading: false }];
      timers.current.set(key, [
        window.setTimeout(() => commit(listRef.current.map(item => item.key === key ? { ...item, fading: true } : item)), COMMENT_SHOW_MS),
        window.setTimeout(() => { timers.current.delete(key); commit(listRef.current.filter(item => item.key !== key)); }, COMMENT_SHOW_MS + COMMENT_FADE_MS)
      ]);
      changed = true;
    }
    // A 6th comment: the oldest goes at once.
    while (list.length > max) { clear(list[0].key); list = list.slice(1); changed = true; }
    if (changed) commit(list);
  }, [comments, max]);

  useEffect(() => () => { for (const key of [...timers.current.keys()]) clear(key); }, []);
  return listRef.current;
}

const CommentLine: React.FC<{ c: LiveComment; hostId?: string }> = ({ c, hostId }) => {
  const host = c.isHost || (hostId && c.userId === hostId);
  return (
    <>
      <UserAvatar src={c.userAvatar} name={c.userName} size={26} className="shrink-0" />
      <p className="min-w-0 break-words">
        <span className="mr-1 font-semibold" style={{ color: '#E4E6EB' }}>{c.userName}{host && <span className="ml-1 rounded px-1 py-px align-middle text-[9px] font-bold uppercase" style={{ background: '#E41E3F', color: '#fff' }}>Host</span>}:</span>
        {c.text}
      </p>
    </>
  );
};

/**
 * Facebook / TikTok Live style (phone sideways, computers, the host's studio): comments slide up over the video
 * (bottom-left), 7 s each, at most 5 (see useOnScreenComments).
 */
export const LiveFloatingComments: React.FC<{ comments: LiveComment[]; hostId?: string; className?: string; max?: number }> = ({ comments, hostId, className = '', max = COMMENT_MAX_ON_SCREEN }) => {
  const visible = useOnScreenComments(comments, max);
  if (!visible.length) return null;
  return (
    <div data-testid="live-floating-comments" aria-live="polite" className={`pointer-events-none absolute bottom-16 left-3 z-20 flex w-[70%] max-w-sm flex-col items-start gap-1.5 ${className}`}>
      {visible.map(({ key, comment, fading }) => (
        // Inline colours: light-theme screens (Live Studio) restyle Tailwind colour classes.
        <div key={key} data-testid="live-floating-comment" data-fading={fading || undefined} style={{ background: 'rgba(0,0,0,0.6)', color: '#fff' }} className={`flex max-w-full items-start gap-2 rounded-2xl py-1.5 pl-1.5 pr-3 text-[13px] leading-snug transition-opacity duration-500 animate-in fade-in slide-in-from-bottom-3 ${fading ? 'opacity-0' : 'opacity-100'}`}>
          <CommentLine c={comment} hostId={hostId} />
        </div>
      ))}
    </div>
  );
};

/**
 * Full-screen live (phones): comments over the bottom of the video, newest at the bottom, like Facebook /
 * YouTube Live: 7 s each, at most 5 (see useOnScreenComments). The full list is in the comments panel.
 */
export const LiveCommentOverlay: React.FC<{ comments: LiveComment[]; hostId?: string; className?: string; max?: number }> = ({ comments, hostId, className = '', max = COMMENT_MAX_ON_SCREEN }) => {
  const visible = useOnScreenComments(comments, max);
  if (!visible.length) return null;
  return (
    <div data-testid="live-comment-overlay" aria-live="polite" className={`pointer-events-none absolute left-3 z-20 flex w-[calc(100%-5.5rem)] max-w-sm flex-col items-start gap-1.5 ${className}`}>
      {visible.map(({ key, comment, fading }) => (
        <div key={key} data-testid="live-overlay-comment" data-fading={fading || undefined} style={{ background: 'rgba(0,0,0,0.55)', color: '#fff' }} className={`flex max-w-full items-start gap-2 rounded-2xl py-1.5 pl-1.5 pr-3 text-[13px] leading-snug transition-opacity duration-500 animate-in fade-in slide-in-from-bottom-2 ${fading ? 'opacity-0' : comment.pending ? 'opacity-70' : 'opacity-100'}`}>
          <CommentLine c={comment} hostId={hostId} />
        </div>
      ))}
    </div>
  );
};
