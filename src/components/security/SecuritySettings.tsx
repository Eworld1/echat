import React, { useCallback, useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { ChevronDown, Copy, KeyRound, Laptop, Loader2, LogOut, Mail, ShieldCheck, Smartphone } from 'lucide-react';
import { api, type SecurityEvent, type SecurityView } from '../../services/api';
import { changePassword, confirmIdentity, identityError, passwordProblem, signInMethod } from './identity';
import { useBackButton } from '../../hooks/useBackButton';

/**
 * Settings > Security & Privacy > Login security. Every switch and button here is real: it is saved and
 * checked on the eChat server (see server/accountSecurity.ts), and sensitive changes ask for the password
 * (and the 2-step code when 2-step login is on).
 */

const timeAgo = (at: number) => {
  const minutes = Math.max(0, Math.round((Date.now() - at) / 60000));
  if (minutes < 2) return 'Active now';
  if (minutes < 60) return `${minutes} minutes ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} hour${hours === 1 ? '' : 's'} ago`;
  return new Date(at).toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' });
};
const EVENT_LABEL: Record<SecurityEvent['kind'], string> = {
  login: 'Logged in', 'password-changed': 'Password changed', '2fa-on': '2-step login turned on', '2fa-off': '2-step login turned off', 'logout-device': 'Logged out a device', 'logout-others': 'Logged out all other devices'
};
const isPhone = (name: string) => /phone|iPad|Android/i.test(name);

const Card: React.FC<{ title: string; children: React.ReactNode; id?: string }> = ({ title, children, id }) => (
  <section id={id} className="overflow-hidden rounded-lg border border-[#DADDE1] bg-white dark:border-white/10 dark:bg-[#242526]">
    <h3 className="border-b border-[#E4E6EB] px-4 py-3 text-[17px] font-bold text-[#1A1A1A] dark:border-white/10 dark:text-white">{title}</h3>
    {children}
  </section>
);
const Problem: React.FC<{ text: string }> = ({ text }) => text ? <p role="alert" className="mt-2 rounded-md bg-[#FDECEA] px-3 py-2 text-sm font-semibold text-[#C62828]">{text}</p> : null;
const field = 'h-11 w-full rounded-md border border-[#DADDE1] bg-white px-3 text-[15px] text-[#1A1A1A] outline-none focus:border-[#0B5C3F] dark:border-white/15 dark:bg-[#3A3B3C] dark:text-white';
const primary = 'inline-flex h-10 items-center justify-center gap-2 rounded-md bg-[#0B5C3F] px-4 text-sm font-semibold text-white hover:bg-[#094A33] disabled:opacity-60';
const secondary = 'inline-flex h-10 items-center justify-center gap-2 rounded-md bg-[#E4E6EB] px-4 text-sm font-semibold text-[#1A1A1A] hover:bg-[#D8DADF] disabled:opacity-60 dark:bg-white/10 dark:text-white';

/** "Confirm it's you": password (or Google) before a sensitive change; then the action runs once more. */
const ConfirmDialog: React.FC<{ onDone: () => void; onCancel: () => void }> = ({ onDone, onCancel }) => {
  useBackButton(true, onCancel);
  const method = signInMethod();
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const go = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true); setError('');
    try { await confirmIdentity(password); onDone(); }
    catch (err) { setError(identityError(err)); }
    finally { setBusy(false); }
  };
  return (
    <div className="fixed inset-0 z-[96] flex items-end justify-center bg-black/50 sm:items-center sm:p-4" onClick={onCancel}>
      <form role="dialog" aria-modal="true" aria-label="Confirm it's you" data-testid="confirm-identity" onSubmit={go} onClick={event => event.stopPropagation()} className="w-full max-w-sm rounded-t-2xl bg-white p-5 text-[#1A1A1A] dark:bg-[#242526] dark:text-white sm:rounded-2xl">
        <h3 className="text-[17px] font-bold">Confirm it's you</h3>
        <p className="mt-1 text-sm text-[#65676B]">{method === 'google' ? 'Sign in with Google again to continue.' : method === 'password' ? 'Enter your password to continue.' : 'Log out and log in again, then try once more.'}</p>
        {method === 'password' && <input type="password" value={password} onChange={event => setPassword(event.target.value)} autoFocus autoComplete="current-password" aria-label="Your password" placeholder="Password" className={`${field} mt-3`} />}
        <Problem text={error} />
        <div className="mt-4 flex justify-end gap-2">
          <button type="button" onClick={onCancel} className={secondary}>Cancel</button>
          {method !== 'other' && <button type="submit" disabled={busy || (method === 'password' && !password)} className={primary}>{busy && <Loader2 size={16} className="animate-spin" />}{method === 'google' ? 'Continue with Google' : 'Confirm'}</button>}
        </div>
      </form>
    </div>
  );
};

const RecoveryCodes: React.FC<{ codes: string[]; onDone: () => void }> = ({ codes, onDone }) => {
  const [copied, setCopied] = useState(false);
  const text = `eChat recovery codes (each works once)\n\n${codes.join('\n')}`;
  return (
    <div className="rounded-md border border-[#DADDE1] bg-[#F7F8FA] p-3 dark:border-white/10 dark:bg-white/5" data-testid="recovery-codes">
      <p className="text-sm font-bold">Save your recovery codes</p>
      <p className="mt-0.5 text-xs text-[#65676B]">If you lose your phone, each code lets you log in once. Keep them somewhere safe. You won't see them again.</p>
      <ul className="mt-2 grid grid-cols-2 gap-1 font-mono text-[15px] font-semibold">{codes.map(code => <li key={code}>{code}</li>)}</ul>
      <div className="mt-3 flex flex-wrap gap-2">
        <button type="button" onClick={() => { void navigator.clipboard?.writeText(text).then(() => setCopied(true)).catch(() => {}); }} className={secondary}><Copy size={15} />{copied ? 'Copied' : 'Copy'}</button>
        <a href={`data:text/plain;charset=utf-8,${encodeURIComponent(text)}`} download="echat-recovery-codes.txt" className={secondary}>Download</a>
        <button type="button" onClick={onDone} className={primary}>I saved them</button>
      </div>
    </div>
  );
};

export const SecuritySettings: React.FC = () => {
  const [view, setView] = useState<SecurityView | null>(null);
  const [loadError, setLoadError] = useState('');
  const [open, setOpen] = useState<'' | 'password' | 'twostep'>('');
  const [confirmFor, setConfirmFor] = useState<null | (() => Promise<void>)>(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  // change password
  const [oldPassword, setOldPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [newPassword2, setNewPassword2] = useState('');
  const [logoutOthers, setLogoutOthers] = useState(true);
  const [actionCode, setActionCode] = useState('');
  // 2-step
  const [setup, setSetup] = useState<null | { kind: 'authenticator'; secret: string; qr: string } | { kind: 'email' }>(null);
  const [setupCode, setSetupCode] = useState('');
  const [recovery, setRecovery] = useState<string[] | null>(null);
  const [offCode, setOffCode] = useState('');

  const load = useCallback(async () => {
    try { setView(await api.getSecurity()); setLoadError(''); }
    catch (err) { setLoadError(err instanceof Error ? err.message : 'Could not load your security settings.'); }
  }, []);
  useEffect(() => { void load(); }, [load]);
  const twoStepOn = Boolean(view?.twoFactor.authenticator || view?.twoFactor.email);
  const method = signInMethod();

  /** Run a server action; if the server wants the password again, ask for it, then run it once more. */
  const run = async (key: string, action: () => Promise<void>) => {
    setBusy(key); setError(''); setNotice('');
    try { await action(); }
    catch (err) {
      if ((err as { code?: string })?.code === 'reauth-required') setConfirmFor(() => action);
      else setError(err instanceof Error ? err.message : 'Could not save. Try again.');
    } finally { setBusy(''); }
  };

  const savePassword = (event: React.FormEvent) => {
    event.preventDefault();
    const problem = passwordProblem(newPassword);
    if (problem) { setError(problem); return; }
    if (newPassword !== newPassword2) { setError('The new passwords are not the same.'); return; }
    if (newPassword === oldPassword) { setError('Choose a password you have not used here.'); return; }
    void run('password', async () => {
      if (twoStepOn) await api.securityCall('/verify-code', 'POST', { code: actionCode.trim() });
      try { await changePassword(oldPassword, newPassword); }
      catch (err) { throw new Error(identityError(err)); }
      setView(await api.securityCall('/password-changed', 'POST', { logoutOthers }));
      setOldPassword(''); setNewPassword(''); setNewPassword2(''); setActionCode(''); setOpen('');
      setNotice(logoutOthers ? 'Password changed. Your other devices were logged out.' : 'Password changed.');
    });
  };

  const startAuthenticator = () => void run('auth-setup', async () => {
    const result = await api.securityCall<{ secret: string; otpauthUrl: string }>('/2fa/authenticator/setup');
    const qr = await QRCode.toDataURL(result.otpauthUrl, { margin: 1, width: 200 });
    setSetup({ kind: 'authenticator', secret: result.secret, qr }); setSetupCode('');
  });
  const startEmail = () => void run('email-setup', async () => {
    await api.securityCall('/2fa/email/start');
    setSetup({ kind: 'email' }); setSetupCode('');
    setNotice(`We sent a code to ${view?.email}.`);
  });
  const finishSetup = (event: React.FormEvent) => {
    event.preventDefault();
    if (!setup) return;
    void run('setup-finish', async () => {
      const result = await api.securityCall(setup.kind === 'authenticator' ? '/2fa/authenticator/enable' : '/2fa/email/enable', 'POST', { code: setupCode.trim() });
      setView(result); setSetup(null); setSetupCode('');
      if (result.recoveryCodes?.length) setRecovery(result.recoveryCodes);
      setNotice('2-step login is on. New devices will need a code to log in.');
    });
  };
  const turnOff = (event: React.FormEvent) => {
    event.preventDefault();
    void run('off', async () => { setView(await api.securityCall('/2fa/disable', 'POST', { code: offCode.trim() })); setOffCode(''); setNotice('2-step login is off.'); });
  };
  const newCodes = () => void run('codes', async () => {
    const result = await api.securityCall<{ recoveryCodes: string[] }>('/2fa/recovery-codes', 'POST', { code: offCode.trim() });
    setRecovery(result.recoveryCodes); setOffCode(''); void load();
  });

  if (!view) return <div className="rounded-lg border border-[#DADDE1] bg-white p-6 text-sm text-[#65676B] dark:border-white/10 dark:bg-[#242526]">{loadError ? <>{loadError} <button type="button" onClick={() => void load()} className="font-semibold text-[#0B5C3F] underline">Try again</button></> : <span className="inline-flex items-center gap-2"><Loader2 size={16} className="animate-spin" />Loading…</span>}</div>;

  const row = (key: 'password' | 'twostep', icon: React.ReactNode, title: string, hint: string) => (
    <button type="button" onClick={() => { setOpen(current => (current === key ? '' : key)); setError(''); setNotice(''); }} aria-expanded={open === key} className="flex min-h-16 w-full items-center gap-3 px-4 py-3 text-left hover:bg-[#F0F2F5] dark:hover:bg-white/5">
      <span className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-[#E4E6EB] text-[#1A1A1A] dark:bg-white/10 dark:text-white">{icon}</span>
      <span className="min-w-0 flex-1"><span className="block text-[15px] font-semibold text-[#1A1A1A] dark:text-white">{title}</span><span className="block text-xs text-[#65676B]">{hint}</span></span>
      <ChevronDown size={18} className={`text-[#65676B] transition ${open === key ? 'rotate-180' : ''}`} />
    </button>
  );

  return (
    <div className="space-y-4 text-[#1A1A1A] dark:text-white" data-testid="security-settings">
      {notice && <p role="status" className="rounded-md bg-[#E7F1EC] px-4 py-3 text-sm font-semibold text-[#0B5C3F]">{notice}</p>}
      {recovery && <RecoveryCodes codes={recovery} onDone={() => setRecovery(null)} />}

      <Card title="Login security" id="login-security">
        {row('password', <KeyRound size={19} />, 'Change password', method === 'password' ? 'Your current password is needed' : method === 'google' ? 'You log in with Google' : 'You log in with your phone')}
        {open === 'password' && (
          <div className="border-t border-[#E4E6EB] px-4 py-4 dark:border-white/10">
            {method !== 'password' ? <p className="text-sm text-[#65676B]">{method === 'google' ? 'Your account uses Google to log in, so there is no eChat password to change. Change your Google password in your Google account.' : 'Your account logs in with a code sent to your phone, so there is no password to change.'}</p> : (
              <form onSubmit={savePassword} className="space-y-2" data-testid="change-password">
                <input type="password" value={oldPassword} onChange={event => setOldPassword(event.target.value)} autoComplete="current-password" aria-label="Current password" placeholder="Current password" className={field} />
                <input type="password" value={newPassword} onChange={event => setNewPassword(event.target.value)} autoComplete="new-password" aria-label="New password" placeholder="New password" className={field} />
                <input type="password" value={newPassword2} onChange={event => setNewPassword2(event.target.value)} autoComplete="new-password" aria-label="Type the new password again" placeholder="Type the new password again" className={field} />
                {twoStepOn && <input value={actionCode} onChange={event => setActionCode(event.target.value.slice(0, 20))} inputMode="text" autoComplete="one-time-code" aria-label="2-step code" placeholder="2-step code (app, email or recovery code)" className={field} />}
                <label className="flex items-center gap-2 py-1 text-sm"><input type="checkbox" checked={logoutOthers} onChange={event => setLogoutOthers(event.target.checked)} className="h-4 w-4 accent-[#0B5C3F]" />Log out of all other devices</label>
                <Problem text={open === 'password' ? error : ''} />
                <button type="submit" disabled={busy === 'password' || !oldPassword || !newPassword || !newPassword2 || (twoStepOn && !actionCode.trim())} className={primary}>{busy === 'password' && <Loader2 size={16} className="animate-spin" />}Change password</button>
              </form>
            )}
          </div>
        )}

        {row('twostep', <ShieldCheck size={19} />, 'Two-step login', twoStepOn ? `On · ${[view.twoFactor.authenticator && 'Authenticator app', view.twoFactor.email && 'Email codes'].filter(Boolean).join(' + ')}` : 'Off · Ask for a code when someone logs in on a new device')}
        {open === 'twostep' && (
          <div className="space-y-3 border-t border-[#E4E6EB] px-4 py-4 dark:border-white/10" data-testid="two-step-panel">
            {setup ? (
              <form onSubmit={finishSetup} className="space-y-3">
                {setup.kind === 'authenticator' ? <>
                  <p className="text-sm">1. Open an authenticator app (Google Authenticator, Microsoft Authenticator…) and scan this code.</p>
                  <img src={setup.qr} alt="QR code for your authenticator app" className="h-[200px] w-[200px] rounded-md border border-[#DADDE1] bg-white p-1" data-testid="totp-qr" />
                  <p className="text-xs text-[#65676B]">Can't scan? Type this key in the app: <span className="select-all break-all font-mono font-semibold text-[#1A1A1A] dark:text-white" data-testid="totp-secret">{setup.secret}</span></p>
                  <p className="text-sm">2. Type the 6-digit code the app shows.</p>
                </> : <p className="text-sm">Type the 6-digit code we emailed to {view.email}.</p>}
                <input value={setupCode} onChange={event => setSetupCode(event.target.value.replace(/\D/g, '').slice(0, 6))} inputMode="numeric" autoComplete="one-time-code" aria-label="6-digit code" placeholder="6-digit code" className={`${field} max-w-[220px] tracking-[0.3em]`} />
                <Problem text={error} />
                <div className="flex gap-2"><button type="submit" disabled={busy === 'setup-finish' || setupCode.length !== 6} className={primary}>{busy === 'setup-finish' && <Loader2 size={16} className="animate-spin" />}Turn on</button><button type="button" onClick={() => { setSetup(null); setError(''); }} className={secondary}>Cancel</button></div>
              </form>
            ) : <>
              <p className="text-sm text-[#65676B]">When someone logs in to your account on a phone or computer we don't know, we'll ask for a code as well as the password.</p>
              <div className="flex flex-wrap gap-2">
                {!view.twoFactor.authenticator && <button type="button" onClick={startAuthenticator} disabled={busy !== ''} className={primary}><Smartphone size={16} />{busy === 'auth-setup' ? 'Opening…' : 'Use an authenticator app'}</button>}
                {!view.twoFactor.email && view.email && view.emailWorks && <button type="button" onClick={startEmail} disabled={busy !== ''} className={secondary}><Mail size={16} />{busy === 'email-setup' ? 'Sending…' : 'Use codes by email'}</button>}
              </div>
              {twoStepOn && (
                <form onSubmit={turnOff} className="space-y-2 border-t border-[#E4E6EB] pt-3 dark:border-white/10">
                  <p className="text-sm text-[#65676B]">Recovery codes left: <b className="text-[#1A1A1A] dark:text-white">{view.twoFactor.recoveryCodesLeft}</b>. To turn 2-step login off or make new recovery codes, type a current code.</p>
                  <input value={offCode} onChange={event => setOffCode(event.target.value.slice(0, 20))} autoComplete="one-time-code" aria-label="Current 2-step code" placeholder="Code from app, email or a recovery code" className={`${field} max-w-[320px]`} />
                  <Problem text={error} />
                  <div className="flex flex-wrap gap-2">
                    <button type="button" onClick={newCodes} disabled={busy !== '' || !offCode.trim()} className={secondary}>New recovery codes</button>
                    {view.twoFactor.email && <button type="button" onClick={() => void run('send', async () => { const r = await api.securityCall<{ to: string }>('/2fa/email-code'); setNotice(`We sent a code to ${r.to}.`); })} disabled={busy !== ''} className={secondary}>Email me a code</button>}
                    <button type="submit" disabled={busy !== '' || !offCode.trim()} className="inline-flex h-10 items-center justify-center rounded-md px-4 text-sm font-semibold text-[#C62828] hover:bg-[#FDECEA] disabled:opacity-60">Turn off 2-step login</button>
                  </div>
                </form>
              )}
              {!twoStepOn && <Problem text={error} />}
            </>}
          </div>
        )}

        <div className="flex min-h-16 items-center gap-3 border-t border-[#E4E6EB] px-4 py-3 dark:border-white/10">
          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-[#E4E6EB] dark:bg-white/10"><Mail size={19} /></span>
          <span className="min-w-0 flex-1"><span className="block text-[15px] font-semibold">Login alerts</span><span className="block text-xs text-[#65676B]">{view.email && view.emailWorks ? `A notification and an email to ${view.email} when a new device logs in` : 'A notification when a new device logs in'}</span></span>
          <button type="button" role="switch" aria-checked={view.loginAlerts} aria-label="Login alerts" onClick={() => void run('alerts', async () => setView(await api.securityCall('', 'PATCH', { loginAlerts: !view.loginAlerts })))} disabled={busy === 'alerts'}
            className={`relative h-6 w-11 shrink-0 rounded-full transition ${view.loginAlerts ? 'bg-[#0B5C3F]' : 'bg-[#BCC0C4]'}`}><span className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition ${view.loginAlerts ? 'left-[22px]' : 'left-0.5'}`} /></button>
        </div>
        {open === '' && <div className="px-4"><Problem text={error} /></div>}
      </Card>

      <Card title="Where you're logged in" id="sessions">
        <ul className="divide-y divide-[#E4E6EB] dark:divide-white/10" data-testid="sessions">
          {view.sessions.map(session => (
            <li key={session.id} className="flex items-center gap-3 px-4 py-3">
              <span className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-[#E4E6EB] dark:bg-white/10">{isPhone(session.name) ? <Smartphone size={19} /> : <Laptop size={19} />}</span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[15px] font-semibold">{session.name}</span>
                <span className="block truncate text-xs text-[#65676B]">{[session.country || 'Location not available', session.network].filter(Boolean).join(' · ')}</span>
                <span className={`block text-xs ${session.current ? 'font-semibold text-[#0B5C3F]' : 'text-[#65676B]'}`}>{session.current ? 'This device' : timeAgo(session.lastSeen)}</span>
              </span>
              {!session.current && <button type="button" onClick={() => void run(`out-${session.id}`, async () => setView(await api.securityCall(`/sessions/${encodeURIComponent(session.id)}/logout`)))} disabled={busy !== ''} aria-label={`Log out ${session.name}`} className={secondary}><LogOut size={15} />Log out</button>}
            </li>
          ))}
        </ul>
        {view.sessions.filter(item => !item.current).length > 0 && (
          <div className="border-t border-[#E4E6EB] p-4 dark:border-white/10">
            <button type="button" onClick={() => void run('others', async () => { const result = await api.securityCall<SecurityView & { loggedOut: number }>('/sessions/logout-others'); setView(result); setNotice(`Logged out of ${result.loggedOut} other device${result.loggedOut === 1 ? '' : 's'}.`); })} disabled={busy !== ''} className="inline-flex h-10 items-center gap-2 rounded-md px-3 text-sm font-semibold text-[#C62828] hover:bg-[#FDECEA] disabled:opacity-60" data-testid="logout-others">
              {busy === 'others' ? <Loader2 size={16} className="animate-spin" /> : <LogOut size={16} />}Log out of all other devices
            </button>
          </div>
        )}
      </Card>

      <Card title="Login history" id="login-history">
        {view.history.length === 0 ? <p className="px-4 py-4 text-sm text-[#65676B]">No logins recorded yet.</p> : (
          <ul className="divide-y divide-[#E4E6EB] dark:divide-white/10" data-testid="login-history">
            {view.history.map((event, index) => (
              <li key={`${event.at}-${index}`} className="px-4 py-2.5">
                <span className="block text-sm font-semibold">{EVENT_LABEL[event.kind] || event.kind}{event.current ? ' · this device' : ''}</span>
                <span className="block text-xs text-[#65676B]">{new Date(event.at).toLocaleString([], { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })} · {event.name}{event.country ? ` · ${event.country}` : ''}{event.network ? ` · ${event.network}` : ''}</span>
              </li>
            ))}
          </ul>
        )}
      </Card>

      {confirmFor && <ConfirmDialog onCancel={() => setConfirmFor(null)} onDone={() => { const action = confirmFor; setConfirmFor(null); void run('confirmed', action); }} />}
    </div>
  );
};

export default SecuritySettings;
