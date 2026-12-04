import React, { lazy } from 'react';
import { RefreshCw } from 'lucide-react';
import { checkForUpdate, markUpdateAvailable } from '../services/appUpdate';

/**
 * lazy() that never crashes the app. A page is downloaded the first time it opens. After a new version
 * goes live, the old version's page files are gone, so an open (old) tab can no longer download them;
 * the network can also drop. Instead of the whole app failing, only that section shows a small card with
 * Refresh (the rest of the app, an open chat, the feed… keep working), and the update toast appears.
 */
const PageCouldNotLoad: React.FC = () => {
  const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
  return (
    <div role="status" className="mx-auto my-6 w-full max-w-sm rounded-lg border border-[#DADDE1] bg-white p-5 text-center text-[#1A1A1A] dark:border-white/10 dark:bg-[#242526] dark:text-white">
      <p className="font-semibold">{offline ? 'No internet connection' : 'Echat was updated'}</p>
      <p className="mt-1 text-sm text-[#65676B] dark:text-slate-300">{offline ? 'This part opens when you are back online.' : 'Refresh to open this part with the new version.'}</p>
      <button type="button" onClick={() => window.location.reload()} className="mt-4 inline-flex h-10 items-center gap-2 rounded-md bg-[#0B5C3F] px-4 text-sm font-semibold text-white hover:bg-[#094A33]">
        <RefreshCw size={16} /> Refresh
      </button>
    </div>
  );
};

const wait = (ms: number) => new Promise(resolve => window.setTimeout(resolve, ms));

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function lazyPage<T extends React.ComponentType<any>>(load: () => Promise<{ default: T }>) {
  return lazy(async () => {
    try {
      return await load();
    } catch {
      // A short network drop: one more try.
      await wait(1500);
      try {
        return await load();
      } catch {
        if (await checkForUpdate()) markUpdateAvailable();
        return { default: PageCouldNotLoad as unknown as T };
      }
    }
  });
}
