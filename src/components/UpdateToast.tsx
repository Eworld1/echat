import React, { useState } from 'react';
import { RefreshCw, X } from 'lucide-react';
import { useUpdateAvailable } from '../services/appUpdate';

/**
 * Small toast at the top, under the header (never over the chat message box): "New update available · Refresh". Never forces a reload; closing it keeps the
 * current version running (the new one loads the next time the app is opened or refreshed).
 */
export const UpdateToast: React.FC = () => {
  const available = useUpdateAvailable();
  const [closed, setClosed] = useState(false);
  if (!available || closed) return null;
  return (
    <div role="status" aria-live="polite" data-testid="update-toast"
      className="fixed top-[calc(64px+env(safe-area-inset-top))] left-1/2 z-[8500] flex w-[calc(100%-24px)] max-w-sm -translate-x-1/2 items-center gap-2 rounded-lg bg-[#1A1A1A] py-2 pl-4 pr-2 text-sm text-white shadow-[0_2px_8px_rgba(0,0,0,0.25)]"
      style={{ colorScheme: 'light' }}>
      <span className="min-w-0 flex-1">New update available</span>
      <button type="button" onClick={() => window.location.reload()} className="flex h-8 shrink-0 items-center gap-1.5 rounded-md px-2.5 font-semibold text-[#8FD6B4] hover:bg-white/10">
        <RefreshCw size={15} strokeWidth={2.5} /> Refresh
      </button>
      <button type="button" onClick={() => setClosed(true)} aria-label="Not now" className="grid h-8 w-8 shrink-0 place-items-center rounded-md text-white/80 hover:bg-white/10">
        <X size={16} />
      </button>
    </div>
  );
};
