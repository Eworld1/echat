import { useEffect, useRef, useState } from 'react';

/**
 * Facebook / Instagram style: scrolling down hides the bottom bar, scrolling up shows it again, and near the
 * top it always shows. Main eChat app only.
 *
 * The main app scrolls the page itself (window / document), not an inner box: the feed and every other page
 * grow the document and use window.scrollY (pull to refresh, Back restoring the scroll spot). So this listens
 * to the window's scroll event only. Scrolling inside a box (a modal, a comment list, the Reels player, the
 * Messages chat) never fires the window's scroll event, so it can't move the bar; and while something is open
 * over the page, the page being dragged along behind it is ignored too.
 *
 * `resetKey` (the page) shows the bar again and re-reads the scroll spot whenever it changes, so the bar can't
 * stay hidden after a tab change. `disabled` keeps it shown (e.g. while the menu drawer is open).
 */
/**
 * Something is open over the page (post editor, photo viewer, sheet, menu…): the middle of the screen belongs
 * to a fixed overlay taller than 40% of the screen. Many of the app's modals aren't marked role="dialog", so
 * this looks at what is actually on screen. Small cards (e.g. "Turn on notifications?") and the sticky header
 * don't count; the plain feed in the middle of the screen is never fixed.
 */
const overlayOpen = () => {
  let el = document.elementFromPoint(window.innerWidth / 2, window.innerHeight / 2) as HTMLElement | null;
  while (el && el !== document.body) {
    if (getComputedStyle(el).position === 'fixed') return el.getBoundingClientRect().height >= window.innerHeight * 0.4;
    el = el.parentElement;
  }
  return false;
};

export function useHideOnScroll({ resetKey, disabled = false, threshold = 8, topZone = 50 }: { resetKey?: unknown; disabled?: boolean; threshold?: number; topZone?: number } = {}) {
  const [hidden, setHidden] = useState(false);
  const lastY = useRef(0);
  const frame = useRef<number | null>(null);
  const hiddenRef = useRef(false);

  useEffect(() => {
    const scrollTop = () => {
      // iPhone rubber-band: the page can briefly report less than 0 or more than its end. Clamp, so the
      // bounce at the top or bottom of the page is never read as a change of direction.
      const max = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
      return Math.min(Math.max(window.scrollY || document.documentElement.scrollTop || 0, 0), max);
    };
    const set = (value: boolean) => { if (hiddenRef.current !== value) { hiddenRef.current = value; setHidden(value); } };
    // New page (or mounted, or turned off): show the bar and start counting from where the page is now.
    lastY.current = scrollTop();
    set(false);
    if (disabled) return;

    const update = () => {
      frame.current = null;
      const y = scrollTop();
      if (y < topZone) { set(false); lastY.current = y; return; }
      const delta = y - lastY.current;
      // Ignore tiny moves (a finger resting on the screen): only a real move of `threshold` px or more counts,
      // and the reference point only moves then, so a slow scroll still adds up and hides the bar.
      if (Math.abs(delta) < threshold) return;
      // Something is open over the page: a swipe inside it can drag the page behind it along. That isn't the
      // person scrolling the feed, so the bar stays as it is.
      if (overlayOpen()) { lastY.current = y; return; }
      set(delta > 0);
      lastY.current = y;
    };
    const onScroll = () => { if (frame.current === null) frame.current = window.requestAnimationFrame(update); };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      window.removeEventListener('scroll', onScroll);
      if (frame.current !== null) { window.cancelAnimationFrame(frame.current); frame.current = null; }
    };
  }, [resetKey, disabled, threshold, topZone]);

  return disabled ? false : hidden;
}
