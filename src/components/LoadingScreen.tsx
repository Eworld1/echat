import React, { useEffect, useState } from 'react';
import { EchatLogo } from './EchatLogo';
import { BrandFooter } from './BrandFooter';

/** Only if the app is somehow still not open after this long: a small real "Retry" (never fake loading text). */
const STUCK_MS = 10000;

interface LoadingScreenProps {
  /** Fade out (the splash leaving). */
  leaving?: boolean;
  /** Retry action. Default: reload the page. */
  onTryAgain?: () => void;
}

/**
 * eChat opening screen, like Facebook's: plain white (dark in Dark Mode), the green eChat logo in the
 * middle, "from Eworld (LEK GOD)" at the bottom. Nothing else: no "Connecting…", no "Loading…".
 * It shows for at most ~1.5 s; the app never waits for the network behind it.
 */
export const LoadingScreen: React.FC<LoadingScreenProps> = ({ leaving = false, onTryAgain }) => {
  const [stuck, setStuck] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setStuck(true), STUCK_MS);
    return () => window.clearTimeout(timer);
  }, []);
  const offline = typeof navigator !== 'undefined' && navigator.onLine === false;

  return (
    <div role="img" aria-label="eChat" data-testid="splash" className="fixed inset-0 z-[10000] flex flex-col items-center justify-center bg-white px-6 text-center transition-opacity duration-200 dark:bg-[#18191A]"
      style={{ opacity: leaving ? 0 : 1 }}>
      <EchatLogo size={96} />
      {stuck && (
        <button type="button" onClick={onTryAgain || (() => window.location.reload())} className="absolute bottom-[calc(96px+env(safe-area-inset-bottom))] rounded-md px-4 py-2 text-sm font-semibold text-[#0B5C3F] hover:bg-[#F0F2F5] dark:text-[#6fcf9f] dark:hover:bg-white/10">
          {offline ? 'No connection · Retry' : 'Retry'}
        </button>
      )}
      <BrandFooter fixed />
    </div>
  );
};
