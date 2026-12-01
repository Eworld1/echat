import React, { useEffect } from 'react';

/**
 * eChat's own confirm box for Live (never the browser's confirm(), which shows the website address).
 * Grey Cancel, green action. Esc / tapping outside cancels.
 */
export const LiveConfirm: React.FC<{
  open: boolean;
  title: string;
  text: string;
  confirmLabel: string;
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}> = ({ open, title, text, confirmLabel, busy, onConfirm, onCancel }) => {
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape' && !busy) onCancel(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, busy, onCancel]);
  if (!open) return null;
  return (
    <div className="ec-human fixed inset-0 z-[10001] grid place-items-center bg-black/60 p-4" role="presentation" onClick={() => { if (!busy) onCancel(); }}>
      <section role="alertdialog" aria-modal="true" aria-labelledby="live-confirm-title" aria-describedby="live-confirm-text" onClick={event => event.stopPropagation()} className="w-full max-w-sm rounded-lg bg-white p-5 text-[#1A1A1A]">
        <h2 id="live-confirm-title" className="text-lg font-bold">{title}</h2>
        <p id="live-confirm-text" className="mt-2 text-sm leading-6 text-[#65676B]">{text}</p>
        <div className="mt-5 flex gap-2">
          <button type="button" onClick={onCancel} disabled={busy} className="h-11 flex-1 rounded-lg bg-[#E4E6EB] text-sm font-semibold text-[#1A1A1A] hover:bg-[#D8DADF] disabled:opacity-60">Cancel</button>
          <button type="button" onClick={onConfirm} disabled={busy} className="h-11 flex-1 rounded-lg bg-[#0B5C3F] text-sm font-semibold text-white hover:bg-[#094A33] disabled:opacity-60">{busy ? 'Please wait…' : confirmLabel}</button>
        </div>
      </section>
    </div>
  );
};

/** Small dark toast at the bottom; disappears by itself after 3 s. */
export const LiveToast: React.FC<{ message: string; onDone: () => void }> = ({ message, onDone }) => {
  useEffect(() => {
    if (!message) return;
    const timer = window.setTimeout(onDone, 3000);
    return () => window.clearTimeout(timer);
  }, [message, onDone]);
  if (!message) return null;
  return <p role="status" className="fixed bottom-[calc(env(safe-area-inset-bottom)+1.5rem)] left-1/2 z-[10002] max-w-[90vw] -translate-x-1/2 rounded-lg bg-[#1A1A1A] px-4 py-3 text-sm font-semibold text-white">{message}</p>;
};
