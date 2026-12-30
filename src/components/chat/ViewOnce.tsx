import React, { useEffect, useRef, useState } from 'react';
import { friendlyError } from '../../services/friendlyError';
import { Loader2, Mic, X } from 'lucide-react';
import { api, type DirectMessage } from '../../services/api';
import { assetUrl } from '../../services/apiBase';
import { holdNativeSecure, nativeScreenBlocking } from '../../services/nativePrivacy';

const BLUE = '#1877F2';

/** The "1 in a circle" view-once mark (like WhatsApp). */
const OnceMark: React.FC<{ opened?: boolean }> = ({ opened }) => (
  <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full border-2 text-[12px] font-bold" style={{ borderColor: opened ? '#8696A0' : BLUE, color: opened ? '#8696A0' : BLUE, borderStyle: opened ? 'dashed' : 'solid' }}>1</span>
);

/**
 * View once (Advanced Security): the receiver taps to open the photo / voice note one time; after that the
 * server removes it and both people see "Opened". The sender can't open it again either.
 */
export const ViewOnceBubble: React.FC<{ message: DirectMessage; isMine: boolean; meta: React.ReactNode; bubbleClass: string }> = ({ message, isMine, meta, bubbleClass }) => {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [shown, setShown] = useState<null | { kind: 'photo' | 'voice'; url: string }>(null);
  const kind = message.viewOnce === 'voice' ? 'voice' : 'photo';
  const label = kind === 'voice' ? 'Voice message' : 'Photo';
  const [openedHere, setOpenedHere] = useState(false);
  const opened = Boolean(message.viewedAt) || openedHere;
  // Echat Android app: screenshots and screen recording are blocked BEFORE it is opened (the server removes it
  // after one view), and stay blocked until it is closed. If the app can't block them, it is not opened.
  const protection = useRef<null | (() => void)>(null);
  const endProtection = () => { protection.current?.(); protection.current = null; };
  useEffect(() => endProtection, []);
  const close = () => { setShown(null); endProtection(); };

  const open = async () => {
    if (isMine || opened || busy) return;
    setBusy(true); setError('');
    try {
      if (nativeScreenBlocking()) {
        const hold = await holdNativeSecure();
        protection.current = hold.release;
        if (!hold.secure) { endProtection(); throw new Error('Screenshot protection could not be turned on, so it was not opened. It can still be opened later.'); }
      }
      const content = await api.openViewOnce(message._id);
      const url = content.text?.startsWith('[VOICE]') ? content.text.slice(7)
        : content.text?.startsWith('[IMAGE]') ? content.text.slice(7)
        : content.mediaUrl || content.attachments?.[0]?.url || '';
      if (!url) throw new Error('This was already removed.');
      setShown({ kind, url: assetUrl(url) });
      setOpenedHere(true); // it can't be opened again, even before the server's update arrives
    } catch (err) { endProtection(); setError(friendlyError(err, 'Could not open it.')); if ((err as { status?: number })?.status === 410) setOpenedHere(true); }
    finally { setBusy(false); }
  };

  return <>
    <button type="button" onClick={() => void open()} disabled={isMine || opened || busy} data-testid="view-once" data-message-id={message._id} aria-label={opened ? `${label} opened` : isMine ? `${label}, view once` : `Open ${label.toLowerCase()} (view once)`}
      className={`${bubbleClass} flex min-w-[190px] items-center gap-2.5 px-2.5 py-2 text-left disabled:cursor-default`}>
      {busy ? <Loader2 size={22} className="animate-spin" style={{ color: BLUE }} /> : <OnceMark opened={opened} />}
      <span className="min-w-0 flex-1">
        <span className={`block text-[14.5px] font-medium ${opened ? 'italic text-[#667781]' : ''}`}>{opened ? 'Opened' : label}</span>
        {error ? <span role="alert" className="block text-[12px] text-[#C62828]">{error}</span> : !opened && <span className="block text-[12px] text-[#667781]">{isMine ? 'View once' : 'Tap to view once'}</span>}
      </span>
      <span className="self-end">{meta}</span>
    </button>
    {shown && (
      <div role="dialog" aria-modal="true" aria-label={`View once ${label.toLowerCase()}`} data-testid="view-once-open" data-protect="" className="fixed inset-0 z-[9400] flex flex-col bg-black">
        <div className="flex items-center gap-3 px-3 py-3 text-white">
          <button type="button" onClick={close} aria-label="Close" className="grid h-10 w-10 place-items-center rounded-full hover:bg-white/10"><X size={24} /></button>
          <span className="text-[15px] font-semibold">View once · it is removed when you close it</span>
        </div>
        <div className="grid min-h-0 flex-1 place-items-center p-3">
          {shown.kind === 'photo'
            ? <img src={shown.url} alt="View once photo" draggable={false} onContextMenu={event => event.preventDefault()} className="max-h-full max-w-full select-none object-contain" />
            : <div className="flex w-full max-w-sm flex-col items-center gap-4 text-white"><span className="grid h-20 w-20 place-items-center rounded-full" style={{ backgroundColor: BLUE }}><Mic size={36} /></span><audio src={shown.url} controls autoPlay controlsList="nodownload noplaybackrate" className="w-full" /></div>}
        </div>
      </div>
    )}
  </>;
};
