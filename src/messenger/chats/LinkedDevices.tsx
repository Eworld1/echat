/**
 * Echat Chat > Linked devices (Chats ⋮ and Settings): every device logged in to this account (name, type,
 * browser / platform, last active, this device), log out any of them (its session and live connection end at
 * once, on the server), log out of this device, and "Link a device": scan the QR code another phone or browser
 * shows on its login screen (or type its code), see which device it is, and approve it.
 */
import React, { useEffect, useRef, useState } from 'react';
import { Html5Qrcode } from 'html5-qrcode';
import { CheckCircle2, Keyboard, Laptop, Loader2, LogOut, QrCode, Smartphone, Tablet, X } from 'lucide-react';
import { useBackButton } from '../../hooks/useBackButton';
import { api, type SecurityView } from '../../services/api';
import { friendlyError } from '../../services/friendlyError';
import { echatConfirm } from '../../components/EchatDialog';
import { useAuth } from '../../context/AuthContext';
import { QR_PREFIX, approvePairing, cancelApproval, describeBrowser, inspectPairing, type PairingDevice } from '../../services/linkedDevices';
import { Screen } from '../updates/StatusPrivacy';

type Session = SecurityView['sessions'][number];
const kindOf = (name: string): { label: string; icon: React.ReactNode } => {
  if (/iPad|tablet/i.test(name)) return { label: 'Tablet', icon: <Tablet size={22} /> };
  if (/phone|Android|iPhone|mobile/i.test(name)) return { label: 'Phone', icon: <Smartphone size={22} /> };
  return { label: 'Computer', icon: <Laptop size={22} /> };
};
const lastActive = (time: number) => {
  const minutes = Math.round((Date.now() - time) / 60_000);
  if (minutes < 2) return 'Active now';
  if (minutes < 60) return `Last active ${minutes} minutes ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `Last active ${hours} hour${hours === 1 ? '' : 's'} ago`;
  return `Last active ${new Date(time).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })}`;
};
const SCANNER_ID = 'echat-link-scanner';

/** Scan (or type) the code from the other device, check which device it is, then approve. */
const LinkADevice: React.FC<{ onClose: () => void; onLinked: (name: string) => void }> = ({ onClose, onLinked }) => {
  useBackButton(true, onClose);
  const [step, setStep] = useState<'scan' | 'confirm' | 'linking'>('scan');
  const [cameraError, setCameraError] = useState('');
  const [typing, setTyping] = useState(false);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [found, setFound] = useState<{ pairingId: string; device: PairingDevice } | null>(null);
  const handling = useRef(false);
  const look = async (scanned: { pairingId?: string; code?: string }) => {
    if (handling.current) return;
    handling.current = true;
    setBusy(true); setError('');
    try { const result = await inspectPairing(scanned); setFound(result); setStep('confirm'); }
    catch (err) { setError(friendlyError(err, 'This QR code is not valid. Ask for a new one on the other device.')); handling.current = false; }
    finally { setBusy(false); }
  };
  const lookRef = useRef(look);
  lookRef.current = look;
  // The camera (back camera on phones). If it can't open, typing the code still works.
  useEffect(() => {
    if (step !== 'scan' || typing) return;
    const scanner = new Html5Qrcode(SCANNER_ID, { verbose: false });
    let started = false;
    scanner.start(
      { facingMode: 'environment' },
      { fps: 10, qrbox: (width, height) => { const size = Math.floor(Math.min(width, height) * 0.75); return { width: size, height: size }; } },
      text => { if (text.startsWith(QR_PREFIX)) void lookRef.current({ pairingId: text.slice(QR_PREFIX.length) }); else setError('This is not an Echat Chat link code.'); },
      () => { /* no code in this frame */ }
    ).then(() => { started = true; setCameraError(''); })
      .catch(err => { setCameraError(friendlyError(err, 'The camera could not open. Allow camera access, or tap "Enter code instead".')); });
    return () => { if (started) void scanner.stop().then(() => scanner.clear()).catch(() => {}); };
  }, [step, typing]);
  const approve = async () => {
    if (!found || busy) return;
    setBusy(true); setError(''); setStep('linking');
    try { await approvePairing(found.pairingId); onLinked(found.device.name); }
    catch (err) { setError(friendlyError(err, 'Could not link the device. Ask for a new code on the other device.')); setStep('confirm'); }
    finally { setBusy(false); }
  };
  const cancel = () => { if (found) void cancelApproval(found.pairingId); onClose(); };
  const info = found ? describeBrowser(found.device.userAgent) : null;
  return (
    <Screen title="Link a device" onBack={cancel} testId="link-a-device-screen">
      {step === 'scan' && <div className="px-4 py-4">
        <p className="text-[14px] text-[#3A3B3C]">On the other phone or computer, open <b>Echat Chat</b> and tap <b>Link with QR code</b> on the login screen. Then point this phone at the code.</p>
        {!typing ? <>
          <div className="mx-auto mt-4 w-full max-w-sm overflow-hidden rounded-xl bg-black"><div id={SCANNER_ID} data-testid="link-scanner" className="min-h-[260px] w-full" /></div>
          {cameraError && <p role="alert" className="mt-3 rounded-lg bg-[#FFF8E1] px-3 py-2 text-[13px] text-[#54656F]">{cameraError}</p>}
          <button type="button" onClick={() => { setTyping(true); setError(''); }} data-testid="link-enter-code" className="mx-auto mt-4 flex h-10 items-center gap-2 rounded-full border border-[#CED0D4] px-4 text-[14px] font-semibold text-[#1A1A1A]"><Keyboard size={17} />Enter code instead</button>
        </> : <form className="mt-4" onSubmit={event => { event.preventDefault(); void look({ code }); }}>
          <label htmlFor="link-code-input" className="block text-[13px] font-bold text-[#0B5C3F]">The 8-letter code under the QR code</label>
          <input id="link-code-input" value={code} onChange={event => setCode(event.target.value.toUpperCase().slice(0, 9))} autoFocus autoCapitalize="characters" autoComplete="off" placeholder="ABCD-EFGH" data-testid="link-code-input"
            className="mt-2 h-12 w-full rounded-lg border border-[#CED0D4] px-3 text-center font-mono text-[22px] tracking-[0.2em] outline-none focus:border-[#0B5C3F]" />
          <button type="submit" disabled={busy || code.replace(/[^A-Z0-9]/g, '').length !== 8} data-testid="link-code-submit" className="mt-3 h-11 w-full rounded-full bg-[#0B5C3F] text-[15px] font-bold text-white disabled:opacity-50">{busy ? 'Checking…' : 'Continue'}</button>
          <button type="button" onClick={() => setTyping(false)} className="mt-2 h-10 w-full text-[14px] font-semibold text-[#0B5C3F]">Scan the QR code instead</button>
        </form>}
        {busy && !typing && <p className="mt-3 flex items-center justify-center gap-2 text-[13px] text-[#65676B]"><Loader2 size={15} className="animate-spin" />Checking the code…</p>}
        {error && <p role="alert" data-testid="link-error" className="mt-3 rounded-lg bg-red-50 px-3 py-2 text-[13px] text-red-700">{error}</p>}
      </div>}
      {(step === 'confirm' || step === 'linking') && found && info && <div className="px-5 py-6 text-center" data-testid="link-confirm">
        <span className="mx-auto grid h-16 w-16 place-items-center rounded-full bg-[#E7F3EE] text-[#0B5C3F]">{info.type === 'computer' ? <Laptop size={30} /> : info.type === 'tablet' ? <Tablet size={30} /> : <Smartphone size={30} />}</span>
        <p className="mt-3 text-[18px] font-bold text-[#1A1A1A]">Link this device?</p>
        <p className="mt-1 text-[15px] text-[#1A1A1A]" data-testid="link-device-name">{found.device.name}</p>
        <p className="text-[13px] text-[#65676B]">{info.browser} on {info.platform}{found.device.country ? ` · ${found.device.country}` : ''}</p>
        <p className="mx-auto mt-4 max-w-sm rounded-lg bg-[#FFF8E1] px-3 py-2 text-[13px] text-[#54656F]">This device will be able to read and send your messages as you. Only link devices you own. You can log it out any time here.</p>
        {error && <p role="alert" className="mt-3 rounded-lg bg-red-50 px-3 py-2 text-[13px] text-red-700">{error}</p>}
        <button type="button" onClick={() => void approve()} disabled={busy} data-testid="link-approve" className="mt-5 flex h-11 w-full items-center justify-center gap-2 rounded-full bg-[#0B5C3F] text-[15px] font-bold text-white disabled:opacity-60">{step === 'linking' ? <><Loader2 size={17} className="animate-spin" />Linking…</> : 'Link this device'}</button>
        <button type="button" onClick={cancel} disabled={busy} data-testid="link-cancel" className="mt-2 h-11 w-full text-[15px] font-semibold text-[#65676B]">Cancel</button>
      </div>}
    </Screen>
  );
};

export const LinkedDevicesScreen: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  useBackButton(true, onClose);
  const { logout } = useAuth();
  const [sessions, setSessions] = useState<Session[] | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [notice, setNotice] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [linking, setLinking] = useState(false);
  const load = () => api.getSecurity().then(view => setSessions(view.sessions));
  useEffect(() => {
    let alive = true;
    setError('');
    api.getSecurity().then(view => { if (alive) setSessions(view.sessions); }).catch(err => { if (alive) setError(friendlyError(err, 'Could not load your devices. Please try again.')); });
    return () => { alive = false; };
  }, [attempt]);
  const logOut = async (session: Session) => {
    if (busy) return;
    const ok = await echatConfirm({ title: `Log out ${session.name}?`, message: 'That device will be logged out of your Echat account right away and stop getting your messages. To use it again it must log in or be linked again.', confirmLabel: 'Log out', danger: true });
    if (!ok) return;
    setBusy(session.id); setError(''); setNotice('');
    try {
      const view = await api.securityCall(`/sessions/${encodeURIComponent(session.id)}/logout`);
      setSessions(view.sessions);
      setNotice(`${session.name} was logged out.`);
    } catch (err) { setError(friendlyError(err, 'Could not log out that device. Please try again.')); }
    finally { setBusy(''); }
  };
  const logOutHere = async () => {
    const ok = await echatConfirm({ title: 'Log out of this device?', message: 'You will need to log in again (or link this device again) to use Echat Chat here. Your other devices stay logged in.', confirmLabel: 'Log out', danger: true });
    if (!ok) return;
    // End this device's session on the server too, then sign out here.
    await api.securityCall('/sessions/current/logout').catch(() => undefined);
    localStorage.removeItem('echat_messenger_continued');
    void logout();
  };
  const onLinked = (name: string) => {
    setLinking(false);
    setNotice(`${name} is being linked. It opens your chats in a moment.`);
    // The new device appears once it has signed in: look again a few times.
    let tries = 0;
    const again = () => { tries += 1; void load().catch(() => undefined); if (tries < 6) window.setTimeout(again, 2500); };
    window.setTimeout(again, 1500);
  };
  const current = sessions?.find(item => item.current);
  const others = sessions?.filter(item => !item.current) || [];
  const row = (session: Session) => {
    const kind = kindOf(session.name);
    return <div key={session.id} className="flex items-center gap-4 px-4 py-3" data-testid="linked-device">
      <span className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-[#E7F3EE] text-[#0B5C3F]">{kind.icon}</span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[16px] text-[#1A1A1A]" data-testid="linked-device-name">{session.name}</span>
        <span className="block truncate text-[13px] text-[#65676B]">{kind.label}{session.linked ? ' · Linked with QR code' : ''}{session.country ? ` · ${session.country}` : ''}</span>
        <span className={`block text-[13px] font-semibold ${session.current ? 'text-[#0B5C3F]' : 'text-[#65676B]'}`} data-testid="linked-device-status">{session.current ? 'This device · Active' : lastActive(session.lastSeen)}</span>
      </span>
      {!session.current && <button type="button" onClick={() => void logOut(session)} disabled={Boolean(busy)} data-testid="linked-device-logout" aria-label={`Log out ${session.name}`} className="flex h-9 items-center gap-1.5 rounded-full border border-[#E4E6EB] px-3 text-[13px] font-semibold text-[#C62828] hover:bg-[#FDECEA] disabled:opacity-60">
        {busy === session.id ? <Loader2 size={15} className="animate-spin" /> : <LogOut size={15} />}Log out
      </button>}
    </div>;
  };
  return (
    <Screen title="Linked devices" onBack={onClose} testId="linked-devices">
      <div className="border-b border-[#E4E6EB] px-4 py-4">
        <button type="button" onClick={() => { setNotice(''); setLinking(true); }} data-testid="link-a-device" className="flex h-11 w-full items-center justify-center gap-2 rounded-full bg-[#0B5C3F] text-[15px] font-bold text-white hover:bg-[#094A33]">
          <QrCode size={18} />Link a device
        </button>
        <p className="mt-2 text-center text-[13px] text-[#65676B]">Use Echat Chat on another phone or a computer browser with this same account, without typing your password.</p>
      </div>
      {notice && <p role="status" data-testid="linked-notice" className="mx-4 mt-3 flex items-center gap-2 rounded-lg bg-[#E7F3EE] px-3 py-2 text-[13px] font-semibold text-[#0B5C3F]"><CheckCircle2 size={16} className="shrink-0" />{notice}<button type="button" onClick={() => setNotice('')} aria-label="Close" className="ml-auto"><X size={15} /></button></p>}
      {error && <p role="alert" className="mx-4 mt-3 rounded-lg bg-red-50 px-3 py-2 text-[13px] text-red-700">{error} <button type="button" onClick={() => setAttempt(n => n + 1)} className="font-semibold underline">Retry</button></p>}
      {!sessions && !error && <p className="flex items-center justify-center gap-2 py-10 text-sm text-[#65676B]"><Loader2 size={16} className="animate-spin" />Loading…</p>}
      {current && <><p className="px-4 pb-1 pt-4 text-[13px] font-bold text-[#0B5C3F]">This device</p>{row(current)}</>}
      {sessions && <p className="px-4 pb-1 pt-4 text-[13px] font-bold text-[#0B5C3F]">Other devices</p>}
      {sessions && others.length === 0 && <p className="px-4 py-3 text-[14px] text-[#65676B]" data-testid="linked-devices-empty">No other devices are logged in to your account. Tap “Link a device” to add one.</p>}
      {others.map(row)}
      {sessions && <button type="button" onClick={() => void logOutHere()} data-testid="logout-this-device" className="mx-4 mt-5 flex h-11 w-[calc(100%-2rem)] items-center justify-center gap-2 rounded-full border border-[#E4E6EB] text-[14px] font-semibold text-[#C62828] hover:bg-[#FDECEA]"><LogOut size={16} />Log out of this device</button>}
      <p className="px-4 py-4 text-[12.5px] text-[#65676B]">Logging out a device ends its session and live connection at once. It also shows in Settings › Security &amp; Privacy › Active Sessions.</p>
      {linking && <LinkADevice onClose={() => setLinking(false)} onLinked={onLinked} />}
    </Screen>
  );
};
