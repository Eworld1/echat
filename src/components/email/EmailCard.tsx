import React, { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, Loader2 } from 'lucide-react';
import { api, type AccountEmailView } from '../../services/api';
import { EmailVerifyDialog, EMAIL_CHANGED_EVENT } from './EmailVerifyDialog';

/** Settings > Account: the email, whether it is verified (as the eChat server sees it), and what to do next. */
export const EmailCard: React.FC = () => {
  const [view, setView] = useState<AccountEmailView | null>(null);
  const [error, setError] = useState('');
  const [dialog, setDialog] = useState<null | 'verify' | 'change'>(null);
  const load = useCallback(async () => {
    try { setView(await api.getAccountEmail()); setError(''); }
    catch (err) { setError(err instanceof Error ? err.message : 'Could not load your email.'); }
  }, []);
  useEffect(() => { void load(); window.addEventListener(EMAIL_CHANGED_EVENT, load); return () => window.removeEventListener(EMAIL_CHANGED_EVENT, load); }, [load]);

  const verified = view?.status === 'verified';
  return (
    <div id="account-email" data-testid="email-card" className="rounded-md border border-[#DADDE1] bg-white p-4">
      <p className="text-xs font-bold uppercase tracking-wider text-slate-700">Account Email</p>
      {!view ? (
        <p className="mt-2 text-sm text-slate-500">{error ? <>{error} <button type="button" onClick={() => void load()} className="font-semibold text-[#0B5C3F] underline">Try again</button></> : <span className="inline-flex items-center gap-2"><Loader2 size={15} className="animate-spin" />Loading…</span>}</p>
      ) : (
        <>
          <p className="mt-1 break-all text-[15px] font-semibold text-[#1A1A1A]">{view.email || 'No email on this account'}</p>
          <p data-testid="email-status" className={`mt-1 flex items-center gap-1.5 text-sm font-semibold ${verified ? 'text-[#0B5C3F]' : 'text-[#9A5B00]'}`}>
            {verified ? <><CheckCircle2 size={16} />Verified</> : <><AlertTriangle size={16} />{view.status === 'none' ? 'No email added' : 'Not verified'}</>}
          </p>
          {!verified && <p className="mt-1 text-[13px] text-slate-500">Add and verify your email address to improve account security and unlock eligible Advanced Security features.</p>}
          <div className="mt-3 flex flex-wrap gap-2">
            {!verified && <button type="button" onClick={() => setDialog('verify')} className="h-10 rounded-md bg-[#0B5C3F] px-4 text-sm font-semibold text-white hover:bg-[#094A33]">{view.status === 'none' ? 'Add Email' : 'Verify Email'}</button>}
            {view.status !== 'none' && view.canChange && <button type="button" onClick={() => setDialog('change')} className="h-10 rounded-md bg-[#E4E6EB] px-4 text-sm font-semibold text-[#1A1A1A] hover:bg-[#D8DADF]">Change Email</button>}
          </div>
          {view.google && <p className="mt-2 text-[13px] text-slate-500">You sign in with Google, so this email is managed by Google.</p>}
        </>
      )}
      {dialog && view && <EmailVerifyDialog view={view} changing={dialog === 'change'} onClose={() => { setDialog(null); void load(); }} onVerified={next => { setView(next); setDialog(null); }} />}
    </div>
  );
};
