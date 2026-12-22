/**
 * Echat Chat > Chats ⋮ > Linked devices: every device logged in to this account (name, type, last active,
 * status), and log out any other device from here (its session ends on the server at once). This is the
 * same list as Settings > Security & Privacy > Active Sessions. Linking a new device with a QR code comes in
 * Phase 3 (secure one-time pairing), so that button says so instead of pretending.
 */
import React, { useEffect, useState } from 'react';
import { Laptop, Loader2, LogOut, QrCode, Smartphone, Tablet } from 'lucide-react';
import { useBackButton } from '../../hooks/useBackButton';
import { api, type SecurityView } from '../../services/api';
import { friendlyError } from '../../services/friendlyError';
import { echatConfirm } from '../../components/EchatDialog';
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

export const LinkedDevicesScreen: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  useBackButton(true, onClose);
  const [sessions, setSessions] = useState<Session[] | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [notice, setNotice] = useState('');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let alive = true;
    setError('');
    api.getSecurity().then(view => { if (alive) setSessions(view.sessions); }).catch(err => { if (alive) setError(friendlyError(err, 'Could not load your devices. Please try again.')); });
    return () => { alive = false; };
  }, [attempt]);
  const logOut = async (session: Session) => {
    if (busy) return;
    const ok = await echatConfirm({ title: `Log out ${session.name}?`, message: 'That device will be logged out of your Echat account right away. It needs your password to log in again.', confirmLabel: 'Log out', danger: true });
    if (!ok) return;
    setBusy(session.id); setError(''); setNotice('');
    try {
      const view = await api.securityCall(`/sessions/${encodeURIComponent(session.id)}/logout`);
      setSessions(view.sessions);
      setNotice(`${session.name} was logged out.`);
    } catch (err) { setError(friendlyError(err, 'Could not log out that device. Please try again.')); }
    finally { setBusy(''); }
  };
  const current = sessions?.find(item => item.current);
  const others = sessions?.filter(item => !item.current) || [];
  const row = (session: Session) => {
    const kind = kindOf(session.name);
    return <div key={session.id} className="flex items-center gap-4 px-4 py-3" data-testid="linked-device">
      <span className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-[#E7F3EE] text-[#0B5C3F]">{kind.icon}</span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[16px] text-[#1A1A1A]" data-testid="linked-device-name">{session.name}</span>
        <span className="block truncate text-[13px] text-[#65676B]">{kind.label}{session.country ? ` · ${session.country}` : ''}</span>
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
        <button type="button" disabled data-testid="link-a-device" className="flex h-11 w-full items-center justify-center gap-2 rounded-full bg-[#0B5C3F] text-[15px] font-bold text-white opacity-50">
          <QrCode size={18} />Link a device
        </button>
        <p className="mt-2 text-center text-[13px] text-[#65676B]">Linking a new device with a QR code is coming in the next update. For now, log in on the other device with your email and password.</p>
      </div>
      {notice && <p role="status" className="mx-4 mt-3 rounded-lg bg-[#E7F3EE] px-3 py-2 text-[13px] font-semibold text-[#0B5C3F]">{notice}</p>}
      {error && <p role="alert" className="mx-4 mt-3 rounded-lg bg-red-50 px-3 py-2 text-[13px] text-red-700">{error} <button type="button" onClick={() => setAttempt(n => n + 1)} className="font-semibold underline">Retry</button></p>}
      {!sessions && !error && <p className="flex items-center justify-center gap-2 py-10 text-sm text-[#65676B]"><Loader2 size={16} className="animate-spin" />Loading…</p>}
      {current && <><p className="px-4 pb-1 pt-4 text-[13px] font-bold text-[#0B5C3F]">This device</p>{row(current)}</>}
      {sessions && <p className="px-4 pb-1 pt-4 text-[13px] font-bold text-[#0B5C3F]">Other devices</p>}
      {sessions && others.length === 0 && <p className="px-4 py-3 text-[14px] text-[#65676B]" data-testid="linked-devices-empty">No other devices are logged in to your account.</p>}
      {others.map(row)}
      <p className="px-4 py-4 text-[12.5px] text-[#65676B]">Logging out a device ends its session at once. It also shows in Settings › Security &amp; Privacy › Active Sessions.</p>
    </Screen>
  );
};
