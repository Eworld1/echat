import React, { useCallback, useEffect, useState } from 'react';
import QRCode from 'qrcode';
import {
  Bell, CheckCheck, ChevronDown, Clock, ChevronLeft, ChevronRight, CircleUserRound, Copy, Fingerprint, Flag, Grip, Image as ImageIcon, KeyRound,
  Laptop, Loader2, Lock, LogOut, ShieldCheck, Mail, MessageCircleMore, Phone, Smartphone, SquarePlay, User as UserIcon
} from 'lucide-react';
import { api, type PrivacyChoice, type SecurityView } from '../../services/api';
import { useAuth } from '../../context/AuthContext';
import { useBackButton } from '../../hooks/useBackButton';
import { changePassword, confirmIdentity, identityError, passwordProblem, signInMethod } from './identity';
import { biometricAvailable, forgetBiometric, hashPin, hasDeviceBiometric, newSalt, registerBiometric, saveLockConfig, validPin } from '../../services/appLock';
import { avatarSrc } from '../UserAvatar';
import { AdvancedSecurity } from './AdvancedSecurity';
import { saveAdvanced } from '../../services/advancedSecurity';

/**
 * Settings > Security & Privacy (built to the owner's design): white page, four white cards, blue circle
 * icons, blue switches. Every switch, choice and button is real: saved on the Echat server and enforced
 * (see server.ts "Login security" + server/accountSecurity.ts). Sensitive changes ask for the password,
 * the 2-step code or the PIN.
 */

// The main Echat app sets --ec-accent to Echat green; Echat Chat (no value) keeps this blue.
const BLUE = 'var(--ec-accent, #1877F2)';
type Screen = 'main' | 'twostep' | 'sessions' | 'password' | 'blocked' | 'report' | 'pin' | 'advanced';

const timeAgo = (at: number) => {
  const minutes = Math.max(0, Math.round((Date.now() - at) / 60000));
  if (minutes < 2) return 'Active now';
  if (minutes < 60) return `${minutes} minutes ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} hour${hours === 1 ? '' : 's'} ago`;
  return new Date(at).toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' });
};
const EVENT_LABEL: Record<string, string> = { login: 'Logged in', 'password-changed': 'Password changed', '2fa-on': 'Two-factor authentication turned on', '2fa-off': 'Two-factor authentication turned off', 'logout-device': 'Logged out a device', 'logout-others': 'Logged out all other devices', 'device-linked': 'Linked a new device (QR code)' };

/* ---------- design pieces (the photo) ---------- */
const Icon: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <span className="grid h-11 w-11 shrink-0 place-items-center rounded-full text-white" style={{ backgroundColor: BLUE }}>{children}</span>
);
const Toggle: React.FC<{ on: boolean; label: string; onClick: () => void; busy?: boolean }> = ({ on, label, onClick, busy }) => (
  <button type="button" role="switch" aria-checked={on} aria-label={label} onClick={onClick} disabled={busy}
    className="relative h-8 w-[54px] shrink-0 rounded-full transition disabled:opacity-60" style={{ backgroundColor: on ? BLUE : '#BCC0C4' }}>
    <span className={`absolute top-[3px] h-[26px] w-[26px] rounded-full bg-white shadow transition-all ${on ? 'left-[25px]' : 'left-[3px]'}`} />
  </button>
);
const Row: React.FC<{ icon: React.ReactNode; title: string; hint?: React.ReactNode; right?: React.ReactNode; onClick?: () => void; testId?: string }> = ({ icon, title, hint, right, onClick, testId }) => {
  const body = <>
    <Icon>{icon}</Icon>
    <span className="min-w-0 flex-1 text-left"><span className="block text-[17px] font-medium leading-snug text-[#1A1A1A] dark:text-white">{title}</span>{hint && <span className="block text-[14px] leading-snug text-[#3A3B3C] dark:text-slate-300">{hint}</span>}</span>
    {right ?? (onClick ? <ChevronRight size={22} className="shrink-0 text-[#8A8D91]" /> : null)}
  </>;
  const cls = 'flex min-h-[72px] w-full items-center gap-3.5 px-4 py-3';
  return onClick && !right ? <button type="button" onClick={onClick} className={`${cls} hover:bg-[#F7F8FA] dark:hover:bg-white/5`} data-testid={testId}>{body}</button> : <div className={cls} data-testid={testId}>{body}</div>;
};
const Card: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <div className="overflow-hidden rounded-2xl border border-[#E4E6EB] bg-white shadow-[0_1px_4px_rgba(0,0,0,0.08)] dark:border-white/10 dark:bg-[#242526] [&>*+*]:border-t [&>*+*]:border-[#E4E6EB] dark:[&>*+*]:border-white/10">{children}</div>
);
const SectionTitle: React.FC<{ children: React.ReactNode }> = ({ children }) => <h2 className="mb-2.5 mt-7 px-1 text-[20px] font-bold text-[#1A1A1A] dark:text-white">{children}</h2>;
const ChoiceSelect: React.FC<{ value: PrivacyChoice; label: string; onChange: (value: PrivacyChoice) => void; busy?: boolean }> = ({ value, label, onChange, busy }) => (
  <span className="relative shrink-0">
    <select value={value} onChange={event => onChange(event.target.value as PrivacyChoice)} disabled={busy} aria-label={label}
      className="h-11 w-[124px] appearance-none rounded-xl border border-[#BCC0C4] bg-white pl-4 pr-9 text-[16px] font-medium text-[#1A1A1A] outline-none focus:border-[#1877F2] disabled:opacity-60 dark:border-white/20 dark:bg-[#3A3B3C] dark:text-white">
      <option value="public">Public</option>
      <option value="friends">Friends</option>
      <option value="only_me">Only Me</option>
    </select>
    <ChevronDown size={18} className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-[#1A1A1A] dark:text-white" />
  </span>
);
const Header: React.FC<{ title: string; onBack: () => void }> = ({ title, onBack }) => (
  <div className="sticky top-0 z-10 -mx-4 flex items-center gap-2 border-b border-[#E4E6EB] bg-white px-2 py-3 dark:border-white/10 dark:bg-[#18191A]">
    <button type="button" onClick={onBack} aria-label="Back" className="grid h-11 w-11 place-items-center rounded-full text-[#1A1A1A] hover:bg-[#F0F2F5] dark:text-white dark:hover:bg-white/10"><ChevronLeft size={30} /></button>
    <h1 className="truncate text-[26px] font-bold text-[#1A1A1A] dark:text-white">{title}</h1>
  </div>
);
const Problem: React.FC<{ text: string }> = ({ text }) => text ? <p role="alert" className="mt-3 rounded-lg bg-[#FDECEA] px-3 py-2 text-sm font-semibold text-[#C62828]">{text}</p> : null;
const Note: React.FC<{ text: string }> = ({ text }) => text ? <p role="status" className="mt-3 rounded-lg bg-[#E7F3FF] px-3 py-2 text-sm font-semibold text-[#1A1A1A]">{text}</p> : null;
const field = 'h-12 w-full rounded-xl border border-[#BCC0C4] bg-white px-4 text-[16px] text-[#1A1A1A] outline-none focus:border-[#1877F2] dark:border-white/20 dark:bg-[#3A3B3C] dark:text-white';
const blueBtn = 'inline-flex h-11 items-center justify-center gap-2 rounded-xl px-5 text-[15px] font-semibold text-white disabled:opacity-60';
const greyBtn = 'inline-flex h-11 items-center justify-center gap-2 rounded-xl bg-[#E4E6EB] px-5 text-[15px] font-semibold text-[#1A1A1A] hover:bg-[#D8DADF] disabled:opacity-60 dark:bg-white/10 dark:text-white';
const BlueButton: React.FC<React.ButtonHTMLAttributes<HTMLButtonElement>> = ({ className = '', style, ...props }) => <button {...props} className={`${blueBtn} ${className}`} style={{ backgroundColor: BLUE, ...style }} />;

/** "Confirm it's you" (password / Google) before a sensitive change. */
const ConfirmIdentity: React.FC<{ onDone: () => void; onCancel: () => void }> = ({ onDone, onCancel }) => {
  useBackButton(true, onCancel);
  const method = signInMethod();
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  return (
    <div className="fixed inset-0 z-[97] flex items-end justify-center bg-black/50 sm:items-center sm:p-4" onClick={onCancel}>
      <form role="dialog" aria-modal="true" aria-label="Confirm it's you" data-testid="confirm-identity" onClick={event => event.stopPropagation()}
        onSubmit={async event => { event.preventDefault(); setBusy(true); setError(''); try { await confirmIdentity(password); onDone(); } catch (err) { setError(identityError(err)); } finally { setBusy(false); } }}
        className="w-full max-w-sm rounded-t-2xl bg-white p-5 text-[#1A1A1A] dark:bg-[#242526] dark:text-white sm:rounded-2xl">
        <h3 className="text-[18px] font-bold">Confirm it's you</h3>
        <p className="mt-1 text-sm text-[#65676B]">{method === 'google' ? 'Sign in with Google again to continue.' : method === 'password' ? 'Enter your password to continue.' : 'Log out and log in again, then try once more.'}</p>
        {method === 'password' && <input type="password" value={password} onChange={event => setPassword(event.target.value)} autoFocus autoComplete="current-password" aria-label="Your password" placeholder="Password" className={`${field} mt-3`} />}
        <Problem text={error} />
        <div className="mt-4 flex justify-end gap-2">
          <button type="button" onClick={onCancel} className={greyBtn}>Cancel</button>
          {method !== 'other' && <BlueButton type="submit" disabled={busy || (method === 'password' && !password)}>{busy && <Loader2 size={16} className="animate-spin" />}{method === 'google' ? 'Continue with Google' : 'Confirm'}</BlueButton>}
        </div>
      </form>
    </div>
  );
};

/** Ask for the current App Lock PIN before changing the lock. Returns its hash. */
const PinPrompt: React.FC<{ salt: string; onDone: (hash: string) => void; onCancel: () => void; title?: string }> = ({ salt, onDone, onCancel, title = 'Enter your PIN' }) => {
  useBackButton(true, onCancel);
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <div className="fixed inset-0 z-[97] flex items-end justify-center bg-black/50 sm:items-center sm:p-4" onClick={onCancel}>
      <form role="dialog" aria-modal="true" aria-label={title} data-testid="pin-prompt" onClick={event => event.stopPropagation()}
        onSubmit={async event => { event.preventDefault(); setBusy(true); try { onDone(await hashPin(pin, salt)); } finally { setBusy(false); } }}
        className="w-full max-w-sm rounded-t-2xl bg-white p-5 text-[#1A1A1A] dark:bg-[#242526] dark:text-white sm:rounded-2xl">
        <h3 className="text-[18px] font-bold">{title}</h3>
        <input type="password" inputMode="numeric" value={pin} onChange={event => setPin(event.target.value.replace(/\D/g, '').slice(0, 4))} autoFocus aria-label="Current PIN" placeholder="4-digit PIN" className={`${field} mt-3 tracking-[0.5em]`} />
        <div className="mt-4 flex justify-end gap-2"><button type="button" onClick={onCancel} className={greyBtn}>Cancel</button><BlueButton type="submit" disabled={busy || pin.length !== 4}>Continue</BlueButton></div>
      </form>
    </div>
  );
};

export const SecurityPrivacy: React.FC<{ onBack: () => void }> = ({ onBack }) => {
  const { user, updateUser } = useAuth();
  const [screen, setScreen] = useState<Screen>('main');
  const [view, setView] = useState<SecurityView | null>(null);
  const [loadError, setLoadError] = useState('');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [confirmFor, setConfirmFor] = useState<null | (() => Promise<void>)>(null);
  const [pinFor, setPinFor] = useState<null | ((hash: string) => Promise<void>)>(null);
  const [fingerReady, setFingerReady] = useState(false);
  useEffect(() => { void biometricAvailable().then(setFingerReady); }, []);

  const load = useCallback(async () => {
    try { const next = await api.getSecurity(); setView(next); setLoadError(''); if (user) { saveLockConfig(user.id, next.appLock); saveAdvanced(user.id, next.advanced); } }
    catch (err) { setLoadError(err instanceof Error ? err.message : 'Could not load Security & Privacy.'); }
  }, [user]);
  useEffect(() => { void load(); }, [load]);

  const go = (next: Screen) => { setScreen(next); setError(''); setNotice(''); };
  useBackButton(screen !== 'main', () => go('main'), 'security-subscreen');

  /** Run a server action; if it needs the password again, ask, then run it once more. */
  const run = async (key: string, action: () => Promise<void>) => {
    setBusy(key); setError(''); setNotice('');
    try { await action(); }
    catch (err) {
      if ((err as { code?: string })?.code === 'reauth-required') setConfirmFor(() => action);
      else setError(err instanceof Error ? err.message : 'Could not save. Try again.');
    } finally { setBusy(''); }
  };
  const applyView = (next: SecurityView) => { setView(next); if (user) { saveLockConfig(user.id, next.appLock); saveAdvanced(user.id, next.advanced); } };

  if (!view) {
    return <div className="min-h-[60vh] bg-white px-4 dark:bg-[#18191A]"><Header title="Security & Privacy" onBack={onBack} /><p className="py-10 text-center text-sm text-[#65676B]">{loadError ? <>{loadError} <button type="button" onClick={() => void load()} className="font-semibold underline" style={{ color: BLUE }}>Try again</button></> : <span className="inline-flex items-center gap-2"><Loader2 size={16} className="animate-spin" />Loading…</span>}</p></div>;
  }
  const twoStepOn = view.twoFactor.authenticator || view.twoFactor.email;
  const activeCount = view.sessions.length;
  const lock = view.appLock;

  const setPrivacy = (setting: keyof SecurityView['privacy'], value: PrivacyChoice | 'on' | 'off') => void run(`privacy-${setting}`, async () => {
    const result = await api.securityCall<{ privacy: SecurityView['privacy']; privacySettings: Record<string, unknown> }>('/privacy', 'PATCH', { setting, value });
    setView(current => current ? { ...current, privacy: result.privacy } : current);
    if (user) updateUser({ ...user, privacySettings: result.privacySettings });
  });

  const toggleFingerprint = () => {
    if (!lock) { go('pin'); setNotice('Create a PIN first. It is used when your fingerprint is not available.'); return; }
    if (!lock.fingerprint && !fingerReady) { setError('This phone has no fingerprint or face unlock. Your PIN keeps Echat locked.'); return; }
    setPinFor(() => async (currentHash: string) => {
      if (!lock.fingerprint) { await registerBiometric(user!.id, user!.name).catch(() => { throw new Error('Fingerprint was not set up. Try again.'); }); }
      else forgetBiometric(user!.id);
      applyView(await api.securityCall('/app-lock', 'PATCH', { currentHash, fingerprint: !lock.fingerprint }));
      setNotice(!lock.fingerprint ? 'Fingerprint lock is on.' : 'Fingerprint lock is off. Your PIN still locks Echat.');
    });
  };

  /* ---------------- main screen (the photo) ---------------- */
  if (screen === 'main') return (
    <div className="bg-white px-4 pb-24 dark:bg-[#18191A]" data-testid="security-privacy">
      <Header title="Security & Privacy" onBack={onBack} />
      <Problem text={error} /><Note text={notice} />

      <SectionTitle>Login Security</SectionTitle>
      <Card>
        <Row icon={<Lock size={22} />} title="Two-Factor Authentication" hint="Extra security for your account" testId="row-2fa"
          right={<Toggle on={twoStepOn} label="Two-Factor Authentication" onClick={() => go('twostep')} />} />
        <Row icon={<Bell size={22} />} title="Login Alerts" hint="Get notified of unrecognized logins" testId="row-alerts"
          right={<Toggle on={view.loginAlerts} label="Login Alerts" busy={busy === 'alerts'} onClick={() => void run('alerts', async () => applyView(await api.securityCall('', 'PATCH', { loginAlerts: !view.loginAlerts })))} />} />
        <Row icon={<Smartphone size={22} />} title="Active Sessions" testId="row-sessions" onClick={() => go('sessions')}
          hint={<>{activeCount} device{activeCount === 1 ? '' : 's'} active • <span style={{ color: BLUE }}>See all</span></>} />
        <Row icon={<KeyRound size={22} />} title="Change Password" testId="row-password" onClick={() => go('password')} />
      </Card>

      <SectionTitle>Privacy Security</SectionTitle>
      <Card>
        {([['profile', 'Profile', <CircleUserRound key="i" size={24} />], ['posts', 'Posts', <ImageIcon key="i" size={22} />], ['reels', 'Reels', <SquarePlay key="i" size={22} />], ['messages', 'Messages', <MessageCircleMore key="i" size={22} />], ['calls', 'Calls', <Phone key="i" size={21} />]] as const).map(([key, title, icon]) => (
          <Row key={key} icon={icon} title={title} testId={`row-${key}`} right={<ChoiceSelect value={view.privacy[key]} label={`${title}: who can see / reach you`} busy={busy === `privacy-${key}`} onChange={value => setPrivacy(key, value)} />} />
        ))}
        <Row icon={<Clock size={22} />} title="Last seen and online" hint="Who sees when you are online. If you hide yours, you can't see other people's." testId="row-lastSeen"
          right={<ChoiceSelect value={view.privacy.lastSeen || 'public'} label="Last seen and online: who can see it" busy={busy === 'privacy-lastSeen'} onChange={value => setPrivacy('lastSeen', value)} />} />
        <Row icon={<CheckCheck size={22} />} title="Read receipts" hint="If you turn this off, you won't see read receipts from others either." testId="row-readReceipts"
          right={<Toggle on={view.privacy.readReceipts !== 'off'} label="Read receipts" busy={busy === 'privacy-readReceipts'} onClick={() => setPrivacy('readReceipts', view.privacy.readReceipts === 'off' ? 'on' : 'off')} />} />
      </Card>

      <SectionTitle>Block & Safety</SectionTitle>
      <Card>
        <Row icon={<UserIcon size={22} />} title="Blocked Users" testId="row-blocked" hint={view.blockedCount ? `${view.blockedCount} blocked` : undefined} onClick={() => go('blocked')} />
        <Row icon={<Flag size={22} />} title="Report" testId="row-report" onClick={() => go('report')} />
      </Card>

      <SectionTitle>App Lock</SectionTitle>
      <Card>
        <Row icon={<Fingerprint size={24} />} title="Fingerprint" hint={lock?.fingerprint && !hasDeviceBiometric(user?.id || '') ? 'On · this device asks for your PIN' : 'Use fingerprint to lock app'} testId="row-fingerprint"
          right={<Toggle on={Boolean(lock?.fingerprint)} label="Fingerprint" onClick={toggleFingerprint} />} />
        <Row icon={<Grip size={22} />} title="PIN" hint="Required when fingerprint is unavailable" testId="row-pin" onClick={() => go('pin')} />
      </Card>

      <SectionTitle>More Security</SectionTitle>
      <Card>
        <Row icon={<ShieldCheck size={22} />} title="Advanced Security" hint="Disappearing messages, view once, locked chats" testId="row-advanced" onClick={() => go('advanced')} />
      </Card>

      {confirmFor && <ConfirmIdentity onCancel={() => setConfirmFor(null)} onDone={() => { const action = confirmFor; setConfirmFor(null); void run('confirmed', action); }} />}
      {pinFor && lock && <PinPrompt salt={lock.pinSalt} onCancel={() => setPinFor(null)} onDone={hash => { const action = pinFor; setPinFor(null); void run('pin-action', () => action(hash)); }} />}
    </div>
  );

  const back = () => go('main');
  if (screen === 'advanced') return <div className="bg-white px-4 dark:bg-[#18191A]"><AdvancedSecurity view={view} onView={applyView} onBack={back} onCreatePin={() => go('pin')} /></div>;
  const titles: Record<Exclude<Screen, 'main' | 'advanced'>, string> = { twostep: 'Two-Factor Authentication', sessions: 'Active Sessions', password: 'Change Password', blocked: 'Blocked Users', report: 'Report', pin: 'PIN' };
  return (
    <div className="bg-white px-4 pb-24 dark:bg-[#18191A]" data-testid={`security-${screen}`}>
      <Header title={titles[screen]} onBack={back} />
      <Problem text={error} /><Note text={notice} />
      {screen === 'twostep' && <TwoStepScreen view={view} busy={busy} run={run} onView={applyView} onNotice={setNotice} />}
      {screen === 'sessions' && <SessionsScreen view={view} busy={busy} run={run} onView={applyView} onNotice={setNotice} />}
      {screen === 'password' && <PasswordScreen twoStepOn={twoStepOn} busy={busy} run={run} onView={applyView} onDone={message => { back(); setNotice(message); }} />}
      {screen === 'blocked' && <BlockedScreen run={run} busy={busy} onCount={count => setView(current => current ? { ...current, blockedCount: count } : current)} />}
      {screen === 'report' && <ReportScreen view={view} busy={busy} run={run} onView={applyView} onNotice={setNotice} />}
      {screen === 'pin' && <PinScreen view={view} busy={busy} run={run} onView={applyView} onNotice={setNotice} fingerReady={fingerReady} />}
      {confirmFor && <ConfirmIdentity onCancel={() => setConfirmFor(null)} onDone={() => { const action = confirmFor; setConfirmFor(null); void run('confirmed', action); }} />}
    </div>
  );
};

type Run = (key: string, action: () => Promise<void>) => Promise<void>;

/* ---------------- Two-Factor Authentication ---------------- */
const TwoStepScreen: React.FC<{ view: SecurityView; busy: string; run: Run; onView: (view: SecurityView) => void; onNotice: (text: string) => void }> = ({ view, busy, run, onView, onNotice }) => {
  const [setup, setSetup] = useState<null | { kind: 'authenticator'; secret: string; qr: string } | { kind: 'email' }>(null);
  const [code, setCode] = useState('');
  const [recovery, setRecovery] = useState<string[] | null>(null);
  const [copied, setCopied] = useState(false);
  const on = view.twoFactor.authenticator || view.twoFactor.email;

  if (recovery) {
    const text = `Echat recovery codes (each works once)\n\n${recovery.join('\n')}`;
    return (
      <div className="pt-5" data-testid="recovery-codes">
        <p className="text-[17px] font-bold">Save your recovery codes</p>
        <p className="mt-1 text-sm text-[#65676B]">If you lose your phone, each code lets you log in once. Keep them somewhere safe. You won't see them again.</p>
        <ul className="mt-3 grid grid-cols-2 gap-2 rounded-xl border border-[#E4E6EB] p-3 font-mono text-[16px] font-semibold">{recovery.map(item => <li key={item}>{item}</li>)}</ul>
        <div className="mt-4 flex flex-wrap gap-2">
          <button type="button" onClick={() => { void navigator.clipboard?.writeText(text).then(() => setCopied(true)).catch(() => {}); }} className={greyBtn}><Copy size={16} />{copied ? 'Copied' : 'Copy'}</button>
          <a href={`data:text/plain;charset=utf-8,${encodeURIComponent(text)}`} download="echat-recovery-codes.txt" className={greyBtn}>Download</a>
          <BlueButton type="button" onClick={() => setRecovery(null)}>I saved them</BlueButton>
        </div>
      </div>
    );
  }
  if (setup) return (
    <form className="space-y-3 pt-5" onSubmit={event => { event.preventDefault(); void run('setup', async () => {
      const result = await api.securityCall(setup.kind === 'authenticator' ? '/2fa/authenticator/enable' : '/2fa/email/enable', 'POST', { code });
      onView(result); setSetup(null); setCode('');
      if (result.recoveryCodes?.length) setRecovery(result.recoveryCodes);
      onNotice('Two-factor authentication is on. New devices will need a code to log in.');
    }); }}>
      {setup.kind === 'authenticator' ? <>
        <p className="text-[15px]">1. Open an authenticator app (Google Authenticator, Microsoft Authenticator…) and scan this code.</p>
        <img src={setup.qr} alt="QR code for your authenticator app" data-testid="totp-qr" className="h-[200px] w-[200px] rounded-xl border border-[#E4E6EB] bg-white p-1" />
        <p className="text-xs text-[#65676B]">Can't scan? Type this key in the app: <span data-testid="totp-secret" className="select-all break-all font-mono font-semibold text-[#1A1A1A] dark:text-white">{setup.secret}</span></p>
        <p className="text-[15px]">2. Type the 6-digit code the app shows.</p>
      </> : <p className="text-[15px]">Type the 6-digit code we emailed to {view.email}.</p>}
      <input value={code} onChange={event => setCode(event.target.value.replace(/\D/g, '').slice(0, 6))} inputMode="numeric" autoComplete="one-time-code" aria-label="6-digit code" placeholder="6-digit code" className={`${field} max-w-[240px] tracking-[0.3em]`} />
      <div className="flex gap-2"><BlueButton type="submit" disabled={busy === 'setup' || code.length !== 6}>{busy === 'setup' && <Loader2 size={16} className="animate-spin" />}Turn on</BlueButton><button type="button" onClick={() => setSetup(null)} className={greyBtn}>Cancel</button></div>
    </form>
  );
  return (
    <div className="pt-5">
      <p className="text-[15px] text-[#3A3B3C] dark:text-slate-300">{on ? `On · ${[view.twoFactor.authenticator && 'Authenticator app', view.twoFactor.email && 'Email codes'].filter(Boolean).join(' + ')}. When someone logs in on a new phone or computer, we ask for a code as well as the password.` : 'When someone logs in to your account on a phone or computer we don\'t know, we\'ll ask for a code as well as the password.'}</p>
      <div className="mt-4 flex flex-wrap gap-2">
        {!view.twoFactor.authenticator && <BlueButton type="button" disabled={busy !== ''} onClick={() => void run('auth', async () => {
          const result = await api.securityCall<{ secret: string; otpauthUrl: string }>('/2fa/authenticator/setup');
          setSetup({ kind: 'authenticator', secret: result.secret, qr: await QRCode.toDataURL(result.otpauthUrl, { margin: 1, width: 200 }) }); setCode('');
        })}><Smartphone size={17} />{busy === 'auth' ? 'Opening…' : 'Use an authenticator app'}</BlueButton>}
        {!view.twoFactor.email && view.email && view.emailWorks && <button type="button" disabled={busy !== ''} className={greyBtn} onClick={() => void run('email', async () => { await api.securityCall('/2fa/email/start'); setSetup({ kind: 'email' }); setCode(''); onNotice(`We sent a code to ${view.email}.`); })}><Mail size={17} />{busy === 'email' ? 'Sending…' : 'Use codes by email'}</button>}
      </div>
      {on && (
        <form className="mt-6 space-y-3 border-t border-[#E4E6EB] pt-5 dark:border-white/10" onSubmit={event => { event.preventDefault(); void run('off', async () => { onView(await api.securityCall('/2fa/disable', 'POST', { code: code.trim() })); setCode(''); onNotice('Two-factor authentication is off.'); }); }}>
          <p className="text-sm text-[#65676B]">Recovery codes left: <b className="text-[#1A1A1A] dark:text-white">{view.twoFactor.recoveryCodesLeft}</b>. To turn it off or make new recovery codes, type a current code (app, email or a recovery code).</p>
          <input value={code} onChange={event => setCode(event.target.value.slice(0, 20))} autoComplete="one-time-code" aria-label="Current code" placeholder="Current code" className={`${field} max-w-[320px]`} />
          <div className="flex flex-wrap gap-2">
            <button type="button" disabled={busy !== '' || !code.trim()} className={greyBtn} onClick={() => void run('codes', async () => { const result = await api.securityCall<{ recoveryCodes: string[] }>('/2fa/recovery-codes', 'POST', { code: code.trim() }); setRecovery(result.recoveryCodes); setCode(''); })}>New recovery codes</button>
            {view.twoFactor.email && <button type="button" disabled={busy !== ''} className={greyBtn} onClick={() => void run('send', async () => { const result = await api.securityCall<{ to: string }>('/2fa/email-code'); onNotice(`We sent a code to ${result.to}.`); })}>Email me a code</button>}
            <button type="submit" disabled={busy !== '' || !code.trim()} className="inline-flex h-11 items-center rounded-xl px-5 text-[15px] font-semibold text-[#C62828] hover:bg-[#FDECEA] disabled:opacity-60">Turn off</button>
          </div>
        </form>
      )}
    </div>
  );
};

/* ---------------- Active Sessions ---------------- */
const SessionsScreen: React.FC<{ view: SecurityView; busy: string; run: Run; onView: (view: SecurityView) => void; onNotice: (text: string) => void }> = ({ view, busy, run, onView, onNotice }) => (
  <div className="pt-4">
    <Card>
      {view.sessions.map(session => (
        <div key={session.id} className="flex items-center gap-3.5 px-4 py-3" data-testid="session-row">
          <Icon>{/phone|iPad|Android/i.test(session.name) ? <Smartphone size={21} /> : <Laptop size={21} />}</Icon>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[16px] font-medium">{session.name}</span>
            <span className="block truncate text-[13px] text-[#65676B]">{[session.country || 'Location not available', session.network].filter(Boolean).join(' · ')}</span>
            <span className="block text-[13px] font-semibold" style={{ color: session.current ? BLUE : '#65676B' }}>{session.current ? 'This device' : timeAgo(session.lastSeen)}</span>
          </span>
          {!session.current && <button type="button" disabled={busy !== ''} aria-label={`Log out ${session.name}`} onClick={() => void run(`out-${session.id}`, async () => onView(await api.securityCall(`/sessions/${encodeURIComponent(session.id)}/logout`)))} className={greyBtn}>Log out</button>}
        </div>
      ))}
    </Card>
    {view.sessions.some(item => !item.current) && (
      <button type="button" data-testid="logout-others" disabled={busy !== ''} onClick={() => void run('others', async () => { const result = await api.securityCall<SecurityView & { loggedOut: number }>('/sessions/logout-others'); onView(result); onNotice(`Logged out of ${result.loggedOut} other device${result.loggedOut === 1 ? '' : 's'}.`); })}
        className="mt-4 flex h-12 w-full items-center justify-center gap-2 rounded-xl border border-[#E4E6EB] text-[16px] font-semibold text-[#C62828] hover:bg-[#FDECEA] disabled:opacity-60 dark:border-white/10">
        {busy === 'others' ? <Loader2 size={17} className="animate-spin" /> : <LogOut size={17} />}Log out of all other devices
      </button>
    )}
    <SectionTitle>Login history</SectionTitle>
    {view.history.length === 0 ? <p className="px-1 text-sm text-[#65676B]">No logins recorded yet.</p> : (
      <Card>
        {view.history.map((event, index) => (
          <div key={`${event.at}-${index}`} className="px-4 py-2.5" data-testid="history-row">
            <span className="block text-[15px] font-medium">{EVENT_LABEL[event.kind] || event.kind}{event.current ? ' · this device' : ''}</span>
            <span className="block text-[13px] text-[#65676B]">{new Date(event.at).toLocaleString([], { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })} · {event.name}{event.country ? ` · ${event.country}` : ''}{event.network ? ` · ${event.network}` : ''}</span>
          </div>
        ))}
      </Card>
    )}
  </div>
);

/* ---------------- Change Password ---------------- */
const PasswordScreen: React.FC<{ twoStepOn: boolean; busy: string; run: Run; onView: (view: SecurityView) => void; onDone: (message: string) => void }> = ({ twoStepOn, busy, run, onView, onDone }) => {
  const method = signInMethod();
  const [oldPassword, setOldPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [newPassword2, setNewPassword2] = useState('');
  const [code, setCode] = useState('');
  const logoutOthers = true; // a new password always logs every other device out
  const [error, setError] = useState('');
  if (method !== 'password') return <p className="pt-5 text-[15px] text-[#3A3B3C] dark:text-slate-300">{method === 'google' ? 'Your account uses Google to log in, so there is no Echat password to change. Change your Google password in your Google account.' : 'Your account logs in with a code sent to your phone, so there is no password to change.'}</p>;
  return (
    <form className="space-y-3 pt-5" data-testid="change-password" onSubmit={event => {
      event.preventDefault();
      const problem = passwordProblem(newPassword);
      if (problem) { setError(problem); return; }
      if (newPassword !== newPassword2) { setError('The new passwords are not the same.'); return; }
      if (newPassword === oldPassword) { setError('Choose a password you have not used here.'); return; }
      setError('');
      void run('password', async () => {
        if (twoStepOn) await api.securityCall('/verify-code', 'POST', { code: code.trim() });
        try { await changePassword(oldPassword, newPassword); }
        catch (err) { throw new Error(identityError(err)); }
        onView(await api.securityCall('/password-changed', 'POST', { logoutOthers }));
        onDone('Password changed. Your other devices were logged out.');
      });
    }}>
      <input type="password" value={oldPassword} onChange={event => setOldPassword(event.target.value)} autoComplete="current-password" aria-label="Current password" placeholder="Current password" className={field} />
      <input type="password" value={newPassword} onChange={event => setNewPassword(event.target.value)} autoComplete="new-password" aria-label="New password" placeholder="New password" className={field} />
      <input type="password" value={newPassword2} onChange={event => setNewPassword2(event.target.value)} autoComplete="new-password" aria-label="Type the new password again" placeholder="Type the new password again" className={field} />
      {twoStepOn && <input value={code} onChange={event => setCode(event.target.value.slice(0, 20))} autoComplete="one-time-code" aria-label="Two-factor code" placeholder="Two-factor code (app, email or recovery code)" className={field} />}
      <p className="py-1 text-[14px] text-[#65676B]">All your other devices will be logged out.</p>
      <Problem text={error} />
      <BlueButton type="submit" className="w-full" disabled={busy === 'password' || !oldPassword || !newPassword || !newPassword2 || (twoStepOn && !code.trim())}>{busy === 'password' && <Loader2 size={16} className="animate-spin" />}Change Password</BlueButton>
    </form>
  );
};

/* ---------------- Blocked Users ---------------- */
const BlockedScreen: React.FC<{ busy: string; run: Run; onCount: (count: number) => void }> = ({ busy, run, onCount }) => {
  const { user, updateUser } = useAuth();
  const [people, setPeople] = useState<{ id: string; name: string; avatar: string }[] | null>(null);
  useEffect(() => { void api.securityCall<{ blocked: { id: string; name: string; avatar: string }[] }>('/blocked', 'GET').then(result => setPeople(result.blocked)).catch(() => setPeople([])); }, []);
  if (people === null) return <p className="py-10 text-center text-sm text-[#65676B]"><Loader2 size={16} className="mr-2 inline animate-spin" />Loading…</p>;
  if (!people.length) return <p className="pt-6 text-[15px] text-[#3A3B3C] dark:text-slate-300">You haven't blocked anyone. Blocked people can't message or call you, and you won't see each other's posts.</p>;
  return (
    <div className="pt-4" data-testid="blocked-list">
      <Card>
        {people.map(person => (
          <div key={person.id} className="flex items-center gap-3.5 px-4 py-3">
            <img src={avatarSrc(person.avatar, person.name)} data-avatar="" alt="" className="h-11 w-11 shrink-0 rounded-full object-cover" />
            <span className="min-w-0 flex-1 truncate text-[16px] font-medium">{person.name}</span>
            <button type="button" disabled={busy !== ''} className={greyBtn} onClick={() => void run(`unblock-${person.id}`, async () => {
              const blockedUsers = await api.setBlocked(person.id, false);
              if (user) updateUser({ ...user, blockedUsers });
              setPeople(current => (current || []).filter(item => item.id !== person.id));
              onCount(blockedUsers.length);
            })}>{busy === `unblock-${person.id}` ? 'Unblocking…' : 'Unblock'}</button>
          </div>
        ))}
      </Card>
    </div>
  );
};

/* ---------------- Report ---------------- */
// The values are saved with each report (kept as they always were); the list shows them with today's spelling.
const REPORT_TYPES = ['A person', 'A post or reel', 'A message', 'A problem with eChat'];
const ReportScreen: React.FC<{ view: SecurityView; busy: string; run: Run; onView: (view: SecurityView) => void; onNotice: (text: string) => void }> = ({ view, busy, run, onView, onNotice }) => {
  const [type, setType] = useState(REPORT_TYPES[0]);
  const [subject, setSubject] = useState('');
  const [details, setDetails] = useState('');
  return (
    <div className="pt-5" data-testid="report-screen">
      <p className="text-[15px] text-[#3A3B3C] dark:text-slate-300">Tell the Echat team what is wrong. Your report goes straight to the admins. To report a single post, reel or profile you can also tap ⋯ on it and choose Report.</p>
      <form className="mt-4 space-y-3" onSubmit={event => { event.preventDefault(); void run('report', async () => { onView(await api.securityCall('/reports', 'POST', { type, subject, details })); setSubject(''); setDetails(''); onNotice('Report sent. Thank you — the Echat team will look at it.'); }); }}>
        <select value={type} onChange={event => setType(event.target.value)} aria-label="What are you reporting?" className={field}>{REPORT_TYPES.map(item => <option key={item} value={item}>{item.replace("eChat", "Echat")}</option>)}</select>
        <input value={subject} onChange={event => setSubject(event.target.value.slice(0, 120))} aria-label="Name or link (optional)" placeholder="Name or link (optional)" className={field} />
        <textarea value={details} onChange={event => setDetails(event.target.value.slice(0, 1500))} rows={4} aria-label="What happened?" placeholder="What happened?" className="w-full rounded-xl border border-[#BCC0C4] bg-white p-4 text-[16px] text-[#1A1A1A] outline-none focus:border-[#1877F2] dark:border-white/20 dark:bg-[#3A3B3C] dark:text-white" />
        <BlueButton type="submit" className="w-full" disabled={busy === 'report' || details.trim().length < 5}>{busy === 'report' && <Loader2 size={16} className="animate-spin" />}Send report</BlueButton>
      </form>
      {view.reports.length > 0 && <>
        <SectionTitle>Your reports</SectionTitle>
        <Card>{view.reports.map(item => <div key={item.id} className="px-4 py-2.5" data-testid="my-report"><span className="block text-[15px] font-medium">{item.type}{item.subject ? ` · ${item.subject}` : ''}</span><span className="block text-[13px] text-[#65676B]">Sent {new Date(item.at).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</span></div>)}</Card>
      </>}
    </div>
  );
};

/* ---------------- PIN / App Lock ---------------- */
const PinScreen: React.FC<{ view: SecurityView; busy: string; run: Run; onView: (view: SecurityView) => void; onNotice: (text: string) => void; fingerReady: boolean }> = ({ view, busy, run, onView, onNotice }) => {
  const lock = view.appLock;
  const [current, setCurrent] = useState('');
  const [pin, setPin] = useState('');
  const [pin2, setPin2] = useState('');
  const [error, setError] = useState('');
  const digits = (value: string) => value.replace(/\D/g, '').slice(0, 4);
  const lockAfter = lock?.autoLockSeconds ?? 60;
  const currentHash = async () => (lock ? hashPin(current, lock.pinSalt) : undefined);
  return (
    <div className="pt-5" data-testid="pin-screen">
      <p className="text-[15px] text-[#3A3B3C] dark:text-slate-300">{lock ? (lock.fingerprint ? 'App Lock is on: Echat asks for your fingerprint every time it opens. This PIN works when the fingerprint can\'t be used.' : 'Your PIN is set. Turn on Fingerprint to lock Echat every time it opens. The PIN also protects Locked Chats and Live & Payments.') : 'Create a 4-digit PIN. It is the backup for Fingerprint, and it protects Locked Chats and Live & Payments.'}</p>
      <form className="mt-4 space-y-3" onSubmit={event => {
        event.preventDefault();
        if (!validPin(pin)) { setError('Your PIN must be 4 digits.'); return; }
        if (pin !== pin2) { setError('The PINs are not the same.'); return; }
        setError('');
        void run('pin', async () => {
          const salt = newSalt();
          onView(await api.securityCall('/app-lock', 'PATCH', { currentHash: await currentHash(), pinSalt: salt, pinHash: await hashPin(pin, salt), autoLockSeconds: lockAfter }));
          setCurrent(''); setPin(''); setPin2('');
          onNotice(lock ? 'PIN changed.' : 'PIN saved. Turn on Fingerprint to lock Echat every time it opens.');
        });
      }}>
        {lock && <input type="password" inputMode="numeric" value={current} onChange={event => setCurrent(digits(event.target.value))} aria-label="Current PIN" placeholder="Current PIN" className={`${field} tracking-[0.5em]`} />}
        <input type="password" inputMode="numeric" value={pin} onChange={event => setPin(digits(event.target.value))} aria-label={lock ? 'New PIN' : 'PIN'} placeholder={lock ? 'New 4-digit PIN' : '4-digit PIN'} className={`${field} tracking-[0.5em]`} />
        <input type="password" inputMode="numeric" value={pin2} onChange={event => setPin2(digits(event.target.value))} aria-label="Type the PIN again" placeholder="Type the PIN again" className={`${field} tracking-[0.5em]`} />
        {error && <Problem text={error} />}
        <BlueButton type="submit" className="w-full" disabled={busy === 'pin' || pin.length !== 4 || pin2.length !== 4 || (Boolean(lock) && current.length !== 4)}>{busy === 'pin' && <Loader2 size={16} className="animate-spin" />}{lock ? 'Change PIN' : 'Save PIN'}</BlueButton>
      </form>
      {lock && <>
        <SectionTitle>Lock after</SectionTitle>
        <Card>
          {([[60, '1 minute in the background'], [300, '5 minutes in the background'], [-1, 'Never (only when Echat opens)']] as const).map(([seconds, label]) => (
            <button key={seconds} type="button" role="radio" aria-checked={lockAfter === seconds} disabled={busy !== '' || current.length !== 4} onClick={() => void run(`after-${seconds}`, async () => { onView(await api.securityCall('/app-lock', 'PATCH', { currentHash: await currentHash(), autoLockSeconds: seconds })); onNotice('Saved.'); })}
              className="flex min-h-14 w-full items-center gap-3 px-4 text-left text-[16px] disabled:opacity-60">
              <span className="grid h-5 w-5 place-items-center rounded-full border-2" style={{ borderColor: lockAfter === seconds ? BLUE : '#8A8D91' }}>{lockAfter === seconds && <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: BLUE }} />}</span>{label}
            </button>
          ))}
        </Card>
        <p className="mt-2 px-1 text-xs text-[#65676B]">Type your current PIN above to change this.</p>
        <button type="button" disabled={busy !== '' || current.length !== 4} onClick={() => void run('lock-off', async () => { onView(await api.securityCall('/app-lock', 'PATCH', { currentHash: await currentHash(), off: true })); setCurrent(''); onNotice('PIN removed. App Lock, Locked Chats and PIN for Live & Payments are off.'); })}
          className="mt-5 flex h-12 w-full items-center justify-center rounded-xl border border-[#E4E6EB] text-[16px] font-semibold text-[#C62828] hover:bg-[#FDECEA] disabled:opacity-60 dark:border-white/10">Remove PIN</button>
      </>}
    </div>
  );
};

export default SecurityPrivacy;
