import React, { useEffect, useState } from 'react';
import { Loader2, ShieldCheck } from 'lucide-react';
import { api, TWO_STEP_REQUIRED_EVENT } from '../../services/api';
import { useAuth } from '../../context/AuthContext';
import { RECONNECTED_EVENT } from '../../services/connection';

/**
 * 2-step login on a new device: the server refuses everything (403 "2fa-required") until the code from the
 * authenticator app, an email code or a recovery code is entered here. Nothing of the account shows behind it.
 */
export const TwoStepGate: React.FC = () => {
  const { user, logout } = useAuth();
  const [open, setOpen] = useState(false);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  // 'lockdown' = Suspicious Login Lockdown (3 wrong passwords from a new device): only the emailed code works.
  const [reason, setReason] = useState('');

  useEffect(() => {
    const show = (event: Event) => { setReason((event as CustomEvent<{ reason?: string }>).detail?.reason || ''); setOpen(true); };
    window.addEventListener(TWO_STEP_REQUIRED_EVENT, show);
    return () => window.removeEventListener(TWO_STEP_REQUIRED_EVENT, show);
  }, []);
  useEffect(() => { if (!user) { setOpen(false); setCode(''); setError(''); setNote(''); setReason(''); } }, [user]);
  const emailMe = async () => {
    setBusy('email'); setError(''); setNote('');
    try { const result = await api.securityCall<{ sent: boolean; to: string }>('/2fa/email-code'); setNote(`We sent a code to ${result.to}.`); }
    catch (err) { setError(err instanceof Error ? err.message : 'Could not send the email.'); }
    finally { setBusy(''); }
  };
  const lockdown = reason === 'lockdown';
  // Lockdown: the code goes to the account owner's email straight away.
  const [autoSent, setAutoSent] = useState(false);
  useEffect(() => { if (open && lockdown && user && !autoSent) { setAutoSent(true); void emailMe(); } }, [open, lockdown, user, autoSent]);
  if (!open || !user) return null;

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!code.trim()) return;
    setBusy('code'); setError('');
    try {
      await api.securityCall<{ ok: boolean; recoveryCodesLeft: number }>('/2fa/challenge', 'POST', { code: code.trim() });
      setOpen(false); setCode('');
      window.dispatchEvent(new Event(RECONNECTED_EVENT)); // load everything that was refused before
    } catch (err) {
      setError(err instanceof Error ? err.message : 'That code is not right. Try again.');
    } finally { setBusy(''); }
  };


  return (
    <div role="dialog" aria-modal="true" aria-labelledby="two-step-title" data-testid="two-step-gate" className="fixed inset-0 z-[9500] flex items-center justify-center bg-white p-5 dark:bg-[#18191A]">
      <form onSubmit={submit} className="w-full max-w-sm text-center text-[#1A1A1A] dark:text-white">
        <span className="mx-auto grid h-14 w-14 place-items-center rounded-full bg-[#E7F1EC] text-[#0B5C3F]"><ShieldCheck size={28} /></span>
        <h1 id="two-step-title" className="mt-4 text-[22px] font-bold">Enter your login code</h1>
        <p className="mt-2 text-sm text-[#65676B] dark:text-slate-300">{lockdown ? `${user.name}'s account is locked for new devices after 3 wrong passwords. Type the 6-digit code we emailed to the account owner.` : `2-step login is on for ${user.name}. Open your authenticator app and type the 6-digit code for eChat, or use an email code or a recovery code.`}</p>
        <input value={code} onChange={event => setCode(event.target.value.slice(0, 20))} autoFocus inputMode="text" autoComplete="one-time-code" aria-label="Login code" placeholder="6-digit code"
          className="mt-5 h-12 w-full rounded-lg border border-[#DADDE1] bg-white px-4 text-center text-[20px] tracking-[0.3em] outline-none focus:border-[#0B5C3F] dark:border-white/15 dark:bg-[#242526]" />
        {error && <p role="alert" className="mt-2 text-sm font-semibold text-[#C62828]">{error}</p>}
        {note && <p role="status" className="mt-2 text-sm text-[#0B5C3F]">{note}</p>}
        <button type="submit" disabled={busy !== '' || !code.trim()} className="mt-4 flex h-11 w-full items-center justify-center gap-2 rounded-lg bg-[#0B5C3F] text-[15px] font-semibold text-white hover:bg-[#094A33] disabled:opacity-60">
          {busy === 'code' && <Loader2 size={17} className="animate-spin" />}Continue
        </button>
        <button type="button" onClick={() => void emailMe()} disabled={busy !== ''} className="mt-2 h-10 w-full rounded-lg text-sm font-semibold text-[#0B5C3F] hover:bg-[#F0F2F5] disabled:opacity-60 dark:hover:bg-white/10">
          {busy === 'email' ? 'Sending…' : 'Email me a code'}
        </button>
        <button type="button" onClick={() => void logout()} className="mt-1 h-10 w-full rounded-lg text-sm font-semibold text-[#65676B] hover:bg-[#F0F2F5] dark:hover:bg-white/10">Log out</button>
        {!lockdown && <p className="mt-4 text-xs text-[#65676B]">Lost your phone? Type one of the recovery codes you saved when you turned 2-step login on.</p>}
      </form>
    </div>
  );
};
