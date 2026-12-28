import React, { useEffect, useState } from 'react';
import { Fingerprint, Loader2 } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { PIN_REQUEST_EVENT, type PinRequest } from '../../services/advancedSecurity';
import { hashPin, hasDeviceBiometric, readLockConfig, verifyBiometric } from '../../services/appLock';

// The main Echat app sets --ec-accent to Echat green; Echat Chat (no value) keeps this blue.
const BLUE = 'var(--ec-accent, #1877F2)';

/**
 * The one "Enter your PIN" dialog of the app: Locked Chats (PIN or fingerprint), Go Live and payments
 * (PIN, checked by the server). Opened with requestPin() from services/advancedSecurity.
 */
export const PinRequestHost: React.FC = () => {
  const { user } = useAuth();
  const [request, setRequest] = useState<PinRequest | null>(null);
  const [pin, setPin] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const onRequest = (event: Event) => {
      event.preventDefault(); // tells requestPin() that a dialog is here
      const detail = (event as CustomEvent<PinRequest>).detail;
      setRequest(current => { current?.resolve(null); return detail; });
      setPin(''); setError(detail.message || ''); setBusy(false);
    };
    window.addEventListener(PIN_REQUEST_EVENT, onRequest);
    return () => window.removeEventListener(PIN_REQUEST_EVENT, onRequest);
  }, []);
  if (!request || !user) return null;

  const lock = readLockConfig(user.id);
  const canFinger = Boolean(request.allowFingerprint && lock?.fingerprint && hasDeviceBiometric(user.id));
  const finish = (answer: { pin?: string; fingerprint?: boolean } | null) => { request.resolve(answer); setRequest(null); setPin(''); setError(''); };
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (pin.length !== 4) return;
    if (request.checkLocally) {
      if (!lock) { setError('Create your Echat PIN first.'); return; }
      setBusy(true);
      const ok = await hashPin(pin, lock.pinSalt) === lock.pinHash;
      setBusy(false);
      if (!ok) { setError('That PIN is not right.'); setPin(''); return; }
    }
    finish({ pin });
  };
  const finger = async () => {
    setBusy(true); setError('');
    const ok = await verifyBiometric(user.id);
    setBusy(false);
    if (ok) finish({ fingerprint: true }); else setError('Fingerprint not recognised. Use your PIN.');
  };

  return (
    <div className="fixed inset-0 z-[9700] flex items-end justify-center bg-black/50 sm:items-center sm:p-4" onClick={() => finish(null)}>
      <form role="dialog" aria-modal="true" aria-label={request.title} data-testid="pin-request" onClick={event => event.stopPropagation()} onSubmit={submit}
        className="w-full max-w-sm rounded-t-2xl bg-white p-5 text-[#1A1A1A] dark:bg-[#242526] dark:text-white sm:rounded-2xl">
        <h3 className="text-[18px] font-bold">{request.title}</h3>
        <input type="password" inputMode="numeric" autoFocus value={pin} onChange={event => { setPin(event.target.value.replace(/\D/g, '').slice(0, 4)); setError(''); }}
          aria-label="Your Echat PIN" placeholder="4-digit PIN" autoComplete="off"
          className="mt-3 h-12 w-full rounded-xl border border-[#BCC0C4] bg-white px-4 text-[18px] tracking-[0.5em] text-[#1A1A1A] outline-none focus:border-[#1877F2] dark:border-white/20 dark:bg-[#3A3B3C] dark:text-white" />
        {error && <p role="alert" className="mt-2 text-sm font-semibold text-[#C62828]">{error}</p>}
        <div className="mt-4 flex items-center gap-2">
          {canFinger && <button type="button" onClick={() => void finger()} disabled={busy} aria-label="Use fingerprint" className="grid h-11 w-11 place-items-center rounded-full bg-[#E7F0FD]" style={{ color: BLUE }}><Fingerprint size={24} /></button>}
          <span className="flex-1" />
          <button type="button" onClick={() => finish(null)} className="h-11 rounded-xl bg-[#E4E6EB] px-5 text-[15px] font-semibold text-[#1A1A1A] dark:bg-white/10 dark:text-white">Cancel</button>
          <button type="submit" disabled={busy || pin.length !== 4} className="inline-flex h-11 items-center gap-2 rounded-xl px-5 text-[15px] font-semibold text-white disabled:opacity-60" style={{ backgroundColor: BLUE }}>{busy && <Loader2 size={16} className="animate-spin" />}Continue</button>
        </div>
      </form>
    </div>
  );
};
