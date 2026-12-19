import React from 'react';
import { Download, MessageSquare, X } from 'lucide-react';
import { isChatInstalled, useChatInstalled } from '../services/chatInstall';

const STAY_KEY = 'echat_messenger_stay';

/** True when the person already chose "Stay Here" in this browser session. */
export const shouldAskOpenMessenger = () => {
  try { return sessionStorage.getItem(STAY_KEY) !== '1'; } catch { return true; }
};

/** Messages tab tapped: offer Echat Chat (same account, same chats). */
export const OpenMessengerPrompt: React.FC<{ onStay: () => void; onClose: () => void }> = ({ onStay, onClose }) => {
  // Echat Chat already installed on this device: no install button at all.
  const installed = useChatInstalled();
  const stay = () => {
    try { sessionStorage.setItem(STAY_KEY, '1'); } catch { /* private mode */ }
    onStay();
  };
  return (
    <div className="fixed inset-0 z-[140] flex items-end justify-center bg-black/50 p-4 sm:items-center" onClick={onClose} role="dialog" aria-modal="true" aria-labelledby="open-messenger-title">
      <div className="w-full max-w-sm rounded-lg bg-white p-4" onClick={event => event.stopPropagation()}>
        <div className="flex items-start gap-3">
          <img src="/chat/icon-192.png" alt="" className="h-12 w-12" />
          <div className="min-w-0 flex-1">
            <p id="open-messenger-title" className="text-[17px] font-semibold leading-tight text-[#1A1A1A]">Open in Echat Chat for faster chat?</p>
            <p className="mt-1 text-sm text-[#65676B]">Same account and same chats. Lighter on data.</p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="text-slate-400 hover:text-slate-700"><X size={20} /></button>
        </div>
        <div className="mt-4 space-y-2">
          <button type="button" onClick={() => { window.location.href = '/chat?from=echat'; }} className="flex h-10 w-full items-center justify-center gap-2 rounded-md bg-[#0B5C3F] text-[15px] font-semibold text-white hover:bg-[#094A33]"><MessageSquare size={18} /> Open Echat Chat</button>
          <button type="button" onClick={stay} className="h-10 w-full rounded-md bg-[#E4E6EB] text-[15px] font-semibold text-[#1A1A1A] hover:bg-[#D8DADF]">Stay Here</button>
          {!installed && <button type="button" onClick={openOrInstallMessenger} data-testid="prompt-install" className="flex h-10 w-full items-center justify-center gap-2 rounded-md border border-[#DADDE1] text-[15px] font-semibold text-[#1A1A1A] hover:bg-[#F0F2F5]"><Download size={18} /> Install Echat Chat</button>}
        </div>
      </div>
    </div>
  );
};

/** Echat Chat (the separate app at /chat) was really installed on this device: see services/chatInstall.ts. */
export const isMessengerInstalled = isChatInstalled;
/** Installed → open it; not installed → Messenger with the install sheet open. */
export const openOrInstallMessenger = () => {
  window.location.href = isMessengerInstalled() ? '/chat?from=echat' : '/chat?install=1';
};
