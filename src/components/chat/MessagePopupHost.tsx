import React, { useEffect, useState } from 'react';
import { Users, X } from 'lucide-react';
import { MESSAGE_POPUP_EVENT, OPEN_CHAT_EVENT, type MessagePopup } from '../../services/messageAlerts';
import { readAdvanced } from '../../services/advancedSecurity';
import { UserAvatar } from '../UserAvatar';

/**
 * Settings > Notifications > Pop-up: a small banner at the top for a new message while another screen is
 * open. Tap opens the chat; it goes away by itself after 5 seconds. Locked chats never show their text.
 */
export const MessagePopupHost: React.FC<{ onOpen?: (popup: MessagePopup) => void }> = ({ onOpen }) => {
  const [popup, setPopup] = useState<MessagePopup | null>(null);
  useEffect(() => {
    const show = (event: Event) => setPopup((event as CustomEvent<MessagePopup>).detail || null);
    window.addEventListener(MESSAGE_POPUP_EVENT, show);
    return () => window.removeEventListener(MESSAGE_POPUP_EVENT, show);
  }, []);
  useEffect(() => {
    if (!popup) return;
    const timer = window.setTimeout(() => setPopup(null), 5000);
    return () => window.clearTimeout(timer);
  }, [popup]);
  if (!popup) return null;
  const locked = !popup.group && (readAdvanced()?.lockedChats || []).includes(popup.chatId);
  const text = locked ? 'New message' : popup.group && popup.sender ? `${popup.sender}: ${popup.text}` : popup.text;
  const open = () => {
    setPopup(null);
    onOpen?.(popup);
    window.dispatchEvent(new CustomEvent(OPEN_CHAT_EVENT, { detail: popup.group ? { groupId: popup.chatId } : { userId: popup.chatId } }));
  };
  return (
    <div role="status" aria-live="polite" data-testid="message-popup" className="fixed inset-x-0 top-[max(8px,env(safe-area-inset-top))] z-[130] flex justify-center px-3">
      <div className="flex w-full max-w-md items-center gap-3 rounded-lg border border-[#DADDE1] bg-white px-3 py-2.5 shadow-md">
        <button type="button" onClick={open} className="flex min-w-0 flex-1 items-center gap-3 text-left">
          {popup.group
            ? <span className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-[#E4E6EB] text-[#65676B]"><Users size={20} /></span>
            : <UserAvatar src={popup.avatar || ''} name={popup.title} size={40} />}
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[15px] font-bold text-[#1A1A1A]">{popup.title}</span>
            <span className="block truncate text-[14px] text-[#65676B]">{text || 'New message'}</span>
          </span>
        </button>
        <button type="button" onClick={() => setPopup(null)} aria-label="Close" className="grid h-8 w-8 shrink-0 place-items-center rounded-full text-[#65676B] hover:bg-[#F0F2F5]"><X size={18} /></button>
      </div>
    </div>
  );
};
