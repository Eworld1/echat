import React, { useEffect, useRef, useState } from 'react';
import { ArrowLeft, Loader2, MailCheck, Smartphone } from 'lucide-react';

/** Shared look for the login / sign-up / reset screens (exact hex so the dark theme never repaints them). */
export const AUTH_GREEN = 'text-[#0B5C3F]';
export const AUTH_LIGHT = { colorScheme: 'light' } as const;
export const authInputClass = 'peer h-12 w-full rounded-md border border-[#DADDE1] bg-[#ffffff] pl-11 pr-4 text-[16px] text-[#1A1A1A] outline-none transition placeholder:text-[#8A8D91]! focus:border-[#0B5C3F] focus:ring-1 focus:ring-[#0B5C3F]';
export const authIconClass = 'pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-[#65676B] transition peer-focus:text-[#0B5C3F]';
export const authGoldButton = 'relative flex h-12 w-full items-center justify-center gap-2 rounded-md bg-[#0B5C3F] text-[17px] font-bold text-[#ffffff] transition hover:bg-[#094A33] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0B5C3F] focus-visible:ring-offset-2 disabled:cursor-wait disabled:opacity-70';

/** Six boxes, one digit each: auto-advance, backspace goes back, paste / SMS autofill fills all six. */
export const CodeBoxes: React.FC<{ value: string; onChange: (code: string) => void; onComplete?: (code: string) => void; disabled?: boolean; invalid?: boolean }> = ({ value, onChange, onComplete, disabled, invalid }) => {
  const refs = useRef<Array<HTMLInputElement | null>>([]);
  useEffect(() => { refs.current[0]?.focus(); }, []);

  const setDigits = (digits: string, focusIndex: number) => {
    const next = digits.replace(/\D/g, '').slice(0, 6);
    onChange(next);
    refs.current[Math.min(focusIndex, 5)]?.focus();
    if (next.length === 6) onComplete?.(next);
  };

  return (
    <div className="flex justify-center gap-2 sm:gap-2.5" role="group" aria-label="SMS code">
      {Array.from({ length: 6 }, (_, index) => (
        <input
          key={index}
          ref={element => { refs.current[index] = element; }}
          value={value[index] || ''}
          disabled={disabled}
          inputMode="numeric"
          autoComplete={index === 0 ? 'one-time-code' : 'off'}
          aria-label={`Digit ${index + 1}`}
          maxLength={index === 0 ? 6 : 1}
          style={AUTH_LIGHT}
          onFocus={event => event.target.select()}
          onChange={event => {
            const typed = event.target.value.replace(/\D/g, '');
            if (!typed) return;
            if (typed.length > 1) { setDigits(value.slice(0, index) + typed, index + typed.length); return; } // autofill / paste into a box
            const chars = value.padEnd(6, ' ').split('');
            chars[index] = typed;
            setDigits(chars.join('').replace(/\s+$/, '').replace(/\s/g, ''), index + 1);
          }}
          onKeyDown={event => {
            if (event.key === 'Backspace') {
              event.preventDefault();
              if (value[index]) onChange(value.slice(0, index) + value.slice(index + 1));
              else if (index > 0) { onChange(value.slice(0, index - 1) + value.slice(index)); refs.current[index - 1]?.focus(); }
            } else if (event.key === 'ArrowLeft' && index > 0) refs.current[index - 1]?.focus();
            else if (event.key === 'ArrowRight' && index < 5) refs.current[index + 1]?.focus();
          }}
          onPaste={event => { event.preventDefault(); setDigits(event.clipboardData.getData('text'), 6); }}
          className={`h-14 w-11 rounded-md border bg-[#ffffff] text-center text-[24px] font-bold text-[#1A1A1A] outline-none transition sm:w-12 ${invalid ? 'border-[#dc2626]' : value[index] ? 'border-[#0B5C3F]' : 'border-[#DADDE1]'} focus:border-[#0B5C3F] focus:ring-1 focus:ring-[#0B5C3F] disabled:opacity-60`}
        />
      ))}
    </div>
  );
};

/** Seconds left until "Resend" is allowed. */
export function useCountdown(initialSeconds: number): [number, (seconds: number) => void] {
  const [endsAt, setEndsAt] = useState(() => Date.now() + initialSeconds * 1000);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (endsAt <= now) return;
    const timer = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(timer);
  }, [endsAt, now]);
  return [Math.max(0, Math.ceil((endsAt - now) / 1000)), seconds => { setNow(Date.now()); setEndsAt(Date.now() + seconds * 1000); }];
}

const mmss = (seconds: number) => `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;

/** Mask the middle of an email / phone shown on screen: "yo•••@gmail.com". */
export function maskTarget(target: string): string {
  if (target.includes('@')) {
    const [name, domain] = target.split('@');
    return `${name.slice(0, 2)}${'•'.repeat(Math.max(1, Math.min(6, name.length - 2)))}@${domain}`;
  }
  return target.length > 6 ? `${target.slice(0, 4)} ••• ${target.slice(-3)}` : target;
}

/**
 * Phone only: "Enter the SMS code we sent to …". Email accounts never use codes; they get a
 * Firebase verification link (see CheckEmailStep). onVerify(code) throws a readable error on failure;
 * onResend() returns the new cool-down in seconds.
 */
export const SmsCodeStep: React.FC<{
  title: string;
  phoneNumber: string;
  onVerify: (code: string) => Promise<void>;
  onResend: () => Promise<number>;
  onBack?: () => void;
  backLabel?: string;
  initialCooldown?: number;
}> = ({ title, phoneNumber, onVerify, onResend, onBack, backLabel = 'Back', initialCooldown = 60 }) => {
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');
  const [left, restart] = useCountdown(initialCooldown);
  const [resending, setResending] = useState(false);

  const resend = async () => {
    setResending(true); setError(''); setInfo('');
    try {
      restart(await onResend());
      setCode('');
      setInfo(`New SMS code sent to ${maskTarget(phoneNumber)}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not send the SMS code.');
    } finally { setResending(false); }
  };

  const submit = async (value = code) => {
    if (busy) return;
    if (value.length !== 6) { setError('Enter the full SMS code.'); return; }
    setBusy(true); setError(''); setInfo('');
    try { await onVerify(value); }
    catch (err) { setError(err instanceof Error ? err.message : 'That code didn\'t work.'); setCode(''); }
    finally { setBusy(false); }
  };

  return (
    <form onSubmit={event => { event.preventDefault(); void submit(); }} className="space-y-4" noValidate>
      <div className="flex flex-col items-center gap-2 text-center">
        <span className="grid h-14 w-14 place-items-center rounded-full bg-[#E7F1EC] text-[#0B5C3F]"><Smartphone size={26} /></span>
        <h1 className="text-2xl font-bold leading-tight text-[#1A1A1A]">{title}</h1>
        <p className="text-[14px] leading-snug text-[#65676B]">Enter the SMS code we texted to<br /><b className="break-all text-[#1A1A1A]">{phoneNumber}</b></p>
      </div>
      <CodeBoxes value={code} onChange={value => { setCode(value); setError(''); }} onComplete={value => void submit(value)} disabled={busy} invalid={Boolean(error)} />
      {error && <p role="alert" className="text-center text-[13px] font-semibold text-[#E41E3F]">{error}</p>}
      {info && !error && <p role="status" className="text-center text-[13px] font-semibold text-[#0B5C3F]">{info}</p>}
      <button type="submit" disabled={busy || code.length !== 6} className={`${authGoldButton} disabled:cursor-not-allowed`}>{busy ? <><Loader2 size={19} className="animate-spin" />Checking…</> : 'Verify'}</button>
      <div className="text-center text-[13px] text-[#65676B]">
        {left > 0
          ? <span>Resend SMS in <b className="tabular-nums text-[#1A1A1A]">{mmss(left)}</b></span>
          : <button type="button" onClick={() => void resend()} disabled={resending} className={`font-bold ${AUTH_GREEN} hover:underline disabled:opacity-60`}>{resending ? 'Sending…' : 'Resend SMS'}</button>}
      </div>
      {onBack && <button type="button" onClick={onBack} className="mx-auto flex items-center gap-1 text-[13px] font-semibold text-[#65676B] hover:text-[#0B5C3F]"><ArrowLeft size={15} />{backLabel}</button>}
    </form>
  );
};

/**
 * "Check your email" step for Firebase verification links. Checks automatically every few seconds
 * (and when the tab comes back into focus), so clicking the link in Gmail is enough.
 */
export const CheckEmailStep: React.FC<{
  email: string;
  title: string;
  message: React.ReactNode;
  onCheck: () => Promise<boolean>;
  onResend: () => Promise<number>;
  onBack: () => void;
  backLabel: string;
  /** Seconds before "Resend Verification Email" is allowed (60 right after a fresh send). */
  initialCooldown?: number;
}> = ({ email, title, message, onCheck, onResend, onBack, backLabel, initialCooldown = 60 }) => {
  const [left, restart] = useCountdown(initialCooldown);
  const [checking, setChecking] = useState(false);
  const [resending, setResending] = useState(false);
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');
  const busy = useRef(false);

  const check = async (manual: boolean) => {
    if (busy.current) return;
    busy.current = true;
    if (manual) { setChecking(true); setError(''); setInfo(''); }
    try {
      const verified = await onCheck();
      if (!verified && manual) setError('Not verified yet. Open the email from eChat and click the link, then try again.');
    } catch (err) {
      if (manual) setError(err instanceof Error ? err.message : 'Could not check right now.');
    } finally {
      busy.current = false;
      if (manual) setChecking(false);
    }
  };

  useEffect(() => {
    const timer = window.setInterval(() => { if (!document.hidden) void check(false); }, 5000);
    const onFocus = () => void check(false);
    window.addEventListener('focus', onFocus);
    return () => { window.clearInterval(timer); window.removeEventListener('focus', onFocus); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const resend = async () => {
    setResending(true); setError(''); setInfo('');
    try { restart(await onResend()); setInfo(`New verification link sent to ${maskTarget(email)}.`); }
    catch (err) { setError(err instanceof Error ? err.message : 'Could not send the email.'); }
    finally { setResending(false); }
  };

  return (
    <div className="space-y-4 text-center">
      <div className="flex flex-col items-center gap-2">
        <span className="grid h-14 w-14 place-items-center rounded-full bg-[#E7F1EC] text-[#0B5C3F]"><MailCheck size={26} /></span>
        <h1 className="text-2xl font-bold leading-tight text-[#1A1A1A]">{title}</h1>
        <p className="text-[14px] leading-snug text-[#65676B]">{message}<br /><b className="break-all text-[#1A1A1A]">{email}</b></p>
      </div>
      <ol className="space-y-1.5 rounded-md bg-[#F0F2F5] p-3 text-left text-[13px] leading-snug text-[#65676B]">
        <li><b className="text-[#0B5C3F]">1.</b> Open the email from eChat (check <b>Inbox</b> and <b>Spam</b>).</li>
        <li><b className="text-[#0B5C3F]">2.</b> Click the verification link.</li>
        <li><b className="text-[#0B5C3F]">3.</b> Come back here. eChat opens by itself.</li>
      </ol>
      {error && <p role="alert" className="text-[13px] font-semibold text-[#E41E3F]">{error}</p>}
      {info && !error && <p role="status" className="text-[13px] font-semibold text-[#0B5C3F]">{info}</p>}
      <button type="button" onClick={() => void check(true)} disabled={checking} className={authGoldButton}>{checking ? <><Loader2 size={19} className="animate-spin" />Checking…</> : 'I\'ve verified my email'}</button>
      <div className="text-[13px] text-[#65676B]">
        {left > 0
          ? <span>Resend email in <b className="tabular-nums text-[#1A1A1A]">{mmss(left)}</b></span>
          : <button type="button" onClick={() => void resend()} disabled={resending} className={`font-bold ${AUTH_GREEN} hover:underline disabled:opacity-60`}>{resending ? 'Sending…' : 'Resend email'}</button>}
      </div>
      <button type="button" onClick={onBack} className="mx-auto flex items-center gap-1 text-[13px] font-semibold text-[#65676B] hover:text-[#0B5C3F]"><ArrowLeft size={15} />{backLabel}</button>
    </div>
  );
};
