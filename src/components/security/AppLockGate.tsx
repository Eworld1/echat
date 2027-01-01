import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Delete, Fingerprint } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { api } from '../../services/api';
import { APP_LOCK_CHANGED_EVENT, appLockHeld, hashPin, hasDeviceBiometric, holdAppLock, lockIsOn, readLockConfig, releaseAppLock, saveLockConfig, verifyBiometric, type AppLockConfig } from '../../services/appLock';
import { CHAT_LOGO_LARGE } from '../../messenger/chatBase';
import { EchatLogo } from '../EchatLogo';
import { RECONNECTED_EVENT } from '../../services/connection';
import { closeLockedChats, saveAdvanced } from '../../services/advancedSecurity';

const PIN_LENGTH = 4;

/** Wrong PINs: 5 in a row = wait 30 seconds, kept on this phone (reloading Echat does not skip the wait). */
const WAIT_KEY = (uid: string) => `echat_app_lock_wait_${uid}`;
const readWait = (uid: string) => { try { return Number(localStorage.getItem(WAIT_KEY(uid)) || 0); } catch { return 0; } };

/**
 * App Lock: when it is on, Echat opens behind this screen and comes back to it after the chosen time in the
 * background (Immediately, 1 minute, 15 minutes, 1 hour). Unlock with the phone's fingerprint / face (where
 * the phone has it) or the PIN. "Forgot PIN?" logs out. variant "chat": the Echat Chat "Echat Locked" screen.
 */
export const AppLockGate: React.FC<{ variant?: 'main' | 'chat' }> = ({ variant = 'main' }) => {
  const { user, logout } = useAuth();
  const uid = user?.id || '';
  // On = a PIN plus the App lock switch (or, for older saves, Fingerprint). Fingerprint / face is an extra way
  // to unlock; the PIN always works, and is the only way on a phone / computer without one.
  const lockOn = (value: AppLockConfig | null) => lockIsOn(value);
  const [config, setConfig] = useState<AppLockConfig | null>(() => readLockConfig(uid));
  const [locked, setLocked] = useState(() => lockOn(readLockConfig(uid)));
  const [pin, setPin] = useState('');
  const [error, setError] = useState('');
  const [waitUntil, setWaitUntil] = useState(() => readWait(uid));
  const wrong = useRef(0);
  /** A PIN is being checked (hashing takes a moment): extra taps meanwhile are ignored. */
  const checking = useRef(false);
  const hiddenAt = useRef(0);

  // Load again when the app reconnects / a new device finishes its 2-step code (the first load was refused).
  const [syncTick, setSyncTick] = useState(0);
  useEffect(() => {
    const again = () => setSyncTick(tick => tick + 1);
    window.addEventListener(RECONNECTED_EVENT, again);
    return () => window.removeEventListener(RECONNECTED_EVENT, again);
  }, []);
  // The lock follows the account: load it after sign-in (the copy on this phone works offline meanwhile).
  useEffect(() => {
    const local = readLockConfig(uid);
    setConfig(local);
    setLocked(lockOn(local));
    if (!uid) return;
    let alive = true;
    void api.getSecurity().then(view => {
      if (!alive) return;
      saveAdvanced(uid, view.advanced); // Advanced Security follows the account too
      const fromServer = view.appLock || null;
      const before = JSON.stringify(readLockConfig(uid));
      if (JSON.stringify(fromServer) !== before) {
        saveLockConfig(uid, fromServer);
        if (lockOn(fromServer) && !lockOn(local)) setLocked(true); // turned on on another phone: lock here too
      }
    }).catch(() => { /* offline / 2-step screen: the copy on this phone stays */ });
    return () => { alive = false; };
  }, [uid]);
  // Re-sync without locking again (a reconnect must not lock the app); lock only if it was just turned on.
  useEffect(() => {
    if (!uid || !syncTick) return;
    let alive = true;
    void api.getSecurity().then(view => {
      if (!alive) return;
      saveAdvanced(uid, view.advanced);
      const before = readLockConfig(uid);
      const fromServer = view.appLock || null;
      if (JSON.stringify(fromServer) !== JSON.stringify(before)) {
        saveLockConfig(uid, fromServer);
        if (lockOn(fromServer) && !lockOn(before)) setLocked(true);
      }
    }).catch(() => { /* offline: keep the copy on this phone */ });
    return () => { alive = false; };
  }, [uid, syncTick]);

  useEffect(() => {
    const changed = () => {
      const next = readLockConfig(uid);
      setConfig(next);
      if (!lockOn(next)) setLocked(false);
    };
    // (Saving a new PIN in Settings does not lock this phone: it locks when Echat is opened / comes back.)
    window.addEventListener(APP_LOCK_CHANGED_EVENT, changed);
    return () => window.removeEventListener(APP_LOCK_CHANGED_EVENT, changed);
  }, [uid]);

  // Auto-lock after the chosen time in the background (0 = as soon as Echat is left, -1 = only when opened).
  // Leaving for a screen Echat opened itself (the fingerprint prompt, a photo / file picker) doesn't count.
  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') { hiddenAt.current = appLockHeld() ? 0 : Date.now(); return; }
      releaseAppLock();
      const current = readLockConfig(uid);
      if (!lockOn(current) || !current || !hiddenAt.current || current.autoLockSeconds < 0) return;
      if (Date.now() - hiddenAt.current >= current.autoLockSeconds * 1000) { setLocked(true); closeLockedChats(); }
    };
    const onPick = (event: Event) => { const target = event.target as HTMLElement | null; if (target?.closest?.('input[type=file]') || (target instanceof HTMLLabelElement && target.control instanceof HTMLInputElement && target.control.type === 'file')) holdAppLock(10 * 60_000); };
    document.addEventListener('visibilitychange', onVisibility);
    document.addEventListener('click', onPick, true);
    return () => { document.removeEventListener('visibilitychange', onVisibility); document.removeEventListener('click', onPick, true); };
  }, [uid]);

  const tryFingerprint = useCallback(async () => {
    if (!config?.fingerprint || !hasDeviceBiometric(uid)) return;
    if (await verifyBiometric(uid)) { setLocked(false); setPin(''); setError(''); wrong.current = 0; }
  }, [config?.fingerprint, uid]);
  useEffect(() => { if (locked && config?.fingerprint) void tryFingerprint(); }, [locked]); // eslint-disable-line react-hooks/exhaustive-deps

  const check = async (value: string) => {
    if (!config) return;
    checking.current = true;
    try { await checkPin(value); } finally { checking.current = false; }
  };
  const checkPin = async (value: string) => {
    if (!config) return;
    if (Date.now() < waitUntil) { setError(`Too many tries. Wait ${Math.ceil((waitUntil - Date.now()) / 1000)} seconds.`); setPin(''); return; }
    if (await hashPin(value, config.pinSalt) === config.pinHash) { setLocked(false); setPin(''); setError(''); wrong.current = 0; return; }
    wrong.current += 1;
    setPin('');
    if (wrong.current >= 5) { const until = Date.now() + 30_000; setWaitUntil(until); try { localStorage.setItem(WAIT_KEY(uid), String(until)); } catch { /* ignore */ } wrong.current = 0; setError('Too many wrong PINs. Wait 30 seconds.'); }
    else setError('Wrong PIN. Try again.');
  };
  const press = (digit: string) => {
    if (checking.current || pin.length >= PIN_LENGTH) return;
    const next = pin + digit;
    setPin(next); setError('');
    if (next.length === PIN_LENGTH) void check(next);
  };

  if (!user || !config || !locked || !lockOn(config)) return null;
  const canFinger = config.fingerprint && hasDeviceBiometric(uid);

  if (variant === 'chat') return (
    <div role="dialog" aria-modal="true" aria-label="Echat Locked" data-testid="app-lock" data-variant="chat" className="fixed inset-0 z-[9600] flex flex-col items-center overflow-y-auto bg-[#0B5C3F] px-6 pb-[max(20px,env(safe-area-inset-bottom))] pt-[max(40px,env(safe-area-inset-top))] text-white">
      <img src={CHAT_LOGO_LARGE} alt="" width={76} height={76} className="h-[76px] w-[76px] rounded-[20px] bg-white" />
      <h1 className="mt-4 text-[24px] font-bold">Echat Locked</h1>
      <p className="mt-1 text-[15px] text-white/80">Unlock Echat to continue</p>
      {canFinger && <button type="button" onClick={() => void tryFingerprint()} data-testid="app-lock-unlock" className="mt-6 flex h-12 min-w-[220px] items-center justify-center gap-2 rounded-full bg-white px-6 text-[16px] font-bold text-[#0B5C3F]"><Fingerprint size={22} />Unlock Echat</button>}
      <div className="mt-6 flex gap-4" aria-label={`${pin.length} digits entered`}>
        {Array.from({ length: PIN_LENGTH }, (_, index) => <span key={index} className={`h-3.5 w-3.5 rounded-full border-2 border-white ${index < pin.length ? 'bg-white' : ''}`} />)}
      </div>
      <p role="alert" className="mt-3 min-h-5 text-center text-sm font-semibold text-[#FFD7D4]">{error}</p>
      <div className="mt-2 grid grid-cols-3 gap-x-6 gap-y-3">
        {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map(digit => <button key={digit} type="button" onClick={() => press(digit)} aria-label={digit} className="h-16 w-16 rounded-full bg-white/10 text-[26px] font-semibold active:bg-white/25">{digit}</button>)}
        {canFinger ? <button type="button" onClick={() => void tryFingerprint()} aria-label="Use fingerprint or face" className="grid h-16 w-16 place-items-center rounded-full text-white"><Fingerprint size={30} /></button> : <span />}
        <button type="button" onClick={() => press('0')} aria-label="0" className="h-16 w-16 rounded-full bg-white/10 text-[26px] font-semibold active:bg-white/25">0</button>
        <button type="button" onClick={() => { setPin(current => current.slice(0, -1)); setError(''); }} aria-label="Delete" className="grid h-16 w-16 place-items-center rounded-full text-white/80"><Delete size={24} /></button>
      </div>
      <p className="mt-5 text-[13px] text-white/75">{canFinger ? 'Use fingerprint or face, or your PIN' : 'Enter your 4-digit PIN'}</p>
      <button type="button" onClick={() => { saveLockConfig(uid, null); void logout(); }} className="mt-3 text-sm font-semibold text-white/85 underline-offset-2 hover:underline">Forgot PIN? Log out</button>
    </div>
  );

  return (
    <div role="dialog" aria-modal="true" aria-label="Echat is locked" data-testid="app-lock" className="fixed inset-0 z-[9600] flex flex-col items-center justify-center bg-white px-6 text-[#1A1A1A] dark:bg-[#18191A] dark:text-white">
      <EchatLogo size={64} />
      <h1 className="mt-4 text-[20px] font-bold">Echat is locked</h1>
      <p className="mt-1 text-sm text-[#65676B]">Enter your PIN{canFinger ? ' or use your fingerprint' : ''}</p>
      <div className="mt-5 flex gap-3" aria-label={`${pin.length} digits entered`}>
        {Array.from({ length: PIN_LENGTH }, (_, index) => <span key={index} className={`h-3.5 w-3.5 rounded-full border-2 ${index < pin.length ? 'border-[#1877F2] bg-[#1877F2]' : 'border-[#BCC0C4]'}`} style={index < pin.length ? { backgroundColor: 'var(--ec-accent, #1877F2)', borderColor: 'var(--ec-accent, #1877F2)' } : undefined} />)}
      </div>
      <p role="alert" className="mt-3 h-5 text-sm font-semibold text-[#C62828]">{error}</p>
      <div className="mt-2 grid grid-cols-3 gap-3">
        {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map(digit => <button key={digit} type="button" onClick={() => press(digit)} aria-label={digit} className="h-16 w-16 rounded-full bg-[#F0F2F5] text-[24px] font-semibold hover:bg-[#E4E6EB] dark:bg-white/10">{digit}</button>)}
        {canFinger ? <button type="button" onClick={() => void tryFingerprint()} aria-label="Use fingerprint" className="grid h-16 w-16 place-items-center rounded-full" style={{ color: 'var(--ec-accent, #1877F2)' }}><Fingerprint size={30} /></button> : <span />}
        <button type="button" onClick={() => press('0')} aria-label="0" className="h-16 w-16 rounded-full bg-[#F0F2F5] text-[24px] font-semibold hover:bg-[#E4E6EB] dark:bg-white/10">0</button>
        <button type="button" onClick={() => { setPin(current => current.slice(0, -1)); setError(''); }} aria-label="Delete" className="grid h-16 w-16 place-items-center rounded-full text-[#65676B]"><Delete size={24} /></button>
      </div>
      <button type="button" onClick={() => { saveLockConfig(uid, null); void logout(); }} className="mt-6 text-sm font-semibold text-[#65676B] hover:underline">Forgot PIN? Log out</button>
    </div>
  );
};

