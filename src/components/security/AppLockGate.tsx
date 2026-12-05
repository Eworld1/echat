import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Delete, Fingerprint } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { api } from '../../services/api';
import { APP_LOCK_CHANGED_EVENT, hashPin, hasDeviceBiometric, readLockConfig, saveLockConfig, verifyBiometric, type AppLockConfig } from '../../services/appLock';
import { EchatLogo } from '../EchatLogo';
import { closeLockedChats, saveAdvanced } from '../../services/advancedSecurity';

const PIN_LENGTH = 4;

/**
 * App Lock: when it is on, eChat opens behind this screen and comes back to it after the chosen time in the
 * background. Unlock with the PIN or the phone's fingerprint / face. "Forgot PIN?" logs out.
 */
export const AppLockGate: React.FC = () => {
  const { user, logout } = useAuth();
  const uid = user?.id || '';
  const [config, setConfig] = useState<AppLockConfig | null>(() => readLockConfig(uid));
  const [locked, setLocked] = useState(() => Boolean(readLockConfig(uid)));
  const [pin, setPin] = useState('');
  const [error, setError] = useState('');
  const [waitUntil, setWaitUntil] = useState(0);
  const wrong = useRef(0);
  const hiddenAt = useRef(0);

  // The lock follows the account: load it after sign-in (the copy on this phone works offline meanwhile).
  useEffect(() => {
    const local = readLockConfig(uid);
    setConfig(local);
    setLocked(Boolean(local));
    if (!uid) return;
    let alive = true;
    void api.getSecurity().then(view => {
      if (!alive) return;
      saveAdvanced(uid, view.advanced); // Advanced Security follows the account too
      const fromServer = view.appLock || null;
      const before = JSON.stringify(readLockConfig(uid));
      if (JSON.stringify(fromServer) !== before) {
        saveLockConfig(uid, fromServer);
        if (fromServer && !local) setLocked(true); // lock set on another phone: lock here too
      }
    }).catch(() => { /* offline / 2-step screen: the copy on this phone stays */ });
    return () => { alive = false; };
  }, [uid]);

  useEffect(() => {
    const changed = () => {
      const next = readLockConfig(uid);
      setConfig(next);
      if (!next) setLocked(false);
    };
    // (Saving a new PIN in Settings does not lock this phone: it locks when eChat is opened / comes back.)
    window.addEventListener(APP_LOCK_CHANGED_EVENT, changed);
    return () => window.removeEventListener(APP_LOCK_CHANGED_EVENT, changed);
  }, [uid]);

  // Auto-lock after the chosen time in the background (-1 = only when eChat is opened).
  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') { hiddenAt.current = Date.now(); return; }
      const current = readLockConfig(uid);
      if (!current || !hiddenAt.current || current.autoLockSeconds < 0) return;
      if (Date.now() - hiddenAt.current >= current.autoLockSeconds * 1000) { setLocked(true); closeLockedChats(); }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, [uid]);

  const tryFingerprint = useCallback(async () => {
    if (!config?.fingerprint || !hasDeviceBiometric(uid)) return;
    if (await verifyBiometric(uid)) { setLocked(false); setPin(''); setError(''); wrong.current = 0; }
  }, [config?.fingerprint, uid]);
  useEffect(() => { if (locked && config?.fingerprint) void tryFingerprint(); }, [locked]); // eslint-disable-line react-hooks/exhaustive-deps

  const check = async (value: string) => {
    if (!config) return;
    if (Date.now() < waitUntil) { setError(`Too many tries. Wait ${Math.ceil((waitUntil - Date.now()) / 1000)} seconds.`); setPin(''); return; }
    if (await hashPin(value, config.pinSalt) === config.pinHash) { setLocked(false); setPin(''); setError(''); wrong.current = 0; return; }
    wrong.current += 1;
    setPin('');
    if (wrong.current >= 5) { setWaitUntil(Date.now() + 30_000); wrong.current = 0; setError('Too many wrong PINs. Wait 30 seconds.'); }
    else setError('Wrong PIN. Try again.');
  };
  const press = (digit: string) => {
    if (pin.length >= PIN_LENGTH) return;
    const next = pin + digit;
    setPin(next); setError('');
    if (next.length === PIN_LENGTH) void check(next);
  };

  if (!user || !config || !locked) return null;
  const canFinger = config.fingerprint && hasDeviceBiometric(uid);

  return (
    <div role="dialog" aria-modal="true" aria-label="eChat is locked" data-testid="app-lock" className="fixed inset-0 z-[9600] flex flex-col items-center justify-center bg-white px-6 text-[#1A1A1A] dark:bg-[#18191A] dark:text-white">
      <EchatLogo size={64} />
      <h1 className="mt-4 text-[20px] font-bold">eChat is locked</h1>
      <p className="mt-1 text-sm text-[#65676B]">Enter your PIN{canFinger ? ' or use your fingerprint' : ''}</p>
      <div className="mt-5 flex gap-3" aria-label={`${pin.length} digits entered`}>
        {Array.from({ length: PIN_LENGTH }, (_, index) => <span key={index} className={`h-3.5 w-3.5 rounded-full border-2 ${index < pin.length ? 'border-[#1877F2] bg-[#1877F2]' : 'border-[#BCC0C4]'}`} style={index < pin.length ? { backgroundColor: '#1877F2', borderColor: '#1877F2' } : undefined} />)}
      </div>
      <p role="alert" className="mt-3 h-5 text-sm font-semibold text-[#C62828]">{error}</p>
      <div className="mt-2 grid grid-cols-3 gap-3">
        {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map(digit => <button key={digit} type="button" onClick={() => press(digit)} aria-label={digit} className="h-16 w-16 rounded-full bg-[#F0F2F5] text-[24px] font-semibold hover:bg-[#E4E6EB] dark:bg-white/10">{digit}</button>)}
        {canFinger ? <button type="button" onClick={() => void tryFingerprint()} aria-label="Use fingerprint" className="grid h-16 w-16 place-items-center rounded-full" style={{ color: '#1877F2' }}><Fingerprint size={30} /></button> : <span />}
        <button type="button" onClick={() => press('0')} aria-label="0" className="h-16 w-16 rounded-full bg-[#F0F2F5] text-[24px] font-semibold hover:bg-[#E4E6EB] dark:bg-white/10">0</button>
        <button type="button" onClick={() => { setPin(current => current.slice(0, -1)); setError(''); }} aria-label="Delete" className="grid h-16 w-16 place-items-center rounded-full text-[#65676B]"><Delete size={24} /></button>
      </div>
      <button type="button" onClick={() => { saveLockConfig(uid, null); void logout(); }} className="mt-6 text-sm font-semibold text-[#65676B] hover:underline">Forgot PIN? Log out</button>
    </div>
  );
};

