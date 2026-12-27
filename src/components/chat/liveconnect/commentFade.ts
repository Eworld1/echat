import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';

/**
 * Echat Chat lives: the comments over the video fade away when nobody has commented for 8 seconds.
 * DISPLAY ONLY. Nothing is deleted or changed: the comments stay in the live (server), in the list kept on
 * this phone, in the counts and in the summary. A new comment brings the newest ones back at once.
 * One timer per comment list; it is cleared on every change and when the list goes away (leaving the live).
 */
export const COMMENT_FADE_MS = 8000;
/** How long the fade itself takes (coming back is quick). */
export const COMMENT_FADE_OUT_MS = 1200;
/** After a fade, a new comment brings back the newest few (more if more arrived since). */
export const RECENT_AFTER_FADE = 3;

/** How many fade timers are waiting right now (one per comment list on screen; the tests check it never grows). */
function countTimers(delta: number) {
  const w = window as unknown as { __liveCommentFadeTimers?: number };
  w.__liveCommentFadeTimers = (w.__liveCommentFadeTimers || 0) + delta;
}

/**
 * newestSeq: the highest comment number seen (a deleted comment never wakes the list).
 * mine: how many of my own comments are being sent (sending one wakes the list too).
 * hold: keep showing (e.g. one of mine is "Not sent · Tap to try again").
 */
export function useCommentFade(newestSeq: number, mine: number, hold: boolean) {
  const [faded, setFaded] = useState(false);
  /** null: show the whole list. A number: after a fade, only comments newer than this (plus the newest few). */
  const [fromSeq, setFromSeq] = useState<number | null>(null);
  const [wake, setWake] = useState(0);
  const seen = useRef({ seq: newestSeq, mine });
  const newest = useRef(newestSeq);
  newest.current = Math.max(newest.current, newestSeq);

  // Something new arrived (anyone's comment, or mine being sent): show again and start the 8 seconds again.
  useEffect(() => {
    const grew = newestSeq > seen.current.seq || mine > seen.current.mine;
    seen.current = { seq: Math.max(seen.current.seq, newestSeq), mine };
    if (grew) setWake(n => n + 1);
  }, [newestSeq, mine]);

  useEffect(() => {
    setFaded(false);
    if (hold) return undefined;
    let running = true;
    countTimers(1);
    const id = window.setTimeout(() => { running = false; countTimers(-1); setFaded(true); setFromSeq(newest.current); }, COMMENT_FADE_MS);
    return () => { if (running) { running = false; countTimers(-1); window.clearTimeout(id); } };
  }, [wake, hold]);

  /** The person touched or scrolled the comments: show them all again (and wait 8 seconds from now). */
  const touched = useCallback(() => { setFromSeq(null); setWake(n => n + 1); }, []);
  // A tap on the faded comments only brings them back (it does not also open the comment under the finger).
  const tapWhileFaded = useRef(false);
  const fadedNow = useRef(faded);
  fadedNow.current = faded;
  const handlers = {
    onPointerDown: () => { tapWhileFaded.current = fadedNow.current; touched(); },
    onWheel: touched,
    onTouchMove: touched,
    onClickCapture: (event: { stopPropagation: () => void; preventDefault: () => void }) => {
      if (!tapWhileFaded.current) return;
      tapWhileFaded.current = false;
      event.stopPropagation(); event.preventDefault();
    }
  };
  return { faded, fromSeq, touched, handlers };
}

/** What to show: everything, or after a fade only what came since (at least the newest few). Nothing is removed from the list itself. */
export function recentComments<T extends { seq: number }>(items: T[], fromSeq: number | null): T[] {
  if (fromSeq === null) return items;
  const fresh = items.filter(item => item.seq > fromSeq).length;
  return items.slice(-Math.max(fresh, RECENT_AFTER_FADE));
}

/** The style of the list: fades out slowly, comes back quickly (only the look changes). */
export const fadeStyle = (faded: boolean): CSSProperties => ({
  opacity: faded ? 0 : 1,
  transition: `opacity ${faded ? COMMENT_FADE_OUT_MS : 160}ms ease-out`,
  willChange: 'opacity'
});
