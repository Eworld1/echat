import React from 'react';
import { Download, MessageSquare, X } from 'lucide-react';

const STAY_KEY = 'echat_messenger_stay';

/** True when the person already chose "Stay Here" in this browser session. */
export const shouldAskOpenMessenger = () => {
  try { return sessionStorage.getItem(STAY_KEY) !== '1'; } catch { return true; }
};

/** Messages tab tapped: offer eChat Messenger (same account, same chats). */
export const OpenMessengerPrompt: React.FC<{ onStay: () => void; onClose: () => void }> = ({ onStay, onClose }) => {
  const stay = () => {
    try { sessionStorage.setItem(STAY_KEY, '1'); } catch { /* private mode */ }
    onStay();
  };
  return (
    <div className="fixed inset-0 z-[140] flex items-end justify-center bg-black/50 p-4 sm:items-center" onClick={onClose} role="dialog" aria-modal="true" aria-labelledby="open-messenger-title">
      <div className="w-full max-w-sm rounded-lg bg-white p-4" onClick={event => event.stopPropagation()}>
        <div className="flex items-start gap-3">
          <img src="/messenger/icon-192.png" alt="" className="h-12 w-12 rounded-lg" />
          <div className="min-w-0 flex-1">
            <p id="open-messenger-title" className="text-[17px] font-semibold leading-tight text-[#1A1A1A]">Open in eChat Messenger for faster chat?</p>
            <p className="mt-1 text-sm text-[#65676B]">Same account and same chats. Lighter on data.</p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="text-slate-400 hover:text-slate-700"><X size={20} /></button>
        </div>
        <div className="mt-4 space-y-2">
          <button type="button" onClick={() => { window.location.href = '/messenger?from=echat'; }} className="flex h-10 w-full items-center justify-center gap-2 rounded-md bg-[#0B5C3F] text-[15px] font-semibold text-white hover:bg-[#094A33]"><MessageSquare size={18} /> Open Messenger</button>
          <button type="button" onClick={stay} className="h-10 w-full rounded-md bg-[#E4E6EB] text-[15px] font-semibold text-[#1A1A1A] hover:bg-[#D8DADF]">Stay Here</button>
          <button type="button" onClick={openOrInstallMessenger} className="flex h-10 w-full items-center justify-center gap-2 rounded-md border border-[#DADDE1] text-[15px] font-semibold text-[#1A1A1A] hover:bg-[#F0F2F5]"><Download size={18} /> Install Messenger</button>
        </div>
      </div>
    </div>
  );
};

/** Messenger marks itself installed (same site, same storage) when it runs as an installed app. */
export const MESSENGER_INSTALLED_KEY = 'echat_messenger_installed';
export const isMessengerInstalled = () => {
  try { return localStorage.getItem(MESSENGER_INSTALLED_KEY) === '1'; } catch { return false; }
};
/** Installed → open it; not installed → Messenger with the install sheet open. */
export const openOrInstallMessenger = () => {
  window.location.href = isMessengerInstalled() ? '/messenger?from=echat' : '/messenger?install=1';
};

/** Permanent banner on Home and Messages: "Chat faster on eChat Messenger". */
export const MessengerBanner: React.FC<{ className?: string }> = ({ className = '' }) => {
  const installed = isMessengerInstalled();
  return (
    <div className={`flex items-center gap-3 border border-[#DADDE1] bg-white px-3 py-2 dark:border-white/10 dark:bg-[#242526] ${className}`}>
      <img src="/messenger/icon-192.png" alt="" className="h-9 w-9 shrink-0 rounded-lg" />
      <p className="min-w-0 flex-1 text-sm font-medium leading-tight text-[#1A1A1A] dark:text-slate-200">Chat faster on eChat Messenger</p>
      <button type="button" onClick={openOrInstallMessenger} className="flex h-8 shrink-0 items-center gap-1.5 rounded-md bg-[#0B5C3F] px-3 text-[13px] font-semibold text-white hover:bg-[#094A33]">
        {installed ? <><MessageSquare size={15} /> Open<span className="max-[419px]:hidden"> Messenger</span></> : <><Download size={15} /> Download<span className="max-[419px]:hidden"> Messenger</span></>}
      </button>
    </div>
  );
};
