import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Loader2, MailCheck, X } from 'lucide-react';
import { signInWithCustomToken } from 'firebase/auth';
import { useAuth } from '../../context/AuthContext';
import { useBackButton } from '../../hooks/useBackButton';
import { api, type AccountEmailView } from '../../services/api';
import { auth } from '../../services/firebase';
import { confirmIdentity, identityError, signInMethod } from '../security/identity';
import { CodeBoxes } from '../VerifyCode';

export const EMAIL_CHANGED_EVENT = 'echat:email-changed';

const field = 'h-12 w-full rounded-md border border-[#DADDE1] bg-white px-4 text-[16px] text-[#1A1A1A] outline-none focus:border-[#0B5C3F] focus:ring-1 focus:ring-[#0B5C3F]';
const button = 'flex h-11 w-full items-center justify-center gap-2 rounded-md bg-[#0B5C3F] text-[15px] font-semibold text-white hover:bg-[#094A33] disabled:opacity-60';

/**
 * Add, verify or change the account's email: type the address, get a 6-digit code by email, type it.
 * The eChat server decides everything; nothing counts as verified until the right code is accepted there.
 */
export const EmailVerifyDialog: React.FC<{ view: AccountEmailView; changing?: boolean; onClose: () => void; onVerified: (view: AccountEmailView) => void }> = ({ view, changing = false, onClose, onVerified }) => {
  const { user, updateUser } = useAuth();
  useBackButton(true, onClose, 'email-verify');
  const [step, setStep] = useState<'email' | 'code'>(view.pending && !changing ? 'code' : 'email');
  const [email, setEmail] = useState(changing ? '' : view.pending || view.email);
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [twoFactorCode, setTwoFactorCode] = useState('');
  const [needs, setNeeds] = useState({ password: false, twoFactor: false });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [wait, setWait] = useState(0);
  useEffect(() => { if (wait <= 0) return; const timer = window.setTimeout(() => setWait(wait - 1), 1000); return () => window.clearTimeout(timer); }, [wait]);

  const send = async () => {
    setBusy(true); setError('');
    try {
      if (needs.password) await confirmIdentity(password);
      const result = await api.sendEmailCode(email.trim(), twoFactorCode.trim());
      setEmail(result.email); setStep('code'); setCode(''); setWait(result.resendAfterSeconds || 60);
    } catch (err) {
      const problem = err as { code?: string; retryAfter?: number };
      if (problem.code === 'reauth-required') {
        if (signInMethod() === 'other') setError('To change your email, log out, log in again, then try once more.');
        else { setNeeds(current => ({ ...current, password: true })); setError(signInMethod() === 'google' ? 'Confirm with Google to continue.' : 'Enter your password to continue.'); }
      } else if (problem.code === 'two-factor-needed') { setNeeds(current => ({ ...current, twoFactor: true })); setError((err as Error).message); }
      else { if (problem.retryAfter && step === 'code') setWait(problem.retryAfter); setError(identityError(err)); }
    } finally { setBusy(false); }
  };

  const confirm = async (value: string) => {
    if (value.length !== 6 || busy) return;
    setBusy(true); setError('');
    try {
      const result = await api.confirmEmailCode(value);
      // The email changed: Firebase ends older logins, this keeps THIS phone signed in.
      if (result.keepSignedInToken) await signInWithCustomToken(auth, result.keepSignedInToken).catch(() => {});
      await auth.currentUser?.getIdToken(true).catch(() => '');
      if (user) updateUser({ ...user, email: result.email, emailVerified: true });
      window.dispatchEvent(new Event(EMAIL_CHANGED_EVENT));
      onVerified(result);
    } catch (err) { setError(err instanceof Error ? err.message : 'That code is not right.'); setCode(''); }
    finally { setBusy(false); }
  };

  // Drawn at the top of the page: Settings has its own form around the email card, and a form can't sit in a form.
  return createPortal(
    <div className="fixed inset-0 z-[9300] flex items-end justify-center bg-black/50 sm:items-center sm:p-4" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-label={changing ? 'Change email' : 'Verify email'} data-testid="email-dialog" onClick={event => event.stopPropagation()}
        className="max-h-[92dvh] w-full max-w-sm overflow-y-auto rounded-t-2xl bg-white p-5 text-[#1A1A1A] sm:rounded-2xl">
        <div className="flex items-center gap-3">
          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-[#E7F1EC] text-[#0B5C3F]"><MailCheck size={21} /></span>
          <h2 className="flex-1 text-[18px] font-bold">{changing ? 'Change email' : view.email ? 'Verify your email' : 'Add your email'}</h2>
          <button type="button" onClick={onClose} aria-label="Close" className="grid h-10 w-10 place-items-center rounded-full hover:bg-[#F0F2F5]"><X size={21} /></button>
        </div>

        {!view.sendingAvailable ? (
          <p role="alert" className="mt-4 text-[15px] leading-snug">eChat can't send email codes yet. Please try again later.</p>
        ) : step === 'email' ? (
          <form className="mt-4 space-y-3" onSubmit={event => { event.preventDefault(); event.stopPropagation(); void send(); }}>
            <p className="text-[14px] text-[#65676B]">{changing ? 'We will send a code to the new address. Your current email stays until you type that code. Your other devices will need to log in again.' : 'We will email you a 6-digit code.'}</p>
            <input type="email" required autoFocus value={email} onChange={event => setEmail(event.target.value)} aria-label="Email address" placeholder="Email address" autoComplete="email" className={field} />
            {needs.password && signInMethod() === 'password' && <input type="password" value={password} onChange={event => setPassword(event.target.value)} aria-label="Your password" placeholder="Your eChat password" autoComplete="current-password" className={field} />}
            {needs.twoFactor && <input value={twoFactorCode} onChange={event => setTwoFactorCode(event.target.value.slice(0, 20))} aria-label="Two-factor code" placeholder="Two-factor code" autoComplete="one-time-code" className={field} />}
            {error && <p role="alert" className="text-sm font-semibold text-[#C62828]">{error}</p>}
            <button type="submit" disabled={busy || !email.trim()} className={button}>{busy && <Loader2 size={17} className="animate-spin" />}Send code</button>
          </form>
        ) : (
          <form className="mt-4 space-y-3" onSubmit={event => { event.preventDefault(); event.stopPropagation(); void confirm(code); }}>
            <p className="text-[14px] text-[#65676B]">Type the 6-digit code we sent to <b className="break-all text-[#1A1A1A]">{email}</b>. It works for 10 minutes. Check your spam folder too.</p>
            <CodeBoxes value={code} onChange={setCode} onComplete={value => void confirm(value)} disabled={busy} invalid={Boolean(error)} />
            {error && <p role="alert" className="text-center text-sm font-semibold text-[#C62828]">{error}</p>}
            <button type="submit" disabled={busy || code.length !== 6} className={button}>{busy && <Loader2 size={17} className="animate-spin" />}Verify</button>
            <div className="flex justify-between text-sm font-semibold text-[#0B5C3F]">
              <button type="button" onClick={() => { setStep('email'); setError(''); }}>Use another email</button>
              <button type="button" disabled={busy || wait > 0} onClick={() => void send()} className="disabled:text-[#8A8D91]">{wait > 0 ? `Resend code in ${wait}s` : 'Resend code'}</button>
            </div>
          </form>
        )}
      </div>
    </div>,
    document.body
  );
};
