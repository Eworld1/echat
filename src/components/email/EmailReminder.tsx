import React, { useEffect, useRef, useState } from 'react';
import { MailWarning, X } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { useBackButton } from '../../hooks/useBackButton';
import { api, type AccountEmailView } from '../../services/api';
import { RECONNECTED_EVENT } from '../../services/connection';
import { EmailVerifyDialog } from './EmailVerifyDialog';

/**
 * "Verify Your Email" for accounts without a verified email: asked once after logging in; the server says
 * yes at most once a day (saved on the account). It can be closed and never blocks eChat.
 */
export const EmailReminder: React.FC = () => {
  const { user } = useAuth();
  const uid = user?.id || '';
  const answered = useRef('');
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<AccountEmailView | null>(null);
  useBackButton(open && !view, () => setOpen(false), 'email-reminder');

  useEffect(() => {
    setOpen(false); setView(null);
    if (!uid) return;
    let alive = true;
    const ask = () => {
      if (answered.current === uid) return;
      answered.current = uid;
      void api.claimEmailReminder().then(result => { if (alive && result.show) setOpen(true); })
        .catch(() => { answered.current = ''; /* offline / 2-step screen: ask again once connected */ });
    };
    const timer = window.setTimeout(ask, 2500);
    window.addEventListener(RECONNECTED_EVENT, ask);
    return () => { alive = false; window.clearTimeout(timer); window.removeEventListener(RECONNECTED_EVENT, ask); };
  }, [uid]);

  if (!user || !open) return null;
  if (view) return <EmailVerifyDialog view={view} onClose={() => { setView(null); setOpen(false); }} onVerified={() => { setView(null); setOpen(false); }} />;
  return (
    <div className="fixed inset-0 z-[9200] flex items-end justify-center bg-black/50 sm:items-center sm:p-4" onClick={() => setOpen(false)}>
      <div role="dialog" aria-modal="true" aria-labelledby="email-reminder-title" data-testid="email-reminder" onClick={event => event.stopPropagation()} className="w-full max-w-sm rounded-t-2xl bg-white p-5 text-[#1A1A1A] sm:rounded-2xl">
        <div className="flex items-start gap-3">
          <span className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-[#FFF4E0] text-[#9A5B00]"><MailWarning size={22} /></span>
          <h2 id="email-reminder-title" className="flex-1 pt-2 text-[17px] font-bold leading-tight">Verify Your Email — Important</h2>
          <button type="button" onClick={() => setOpen(false)} aria-label="Close" className="grid h-10 w-10 place-items-center rounded-full hover:bg-[#F0F2F5]"><X size={21} /></button>
        </div>
        <p className="mt-3 text-[15px] leading-snug text-[#3A3B3C]">Add and verify your email address to improve account security and unlock eligible Advanced Security features.</p>
        <button type="button" onClick={() => void api.getAccountEmail().then(setView).catch(() => setOpen(false))} className="mt-4 h-11 w-full rounded-md bg-[#0B5C3F] text-[15px] font-semibold text-white hover:bg-[#094A33]">Verify Email Now</button>
        <button type="button" onClick={() => setOpen(false)} className="mt-2 h-11 w-full rounded-md bg-[#E4E6EB] text-[15px] font-semibold text-[#1A1A1A] hover:bg-[#D8DADF]">Remind Me Later</button>
      </div>
    </div>
  );
};
