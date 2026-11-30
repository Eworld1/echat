import React, { useEffect, useState } from 'react';
import { MessageCircle } from 'lucide-react';
import { checkConnection, useConnectionStatus } from '../services/connection';

/** Spinner shows at least this long before the Retry button appears. */
const MIN_SPINNER_MS = 3000;

interface ConnectionScreenProps {
  /** Show even when the watcher says "ok" (used by the error screen when a page could not load). */
  forced?: boolean;
  /** Custom Retry (e.g. reload the page). Default: check the connection again. */
  onRetry?: () => void;
}

/**
 * Full white "Connecting to eChat..." screen, shown on every page (Feed, Stories, Chat, Profile, Marketplace…)
 * while the internet or the eChat server can't be reached. No red error text. It hides by itself when the
 * connection is back, and the page underneath reloads its data.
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

  return (
    <div role="alertdialog" aria-modal="true" aria-labelledby="ec-connecting-title" aria-describedby="ec-connecting-text"
      className="fixed inset-0 z-[9000] flex flex-col bg-white px-6 text-[#1A1A1A]" style={{ colorScheme: 'light' }}>
      <div className="mx-auto flex w-full max-w-sm flex-1 flex-col items-center justify-center text-center">
        <span className="grid h-16 w-16 place-items-center rounded-full bg-[#0B5C3F]" aria-hidden="true">
          <MessageCircle size={32} color="#ffffff" fill="#ffffff" strokeWidth={1.5} />
        </span>
        <p className="mt-3 text-2xl font-bold text-[#1A1A1A]">eChat</p>

        <span className="mt-10 h-9 w-9 animate-spin rounded-full border-[3px] border-[#0B5C3F] border-t-transparent" aria-hidden="true" />
        <h1 id="ec-connecting-title" className="mt-5 text-lg font-semibold text-[#1A1A1A]">Connecting to eChat...</h1>
        <p id="ec-connecting-text" role="status" aria-live="polite" className="mt-1.5 text-sm leading-relaxed text-[#65676B]">
          {offline
            ? "You're offline. Check your connection and try again."
            : 'Checking your connection... Posts, friends and chat will appear when you are back online.'}
        </p>

        <div className="mt-8 h-12 w-full">
          {retryReady && (
            <button type="button" onClick={retry} className="h-12 w-full rounded-lg bg-[#0B5C3F] text-[15px] font-semibold text-white transition hover:bg-[#094A33] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0B5C3F] focus-visible:ring-offset-2">
              Retry
            </button>
          )}
        </div>
      </div>
      <p className="pb-[calc(20px+env(safe-area-inset-bottom))] text-center text-xs text-[#8A8D91]">eChat</p>
    </div>
  );
};
