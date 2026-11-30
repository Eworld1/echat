import React, { useEffect, useState } from 'react';
import { EchatLogo } from './EchatLogo';
import { BrandFooter } from './BrandFooter';

/** After this long the screen says "Still connecting..." and offers "Try Again". */
const SLOW_MS = 8000;

interface LoadingScreenProps {
  /** Fade out (the splash leaving). */
  leaving?: boolean;
  /** Line under "Echat". */
  message?: string;
  /** "Try Again" action. Default: reload the page. */
  onTryAgain?: () => void;
  /** Show "Still connecting..." + "Try Again" right away (the connection screen uses this). */
  slow?: boolean;
  /** Override for the slow line. */
  slowMessage?: string;
}

/**
 * Echat opening / loading screen: white page, the official logo big in the middle, "Echat" and
 * "Connecting to Echat...". If it takes long: "Still connecting..." + "Try Again". Never shows error text.
 */
export const LoadingScreen: React.FC<LoadingScreenProps> = ({ leaving = false, message = 'Connecting to Echat...', onTryAgain, slow, slowMessage = 'Still connecting...' }) => {
  const [timedOut, setTimedOut] = useState(false);
  useEffect(() => {
    if (slow !== undefined) return;
    const timer = window.setTimeout(() => setTimedOut(true), SLOW_MS);
    return () => window.clearTimeout(timer);
  }, [slow]);
  const showSlow = slow ?? timedOut;
  const tryAgain = onTryAgain || (() => window.location.reload());

  return (
    <div role="status" aria-live="polite" className="fixed inset-0 z-[10000] flex flex-col items-center justify-center bg-white px-6 text-center transition-opacity duration-500"
      style={{ opacity: leaving ? 0 : 1, colorScheme: 'light' }}>
      <EchatLogo size={128} />
      <p className="mt-5 text-[28px] font-bold leading-none text-[#1A1A1A]">Echat</p>
      <p className="mt-3 text-sm text-[#65676B]">{showSlow ? slowMessage : message}</p>
      <div className="mt-6 h-11 w-full max-w-[240px]">
        {showSlow && (
          <button type="button" onClick={tryAgain} className="h-11 w-full rounded-lg bg-[#0B5C3F] text-[15px] font-semibold text-white hover:bg-[#094A33] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0B5C3F] focus-visible:ring-offset-2">
            Try Again
          </button>
        )}
      </div>
      <BrandFooter fixed />
    </div>
  );
};
