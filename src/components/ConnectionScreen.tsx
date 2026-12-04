import React, { useEffect, useState } from 'react';
import { EchatLogo } from './EchatLogo';
import { checkConnection, useConnectionStatus } from '../services/connection';

/** "Connecting to Echat..." shows at least this long before "Still connecting..." + "Try Again". */
const MIN_SPINNER_MS = 3000;

interface ConnectionScreenProps {
  /** Show even when the watcher says "ok" (used by the error screen when a page could not load). */
  forced?: boolean;
  /** Custom Retry (e.g. reload the page). Default: check the connection again. */
  onRetry?: () => void;
}

/**
 * No internet / server busy (for example while a new version is being put live): a thin "Connecting to
 * Echat…" bar at the top. The app never disappears behind a full screen; everything already loaded stays
 * on show and usable, and the page refreshes its data when the connection is back.
 * Only the last-resort error screen (`forced`, a page that could not load at all) is full screen.
 * Sits under calls (z 9999) and Go Live (z 10000) so it never covers an active call or live video.
 */
export const ConnectionScreen: React.FC<ConnectionScreenProps> = ({ forced = false, onRetry }) => {
  const status = useConnectionStatus();
  const visible = forced || status !== 'ok';
  const offline = status === 'offline' || (typeof navigator !== 'undefined' && navigator.onLine === false);
  const [retryReady, setRetryReady] = useState(false);
  const [attempt, setAttempt] = useState(0);

  // Each time the screen appears (and after each Retry) keep the spinner for at least 3 seconds.
  useEffect(() => {
    if (!visible) { setRetryReady(false); return; }
    setRetryReady(false);
    const timer = window.setTimeout(() => setRetryReady(true), MIN_SPINNER_MS);
    return () => window.clearTimeout(timer);
  }, [visible, attempt]);

  if (!visible) return null;

  const retry = () => {
    setAttempt(value => value + 1);
    if (onRetry) onRetry(); else void checkConnection();
  };

  // A page could not load at all (last-resort error screen): the full screen is all there is to show.
  if (forced) {
    return (
      <div role="alertdialog" aria-modal="true" aria-labelledby="ec-connecting-title" aria-describedby="ec-connecting-text"
        className="fixed inset-0 z-[9000] flex flex-col items-center justify-center bg-white px-6 text-center text-[#1A1A1A]" style={{ colorScheme: 'light' }}>
        <EchatLogo size={128} />
        <p className="mt-5 text-[28px] font-bold leading-none text-[#1A1A1A]">Echat</p>
        <h1 id="ec-connecting-title" className="mt-3 text-sm font-normal text-[#65676B]">{offline ? 'No internet connection' : retryReady ? 'Still connecting...' : 'Connecting to Echat...'}</h1>
        <p id="ec-connecting-text" role="status" aria-live="polite" className="mt-1 max-w-[300px] text-[13px] leading-relaxed text-[#65676B]">
          {offline ? 'Check your mobile data or Wi-Fi and try again.' : 'Posts, friends and chat will appear when you are back online.'}
        </p>
        <div className="mt-6 h-11 w-full max-w-[240px]">
          {retryReady && (
            <button type="button" onClick={retry} className="h-11 w-full rounded-lg bg-[#0B5C3F] text-[15px] font-semibold text-white transition hover:bg-[#094A33] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0B5C3F] focus-visible:ring-offset-2">
              Try Again
            </button>
          )}
        </div>
      </div>
    );
  }

  // Normal case (no internet, or the server is busy / updating): a thin bar at the top. The page stays on
  // screen with everything already loaded (posts, chats, people); it refreshes when the connection is back.
  return (
    <div role="status" aria-live="polite" data-testid="connection-bar"
      className="fixed inset-x-0 top-0 z-[9000] flex items-center justify-center gap-2 bg-[#1A1A1A] px-3 pb-1.5 pt-[max(0.375rem,env(safe-area-inset-top))] text-[13px] text-white" style={{ colorScheme: 'light' }}>
      {!offline && <span aria-hidden="true" className="h-3.5 w-3.5 shrink-0 animate-spin rounded-full border-2 border-white/30 border-t-white" />}
      <span className="min-w-0 truncate">{offline ? 'No internet connection. Showing what you already have.' : retryReady ? 'Still connecting to Echat…' : 'Connecting to Echat…'}</span>
      {retryReady && <button type="button" onClick={retry} className="shrink-0 rounded px-1.5 py-0.5 font-semibold text-[#8FD6B4] underline-offset-2 hover:underline">Try again</button>}
    </div>
  );
};
