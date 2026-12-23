import { useEffect, type RefObject } from 'react';

/**
 * Collapsing status header: follows the chat list's own scroll box (not the window). On scroll (passive, at most
 * once per frame) it writes how far the status row has scrolled away (0 = open, 1 = collapsed) as --ec-status-p on
 * the header and the row; CSS turns that into the shrink / fade. No React re-render while scrolling.
 */
export function useStatusCollapse(scrollRef: RefObject<HTMLDivElement | null>, headerRef: RefObject<HTMLElement | null>) {
  useEffect(() => {
    let frame = 0;
    let waitFrame = 0;
    let tries = 0;
    let last = -1;
    let lastRow: HTMLElement | null = null;
    let scroller: HTMLDivElement | null = null;
    let observer: MutationObserver | null = null;
    const apply = () => {
      frame = 0;
      if (!scroller) return;
      const row = scroller.querySelector<HTMLElement>('[data-list-top="on"] [data-status-row]');
      const height = row?.offsetHeight || 0;
      const progress = height ? Math.min(1, Math.max(0, scroller.scrollTop / (height * 0.8))) : 0;
      const rounded = Math.round(progress * 100) / 100;
      if (rounded === last && row === lastRow) return;
      last = rounded; lastRow = row;
      for (const element of [headerRef.current, row]) {
        if (!element) continue;
        element.style.setProperty('--ec-status-p', String(rounded));
        element.dataset.collapsed = rounded > 0.6 ? 'true' : 'false';
      }
    };
    const schedule = () => { if (!frame) frame = window.requestAnimationFrame(apply); };
    const attach = () => {
      waitFrame = 0;
      scroller = scrollRef.current;
      if (!scroller) { if (tries++ < 120) waitFrame = window.requestAnimationFrame(attach); return; }
      scroller.addEventListener('scroll', schedule, { passive: true });
      // The row comes and goes (search, Archived, Locked chats): recheck without waiting for a scroll.
      observer = new MutationObserver(schedule);
      observer.observe(scroller, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-list-top'] });
      window.addEventListener('resize', schedule);
      schedule();
    };
    attach();
    return () => {
      window.cancelAnimationFrame(frame);
      window.cancelAnimationFrame(waitFrame);
      scroller?.removeEventListener('scroll', schedule);
      observer?.disconnect();
      window.removeEventListener('resize', schedule);
    };
  }, [scrollRef, headerRef]);
}
