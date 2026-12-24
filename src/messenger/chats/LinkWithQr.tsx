/**
 * Echat Chat login > "Link with QR code" (the NEW device). Shows a QR code (and an 8-letter code) that lives
 * 60 seconds, then makes a fresh one by itself. When the owner's phone approves, this device signs in to the
 * same account (its own session) and the chats open. Nothing in the QR code can log anyone in.
 */
import React, { useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import { ArrowLeft, CheckCircle2, Loader2, RefreshCw, Smartphone } from 'lucide-react';
import { useBackButton } from '../../hooks/useBackButton';
import { friendlyError } from '../../services/friendlyError';
import { QR_PREFIX, cancelPairing, finishPairing, pairingStatus, startPairing, type Pairing } from '../../services/linkedDevices';

type Phase = 'loading' | 'showing' | 'scanned' | 'linking' | 'done' | 'expired' | 'error';
const AUTO_REFRESHES = 5; // after 5 minutes of nobody scanning, wait for a tap

export const LinkWithQr: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  useBackButton(true, onClose);
  const [pairing, setPairing] = useState<Pairing | null>(null);
  const [qr, setQr] = useState('');
  const [phase, setPhase] = useState<Phase>('loading');
  const [error, setError] = useState('');
  const [now, setNow] = useState(Date.now());
  const refreshes = useRef(0);
  const current = useRef<Pairing | null>(null);
  const shownUntil = useRef(0);

  const fresh = async () => {
    setPhase('loading'); setError(''); setQr('');
    try {
      const next = await startPairing();
      current.current = next;
      // Count down from when it appears here (this phone's clock may not match the server's).
      shownUntil.current = Date.now() + next.ttlMs;
      setNow(Date.now());
      setPairing(next);
      setQr(await QRCode.toDataURL(`${QR_PREFIX}${next.pairingId}`, { margin: 1, width: 280, color: { dark: '#1A1A1A', light: '#FFFFFF' } }));
      setPhase('showing');
    } catch (err) { setError(friendlyError(err, 'Could not make a QR code. Check your connection and try again.')); setPhase('error'); }
  };
  useEffect(() => { void fresh(); return () => { if (current.current) void cancelPairing(current.current); }; }, []);
  useEffect(() => { const timer = window.setInterval(() => setNow(Date.now()), 1000); return () => window.clearInterval(timer); }, []);

  // Ask every 2 seconds whether the phone scanned / approved it; make a new code when this one runs out.
  useEffect(() => {
    if (!pairing || (phase !== 'showing' && phase !== 'scanned')) return;
    let stopped = false;
    const check = async () => {
      if (stopped) return;
      try {
        const state = await pairingStatus(pairing);
        if (stopped) return;
        if (state.status === 'approved') {
          setPhase('linking');
          try { await finishPairing(pairing); current.current = null; setPhase('done'); }
          catch (err) { setError(friendlyError(err, 'Could not link this device. Please try again.')); setPhase('error'); }
          return;
        }
        if (state.status === 'expired' || state.status === 'cancelled') {
          current.current = null;
          if (refreshes.current < AUTO_REFRESHES) { refreshes.current += 1; void fresh(); } else setPhase('expired');
          return;
        }
        if (state.scanned && phase === 'showing') setPhase('scanned');
      } catch (err) {
        if (/expired|used/i.test(String((err as Error)?.message))) { current.current = null; if (refreshes.current < AUTO_REFRESHES) { refreshes.current += 1; void fresh(); } else setPhase('expired'); return; }
        /* a weak connection: just ask again */
      }
    };
    const timer = window.setInterval(() => void check(), 2000);
    return () => { stopped = true; window.clearInterval(timer); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pairing?.pairingId, phase]);

  const secondsLeft = pairing ? Math.min(Math.round(pairing.ttlMs / 1000), Math.max(0, Math.ceil((shownUntil.current - now) / 1000))) : 0;
  return (
    <div className="ec-human fixed inset-0 z-[80] flex flex-col overflow-y-auto bg-white" role="dialog" aria-modal="true" aria-label="Link with QR code" data-testid="link-with-qr">
      <header className="flex min-h-14 items-center gap-2 bg-white px-2 pt-[env(safe-area-inset-top)] border-b border-[#E4E6EB] text-[#1A1A1A]">
        <button type="button" onClick={onClose} aria-label="Back" className="grid h-10 w-10 place-items-center rounded-full hover:bg-[#F0F2F5]"><ArrowLeft size={22} /></button>
        <h2 className="text-[18px] font-bold">Link with QR code</h2>
      </header>
      <div className="mx-auto flex w-full max-w-md flex-1 flex-col items-center px-6 py-6 text-center">
        <p className="text-[15px] font-semibold text-[#1A1A1A]">Use Echat Chat on this device too</p>
        <ol className="mt-3 space-y-1 text-left text-[14px] text-[#3A3B3C]">
          <li>1. Open <b>Echat Chat</b> on your phone (where you are already logged in).</li>
          <li>2. Tap <b>⋮</b> › <b>Linked devices</b> › <b>Link a device</b>.</li>
          <li>3. Point your phone at this code, then tap <b>Link this device</b>.</li>
        </ol>
        <div className="relative mt-5 grid h-[280px] w-[280px] place-items-center rounded-xl border border-[#E4E6EB] bg-white">
          {qr && (phase === 'showing' || phase === 'scanned') && <img src={qr} alt="QR code to link this device" data-testid="link-qr" className="h-[264px] w-[264px]" />}
          {(phase === 'loading' || phase === 'linking') && <Loader2 size={34} className="animate-spin text-[#0B5C3F]" />}
          {phase === 'scanned' && <span className="absolute inset-0 grid place-items-center rounded-xl bg-white/90 px-6 text-[15px] font-semibold text-[#0B5C3F]" data-testid="link-scanned"><Smartphone size={30} className="mx-auto mb-2" />Scanned. Tap “Link this device” on your phone.</span>}
          {phase === 'done' && <span className="grid place-items-center px-6 text-[15px] font-semibold text-[#0B5C3F]" data-testid="link-done"><CheckCircle2 size={40} className="mx-auto mb-2" />Linked! Opening your chats…</span>}
          {phase === 'expired' && <button type="button" onClick={() => { refreshes.current = 0; void fresh(); }} data-testid="link-refresh" className="flex flex-col items-center gap-2 text-[15px] font-semibold text-[#0B5C3F]"><RefreshCw size={30} />This code expired. Tap to get a new one.</button>}
          {phase === 'error' && <span className="px-6 text-[14px] text-[#C62828]" role="alert">{error}</span>}
        </div>
        {(phase === 'showing' || phase === 'scanned') && pairing && <>
          <p className="mt-3 text-[13px] text-[#65676B]" data-testid="link-countdown">New code in {secondsLeft} s</p>
          <p className="mt-4 text-[13px] text-[#65676B]">Can't scan? On your phone tap <b>Enter code instead</b> and type:</p>
          <p className="mt-1 font-mono text-[24px] font-bold tracking-[0.2em] text-[#1A1A1A]" data-testid="link-code">{pairing.code}</p>
        </>}
        {phase === 'error' && <button type="button" onClick={() => { refreshes.current = 0; void fresh(); }} className="mt-4 h-11 rounded-full bg-[#0B5C3F] px-6 text-[15px] font-bold text-white">Try again</button>}
        {phase === 'linking' && <p className="mt-3 text-[14px] text-[#65676B]">Linking this device…</p>}
        <p className="mt-6 text-[12.5px] text-[#65676B]">The code works once and only for 60 seconds. It never contains your password. You can log this device out any time from Linked devices on your phone.</p>
      </div>
    </div>
  );
};
